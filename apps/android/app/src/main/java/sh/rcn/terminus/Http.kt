package sh.rcn.terminus

import android.content.Context
import android.net.http.HttpEngine
import android.net.http.NetworkException
import android.os.Build
import android.os.ext.SdkExtensions
import androidx.annotation.ChecksSdkIntAtLeast
import androidx.annotation.RequiresExtension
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

    fun open(url: URL): HttpURLConnection = client?.open(url) ?: url.openConnection() as HttpURLConnection

    @RequiresExtension(extension = Build.VERSION_CODES.S, version = ENGINE_EXTENSION)
    private fun engineClient(ctx: Context) =
        EngineClient(
            make = { Engine(ctx) },
            connect = Engine::open,
            shut = Engine::shutdown,
            later = { watch.schedule(it, RELEASE_AFTER_S, TimeUnit.SECONDS) },
        )

    private val watch by lazy { ScheduledThreadPoolExecutor(1).apply { removeOnCancelPolicy = true } }

    fun status(conn: HttpURLConnection): Int {
        val late = AtomicBoolean()
        val giveUp = Runnable {
            late.set(true)
            conn.disconnect()
        }
        val timer = watch.schedule(giveUp, conn.readTimeout.toLong(), TimeUnit.MILLISECONDS)
        try {
            return conn.responseCode
        } catch (e: IOException) {
            if (late.get()) client?.gaveUp(conn)
            throw if (late.get()) SocketTimeoutException("no answer in time").apply { initCause(e) } else e
        } finally {
            timer.cancel(false)
        }
    }

    fun plain(e: IOException): IOException = if (app != null && hasEngine()) Engine.plain(e) else e

    @ChecksSdkIntAtLeast(api = ENGINE_EXTENSION, extension = Build.VERSION_CODES.S)
    private fun hasEngine() = SdkExtensions.getExtensionVersion(Build.VERSION_CODES.S) >= ENGINE_EXTENSION

    suspend fun <T> steady(method: String, ask: suspend () -> T): T =
        try {
            ask()
        } catch (e: NetworkChanged) {
            if (method != "GET") throw e
            ask()
        }

    internal fun plain(code: Int, e: IOException): IOException {
        val text = e.message.orEmpty()
        val plain =
            when (code) {
                NetworkException.ERROR_HOSTNAME_NOT_RESOLVED,
                NetworkException.ERROR_INTERNET_DISCONNECTED -> UnknownHostException(text)
                NetworkException.ERROR_NETWORK_CHANGED -> return NetworkChanged(e)
                NetworkException.ERROR_TIMED_OUT,
                NetworkException.ERROR_CONNECTION_TIMED_OUT -> SocketTimeoutException(text)
                NetworkException.ERROR_CONNECTION_REFUSED -> ConnectException(text)
                NetworkException.ERROR_ADDRESS_UNREACHABLE -> NoRouteToHostException(text)
                NetworkException.ERROR_CONNECTION_CLOSED,
                NetworkException.ERROR_CONNECTION_RESET -> SocketException(text)
                else -> if ("ERR_CERT" in text || "ERR_SSL" in text) SSLHandshakeException(text) else return e
            }
        return plain.apply { initCause(e) }
    }

    private const val ENGINE_EXTENSION = 7
    private const val RELEASE_AFTER_S = 10L

    @RequiresExtension(extension = Build.VERSION_CODES.S, version = ENGINE_EXTENSION)
    private class Engine(ctx: Context) {
        private val engine =
            HttpEngine.Builder(ctx)
                .setEnableHttp2(true)
                .setEnableBrotli(true)
                .setEnableQuic(false)
                .apply { System.getProperty("http.agent")?.let(::setUserAgent) }
                .build()

        fun open(url: URL): HttpURLConnection = engine.openConnection(url) as HttpURLConnection

        fun shutdown() = engine.shutdown()

        companion object {
            fun plain(e: IOException): IOException = if (e is NetworkException) plain(e.errorCode, e) else e
        }
    }
}
