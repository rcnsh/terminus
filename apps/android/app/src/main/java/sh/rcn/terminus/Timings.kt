package sh.rcn.terminus

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.SystemClock
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

internal enum class Metric(val wire: String) {
    LaunchFirstFrame("launch_first_frame"),
    LaunchFirstCard("launch_first_card"),
    LaunchFreshCard("launch_fresh_card"),
    StartTapNextScreen("start_tap_next_screen"),
    OnboardingFirstCard("onboarding_first_card"),
    TabSwitch("tab_switch"),
    MapFirstFrame("map_first_frame"),
    MapFirstBus("map_first_bus"),
    ProfileSave("profile_save"),
    RequestTotal("request_total"),
}

internal data class Timing(
    val metric: Metric,
    val ms: Long,
    val warm: Boolean,
    val connection: String? = null,
    val protocol: String? = null,
)

internal class TimingQueue(
    private val now: () -> Long,
    private val random: Random,
    private val allowed: () -> Boolean,
    private val connection: () -> String,
) {
    private var on: Boolean? = null
    private var protocol: String? = null
    private var sentAt: Long? = null
    private var offered = 0
    private val waiting = mutableListOf<Timing>()

    @Synchronized
    fun heard(said: String?) {
        when (said) {
            "on" -> {
                if (on != true) waiting.replaceAll { it.copy(connection = connection()) }
                on = true
            }
            "off" -> {
                on = false
                drop()
            }
        }
    }

    @Synchronized
    fun cameBy(said: String?) {
        if (said in PROTOCOLS) protocol = said
    }

    @Synchronized
    fun add(metric: Metric, ms: Long, warm: Boolean) {
        if (on == false || ms !in 0..MAX_MS || !allowed()) return
        val timing = Timing(metric, ms, warm, if (on == true) connection() else null, protocol)
        offered++
        if (waiting.size < MAX_SAMPLES) waiting += timing else random.nextInt(offered).let { if (it < MAX_SAMPLES) waiting[it] = timing }
    }

    @Synchronized
    fun addRequest(ms: Long, warm: Boolean) {
        if (on != false && random.nextInt(REQUESTS_PER_SAMPLE) == 0) add(Metric.RequestTotal, ms, warm)
    }

    @Synchronized
    fun take(): List<Timing> {
        if (on != true || waiting.isEmpty()) return emptyList()
        if (!allowed()) {
            drop()
            return emptyList()
        }
        val t = now()
        if (sentAt?.let { t - it < GAP_MS } == true) return emptyList()
        sentAt = t
        return waiting.toList().also { drop() }
    }

    @Synchronized
    fun drop() {
        waiting.clear()
        offered = 0
    }

    companion object {
        const val MAX_SAMPLES = 20
        const val MAX_MS = 120_000L
        const val GAP_MS = 60_000L
        const val REQUESTS_PER_SAMPLE = 10
        val PROTOCOLS = setOf("http1", "http2", "http3")
    }
}

internal class InFront {
    private val stay = AtomicReference<Any?>(null)

    fun entered() {
        stay.compareAndSet(null, Any())
    }

    fun left() = stay.set(null)

    fun now(): Any? = stay.get()
}

internal suspend fun <T> timedAnswer(
    now: () -> Long,
    inFront: InFront,
    took: (ms: Long, stayedInFront: Boolean) -> Unit,
    ask: suspend () -> T,
): T {
    val stay = inFront.now()
    val from = now()
    fun whole() = took(now() - from, stay != null && stay === inFront.now())
    return try {
        ask().also { whole() }
    } catch (e: NotModified) {
        whole()
        throw e
    }
}

internal object Timings {
    private const val PATH = "/api/timings"
    private const val HEADER = "x-terminus-timings"
    private const val PROTOCOL_HEADER = "x-terminus-protocol"

    @Volatile private var app: Context? = null
    private val requested = AtomicBoolean(false)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue =
        TimingQueue(
            now = { SystemClock.elapsedRealtime() },
            random = Random.Default,
            allowed = { app?.let(CrashReports::enabled) == true },
            connection = { app?.let(::connectionOf) ?: "unknown" },
        )

    fun init(ctx: Context) {
        app = ctx.applicationContext
    }

    fun add(metric: Metric, ms: Long, warm: Boolean) {
        queue.add(metric, ms, warm)
        send()
    }

    fun answered(path: String, conn: HttpURLConnection, cached: Boolean) {
        if (!countsForSwitch(path, cached)) return
        queue.cameBy(conn.getHeaderField(PROTOCOL_HEADER))
        queue.heard(conn.getHeaderField(HEADER))
    }

    val inFront = InFront()

    suspend fun <T> request(ask: suspend () -> T): T = timedAnswer(SystemClock::uptimeMillis, inFront, ::requested, ask)

    private fun requested(ms: Long, stayedInFront: Boolean) {
        val warm = requested.getAndSet(true)
        if (!stayedInFront) return
        queue.addRequest(ms, warm)
        send()
    }

    fun drop() = queue.drop()

    internal fun countsForSwitch(path: String, cached: Boolean): Boolean =
        !cached && path.substringBefore('?').let { it == "/api/me" || it.startsWith("/api/me/") }

    internal fun body(timings: List<Timing>, version: String): JSONObject =
        JSONObject()
            .put("client", "android")
            .put("version", version)
            .put(
                "samples",
                JSONArray(
                    timings.map {
                        JSONObject()
                            .put("metric", it.metric.wire)
                            .put("ms", it.ms)
                            .put("start", if (it.warm) "warm" else "cold")
                            .put("connection", it.connection ?: "unknown")
                            .put("protocol", it.protocol ?: "unknown")
                    }
                ),
            )

    private fun send() {
        val batch = queue.take()
        if (batch.isEmpty() || Quiet.blocked(PATH)) return
        scope.launch { runCatching { post(body(batch, BuildConfig.VERSION_NAME).toString()) } }
    }

    private fun post(body: String) {
        val conn = Http.open(URL(Servers.tries().first() + PATH))
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 8_000
            conn.readTimeout = 10_000
            conn.useCaches = false
            conn.doOutput = true
            conn.setRequestProperty("content-type", "application/json")
            conn.outputStream.use { it.write(body.toByteArray()) }
            Http.status(conn)
            queue.heard(conn.getHeaderField(HEADER))
        } finally {
            conn.disconnect()
        }
    }

    private fun connectionOf(ctx: Context): String {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return "unknown"
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return "unknown"
        return when {
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            else -> "unknown"
        }
    }
}
