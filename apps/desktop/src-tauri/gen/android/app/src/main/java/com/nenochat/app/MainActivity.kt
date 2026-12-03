package com.nenochat.app

import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  companion object {
    private const val LOCAL_NETWORK_PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
    private const val REQUEST_LOCAL_NETWORK = 7101
    private const val RECORD_AUDIO_PERMISSION = "android.permission.RECORD_AUDIO"
    private const val REQUEST_RECORD_AUDIO = 7102
    private const val NOTIFICATION_PERMISSION = "android.permission.POST_NOTIFICATIONS"
    private const val REQUEST_NOTIFICATION = 7103
    private const val PREFS = "nenochat.native"
    private const val KEY_ASKED = "localNetworkRequested"
    private const val KEY_NOTIFY_ASKED = "notificationRequested"

    /** 本地网络权限自 Android 17（API 37）引入，低版本由 INTERNET 隐式放行 */
    private const val MIN_LOCAL_NETWORK_API = 37

    /** 通知运行时权限自 Android 13（API 33）引入 */
    private const val MIN_NOTIFICATION_API = 33

    /** 录音采样率：语音识别按 16k 单声道即可，降采样在这里一次做完 */
    private const val VOICE_SAMPLE_RATE = 16_000
  }

  /** 原生录音状态；只允许同一时刻一段录音 */
  private var voiceRecorder: AudioRecord? = null
  private var voiceFile: File? = null
  private var voiceThread: Thread? = null
  @Volatile private var voiceRecording: Boolean = false
  private var voiceStartedAt: Long = 0

  /** 通知点击带过来的会话 id，等页面就绪后由 JS 取走；跨线程读写所以加 @Volatile */
  @Volatile private var pendingConversationId: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // 通知渠道必须先建好，否则 8.0 以上发通知会被系统直接丢弃
    MobileNotifications.ensureChannels(this)
    consumeConversationExtra(intent)

    // 边到边绘制时，把状态栏、导航栏、刘海与输入法占用的区域让给 WebView，
    // 否则页面顶部会被状态栏盖住、键盘弹出时输入框也看不见。
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      insets
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    // 关掉原生缩放、边缘光晕与滚动回弹，让 WebView 行为更接近原生控件
    webView.settings.apply {
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }
    webView.overScrollMode = View.OVER_SCROLL_NEVER
    webView.isLongClickable = false
    webView.setBackgroundColor(Color.TRANSPARENT)

    // 局域网权限没有浏览器层的请求入口，由页面通过这座桥向原生侧索要
    this.webView = webView
    webView.addJavascriptInterface(LocalNetworkBridge(), "NenoLocalNetwork")
    // WebView 里 getUserMedia 需要 WebChromeClient 接管权限弹窗，与 Tauri 自身的
    // chrome client 冲突，所以语音输入的录音走原生 PCM 采集桥
    webView.addJavascriptInterface(VoiceBridge(), "NenoVoiceBridge")
    // 聊天截图等生成的图片通过这座桥写入系统相册
    webView.addJavascriptInterface(MediaBridge(), "NenoMediaBridge")
    // 消息通知与后台保活走原生层，插件渠道的重要性不够、也拿不到通知栏角标
    webView.addJavascriptInterface(NotificationBridge(), "NenoNotify")
    // 应用内更新：清单请求、APK 下载校验与安装器跳转都在原生侧完成
    webView.addJavascriptInterface(UpdateBridge(), "NenoUpdater")
  }

  private fun supportsLocalNetwork() = Build.VERSION.SDK_INT >= MIN_LOCAL_NETWORK_API

  private fun localNetworkGranted(): Boolean =
    ContextCompat.checkSelfPermission(this, LOCAL_NETWORK_PERMISSION) ==
      PackageManager.PERMISSION_GRANTED

  /**
   * 授权状态：
   * granted 已授权；prompt 还能弹系统框；denied 已被拒绝，只能去设置页开；
   * unsupported 系统低于 Android 17，本地网络不受限。
   */
  private fun localNetworkStatus(): String {
    if (!supportsLocalNetwork()) return "unsupported"
    if (localNetworkGranted()) return "granted"
    val asked = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_ASKED, false)
    val canAskAgain =
      ActivityCompat.shouldShowRequestPermissionRationale(this, LOCAL_NETWORK_PERMISSION)
    return if (asked && !canAskAgain) "denied" else "prompt"
  }

  private fun requestLocalNetwork() {
    if (!supportsLocalNetwork()) {
      deliverLocalNetworkState("unsupported")
      return
    }
    if (localNetworkGranted()) {
      deliverLocalNetworkState("granted")
      return
    }
    // 记下问过一次，用于区分「从未询问」和「拒绝且不再弹框」
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_ASKED, true).apply()
    ActivityCompat.requestPermissions(
      this,
      arrayOf(LOCAL_NETWORK_PERMISSION),
      REQUEST_LOCAL_NETWORK
    )
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    when (requestCode) {
      // 系统弹窗的结果只能异步拿到，回传给页面里等待中的 Promise
      REQUEST_LOCAL_NETWORK -> deliverLocalNetworkState(localNetworkStatus())
      REQUEST_NOTIFICATION -> deliverNotificationPermissionState()
    }
  }

  /* ------------------------------ 前台/后台状态 ------------------------------ */

  override fun onResume() {
    super.onResume()
    // 回到前台后补发一次积压的点击跳转：进程可能刚从后台被唤醒
    dispatchPendingClick()
    deliverAppState("foreground")
  }

  override fun onPause() {
    deliverAppState("background")
    super.onPause()
  }

  /** 通知把应用从后台唤起时走这里，必须重新读一次 intent */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    consumeConversationExtra(intent)
    dispatchPendingClick()
  }

  private fun consumeConversationExtra(intent: Intent?) {
    val conversationId = intent?.getStringExtra(MobileNotifications.EXTRA_CONVERSATION)
    if (!conversationId.isNullOrEmpty()) pendingConversationId = conversationId
  }

  /** 通知 JS 有积压的点击；JS 随后通过 consumeClick 取走并清空 */
  private fun dispatchPendingClick() {
    if (pendingConversationId == null) return
    val target = webView ?: return
    target.post { target.evaluateJavascript("window.__nenoNotifyWake&&window.__nenoNotifyWake()", null) }
  }

  /** 页面拿不到真实的前后台状态就无法判断「用户是不是正在看这个会话」 */
  private fun deliverAppState(state: String) {
    val target = webView ?: return
    target.post {
      target.evaluateJavascript("window.__nenoAppState&&window.__nenoAppState('$state')", null)
    }
  }

  private fun deliverLocalNetworkState(state: String) {
    val target = webView ?: return
    val script = "window.__nenoLocalNetworkResult&&window.__nenoLocalNetworkResult('$state')"
    target.post { target.evaluateJavascript(script, null) }
  }

  private fun openAppSettings() {
    val intent = Intent(
      Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
      Uri.fromParts("package", packageName, null)
    )
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    startActivity(intent)
  }

  /** 供设置页展示的环境信息，排查局域网连不通时区分系统层与安装包问题 */
  private fun diagnosticsJson(): String {
    val webviewPackage = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      WebView.getCurrentWebViewPackage()
    } else {
      null
    }
    return JSONObject().apply {
      put("sdk", Build.VERSION.SDK_INT)
      put("release", Build.VERSION.RELEASE)
      put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
      put("appVersion", BuildConfig.VERSION_NAME)
      put("permissionDeclared", PermissionHelper.hasDefinedPermission(this@MainActivity, LOCAL_NETWORK_PERMISSION))
      put("permissionGranted", localNetworkGranted())
      put("status", localNetworkStatus())
      put("asked", getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_ASKED, false))
      put(
        "canAskAgain",
        supportsLocalNetwork() &&
          ActivityCompat.shouldShowRequestPermissionRationale(this@MainActivity, LOCAL_NETWORK_PERMISSION)
      )
      put("webviewPackage", webviewPackage?.packageName ?: "")
      put("webviewVersion", webviewPackage?.versionName ?: "")
    }.toString()
  }

  /** 暴露给页面的本地网络权限桥，方法在 JavaBridge 线程被调用 */
  private inner class LocalNetworkBridge {
    @JavascriptInterface
    fun status(): String = this@MainActivity.localNetworkStatus()

    @JavascriptInterface
    fun request() {
      runOnUiThread { requestLocalNetwork() }
    }

    @JavascriptInterface
    fun openSettings() {
      runOnUiThread { openAppSettings() }
    }

    @JavascriptInterface
    fun diagnostics(): String = diagnosticsJson()
  }

  /* ------------------------------ 消息通知 ------------------------------ */

  private fun notificationPermissionDeclared(): Boolean =
    Build.VERSION.SDK_INT < MIN_NOTIFICATION_API ||
      PermissionHelper.hasDefinedPermission(this, NOTIFICATION_PERMISSION)

  /**
   * 授权状态：
   * granted 已授权；prompt 还能弹系统框；denied 已被拒绝，只能去系统设置开；
   * unsupported 系统低于 Android 13，安装即授权。
   */
  private fun notificationStatus(): String {
    // 系统总开关关掉时权限仍是 granted，这里以实际能否投递为准
    if (MobileNotifications.permissionGranted(this)) return "granted"
    if (Build.VERSION.SDK_INT < MIN_NOTIFICATION_API) return "denied"
    val asked = getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_NOTIFY_ASKED, false)
    val canAskAgain =
      ActivityCompat.shouldShowRequestPermissionRationale(this, NOTIFICATION_PERMISSION)
    return if (asked && !canAskAgain) "denied" else "prompt"
  }

  private fun requestNotificationPermission() {
    if (Build.VERSION.SDK_INT < MIN_NOTIFICATION_API) {
      deliverNotificationPermissionState()
      return
    }
    if (MobileNotifications.permissionGranted(this)) {
      deliverNotificationPermissionState()
      return
    }
    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_NOTIFY_ASKED, true).apply()
    ActivityCompat.requestPermissions(this, arrayOf(NOTIFICATION_PERMISSION), REQUEST_NOTIFICATION)
  }

  private fun deliverNotificationPermissionState() {
    val target = webView ?: return
    val state = notificationStatus()
    target.post {
      target.evaluateJavascript(
        "window.__nenoNotifyPermissionResult&&window.__nenoNotifyPermissionResult('$state')",
        null,
      )
    }
  }

  /** 后台保活状态：服务是否在跑、是否已被加入电池优化白名单 */
  private fun keepAliveStatusJson(): String = JSONObject()
    .put("running", NotificationKeepAliveService.running.get())
    .put("ignoringBatteryOptimizations", MobileNotifications.ignoringBatteryOptimizations(this))
    .put("supported", true)
    .toString()

  /** 暴露给页面的通知桥；方法在 JavaBridge 线程被调用，弹权限框要切回主线程 */
  private inner class NotificationBridge {
    @JavascriptInterface
    fun permissionStatus(): String = notificationStatus()

    @JavascriptInterface
    fun permissionDeclared(): Boolean = notificationPermissionDeclared()

    @JavascriptInterface
    fun requestPermission() {
      runOnUiThread { requestNotificationPermission() }
    }

    @JavascriptInterface
    fun post(payload: String): Boolean {
      return try {
        MobileNotifications.post(this@MainActivity, JSONObject(payload))
      } catch (e: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun cancelConversation(conversationId: String) {
      MobileNotifications.cancelConversation(this@MainActivity, conversationId)
    }

    @JavascriptInterface
    fun cancelAll() {
      MobileNotifications.cancelAll(this@MainActivity)
    }

    /** 取走通知点击带来的会话 id，取一次清一次，避免重复跳转 */
    @JavascriptInterface
    fun consumeClick(): String {
      val pending = pendingConversationId ?: return ""
      pendingConversationId = null
      return pending
    }

    @JavascriptInterface
    fun openSettings() {
      runOnUiThread { MobileNotifications.openNotificationSettings(this@MainActivity) }
    }

    @JavascriptInterface
    fun startKeepAlive(): Boolean {
      MobileNotifications.ensureChannels(this@MainActivity)
      return NotificationKeepAliveService.start(this@MainActivity)
    }

    @JavascriptInterface
    fun stopKeepAlive() {
      NotificationKeepAliveService.stop(this@MainActivity)
    }

    @JavascriptInterface
    fun keepAliveStatus(): String = keepAliveStatusJson()

    @JavascriptInterface
    fun requestIgnoreBatteryOptimizations() {
      runOnUiThread { MobileNotifications.requestIgnoreBatteryOptimizations(this@MainActivity) }
    }
  }

  /* ------------------------------ 应用内更新 ------------------------------ */

  /** 暴露给页面的更新桥，具体实现在 UpdateInstaller 里 */
  private inner class UpdateBridge {
    @JavascriptInterface
    fun call(id: Int, method: String, args: String) {
      UpdateInstaller.handle(this@MainActivity, id, method, args) { script ->
        val target = webView
        if (target != null) target.post { target.evaluateJavascript(script, null) }
      }
    }
  }

  /* ------------------------------ 语音输入录音 ------------------------------ */

  private fun micPermissionGranted(): Boolean =
    ContextCompat.checkSelfPermission(this, RECORD_AUDIO_PERMISSION) ==
      PackageManager.PERMISSION_GRANTED

  private fun requestMicPermission() {
    ActivityCompat.requestPermissions(this, arrayOf(RECORD_AUDIO_PERMISSION), REQUEST_RECORD_AUDIO)
  }

  /**
   * 启动 PCM 采集。语音识别只吃 wav/mp3，MediaRecorder 在 Android 上给不了 wav，
   * 所以这里直接收 16k 单声道 PCM，停止时再补 WAV 头。
   */
  private fun startVoiceRecording(): JSONObject {
    if (!micPermissionGranted()) {
      runOnUiThread { requestMicPermission() }
      return JSONObject().put("ok", false).put("error", "需要麦克风权限，请再次点击开始录音")
    }
    if (voiceRecorder != null) {
      return JSONObject().put("ok", false).put("error", "已经在录音中")
    }

    val minBuffer = AudioRecord.getMinBufferSize(
      VOICE_SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    if (minBuffer <= 0) {
      return JSONObject().put("ok", false).put("error", "设备不支持录音")
    }

    val recorder = try {
      AudioRecord(
        MediaRecorder.AudioSource.MIC,
        VOICE_SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        minBuffer * 2,
      )
    } catch (e: Exception) {
      return JSONObject().put("ok", false).put("error", "无法启动录音：${e.message ?: "未知错误"}")
    }
    if (recorder.state != AudioRecord.STATE_INITIALIZED) {
      recorder.release()
      return JSONObject().put("ok", false).put("error", "无法启动录音：麦克风被占用")
    }

    val file = File(cacheDir, "voice-${System.currentTimeMillis()}.pcm")
    voiceRecording = true
    try {
      recorder.startRecording()
    } catch (e: Exception) {
      voiceRecording = false
      recorder.release()
      return JSONObject().put("ok", false).put("error", "无法启动录音：${e.message ?: "未知错误"}")
    }

    voiceRecorder = recorder
    voiceFile = file
    voiceStartedAt = System.currentTimeMillis()
    voiceThread = Thread {
      try {
        FileOutputStream(file).use { out ->
          val buffer = ShortArray(minBuffer)
          while (voiceRecording) {
            val read = recorder.read(buffer, 0, buffer.size)
            if (read > 0) {
              val bytes = ByteArray(read * 2)
              for (i in 0 until read) {
                val sample = buffer[i].toInt()
                bytes[i * 2] = (sample and 0xFF).toByte()
                bytes[i * 2 + 1] = ((sample shr 8) and 0xFF).toByte()
              }
              out.write(bytes)
            }
          }
        }
      } catch (_: Exception) {
        // 采集异常按无结果处理，停止时统一兜底
      }
    }.apply { start() }

    return JSONObject().put("ok", true)
  }

  private fun deliverVoiceResult(payload: JSONObject?) {
    val target = webView ?: return
    // JSONObject.quote 产出的字符串字面量既是合法 JSON 也是合法 JS 表达式
    val script =
      "window.__nenoVoiceResult&&window.__nenoVoiceResult(" +
        JSONObject.quote(payload?.toString() ?: "null") +
        ")"
    target.post { target.evaluateJavascript(script, null) }
  }

  /** 给裸 PCM 补 44 字节 WAV 头，16bit 单声道 */
  private fun pcmToWav(pcm: ByteArray, sampleRate: Int): ByteArray {
    val out = ByteArray(44 + pcm.size)
    val header = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
    header.put("RIFF".toByteArray())
    header.putInt(36 + pcm.size)
    header.put("WAVE".toByteArray())
    header.put("fmt ".toByteArray())
    header.putInt(16)
    header.putShort(1.toShort())
    header.putShort(1.toShort())
    header.putInt(sampleRate)
    header.putInt(sampleRate * 2)
    header.putShort(2.toShort())
    header.putShort(16.toShort())
    header.put("data".toByteArray())
    header.putInt(pcm.size)
    System.arraycopy(pcm, 0, out, 44, pcm.size)
    return out
  }

  /** 停止采集，把 PCM 包成 WAV 后 base64 回传；结果通过 window.__nenoVoiceResult 送回页面 */
  private fun stopVoiceRecording() {
    val recorder = voiceRecorder
    val file = voiceFile
    val thread = voiceThread
    if (recorder == null || file == null) {
      deliverVoiceResult(null)
      return
    }
    val durationMs = System.currentTimeMillis() - voiceStartedAt
    voiceRecorder = null
    voiceFile = null
    voiceThread = null
    voiceRecording = false
    try {
      recorder.stop()
    } catch (_: Exception) {
      // 录音太短等场景 stop 会抛异常，按无结果处理
    }
    recorder.release()
    try {
      thread?.join(500)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    }

    Thread {
      try {
        val pcm = file.readBytes()
        file.delete()
        if (pcm.isEmpty()) {
          deliverVoiceResult(null)
        } else {
          val wav = pcmToWav(pcm, VOICE_SAMPLE_RATE)
          val payload = JSONObject()
            .put("base64", Base64.encodeToString(wav, Base64.NO_WRAP))
            .put("mime", "audio/wav")
            .put("durationMs", if (durationMs > 0) durationMs.toLong() else 0L)
          deliverVoiceResult(payload)
        }
      } catch (_: Exception) {
        file.delete()
        deliverVoiceResult(null)
      }
    }.start()
  }

  private fun cancelVoiceRecording() {
    val recorder = voiceRecorder
    val thread = voiceThread
    voiceRecorder = null
    voiceThread = null
    voiceRecording = false
    if (recorder != null) {
      try {
        recorder.stop()
      } catch (_: Exception) {
        // 取消时录音文件作废，异常无需处理
      }
      recorder.release()
    }
    try {
      thread?.join(300)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    }
    voiceFile?.delete()
    voiceFile = null
  }

  override fun onDestroy() {
    super.onDestroy()
    cancelVoiceRecording()
  }

  /** 暴露给页面的原生录音桥；录出来的 WAV 以 base64 回传给页面做语音识别 */
  private inner class VoiceBridge {
    @JavascriptInterface
    fun start(): String = startVoiceRecording().toString()

    @JavascriptInterface
    fun stop() {
      runOnUiThread { stopVoiceRecording() }
    }

    @JavascriptInterface
    fun cancel() {
      runOnUiThread { cancelVoiceRecording() }
    }
  }

  /* ------------------------------ 图片保存到相册 ------------------------------ */

  /**
   * 把 PNG 写入系统相册：
   * Android 10（API 29）起走 MediaStore 的 Pictures/NenoChat，无需存储权限；
   * 更低版本写入应用外部私有目录（相册应用不一定收录，但文件管理器与分享可达）。
   */
  private fun savePngToGallery(fileName: String, base64: String): JSONObject {
    val bytes = try {
      Base64.decode(base64, Base64.NO_WRAP)
    } catch (e: Exception) {
      return JSONObject().put("ok", false).put("error", "图片数据无效")
    }
    if (bytes.isEmpty()) {
      return JSONObject().put("ok", false).put("error", "图片数据为空")
    }
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val values = ContentValues().apply {
          put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
          put(MediaStore.Images.Media.MIME_TYPE, "image/png")
          put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/NenoChat")
        }
        val uri =
          contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: return JSONObject().put("ok", false).put("error", "无法写入相册")
        contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
          ?: return JSONObject().put("ok", false).put("error", "无法写入相册")
        JSONObject().put("ok", true).put("uri", uri.toString())
      } else {
        val dir = getExternalFilesDir(Environment.DIRECTORY_PICTURES)
          ?: return JSONObject().put("ok", false).put("error", "无法访问存储")
        val file = File(dir, fileName)
        file.writeBytes(bytes)
        JSONObject().put("ok", true).put("uri", Uri.fromFile(file).toString())
      }
    } catch (e: Exception) {
      JSONObject().put("ok", false).put("error", "保存失败：${e.message ?: "未知错误"}")
    }
  }

  /** 暴露给页面的相册保存桥；JS 端探测 window.NenoMediaBridge */
  private inner class MediaBridge {
    @JavascriptInterface
    fun savePng(fileName: String, base64: String): String = savePngToGallery(fileName, base64).toString()
  }
}
