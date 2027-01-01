@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE", "DEPRECATION")

package sh.rcn.terminus.phone

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.res.Resources
import androidx.lifecycle.ViewModel
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.nio.file.Files
import java.security.KeyStoreSpi
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONArray
import org.json.JSONObject
import sh.rcn.terminus.*

class Reply(val status: Int, val text: String, val lost: Boolean = false, val headers: Map<String, String> = emptyMap())

class FakeConn(url: URL) : HttpURLConnection(url) {
    val reply = CompletableFuture<Reply>()
    private val out = ByteArrayOutputStream()
    @Volatile var waiting = false
    @Volatile var ended = false
    @Volatile var number = 0
    var snapshot: JSONObject? = null
    val path: String
        get() = url.path

    val props = java.util.concurrent.ConcurrentHashMap<String, String>()
    val body: JSONObject
        get() = JSONObject(out.toString())

    override fun setRequestProperty(k: String, v: String) {
        props[k] = v
    }

    override fun connect() {}

    override fun usingProxy() = false

    override fun getOutputStream() = out

    override fun disconnect() {
        ended = true
        reply.complete(Reply(0, "", lost = true))
    }

    private fun got(): Reply {
        waiting = !reply.isDone
        try {
            return reply.get().also { if (it.lost) throw SocketException("reset") }
        } finally {
            waiting = false
        }
    }

    override fun getResponseCode(): Int {
        if (!waiting && !reply.isDone) Net.asked(this)
        return got().status
    }

    override fun getInputStream() =
        got().let {
            if (it.status >= 400) throw IOException("${it.status}")
            it.text.byteInputStream()
        }

    override fun getErrorStream() = got().text.byteInputStream()

    override fun getHeaderField(name: String): String? = if (reply.isDone) reply.get().headers[name] else null
}

object Net {
    val conns = CopyOnWriteArrayList<FakeConn>()
    @Volatile var onAsk: (FakeConn) -> Unit = {}

    fun asked(c: FakeConn) {
        onAsk(c)
        c.waiting = true
        conns += c
    }

    fun install() = done

    private val done: Unit by lazy {
        URL.setURLStreamHandlerFactory { p ->
            if (p == "http" || p == "https")
                object : URLStreamHandler() {
                    override fun openConnection(u: URL): URLConnection = FakeConn(u)
                }
            else null
        }
        check(URL("https://terminus.run/x").openConnection() is FakeConn) { "the network is real" }
        check(URL("http://localhost/x").openConnection() is FakeConn) { "the network is real" }
        java.security.Security.addProvider(
            object : java.security.Provider("AndroidKeyStore", 1.0, "fake") {
                init {
                    put("KeyStore.AndroidKeyStore", Keys::class.java.name)
                }
            }
        )
        androidx.work.impl.QuietWork.install()
        TestStrings.install()
    }

    fun open() = conns.filter { !it.ended && !it.reply.isDone }

    private val scheduler = (Dispatchers.Default as ExecutorCoroutineDispatcher).executor

    private fun idle(): Boolean {
        val s = scheduler.toString()
        fun n(re: String) = Regex(re).find(s)!!.groupValues[1].toInt()
        return n("blocking tasks = (\\d+)") == open().size &&
            n("CPU = (\\d+)") == 0 &&
            n("CPU queue size = (\\d+)") == 0 &&
            n("blocking queue size = (\\d+)") == 0 &&
            conns.all { it.ended || it.waiting || it.reply.isDone && it.ended }
    }

    fun settle() {
        Pump.thread = Thread.currentThread()
        val end = System.nanoTime() + 5_000_000_000
        var calm = 0
        while (calm < 3) {
            while (Pump.run(0)) calm = 0
            if (idle() && Pump.queue.isEmpty()) {
                calm++
                Thread.yield()
            } else {
                calm = 0
                Pump.run(1)
            }
            check(System.nanoTime() < end) { "never idle: $scheduler open ${open().size} ${conns.filter { !it.ended }.map { it.path }}" }
        }
        conns.removeAll { it.ended }
    }
}

class Keys : KeyStoreSpi() {
    override fun engineGetEntry(a: String, p: java.security.KeyStore.ProtectionParameter?) =
        java.security.KeyStore.SecretKeyEntry(javax.crypto.spec.SecretKeySpec(ByteArray(16) { 7 }, "AES"))

    override fun engineEntryInstanceOf(a: String, c: Class<out java.security.KeyStore.Entry>) = true

    override fun engineGetKey(a: String, p: CharArray?) = null

    override fun engineGetCertificateChain(a: String) = null

    override fun engineGetCertificate(a: String) = null

    override fun engineGetCreationDate(a: String) = null

    override fun engineSetKeyEntry(a: String, k: java.security.Key, p: CharArray?, c: Array<out java.security.cert.Certificate>?) = Unit

    override fun engineSetKeyEntry(a: String, k: ByteArray, c: Array<out java.security.cert.Certificate>?) = Unit

    override fun engineSetCertificateEntry(a: String, c: java.security.cert.Certificate) = Unit

    override fun engineDeleteEntry(a: String) = Unit

    override fun engineAliases() = java.util.Collections.emptyEnumeration<String>()

    override fun engineContainsAlias(a: String) = true

    override fun engineSize() = 1

    override fun engineIsKeyEntry(a: String) = true

    override fun engineIsCertificateEntry(a: String) = false

    override fun engineGetCertificateAlias(c: java.security.cert.Certificate) = null

    override fun engineStore(s: java.io.OutputStream?, p: CharArray?) = Unit

    override fun engineLoad(s: java.io.InputStream?, p: CharArray?) = Unit
}

private val FILES =
    File("build/tmp/review")
        .apply { mkdirs() }
        .let { Files.createTempDirectory(it.toPath(), "run").toFile() }
        .also { run ->
            Runtime.getRuntime().addShutdownHook(Thread { run.deleteRecursively() })
        }

internal class App : Application() {
    private val files = java.util.concurrent.ConcurrentHashMap<String, FakePrefs>()
    val prefs: FakePrefs
        get() = files.getOrPut("terminus") { FakePrefs() }

    private val dir = FILES.apply { resolve("restore").deleteRecursively() }

    override fun getApplicationContext(): Context = this

    @Volatile var breaks: String? = null
    @Volatile var broke = 0

    override fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
        val step = breaks
        if (step != null && Throwable().stackTrace.any { "${it.className}.${it.methodName}".startsWith("sh.rcn.terminus.$step") }) {
            broke++
            throw IllegalStateException("$step is broken")
        }
        return files.getOrPut(name) { FakePrefs() }
    }

    override fun getResources(): Resources? = if ((prefs.values["lang"] ?: Lang.AUTO) == Lang.AUTO) null else Resources(null, null, null)

    override fun createConfigurationContext(config: Configuration): Context =
        object : ContextWrapper(null) {
            override fun getResources(): Resources? = null
        }

    @Volatile var fixesAsked = 0
    @Volatile var preciseFixesAsked = 0
    @Volatile var denied = emptySet<String>()

    override fun checkSelfPermission(permission: String): Int {
        if (Throwable().stackTrace.any { it.className == Locator::class.java.name && it.methodName == "fresh" }) fixesAsked++
        if (permission == android.Manifest.permission.ACCESS_FINE_LOCATION) preciseFixesAsked++
        return if (permission in denied) PackageManager.PERMISSION_DENIED else PackageManager.PERMISSION_GRANTED
    }

    @Volatile var stoppedServices = 0

    override fun stopService(name: android.content.Intent): Boolean {
        stoppedServices++
        return true
    }

    override fun getPackageName() = "sh.rcn.terminus"

    override fun getFilesDir() = dir

    override fun getCacheDir() = dir

    override fun getDataDir() = dir
}

fun forgetStatics() {
    for ((name, value) in mapOf("cached" to null, "loaded" to false, "dayAt" to null)) Store::class
        .java
        .getDeclaredField(name)
        .apply { isAccessible = true }
        .set(null, value)
    val sessions = Store::class.java.getDeclaredField("sessions").apply { isAccessible = true }.get(null)
    @Suppress("UNCHECKED_CAST")
    (sessions as kotlinx.coroutines.flow.MutableStateFlow<SessionState>).value = SessionState.SignedOut(0)
}

private val rawDay = JSONObject(File("../../../fixtures/kept-3.12/day.json").readText())
private val MADE = Instant.parse("2026-08-27T01:00:00Z").toEpochMilli()
private val TIME = Regex("2026-08-[\\dT:.-]+Z")
private val rawCard = JSONObject(File("../../../fixtures/answers/class-bus.json").readText())
val ROWS: List<JSONObject> = rawDay.getJSONArray("items").let { a -> (0 until a.length()).map(a::getJSONObject) }
val KEYS = ROWS.map { it.getString("key") }

class Server {
    val now
        get() = System.currentTimeMillis()

    val date
        get() = OfflineDay.sgtDate(now)

    var day = date
    val skipped = mutableSetOf<String>()
    val awayed = mutableSetOf<String>()
    private val ends = LinkedHashMap<String, Long>()
    private val late = ((now - MADE) / 60_000 + 1) * 60_000

    fun turn() {
        if (day != date) {
            day = date
            skipped.clear()
            awayed.clear()
            ends.clear()
        }
    }

    fun hears(kind: String, trip: String?) {
        turn()
        when (kind) {
            "skipped" -> {
                skipped += trip!!
                awayed -= trip
                ends.remove(trip)
                ends[trip] = now + 600_000
            }
            "reset" -> {
                skipped -= trip!!
                awayed -= trip
                ends.remove(trip)
            }
            "away" -> awayed += KEYS - skipped
            "back" -> awayed.clear()
        }
    }

    fun keys(): List<String> {
        turn()
        return KEYS.filter { it !in skipped && it !in awayed }
    }

    private fun until(key: String) = Instant.ofEpochMilli(ends[key] ?: (now + 600_000)).toString()

    fun list(): JSONObject =
        JSONObject(rawDay.toString())
            .put("date", date)
            .put("items", JSONArray(ROWS.filter { it.getString("key") in keys() }))
            .put(
                "removed",
                JSONArray(
                    ROWS.filter { it.getString("key") in skipped }
                        .map { JSONObject(it.toString()).put("until", until(it.getString("key"))) }
                ),
            )

    fun card(): JSONObject {
        val first = keys().firstOrNull()
        val actions = JSONArray()
        fun act(id: String, trip: String) = actions.put(JSONObject().put("id", id).put("label", id).put("trip", trip))
        if (first != null) {
            act("skipped", first)
            act("away", first)
        }
        if (awayed.isNotEmpty()) act("back", "day")
        ends.keys.lastOrNull()?.let { act("reset", it).getJSONObject(actions.length() - 1).put("until", until(it)) }
        val moved = TIME.replace(rawCard.toString()) { Instant.parse(it.value).plusMillis(late).toString() }
        val o = JSONObject(moved).put("asOf", Instant.ofEpochMilli(now).toString())
        o.getJSONObject("card").put("actions", actions).put("staleAt", Instant.ofEpochMilli(now + 600_000).toString())
        o.optJSONObject("dest")?.put("label", "to $first")
        return o
    }

    fun headers() =
        mapOf(
            "date" to
                java.time.format.DateTimeFormatter.RFC_1123_DATE_TIME.format(Instant.ofEpochMilli(now).atOffset(java.time.ZoneOffset.UTC))
        )
}

fun close(vm: ViewModel) {
    val m = ViewModel::class.java.declaredMethods.first { it.name.startsWith("clear") && it.parameterCount == 0 }
    m.isAccessible = true
    m.invoke(vm)
}
