package com.nenochat.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * 应用内更新：清单与安装包都在原生侧请求，绕开 WebView 的 CORS 限制；
 * 下载完成后校验 SHA-256，再交给系统安装器覆盖安装。
 *
 * 方法在 JavaBridge 线程被调用，所有网络与文件操作都放到工作线程，
 * 结果与进度通过传进来的 post 回调转回页面。
 */
object UpdateInstaller {
  private const val DIR_NAME = "updates"
  private const val BUFFER_SIZE = 64 * 1024
  private const val PROGRESS_INTERVAL_MS = 200L

  /** 取消标记，下载循环每读一块检查一次 */
  private val cancelled = AtomicBoolean(false)

  /** 同一时刻只允许一个下载任务 */
  private var worker: Thread? = null

  fun handle(activity: Activity, id: Int, method: String, args: String, post: (String) -> Unit) {
    val json = if (args.isBlank()) JSONObject() else JSONObject(args)
    try {
      when (method) {
        "fetch" -> runAsync(post, id) {
          fetchText(json.getString("url"), json.optInt("timeoutMs", 15_000))
        }
        "probe" -> runAsync(post, id) {
          probe(json.getString("url"), json.optInt("timeoutMs", 4_000))
        }
        "canInstall" -> reply(post, id, JSONObject().put("data", canInstall(activity)))
        "openInstallSettings" -> {
          openInstallSettings(activity)
          reply(post, id, JSONObject().put("data", true))
        }
        "download" -> startDownload(activity, id, json, post)
        "install" -> {
          install(activity, json.getString("path"))
          reply(post, id, JSONObject().put("data", true))
        }
        "cancel" -> {
          cancelled.set(true)
          reply(post, id, JSONObject().put("data", true))
        }
        "cleanup" -> {
          cleanup(activity)
          reply(post, id, JSONObject().put("data", true))
        }
        else -> replyError(post, id, "未知的更新操作：$method")
      }
    } catch (e: Exception) {
      replyError(post, id, e.message ?: "更新操作失败")
    }
  }

  /* ------------------------------ 网络 ------------------------------ */

  private fun openConnection(url: String, timeoutMs: Int): HttpURLConnection =
    (URL(url).openConnection() as HttpURLConnection).apply {
      connectTimeout = timeoutMs
      readTimeout = timeoutMs
      instanceFollowRedirects = true
      requestMethod = "GET"
      setRequestProperty("User-Agent", "NenoChat-Updater")
    }

  private fun fetchText(url: String, timeoutMs: Int): String {
    val connection = openConnection(url, timeoutMs)
    try {
      val code = connection.responseCode
      if (code !in 200..299) throw IllegalStateException("服务器返回 $code")
      return connection.inputStream.bufferedReader().use { it.readText() }
    } finally {
      connection.disconnect()
    }
  }

  /** 只计到响应头返回为止，不读响应体，用于镜像测速 */
  private fun probe(url: String, timeoutMs: Int): Long {
    val connection = openConnection(url, timeoutMs)
    val started = SystemClock.elapsedRealtime()
    try {
      val code = connection.responseCode
      if (code !in 200..299) throw IllegalStateException("探测返回 $code")
      return SystemClock.elapsedRealtime() - started
    } finally {
      connection.disconnect()
    }
  }

  /* ------------------------------ 下载与安装 ------------------------------ */

  private fun updateDir(activity: Activity): File =
    File(activity.cacheDir, DIR_NAME).apply { mkdirs() }

  private fun startDownload(activity: Activity, id: Int, json: JSONObject, post: (String) -> Unit) {
    if (worker?.isAlive == true) {
      replyError(post, id, "已有更新正在下载")
      return
    }
    val url = json.getString("url")
    val expected = json.getString("sha256").lowercase()
    val fileName = json.optString("fileName").ifBlank { "NenoChat-update.apk" }

    cancelled.set(false)
    worker = thread(name = "neno-update-download") {
      val dir = updateDir(activity)
      val target = File(dir, fileName)
      val partial = File(dir, "$fileName.part")
      val digest = MessageDigest.getInstance("SHA-256")
      try {
        // 每次下载前清掉旧包，避免残留文件占空间
        dir.listFiles()?.forEach { it.delete() }

        val connection = openConnection(url, 30_000)
        try {
          val code = connection.responseCode
          if (code !in 200..299) throw IllegalStateException("下载失败，服务器返回 $code")
          val total = connection.contentLengthLong
          var downloaded = 0L
          var lastReport = 0L

          connection.inputStream.use { input ->
            FileOutputStream(partial).use { output ->
              val buffer = ByteArray(BUFFER_SIZE)
              while (true) {
                if (cancelled.get()) throw IllegalStateException("已取消下载")
                val read = input.read(buffer)
                if (read < 0) break
                output.write(buffer, 0, read)
                digest.update(buffer, 0, read)
                downloaded += read

                val now = SystemClock.elapsedRealtime()
                if (now - lastReport >= PROGRESS_INTERVAL_MS) {
                  lastReport = now
                  reportProgress(post, downloaded, total)
                }
              }
            }
          }
        } finally {
          connection.disconnect()
        }

        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (actual != expected) {
          partial.delete()
          throw IllegalStateException("安装包校验失败，请换个镜像重试")
        }
        if (partial.exists() && !partial.renameTo(target)) {
          partial.delete()
          throw IllegalStateException("无法保存安装包")
        }
        reply(post, id, JSONObject().put("data", target.absolutePath))
      } catch (e: Exception) {
        partial.delete()
        replyError(post, id, e.message ?: "下载失败")
      }
    }
  }

  private fun install(activity: Activity, path: String) {
    val file = File(path)
    if (!file.exists()) throw IllegalStateException("安装包不存在，请重新下载")
    val uri: Uri = FileProvider.getUriForFile(
      activity,
      "${activity.packageName}.fileprovider",
      file,
    )
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    activity.runOnUiThread { activity.startActivity(intent) }
  }

  /** Android 8 起安装未知来源应用按应用单独授权 */
  private fun canInstall(activity: Activity): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

  private fun openInstallSettings(activity: Activity) {
    val intent = Intent(
      Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
      Uri.parse("package:${activity.packageName}"),
    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    activity.runOnUiThread { activity.startActivity(intent) }
  }

  private fun cleanup(activity: Activity) {
    updateDir(activity).listFiles()?.forEach { it.delete() }
  }

  /* ------------------------------ 回调 ------------------------------ */

  private fun runAsync(post: (String) -> Unit, id: Int, block: () -> Any?) {
    thread(name = "neno-update-request") {
      try {
        reply(post, id, JSONObject().put("data", block() ?: JSONObject.NULL))
      } catch (e: Exception) {
        replyError(post, id, e.message ?: "请求失败")
      }
    }
  }

  private fun reportProgress(post: (String) -> Unit, downloaded: Long, total: Long) {
    val payload = JSONObject().put("downloaded", downloaded).put("total", total)
    post("window.__nenoUpdateProgress&&window.__nenoUpdateProgress(${JSONObject.quote(payload.toString())})")
  }

  private fun reply(post: (String) -> Unit, id: Int, body: JSONObject) {
    val payload = JSONObject().put("ok", true).also { it.put("data", body.opt("data")) }
    post("window.__nenoUpdateCallback&&window.__nenoUpdateCallback($id,${JSONObject.quote(payload.toString())})")
  }

  private fun replyError(post: (String) -> Unit, id: Int, message: String) {
    val payload = JSONObject().put("ok", false).put("error", message)
    post("window.__nenoUpdateCallback&&window.__nenoUpdateCallback($id,${JSONObject.quote(payload.toString())})")
  }
}
