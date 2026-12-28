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
            val all = Servers.all(test, listOf(site), debug = true, fixed = true)
            assertEquals("saved $saved", test, Servers.pick(saved, all))
            assertEquals(listOf(test), all)
        }
        assertEquals(stub, Servers.pick(stub, Servers.all(site, listOf(site), debug = true, fixed = false)))
    }

    @Test
    fun aReleasedAppsSessionIsWhereItWas() {
        val installed =
            mapOf("token" to "SEALED", "email" to "a@example.com", "answer" to "{}", "live-updates" to true, "day-fetched" to 5L)
        for (more in listOf(emptyMap(), mapOf("server" to site), mapOf("server" to "https://backup.terminus.run"))) {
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

    private fun sentTo(session: String, now: String, choices: List<String>, own: List<String> = listOf(site), detour: String? = null) =
        Servers.triesFor(session, if (now in own) site else now, Servers.order(now, own, detour), choices, own)

    @Test
    fun aQueuedSignOutGoesToTheServerItsTokenIsOf() {
        for (built in addresses - site) for (session in addresses) {
            val fixed = Servers.all(built, listOf(site), debug = true, fixed = true)
            assertEquals("$session's, in a build for $built", listOf(session).filter { it == built }, sentTo(session, built, fixed))
        }
        val menu = Servers.all(site, listOf(site), debug = true)
        for (now in menu) for (session in addresses) assertEquals(
            "$session's, with $now chosen",
            listOf(session).filter { it in menu },
            sentTo(session, now, menu),
        )
    }

    @Test
    fun aReleasesQueuedSignOutGoesWhereItsRequestsGo() {
        val old = "https://backup.terminus.run"
        for (own in listOf(listOf(site), listOf(site, old))) for (detour in own + null) for (now in own) assertEquals(
            Servers.order(now, own, detour),
            sentTo(site, now, Servers.all(site, own, debug = false), own, detour),
        )
        assertEquals("nothing chosen", BuildConfig.SITE, Servers.session)
        assertEquals("queued by 3.12.2, which named no server", Servers.tries(), Servers.triesFor(null))
        assertEquals(listOf(BuildConfig.SITE), Servers.triesFor(null))
        assertEquals(listOf(BuildConfig.SITE), Servers.triesFor(BuildConfig.SITE))
    }

    @Test
    fun aSignOutIsQueuedWithItsServer() {
        val data = LogoutWorker.input("T", stub)
        assertEquals(mapOf("token" to "T", "server" to stub), data.keyValueMap)
        assertEquals("the class a phone's queue names", "sh.rcn.terminus.LogoutWorker", LogoutWorker::class.java.name)
        val source = java.io.File("src/main/java/sh/rcn/terminus/Session.kt").readText()
        val out = source.substringAfter("fun signOut(").substringBefore("\n    }\n")
        val steps = listOf("val server = Servers.session", "clearLocal(ctx)", "LogoutWorker.input(token, server)")
        assertTrue(out, steps.all { it in out } && steps.map(out::indexOf).let { it == it.sorted() })
        val work = source.substringAfter("override suspend fun doWork()")
        val sends = listOf("Servers.triesFor(inputData.getString(SERVER))", "if (servers.isEmpty()) return", "Api(token).logout(servers)")
        assertTrue(work, sends.all { it in work } && sends.map(work::indexOf).let { it == it.sorted() })
        val request = java.io.File("src/main/java/sh/rcn/terminus/Api.kt").readText().substringAfter("private suspend fun request(")
        assertTrue("val tries = servers ?: Servers.tries()" in request.substringBefore("private suspend fun requestAt("))
    }
}
