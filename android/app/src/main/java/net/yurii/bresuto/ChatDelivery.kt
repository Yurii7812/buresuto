package net.yurii.bresuto

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.net.Network
import android.os.Build
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.Executors
import java.util.concurrent.Future

internal object ChatDelivery {
    private const val JOB_ID = 318
    private const val RETRY_JOB_ID = 319
    val worker = Executors.newSingleThreadExecutor()
    private val safeName = Regex("^[A-Za-z0-9][A-Za-z0-9._-]*$")

    private fun prefs(context: Context) = context.getSharedPreferences("yn", Context.MODE_PRIVATE)
    private fun root(context: Context) = context.getExternalFilesDir(null) ?: context.filesDir

    private fun url(context: Context): URI? = runCatching {
        val uri = URI(prefs(context).getString("phoneUrl", "").orEmpty().trimEnd('/') + "/send")
        uri.takeIf { it.scheme == "https" && it.host != null && it.userInfo == null && it.query == null && it.fragment == null }
    }.getOrNull()

    private fun strings(json: JSONArray): Set<String> =
        (0 until json.length()).mapNotNull { json.optString(it).takeIf(String::isNotEmpty) }.toSet()

    fun schedule(context: Context) {
        if (url(context) == null) return
        val scheduler = context.getSystemService(JobScheduler::class.java)
        if (scheduler.getPendingJob(RETRY_JOB_ID) == null) {
            scheduler.schedule(JobInfo.Builder(RETRY_JOB_ID, ComponentName(context, ChatDeliveryJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).setPeriodic(15 * 60_000L).build())
        }
        if (scheduler.getPendingJob(JOB_ID) != null) return
        scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, ChatDeliveryJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
            .build())
    }

    /** Runs on the shared worker for both the WebView and JobScheduler. */
    fun send(context: Context, network: Network? = null): Int {
        val endpoint = url(context) ?: return 200
        val prefs = prefs(context)
        val sent = runCatching { strings(JSONArray(prefs.getString("chatSent", "[]"))) }.getOrDefault(emptySet()).toMutableSet()
        val root = root(context)
        val imported = runCatching {
            strings(JSONObject(File(root, "imported.json").readText()).optJSONArray("names") ?: JSONArray())
        }.getOrDefault(emptySet())
        val inbox = File(root, "inbox")
        val messages = inbox.listFiles().orEmpty().filter { file ->
            file.isFile && file.name.startsWith("chat-") && file.name.endsWith(".json") && file.name !in imported
        }.mapNotNull { file ->
            runCatching { JSONObject(file.readText()) }.getOrNull()?.takeIf {
                it.optString("type") == "chat" && it.optString("id").isNotEmpty() && it.optString("id") !in sent
            }
        }.sortedBy { it.optString("at") }
        for (message in messages) {
            if (Thread.currentThread().isInterrupted) return 0
            val id = message.getString("id")
            val body = JSONObject().put("id", id).put("at", message.optString("at")).put("text", message.optString("text"))
            val photo = message.optString("photo")
            val code = runCatching {
                if (photo.isNotEmpty()) {
                    require(safeName.matches(photo) && !photo.contains(".."))
                    body.put("photo", Base64.encodeToString(File(inbox, photo).readBytes(), Base64.NO_WRAP))
                    body.put("photo_name", photo)
                }
                post(endpoint, body, network)
            }.getOrDefault(0)
            if (code != 200) return code
            sent.add(id)
            prefs.edit().putString("chatSent", JSONArray(sent.toList()).toString()).apply()
        }
        return 200
    }

    private fun post(endpoint: URI, body: JSONObject, network: Network?): Int {
        val url = endpoint.toURL()
        val connection = (network?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            connection.setRequestProperty("ngrok-skip-browser-warning", "1")
            connection.setRequestProperty("content-type", "application/json")
            connection.doOutput = true
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            return connection.responseCode
        } finally {
            connection.disconnect()
        }
    }
}

class ChatDeliveryJob : JobService() {
    private val work = mutableMapOf<Int, Pair<JobParameters, Future<*>>>()
    private val handler = android.os.Handler(android.os.Looper.getMainLooper())

    override fun onStartJob(params: JobParameters): Boolean {
        val network = if (Build.VERSION.SDK_INT >= 28) params.network else null
        val future = ChatDelivery.worker.submit {
            val code = ChatDelivery.send(this, network)
            handler.post {
                if (work[params.jobId]?.first === params) {
                    work.remove(params.jobId)
                    jobFinished(params, code != 200)
                }
            }
        }
        work[params.jobId] = params to future
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        work.remove(params.jobId)?.second?.cancel(true)
        return true
    }

}
