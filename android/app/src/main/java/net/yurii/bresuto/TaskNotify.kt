package net.yurii.bresuto

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray

// 時刻つきのタスクの通知(2026-12-04 修正25。利用者の決定: 普通の通知)。
// 画面(JS)が PC から受け取ったタスクの一覧のうち、時刻のある物を渡す。前に予約した物は全部取り消して、渡された物だけ予約し直す。
// 再起動のあとは、覚えておいた一覧で予約し直す(BootReceiver)
object TaskNotify {
    const val CHANNEL = "bresuto_task_v2"
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("tasknotify", Context.MODE_PRIVATE)

    private fun ensureChannel(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) == null) nm.createNotificationChannel(NotificationChannel(CHANNEL, "タスク", NotificationManager.IMPORTANCE_DEFAULT).apply { description = "時刻を決めたタスクの知らせ" })
    }

    private fun pending(ctx: Context, code: Int, id: String, text: String, flags: Int): PendingIntent? =
        PendingIntent.getBroadcast(ctx, code, Intent(ctx, TaskNotifyReceiver::class.java).putExtra("id", id).putExtra("text", text), flags or PendingIntent.FLAG_IMMUTABLE)

    /** json = [{ id, text, at(ミリ秒) }] */
    fun schedule(ctx: Context, json: String) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val p = prefs(ctx)
        // 前の予約を取り消す
        for (code in p.getString("codes", "").orEmpty().split(',').filter { it.isNotEmpty() }) {
            pending(ctx, code.toInt(), "", "", PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
        }
        val codes = mutableListOf<Int>()
        val now = System.currentTimeMillis()
        val arr = try { JSONArray(json) } catch (e: Exception) { JSONArray() }
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val at = o.optLong("at"); val id = o.optString("id"); val text = o.optString("text")
            if (at <= now || id.isEmpty()) continue
            val code = 60000 + (id.hashCode() and 0x3fff)
            val pi = pending(ctx, code, id, text, PendingIntent.FLAG_UPDATE_CURRENT) ?: continue
            if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
            codes.add(code)
        }
        p.edit().putString("codes", codes.joinToString(",")).putString("list", json).apply()
    }

    fun reschedule(ctx: Context) { schedule(ctx, prefs(ctx).getString("list", "[]") ?: "[]") }

    fun notify(ctx: Context, id: String, text: String) {
        ensureChannel(ctx)
        val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_note).setContentTitle("タスク").setContentText(text).setContentIntent(open).setAutoCancel(true).build()
        ctx.getSystemService(NotificationManager::class.java).notify(70000 + (id.hashCode() and 0x3fff), n)
    }
}

class TaskNotifyReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        TaskNotify.notify(ctx, intent.getStringExtra("id") ?: "", intent.getStringExtra("text") ?: "")
    }
}
