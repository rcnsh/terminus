package sh.rcn.terminus.onlyfakes

import java.io.FileDescriptor
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.util.concurrent.atomic.AtomicInteger

private val refused = AtomicInteger()

private fun say(line: String) = FileOutputStream(FileDescriptor.err).write("$line\n".toByteArray())

private val failsTheRun by lazy {
    Runtime.getRuntime()
        .addShutdownHook(
            Thread {
                say("error: this run failed: its tests sent ${refused.get()} request(s) with no fake to answer. Each was stopped.")
                Runtime.getRuntime().halt(1)
            }
        )
}

open class Refusing : URLStreamHandler() {
    override fun openConnection(u: URL): URLConnection = Refused(u)
}

class Refused(url: URL) : HttpURLConnection(url) {
    private fun refuse(): Nothing {
        refused.incrementAndGet()
        failsTheRun
        val line = "error: a test sent $requestMethod ${url.path} to ${url.host} with no fake to answer. Call Net.install() first."
        say(line)
        throw ConnectException(line)
    }

    override fun connect() = refuse()

    override fun getOutputStream(): OutputStream = refuse()

    override fun getInputStream(): InputStream = refuse()

    override fun getResponseCode(): Int = refuse()

    override fun disconnect() {}

    override fun usingProxy() = false
}
