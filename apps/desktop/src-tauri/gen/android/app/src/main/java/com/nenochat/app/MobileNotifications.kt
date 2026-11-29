package com.nenochat.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 手机端通知：渠道、权限、发布与后台保活。
 *
 * 通知一律由这里用 NotificationCompat 直接发，不走通知插件的默认渠道：
 * 插件建的是低重要性渠道，没有横幅、没有声音，聊天应用需要的是 HIGH。
 */
object MobileNotifications {
  const val EXTRA_CONVERSATION = "nenochat.conversationId"

  private const val CHANNEL_MESSAGES = "nenochat.messages"
  private const val CHANNEL_MESSAGES_SILENT = "nenochat.messages.silent"
  private const val CHANNEL_KEEP_ALIVE = "nenochat.keepalive"

  /** 状态栏小图标；系统自带的对话气泡是纯白 glyph，比自适应启动图标更适合占位 */
  private val SMALL_ICON = android.R.drawable.stat_notify_chat

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return

    val messages = NotificationChannel(CHANNEL_MESSAGES, "新消息", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "私聊、群聊与 AI 角色发来的消息"
      enableLights(true)
      lightColor = Color.WHITE
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 90, 60, 90)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }
    // 关闭提示音后单独走这条渠道：Android 8 起声音由渠道决定，setSilent 盖不住
    val silent = NotificationChannel(CHANNEL_MESSAGES_SILENT, "新消息（静音）", NotificationManager.IMPORTANCE_DEFAULT).apply {
      description = "保持提醒但不出声"
      setSound(null, null)
      enableVibration(false)
      setShowBadge(true)
      lockscreenVisibility = Notification.VISIBILITY_PRIVATE
    }
    val keepAlive = NotificationChannel(CHANNEL_KEEP_ALIVE, "后台连接", NotificationManager.IMPORTANCE_MIN).apply {
      description = "保持与自建服务端的连接时显示的常驻提示"
      setShowBadge(false)
      lockscreenVisibility = Notification.VISIBILITY_SECRET
    }
    manager.createNotificationChannels(listOf(messages, silent, keepAlive))
  }

  /** 系统是否允许本应用发通知；Android 13 起需要运行时授权 */
  fun permissionGranted(context: Context): Boolean {
    // Android 13 以下 POST_NOTIFICATIONS 不是运行时权限，查它会误判成拒绝
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        context,
        android.Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return false
    }
    // 用户在系统设置里关掉总开关时权限仍然是 granted，这里一并拦下
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  /** 发布一条消息通知；同一会话复用同一个通知 id，新消息覆盖旧内容而不是堆叠 */
  fun post(context: Context, payload: JSONObject): Boolean {
    if (!permissionGranted(context)) return false
    val conversationId = payload.optString("conversationId").ifEmpty { null }
    val title = payload.optString("title").ifEmpty { "新消息" }
    val body = payload.optString("body")
    val silent = payload.optBoolean("silent", false)
    val count = payload.optInt("count", 0)

    val notification = NotificationCompat.Builder(
      context,
      if (silent) CHANNEL_MESSAGES_SILENT else CHANNEL_MESSAGES,
    )
      .setSmallIcon(SMALL_ICON)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setAutoCancel(true)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPriority(if (silent) NotificationCompat.PRIORITY_DEFAULT else NotificationCompat.PRIORITY_HIGH)
      .setSilent(silent)
      .setContentIntent(conversationIntent(context, conversationId))
      .apply {
        if (count > 0) setNumber(count)
        // 同一会话的连续消息归成一组，多会话时通知栏会自动折叠
        if (conversationId != null) setGroup(conversationId)
      }
      .build()

    return try {
      NotificationManagerCompat.from(context).notify(notificationId(conversationId), notification)
      true
    } catch (e: SecurityException) {
      false
    }
  }

  /** 关掉某个会话的通知；进入会话读完消息后调用 */
  fun cancelConversation(context: Context, conversationId: String) {
    NotificationManagerCompat.from(context).cancel(conversationId.hashCode())
  }

  fun cancelAll(context: Context) {
    NotificationManagerCompat.from(context).cancelAll()
  }

  /** 通知点击要回到应用；冷启动时由 MainActivity 从 intent 里取回会话 id */
  private fun conversationIntent(context: Context, conversationId: String?): PendingIntent {
    val intent = Intent(context, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or
        Intent.FLAG_ACTIVITY_SINGLE_TOP or
        Intent.FLAG_ACTIVITY_CLEAR_TOP
      if (conversationId != null) putExtra(EXTRA_CONVERSATION, conversationId)
    }
    return PendingIntent.getActivity(
      context,
      notificationId(conversationId),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun notificationId(conversationId: String?): Int =
    conversationId?.hashCode() ?: (System.currentTimeMillis() and 0x7FFFFFFF).toInt()

  /** 打开系统的应用通知设置页；权限被永久拒绝时只能引导用户手动打开 */
  fun openNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
      putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    try {
      context.startActivity(intent)
    } catch (_: Exception) {
      val fallback = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        android.net.Uri.fromParts("package", context.packageName, null),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        context.startActivity(fallback)
      } catch (_: Exception) {
        // 系统页打不开只能作罢，设置页里已经写了文案
      }
    }
  }

  /** 是否已被用户加入电池优化白名单；未加入时 Doze 会挂起网络，后台收不到消息 */
  fun ignoringBatteryOptimizations(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
    val power = context.getSystemService(PowerManager::class.java) ?: return true
    return power.isIgnoringBatteryOptimizations(context.packageName)
  }

  fun requestIgnoreBatteryOptimizations(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    if (ignoringBatteryOptimizations(context)) return
    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
      data = android.net.Uri.parse("package:${context.packageName}")
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    try {
      context.startActivity(intent)
    } catch (_: Exception) {
      // 部分 ROM 不支持直接申请，用户可以去电池设置里手动加白名单
    }
  }
}

/**
 * 后台保活的常驻服务。
 *
 * 只做一件事：把进程钉在前台，让 WebView 里的 WebSocket 不被系统冻结，
 * 这样退到后台仍然能收到消息并发通知。消息本身仍然由 JS 侧判定后发给我们。
 */
class NotificationKeepAliveService : android.app.Service() {
  override fun onBind(intent: Intent?) = null

  override fun onCreate() {
    super.onCreate()
    startForeground(KEEP_ALIVE_NOTIFICATION_ID, buildNotification())
    running.set(true)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // 进程被回收后不自动重启：重启出来的服务没有 WebView，挂着也没用
    return android.app.Service.START_NOT_STICKY
  }

  override fun onDestroy() {
    running.set(false)
    super.onDestroy()
  }

  private fun buildNotification(): Notification {
    MobileNotifications.ensureChannels(this)
    val intent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val pending = PendingIntent.getActivity(
      this,
      KEEP_ALIVE_NOTIFICATION_ID,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return NotificationCompat.Builder(this, KEEP_ALIVE_CHANNEL)
      .setSmallIcon(android.R.drawable.stat_notify_chat)
      .setContentTitle("NenoChat 正在后台接收消息")
      .setContentText("点按回到应用")
      .setOngoing(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setContentIntent(pending)
      .build()
  }

  companion object {
    const val KEEP_ALIVE_NOTIFICATION_ID = 1001
    const val KEEP_ALIVE_CHANNEL = "nenochat.keepalive"
    val running = AtomicBoolean(false)

    /** 只能在前台调用：Android 12 起从后台启动前台服务会被系统拒绝 */
    fun start(context: Context): Boolean {
      return try {
        ContextCompat.startForegroundService(
          context,
          Intent(context, NotificationKeepAliveService::class.java),
        )
        true
      } catch (_: Exception) {
        false
      }
    }

    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, NotificationKeepAliveService::class.java))
      } catch (_: Exception) {
        // 服务本来就没跑
      }
    }
  }
}
