package sh.rcn.terminus

import android.content.Context
import android.net.http.HttpEngine
import android.os.Build
import android.os.ext.SdkExtensions
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.annotation.RequiresExtension
import androidx.core.net.toUri
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.WeakHashMap
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLHandshakeException
import kotlinx.coroutines.delay

internal class NetworkChanged(cause: IOException) : SocketException(cause.message) {
    init {
        initCause(cause)
    }
}

internal class EngineClient<E : Any>(
    private val make: () -> E,
    private val connect: (E, URL) -> HttpURLConnection,
    private val shut: (E) -> Unit,
    private val later: (() -> Unit) -> Unit,
) {
    private var engine = make()
    private val openedOn = WeakHashMap<HttpURLConnection, E>()

    @Synchronized
    fun open(url: URL): HttpURLConnection =
        connect(engine, url).also {
            it.instanceFollowRedirects = false
            openedOn[it] = engine
        }

    @Synchronized
    fun gaveUp(conn: HttpURLConnection) {
        val stuck = openedOn[conn]
        if (stuck !== engine) return
        engine = runCatching(make).getOrNull() ?: return
        later { release(stuck) }
    }

    fun <T> reading(conn: HttpURLConnection, read: () -> T): T =
        try {
            read()
        } catch (e: SocketTimeoutException) {
            gaveUp(conn)
            throw e
        }

    private fun release(old: E) {
        try {
            shut(old)
        } catch (e: IllegalStateException) {
            later { release(old) }
        }
    }
}

internal object Http {
    @Volatile private var app: Context? = null

    private val client: EngineClient<*>? by lazy {
        val ctx = app
        if (ctx == null || !hasEngine()) null else runCatching { engineClient(ctx) }.getOrNull()
    }

    fun init(ctx: Context) {
        app = ctx.applicationContext
        Thread { client }.start()
    }

    fun open(url: URL): HttpURLConnection =
        client?.open(url) ?: (url.openConnection() as HttpURLConnection).apply { instanceFollowRedirects = false }

    @RequiresExtension(extension = Build.VERSION_CODES.S, version = ENGINE_EXTENSION)
    private fun engineClient(ctx: Context) =
        EngineClient(
            make = { Engine(ctx) },
            connect = Engine::open,
            shut = Engine::shutdown,
            later = { watch.schedule(it, RELEASE_AFTER_S, TimeUnit.SECONDS) },
        )

    private val watch by lazy { ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true } }

    fun status(conn: HttpURLConnection, body: ByteArray? = null, once: Boolean = false): Int {
        if (body != null) conn.doOutput = true
        if (body != null && once) conn.setFixedLengthStreamingMode(body.size)
        val late = AtomicBoolean()
        val giveUp = Runnable {
            late.set(true)
            conn.disconnect()
        }
        val timer = watch.schedule(giveUp, conn.readTimeout.toLong(), TimeUnit.MILLISECONDS)
        try {
            if (body != null) conn.outputStream.use { it.write(body) }
            return conn.responseCode
        } catch (e: IOException) {
            if (late.get()) client?.gaveUp(conn)
            throw if (late.get()) SocketTimeoutException("no answer in time").apply { initCause(e) } else e
        } finally {
            timer.cancel(false)
        }
    }

    fun <T> reading(conn: HttpURLConnection, read: () -> T): T = (client ?: return read()).reading(conn, read)

    fun plain(e: IOException): IOException {
        val name = if (e is ApiError) null else ENGINE_ERROR.find(e.message.orEmpty())?.groupValues?.get(1)
        val plain =
            when (name) {
                null -> return e
                "ERR_NETWORK_CHANGED",
                "ERR_CONNECTION_ABORTED",
                "ERR_QUIC_PROTOCOL_ERROR",
                "ERR_QUIC_HANDSHAKE_FAILED" -> return NetworkChanged(e)
                "ERR_NAME_NOT_RESOLVED",
                "ERR_INTERNET_DISCONNECTED" -> UnknownHostException(e.message)
                "ERR_TIMED_OUT",
                "ERR_CONNECTION_TIMED_OUT" -> SocketTimeoutException(e.message)
                "ERR_CONNECTION_REFUSED" -> ConnectException(e.message)
                "ERR_ADDRESS_UNREACHABLE" -> NoRouteToHostException(e.message)
                "ERR_CONNECTION_CLOSED",
                "ERR_CONNECTION_RESET" -> SocketException(e.message)
                else -> if (name.startsWith("ERR_CERT") || name.startsWith("ERR_SSL")) SSLHandshakeException(e.message) else return e
            }
        return plain.apply { initCause(e) }
    }

    @ChecksSdkIntAtLeast(api = ENGINE_EXTENSION, extension = Build.VERSION_CODES.S)
    private fun hasEngine() = SdkExtensions.getExtensionVersion(Build.VERSION_CODES.S) >= ENGINE_EXTENSION

    suspend fun <T> steady(method: String, ask: suspend () -> T): T =
        try {
            ask()
        } catch (e: NetworkChanged) {
            if (method != "GET") throw e
            delay(SETTLE_MS)
            ask()
        }

    private const val ENGINE_EXTENSION = 7
    private const val HTTPS_PORT = 443
    private const val RELEASE_AFTER_S = 10L
    private const val SETTLE_MS = 250L
    private val ENGINE_ERROR = Regex("net::(ERR_\\w+)")

    @RequiresExtension(extension = Build.VERSION_CODES.S, version = ENGINE_EXTENSION)
    private class Engine(ctx: Context) {
        private val engine =
            HttpEngine.Builder(ctx)
                .setEnableHttp2(true)
                .setEnableBrotli(true)
                .setEnableQuic(BuildConfig.HTTP3)
                .apply {
                    if (BuildConfig.HTTP3) addQuicHint(BuildConfig.SITE.toUri().host!!, HTTPS_PORT, HTTPS_PORT)
                    System.getProperty("http.agent")?.let(::setUserAgent)
                }
                .build()

        fun open(url: URL): HttpURLConnection = engine.openConnection(url) as HttpURLConnection

        fun shutdown() = engine.shutdown()
    }
}
