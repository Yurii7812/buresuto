package net.yurii.bresuto

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent

/** 旧版で予約したタスク通知を、日付だけのタスクへ更新するときに取り消す。 */
fun clearOldTaskAlarms(ctx: Context) {
    val prefs = ctx.getSharedPreferences("taskalarm", Context.MODE_PRIVATE)
    if (!prefs.contains("ids") && !prefs.contains("list")) return

    val alarms = ctx.getSystemService(AlarmManager::class.java)
    val receiver = Intent().setClassName(ctx, "net.yurii.bresuto.TaskAlarmReceiver")
    for (id in prefs.getString("ids", "").orEmpty().split(',').filter { it.isNotEmpty() }) {
        val code = 50000 + (id.hashCode() and 0x3fff)
        PendingIntent.getBroadcast(ctx, code, receiver, PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)?.let {
            alarms.cancel(it)
            it.cancel()
        }
    }
    ctx.getSystemService(NotificationManager::class.java).deleteNotificationChannel("bresuto_task_v1")
    prefs.edit().clear().apply()
}
