package sh.rcn.terminus

import android.content.Context
import androidx.core.content.edit
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.UnknownHostException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException

internal object Servers {
    fun isLocal(base: String): Boolean {
        val host = base.substringAfter("://").substringBefore('/').substringBefore(':')
        return base.startsWith("http://") && (host == "localhost" || host == "10.0.2.2")
    }

    fun all(default: String, debug: Boolean, fixed: Boolean = false): List<String> =
        if (debug && !fixed) listOf(default, "http://localhost:8787", "http://10.0.2.2:8787").distinct() else listOf(default)

    fun pick(saved: String?, all: List<String>): String = saved?.takeIf { it in all } ?: all.first()

    fun unreached(e: Throwable, method: String): Boolean =
        e is UnknownHostException ||
            e is ConnectException ||
            e is NoRouteToHostException ||
            e is SSLHandshakeException ||
            (method == "GET" && (e is SocketException || e is SSLException) && e !is ApiError)

    fun menuAlways(debug: Boolean, flavor: String): Boolean = debug || flavor == "beta"

    const val UNLOCK_TAPS = 7

    val choices: List<String> by lazy { all(BuildConfig.API_BASE, BuildConfig.DEBUG, BuildConfig.FIXED_SERVER) }

    val siteHosts: Set<String> by lazy {
        choices.filterNot(::isLocal).map { it.substringAfter("://").substringBefore('/') }.toSet()
    }

    @Volatile private var current: String? = null

    val base: String
        get() = current ?: choices.first()

    fun <T> through(method: String, path: String, status: (T) -> Int?, base: String = this.base, call: (String) -> T): T {
        val started = System.nanoTime()
        var code: Int? = null
        var failure: Throwable? = null
        try {
            return call(base).also { code = status(it) }
        } catch (e: Exception) {
            val plain = if (e is IOException) Http.plain(e) else e
            failure = plain
            throw plain
        } finally {
            RequestLog.record(method, path, base, code, (System.nanoTime() - started) / 1_000_000, failure)
        }
    }

    fun init(ctx: Context) {
        current = pick(terminusPrefs(ctx).getString(KEY_SERVER, null), choices)
        if (BuildConfig.DEBUG || BuildConfig.FIXED_SERVER) Store(ctx).sessionFor(base)
    }

    fun ofSession(server: String?, choices: List<String> = this.choices): String? = (server ?: BuildConfig.SITE).takeIf { it in choices }

    fun menuUnlocked(ctx: Context): Boolean =
        menuAlways(BuildConfig.DEBUG, BuildConfig.FLAVOR) || terminusPrefs(ctx).getBoolean(KEY_MENU, false)

    fun unlockMenu(ctx: Context) = terminusPrefs(ctx).edit { putBoolean(KEY_MENU, true) }

    fun choose(ctx: Context, to: String): Boolean {
        require(to in choices) { "not one of this app's servers" }
        if (to == base) return false
        val swap = Store(ctx).sessionFor(to)
        terminusPrefs(ctx).edit(commit = true) { putString(KEY_SERVER, to) }
        current = to
        return swap
    }

    const val KEY_SERVER = "server"
    const val KEY_MENU = "developer-menu"
}
