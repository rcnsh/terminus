package sh.rcn.terminus

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLHandshakeException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HttpTest {
    private fun plain(name: String) =
        Http.plain(IOException("Exception in CronetUrlRequest: net::$name, ErrorCode=11, InternalErrorCode=-1, Retryable=false"))

    @Test
    fun anEnginesFailureReadsLikeTheSystemClients() {
        assertTrue(plain("ERR_NAME_NOT_RESOLVED") is UnknownHostException)
        assertTrue(plain("ERR_INTERNET_DISCONNECTED") is UnknownHostException)
        assertTrue(plain("ERR_NETWORK_CHANGED") is NetworkChanged)
        assertTrue(plain("ERR_CONNECTION_ABORTED") is NetworkChanged)
        assertTrue(plain("ERR_QUIC_PROTOCOL_ERROR") is NetworkChanged)
        assertTrue(plain("ERR_QUIC_HANDSHAKE_FAILED") is NetworkChanged)
        assertTrue(plain("ERR_TIMED_OUT") is SocketTimeoutException)
        assertTrue(plain("ERR_CONNECTION_TIMED_OUT") is SocketTimeoutException)
        assertTrue(plain("ERR_CONNECTION_RESET") is SocketException)
        assertTrue(plain("ERR_CONNECTION_CLOSED") is SocketException)
        assertTrue(plain("ERR_CERT_AUTHORITY_INVALID") is SSLHandshakeException)
        assertTrue(plain("ERR_SSL_PROTOCOL_ERROR") is SSLHandshakeException)
    }

    @Test
    fun onlyTheBetaAsksForHttp3() {
        assertEquals(BuildConfig.APPLICATION_ID.endsWith(".beta"), BuildConfig.HTTP3)
        assertEquals(BuildConfig.SITE == "https://beta.terminus.run", BuildConfig.HTTP3)
    }

    @Test
    fun aFailureWithNoOtherNameIsLeftAsItIs() {
        for (text in listOf("net::ERR_FAILED", "disconnect() called", "ERR_NETWORK_CHANGED", null)) {
            val other = IOException(text)
            assertSame(other, Http.plain(other))
        }
        val named = ApiError(500, "net::ERR_NETWORK_CHANGED")
        assertSame(named, Http.plain(named))
    }

    @Test
    fun aServerNeverReachedIsTriedElsewhereWhicheverClientSaysSo() {
        for (name in listOf("ERR_NAME_NOT_RESOLVED", "ERR_CONNECTION_REFUSED", "ERR_ADDRESS_UNREACHABLE")) assertTrue(
            Servers.unreached(plain(name), "POST")
        )
        assertFalse(Servers.unreached(plain("ERR_CONNECTION_RESET"), "POST"))
        assertTrue(Servers.unreached(plain("ERR_CONNECTION_RESET"), "GET"))
        assertFalse(Servers.unreached(plain("ERR_CONNECTION_TIMED_OUT"), "GET"))
    }

    @Test
    fun aReadCutOffByJoiningWifiIsAskedOnceMoreAndASaveIsNot() {
        fun asks(method: String, failures: Int): Int {
            var asked = 0
            runCatching { runBlocking { Http.steady(method) { if (++asked <= failures) throw NetworkChanged(IOException("changed")) } } }
            return asked
        }
        assertEquals(2, asks("GET", 1))
        assertEquals(2, asks("GET", 5))
        for (save in listOf("PUT", "POST", "DELETE")) {
            assertEquals(1, asks(save, 1))
            assertFalse("$save may have arrived", Servers.unreached(plain("ERR_QUIC_PROTOCOL_ERROR"), save))
        }
        assertThrows(NetworkChanged::class.java) {
            runBlocking { Http.steady("GET") { throw NetworkChanged(IOException("changed")) } }
        }
    }

    @Test
    fun aReadIsAskedAgainOnlyOnceTheNetworkHasSettled() {
        val asked = mutableListOf<Long>()
        runBlocking {
            Http.steady("GET") {
                asked += System.nanoTime()
                if (asked.size == 1) throw plain("ERR_NETWORK_CHANGED")
            }
        }
        assertTrue(asked[1] - asked[0] >= TimeUnit.MILLISECONDS.toNanos(200))
    }

    private class Reply : HttpURLConnection(URL("https://terminus.run/api/me/next")) {
        override fun connect() {}

        override fun disconnect() {}

        override fun usingProxy() = false
    }

    private class FakeEngine {
        var running = 0
        var shut = false

        fun shutdown() {
            check(running == 0) { "Cannot shutdown with running requests." }
            shut = true
        }
    }

    private class Engines {
        val made = mutableListOf<FakeEngine>()
        val waiting = ArrayDeque<() -> Unit>()
        var broken = false
        val client =
            EngineClient(
                make = {
                    check(!broken) { "no engine" }
                    FakeEngine().also { made += it }
                },
                connect = { _, _ -> Reply().apply { instanceFollowRedirects = true } },
                shut = FakeEngine::shutdown,
                later = { waiting.addLast(it) },
            )

        fun open() = client.open(URL("https://terminus.run/api/me/next"))
    }

    @Test
    fun aRequestWithTheSessionTokenIsNeverSentOnToWhereARedirectPoints() {
        assertFalse(Engines().open().instanceFollowRedirects)
    }

    @Test
    fun twoRequestsLostOnOneSilentConnectionStartOneFreshEngine() {
        val engines = Engines()
        val (first, second) = List(2) { engines.open() }
        engines.client.gaveUp(first)
        val onTheFreshOne = engines.open()
        engines.client.gaveUp(second)
        assertEquals(2, engines.made.size)
        engines.client.gaveUp(onTheFreshOne)
        assertEquals(3, engines.made.size)
    }

    @Test
    fun aReplyThatGoesSilentPartwayStartsAFreshEngineTheFirstTime() {
        val engines = Engines()
        val (cut, alongside) = List(2) { engines.open() }
        for (conn in listOf(cut, alongside)) assertThrows(SocketTimeoutException::class.java) {
            engines.client.reading(conn) { throw SocketTimeoutException() }
        }
        assertEquals(2, engines.made.size)
        assertEquals("{}", engines.client.reading(engines.open()) { "{}" })
        assertEquals(2, engines.made.size)
    }

    @Test
    fun aReplyCutOffForAnotherReasonKeepsTheEngine() {
        val engines = Engines()
        for (e in listOf(plain("ERR_CONNECTION_RESET"), plain("ERR_NETWORK_CHANGED"), ApiError(500, "no"))) assertSame(
            e,
            assertThrows(e.javaClass) { engines.client.reading(engines.open()) { throw e } },
        )
        assertEquals(1, engines.made.size)
    }

    @Test
    fun aReplyThatTimedOutIsNeverAskedAgain() {
        for (method in listOf("GET", "PUT", "POST", "DELETE")) {
            var asked = 0
            assertThrows(SocketTimeoutException::class.java) {
                runBlocking {
                    Http.steady<Unit>(method) {
                        asked++
                        throw SocketTimeoutException()
                    }
                }
            }
            assertEquals(1, asked)
            assertFalse(Servers.unreached(SocketTimeoutException(), method))
        }
    }

    @Test
    fun aReplacedEngineIsShutDownOnceItsLastRequestEnds() {
        val engines = Engines()
        val lost = engines.open()
        val old = engines.made.single().apply { running = 1 }
        engines.client.gaveUp(lost)
        assertFalse(old.shut)
        engines.waiting.removeFirst()()
        assertFalse(old.shut)
        old.running = 0
        engines.waiting.removeFirst()()
        assertTrue(old.shut)
        assertTrue(engines.waiting.isEmpty())
        assertFalse(engines.made.last().shut)
    }

    @Test
    fun anEngineThatCannotBeReplacedIsKept() {
        val engines = Engines()
        val lost = engines.open()
        engines.broken = true
        engines.client.gaveUp(lost)
        engines.open()
        assertTrue(engines.waiting.isEmpty())
    }

    @Test
    fun aConnectionOfTheSystemClientReplacesNoEngine() {
        val engines = Engines()
        engines.client.gaveUp(Reply())
        assertEquals(1, engines.made.size)
    }

    private class Unanswered : HttpURLConnection(URL("http://localhost")) {
        private val left = CountDownLatch(1)

        init {
            readTimeout = 50
        }

        override fun getResponseCode(): Int {
            check(left.await(5, TimeUnit.SECONDS)) { "never given up on" }
            throw IOException("disconnect() called")
        }

        override fun disconnect() = left.countDown()

        override fun connect() {}

        override fun usingProxy() = false
    }

    private class Sent(method: String) : HttpURLConnection(URL("http://localhost")) {
        val body = ByteArrayOutputStream()
        val once
            get() = fixedContentLength != -1

        init {
            requestMethod = method
            readTimeout = 1_000
        }

        override fun getOutputStream() = body

        override fun getResponseCode() = 201

        override fun disconnect() {}

        override fun connect() {}

        override fun usingProxy() = false
    }

    @Test
    fun onlyWhatMustGoOnceIsKeptFromBeingSentAgain() {
        for (once in listOf(true, false)) {
            val conn = Sent("POST")
            assertEquals(201, Http.status(conn, "{}".toByteArray(), once))
            assertEquals("{}", conn.body.toString())
            assertEquals(once, conn.once)
        }
    }

    @Test
    fun aPostGoesOnceUnlessTheServerTreatsItTheSameTwice() {
        fun twice(path: String) = harmlessTwice("POST", path)
        val once =
            listOf(
                "/api/auth/anon",
                "/api/pair",
                "/api/auth/app/start",
                "/api/auth/app/code",
                "/api/auth/app/poll",
                "/api/auth/app/merge",
                "/api/me/import",
                "/api/me/feedback",
                "/api/me/something-new",
            )
        for (path in once) assertFalse(path, twice(path))
        val again =
            listOf(
                "/api/me/signal?h12=1",
                "/api/me/step?h12=1",
                "/api/me/choice",
                "/api/me/once?lat=1.2949",
                "/api/me/push",
                "/api/me/pair-code",
                "/api/pair/check",
                "/api/auth/logout",
            )
        for (path in again) assertTrue(path, twice(path))
        for (method in listOf("PUT", "DELETE", "GET")) assertTrue(harmlessTwice(method, "/api/me/profile"))
    }

    private class Unconnected(private val connectsAtTheWrite: Boolean) : HttpURLConnection(URL("http://localhost")) {
        private val left = CountDownLatch(1)

        init {
            requestMethod = "POST"
            readTimeout = 50
        }

        private fun connecting(): Nothing {
            check(left.await(5, TimeUnit.SECONDS)) { "never given up on" }
            throw IOException("disconnect() called")
        }

        override fun getOutputStream(): OutputStream = if (connectsAtTheWrite) connecting() else ByteArrayOutputStream()

        override fun getResponseCode() = connecting()

        override fun disconnect() = left.countDown()

        override fun connect() {}

        override fun usingProxy() = false
    }

    @Test
    fun aPostThatNeverConnectsTimesOutToo() {
        for (once in listOf(true, false)) assertThrows(SocketTimeoutException::class.java) {
            Http.status(Unconnected(connectsAtTheWrite = once), "{}".toByteArray(), once)
        }
    }

    @Test
    fun aReplyThatNeverComesTimesOut() {
        assertThrows(SocketTimeoutException::class.java) { Http.status(Unanswered()) }
    }
}
