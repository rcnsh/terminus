package sh.rcn.terminus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionsTest {
    private val site = "https://terminus.run"
    private val stub = "http://localhost:8787"
    private val emulator = "http://10.0.2.2:8787"
    private val laptop = "https://10.0.0.7:8787"
    private val typed = "http://192.168.1.5:8787"
    private val addresses = listOf(site, stub, emulator, laptop, typed, "http://localhost:8842")

    private fun prefs(vararg kept: Pair<String, Any?>) = FakePrefs().apply { values.putAll(kept) }

    private fun FakePrefs.on(server: String) = sessionFor(server, site)

    private val FakePrefs.token
        get() = values["token"]

    @Test
    fun aBuildMadeForAnAddressUsesItWhateverWasSaved() {
        for (test in addresses) for (saved in addresses + null) {
            val all = Servers.all(test, debug = true, fixed = true)
            assertEquals("saved $saved", test, Servers.pick(saved, all))
            assertEquals(listOf(test), all)
        }
        assertEquals(stub, Servers.pick(stub, Servers.all(site, debug = true)))
    }

    @Test
    fun aReleasedAppsSessionIsWhereItWas() {
        val installed =
            mapOf("token" to "SEALED", "email" to "a@example.com", "answer" to "{}", "live-updates" to true, "day-fetched" to 5L)
        for (more in listOf(emptyMap(), mapOf("server" to site), mapOf("server" to "https://old.example"))) {
            val prefs = FakePrefs().apply { values.putAll(installed + more) }
            repeat(2) { assertFalse(prefs.on(site)) }
            assertEquals(installed + more, prefs.values.filterKeys { it != "token-of" })
        }
    }

    @Test
    fun aTokenIsSentOnlyToTheServerItCameFrom() {
        for (first in addresses) for (then in addresses - first) {
            val prefs = prefs()
            prefs.on(first)
            prefs.values["token"] = "FROM $first"
            assertTrue(prefs.on(then))
            assertNull("$first's token at $then", prefs.token)
            prefs.values["token"] = "FROM $then"
            for (server in addresses) {
                prefs.on(server)
                assertEquals(if (server == first || server == then) "FROM $server" else null, prefs.token)
            }
        }
    }

    @Test
    fun aTestBuildPutOverASignedInOneLeavesTheSitesTokenForTheSite() {
        for (test in addresses - site) {
            val prefs = prefs("token" to "SITE", "answer" to "{}", "email" to "a@example.com", "theme" to "dark")
            assertTrue(prefs.on(test))
            assertNull(prefs.token)
            assertNull("the site's answers are not shown for $test", prefs.values["answer"])
            assertEquals("dark", prefs.values["theme"])
            assertTrue(prefs.on(site))
            assertEquals("SITE", prefs.token)
        }
    }

    @Test
    fun aStubsTokenFromAnOlderBuildStaysWithTheStubChosenInItsMenu() {
        val prefs = prefs("token" to "STUB", "server" to stub, "token-site" to "SITE")
        assertFalse(prefs.on(stub))
        assertEquals("STUB", prefs.token)
        assertTrue(prefs.on(site))
        assertEquals("SITE", prefs.token)
    }

    @Test
    fun signingOutForgetsThisServersTokenAlone() {
        val prefs = prefs("token" to "SITE")
        prefs.on(stub)
        prefs.values["token"] = "STUB"
        prefs.forgetSession()
        assertNull(prefs.token)
        assertFalse("still the stub's", prefs.on(stub))
        prefs.values["token"] = "AGAIN"
        prefs.on(site)
        assertEquals("SITE", prefs.token)
        prefs.on(stub)
        assertEquals("AGAIN", prefs.token)
    }

    @Test
    fun aQueuedSignOutGoesToTheServerItsTokenIsOfOrNowhere() {
        val builds = addresses.map { Servers.all(it, debug = true, fixed = true) } + listOf(Servers.all(site, debug = true))
        for (choices in builds) for (session in addresses) {
            assertEquals("$session's, in $choices", session.takeIf { it in choices }, Servers.ofSession(session, choices))
        }
    }

    @Test
    fun aSignOutQueuedBy3122WhichNamedNoServerGoesToTheSite() {
        assertEquals(site, Servers.ofSession(null, listOf(site)))
        assertNull("not to a test build's stub", Servers.ofSession(null, listOf(stub)))
    }

    @Test
    fun theWorkQueueOnlyNeedsTheIdOfTheEncryptedSignOut() {
        val data = LogoutWorker.input("logout id")
        assertEquals(mapOf("pending" to "logout id"), data.keyValueMap)
        assertEquals("the class a phone's queue names", "sh.rcn.terminus.LogoutWorker", LogoutWorker::class.java.name)
    }
}
