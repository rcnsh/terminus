package sh.rcn.terminus

import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class ServersTest {
    private val site = "https://terminus.run"
    private val stub = "http://localhost:8787"

    @Test
    fun theSitesOwnAddressIsTheDefaultAndTheStubOnlyInDebug() {
        assertEquals(listOf(site), Servers.all(site, debug = false))
        assertEquals(listOf(site, stub, "http://10.0.2.2:8787"), Servers.all(site, debug = true))
    }

    @Test
    fun aBuildMadeForTheStubKnowsTheStubAlone() {
        for (debug in listOf(true, false)) {
            val only = Servers.all(stub, debug, fixed = true)
            assertEquals(listOf(stub), only)
            assertEquals(stub, Servers.pick(site, only))
        }
    }

    @Test
    fun aSavedServerNoLongerBuiltInFallsBackToTheDefault() {
        assertEquals(stub, Servers.pick(stub, listOf(site, stub)))
        for (saved in listOf(null, "https://terminus.rcn.sh", "https://evil.example", stub)) {
            assertEquals(site, Servers.pick(saved, listOf(site)))
        }
    }

    @Test
    fun onlyPlainHttpToThisPhoneOrTheEmulatorsHostIsTheStub() {
        assertTrue(Servers.isLocal("http://localhost:8787"))
        assertTrue(Servers.isLocal("http://10.0.2.2:8787"))
        assertFalse(Servers.isLocal("https://localhost:8787"))
        assertFalse(Servers.isLocal("https://terminus.rcn.sh"))
        assertFalse(Servers.isLocal("http://localhost.evil.example"))
    }

    @Test
    fun theBuildsOwnAddressIsTheSite() {
        assertEquals(BuildConfig.SITE, BuildConfig.API_BASE)
        assertEquals(BuildConfig.SITE, Servers.base)
    }

    @Test
    fun aServerNeverReachedIsToldFromOneThatMayHaveAnswered() {
        for (method in listOf("GET", "POST")) {
            assertTrue(Servers.unreached(SSLHandshakeException("Connection reset by peer"), method))
            assertTrue(Servers.unreached(UnknownHostException("terminus.run"), method))
            assertTrue(Servers.unreached(ConnectException("refused"), method))
        }
        assertTrue(Servers.unreached(SocketException("Connection reset"), "GET"))
        assertFalse(Servers.unreached(SocketException("Connection reset"), "POST"))
        assertFalse(Servers.unreached(SocketTimeoutException("connect timed out"), "GET"))
        assertFalse(Servers.unreached(ApiError(502, "bad gateway"), "GET"))
        assertFalse(Servers.unreached(IOException("other"), "GET"))
    }

    @Test
    fun throughAsksOnceAndIsInTheRecentRequestsByPathAlone() {
        RequestLog.clear()
        var asked = 0
        val lost = UnknownHostException("terminus.run")
        val failure = runCatching {
            Servers.through<Int>("GET", "/map/campus.pmtiles?v=2", { it }, site) {
                asked++
                throw lost
            }
        }
        assertSame(lost, failure.exceptionOrNull())
        assertEquals(1, asked)
        assertEquals(200, Servers.through<Int>("GET", "/map/campus.pmtiles?v=2", { it }, site) { 200 })
        assertEquals(
            listOf(
                listOf("GET", "/map/campus.pmtiles", "terminus.run", 200, null),
                listOf("GET", "/map/campus.pmtiles", "terminus.run", null, "UnknownHostException"),
            ),
            RequestLog.entries().map { listOf(it.method, it.path, it.host, it.status, it.failure) },
        )
    }

    @Test
    fun theMenuIsAlwaysThereInDebugAndBetaBuilds() {
        assertTrue(Servers.menuAlways(debug = true, flavor = "stable"))
        assertTrue(Servers.menuAlways(debug = false, flavor = "beta"))
        assertFalse(Servers.menuAlways(debug = false, flavor = "stable"))
    }
}
