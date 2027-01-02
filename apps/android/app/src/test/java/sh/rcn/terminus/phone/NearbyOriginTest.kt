package sh.rcn.terminus.phone

import android.Manifest
import android.location.Location
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Api
import sh.rcn.terminus.Fix
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.Store
import sh.rcn.terminus.widget.NearbyShared
import sh.rcn.terminus.widget.TapsOut
import sh.rcn.terminus.widget.UPDATING

class NearbyOriginTest {
    private val answers = File("../../../fixtures/answers")
    private val home = File(answers, "nearby-home.json").readText()
    private val here = File(answers, "nearby-list.json").readText()

    private fun boards() = Net.open().filter { it.path == "/api/me/nearby" }

    private fun FakeConn.gets(json: String, status: Int = 200) {
        reply.complete(Reply(status, json))
        Net.settle()
    }

    private fun RealPhone.walks() = vm.state.value.nearby!!.map { it.walkWords }

    @Test
    fun boardsFromHomeSaySoAndClaimNoWalkThoughLocationIsAllowed() {
        val p = RealPhone()
        p.vm.loadNearby()
        Net.settle()
        boards().single().gets(home)
        val origin = p.vm.state.value.nearHome!!
        assertEquals(listOf("Near home · PGP", "Location unavailable"), listOf(origin.text, origin.why))
        assertEquals(listOf(null, null), p.walks())
        assertTrue(p.vm.state.value.nearby!!.any { s -> s.board.any { it.etaS != null } })
        close(p.vm)
    }

    @Test
    fun theHomeLabelStaysUntilTheBoardsForThePlaceArrive() {
        val p = RealPhone()
        p.vm.loadNearby()
        Net.settle()
        boards().single().gets(home)
        p.vm.loadNearby(restart = true)
        Net.settle()
        assertNotNull("while the new boards are on their way", p.vm.state.value.nearHome)
        assertEquals(listOf(null, null), p.walks())
        boards().single().gets("""{"error":"down"}""", status = 500)
        assertNotNull("after they fail", p.vm.state.value.nearHome)
        p.vm.loadNearby(restart = true)
        Net.settle()
        boards().single().gets(here)
        assertNull(p.vm.state.value.nearHome)
        assertEquals(listOf("4 min walk", "5 min walk"), p.walks())
        close(p.vm)
    }

    @Test
    fun aLateReplyForTheOldOriginIsDropped() {
        val p = RealPhone()
        p.vm.loadNearby()
        Net.settle()
        val old = boards().single()
        p.vm.loadNearby(restart = true)
        Net.settle()
        boards().single { it !== old }.gets(here)
        old.gets(home)
        assertNull(p.vm.state.value.nearHome)
        assertEquals(listOf("4 min walk", "5 min walk"), p.walks())
        close(p.vm)
    }

    @Test
    fun aWidgetKeepsTheNewestAskWhicheverReplyComesLast() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun refreshes(): FakeConn {
            val before = boards()
            service.launch { NearbyShared.refresh(p.app, fresh = false, tapped = false) }
            Net.settle()
            return boards().single { it !in before }
        }
        val old = refreshes()
        val new = refreshes()
        new.gets(here)
        old.gets(home)
        assertEquals(JSONObject(here).toString(), Store(p.app).nearbyJson)
        assertNull(NearbyReply.kept(Store(p.app).nearbyJson)!!.home)
        refreshes().gets(home)
        assertEquals("Near home", NearbyReply.kept(Store(p.app).nearbyJson)!!.home!!.label)
        service.cancel()
        close(p.vm)
    }

    @Test
    fun aTapThatFailsAfterANewerBoardWasKeptWarnsOfNothing() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun refreshes(tapped: Boolean): FakeConn {
            val before = boards()
            service.launch { NearbyShared.refresh(p.app, fresh = false, tapped = tapped) }
            Net.settle()
            return boards().single { it !in before }
        }
        val tap = refreshes(tapped = true)
        refreshes(tapped = false).gets(here)
        tap.gets("""{"error":"Something went wrong."}""", status = 500)
        assertNull(NearbyShared.says(Store(p.app)))
        refreshes(tapped = true).gets("""{"error":"Something went wrong."}""", status = 500)
        assertEquals("Something went wrong.", NearbyShared.says(Store(p.app)))
        service.cancel()
        close(p.vm)
    }

    @Test
    fun aTapIsRedrawnAtItsLimitIfTheProcessEndsFirst() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val real = TapsOut.armEnd
        var alarm: Long? = null
        TapsOut.armEnd = { _, at -> alarm = at }
        fun refreshes(tapped: Boolean): FakeConn {
            val before = boards()
            service.launch { NearbyShared.refresh(p.app, fresh = false, tapped = tapped) }
            Net.settle()
            return boards().single { it !in before }
        }
        refreshes(tapped = false).gets(here)
        assertNull("nobody tapped", alarm)
        val asked = System.currentTimeMillis()
        val first = refreshes(tapped = true)
        assertEquals(UPDATING, NearbyShared.says(Store(p.app)))
        assertTrue("$alarm", alarm!! in asked + TapsOut.LONGEST_MS..System.currentTimeMillis() + TapsOut.LONGEST_MS)
        val second = refreshes(tapped = true)
        refreshes(tapped = false).gets(here)
        first.gets(here)
        assertNotNull("another tap is still out", alarm)
        second.gets(here)
        assertNull("both have ended", alarm)
        TapsOut.armEnd = real
        service.cancel()
        close(p.vm)
    }

    @Test
    fun aTapWaitingForALocationSaysSoAndAsksOnceItComes() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val real = NearbyShared.locate
        for (works in listOf(true, false)) {
            val location = CompletableDeferred<Location?>()
            NearbyShared.locate = { _, fresh -> if (fresh) location.await() else null }
            service.launch { NearbyShared.refresh(p.app, fresh = true, tapped = true) }
            Net.settle()
            assertEquals(UPDATING, NearbyShared.says(Store(p.app)))
            assertEquals("nothing is asked before the place is known", emptyList<FakeConn>(), boards())
            service.launch { NearbyShared.refresh(p.app, fresh = false, tapped = false) }
            Net.settle()
            boards().single().gets(if (works) """{"error":"Something went wrong."}""" else here, status = if (works) 500 else 200)
            assertEquals("another reply does not end the wait", UPDATING, NearbyShared.says(Store(p.app)))
            location.complete(null)
            Net.settle()
            assertEquals(UPDATING, NearbyShared.says(Store(p.app)))
            boards().single().gets(if (works) here else """{"error":"Something went wrong."}""", status = if (works) 200 else 500)
            assertEquals("Something went wrong.".takeIf { !works }, NearbyShared.says(Store(p.app)))
            assertEquals("the board is kept either way", JSONObject(here).toString(), Store(p.app).nearbyJson)
        }
        NearbyShared.locate = real
        service.cancel()
        close(p.vm)
    }

    @Test
    fun aTapGivenUpWhileWaitingForALocationStopsSayingItIsUpdating() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val real = NearbyShared.locate
        NearbyShared.locate = { _, _ -> awaitCancellation() }
        val tap = service.launch { NearbyShared.refresh(p.app, fresh = true, tapped = true) }
        Net.settle()
        assertEquals(UPDATING, NearbyShared.says(Store(p.app)))
        tap.cancel()
        Net.settle()
        assertNull(NearbyShared.says(Store(p.app)))
        assertEquals(emptyList<FakeConn>(), boards())
        NearbyShared.locate = real
        service.cancel()
        close(p.vm)
    }

    @Test
    fun aRefreshNobodyTappedForSaysItFailedUntilOneWorks() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun refreshes(tapped: Boolean = false): FakeConn {
            val before = boards()
            service.launch { NearbyShared.refresh(p.app, fresh = false, tapped = tapped) }
            Net.settle()
            return boards().single { it !in before }
        }
        val down = """{"error":"Something went wrong."}"""
        refreshes().gets(here)
        refreshes().gets(down, status = 500)
        assertEquals("Something went wrong.", NearbyShared.says(Store(p.app)))
        assertEquals(JSONObject(here).toString(), Store(p.app).nearbyJson)
        refreshes().reply.complete(Reply(0, "", lost = true))
        Net.settle()
        assertEquals("Offline", NearbyShared.says(Store(p.app)))
        refreshes().gets(here)
        assertNull("gone once a refresh works", NearbyShared.says(Store(p.app)))
        val late = refreshes()
        refreshes().gets(here)
        late.gets(down, status = 500)
        assertNull("a newer board answers it", NearbyShared.says(Store(p.app)))
        val own = refreshes()
        val tap = refreshes(tapped = true)
        own.gets(down, status = 500)
        assertEquals("the tap is still out", UPDATING, NearbyShared.says(Store(p.app)))
        tap.gets(here)
        assertNull(NearbyShared.says(Store(p.app)))
        service.cancel()
        close(p.vm)
    }

    @Test
    fun aWidgetWithNoHomeSaysWhatIsWrongWithTheLocation() {
        val p = RealPhone()
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        fun says(): String? {
            service.launch { NearbyShared.refresh(p.app, fresh = false, tapped = true) }
            Net.settle()
            boards().single().gets("""{"error":"turn on location, or add a home stop in Settings"}""", status = 400)
            return NearbyShared.says(Store(p.app))
        }
        assertEquals("Turn on location, or set a home.", says())
        p.app.denied = setOf(Manifest.permission.ACCESS_FINE_LOCATION)
        assertEquals("Set a home. Location is approximate.", says())
        service.cancel()
        close(p.vm)
    }

    private fun placesSent(p: RealPhone, ask: suspend (Fix) -> Unit): List<Boolean> {
        val service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val onlyOld = Fix(1.3039, 103.7746, 436.0, ageMs = 320_000)
        val coarse = Fix(1.3039, 103.7746, 2_000.0)
        val sent =
            listOf(onlyOld, coarse).map { fix ->
                service.launch { ask(fix) }
                Net.settle()
                boards().single().let { c -> "lat=" in c.url.query.orEmpty().also { c.gets(here) } }
            }
        service.cancel()
        close(p.vm)
        return sent
    }

    @Test
    fun theAppLeavesOutAFixThatOnlyGrewOldAndSendsACoarseOne() {
        val p = RealPhone()
        assertEquals(listOf(false, true), placesSent(p) { p.vm.loadNearbyFrom("A", it) })
    }

    @Test
    fun aWidgetLeavesOutAFixThatOnlyGrewOldAndSendsACoarseOne() {
        val p = RealPhone()
        assertEquals(listOf(false, true), placesSent(p) { NearbyShared.boardsFrom(p.app, Api("A"), it) })
    }

    @Test
    fun liveBoardsWithoutAnOriginClaimNoWalk() {
        val p = RealPhone()
        p.vm.loadNearby()
        Net.settle()
        boards().single().gets(JSONObject(here).apply { remove("origin") }.toString())
        assertNull(p.vm.state.value.nearHome)
        assertEquals(listOf(null, null), p.walks())
        close(p.vm)
    }

    @Test
    fun aBoardKeptWithoutItsOriginClaimsNoWalk() {
        val old = JSONObject(here).apply { remove("origin") }.toString()
        assertEquals(listOf(null, null), NearbyReply.kept(old)!!.stops.map { it.walkWords })
        assertEquals(listOf("4 min walk", "5 min walk"), NearbyReply.kept(here)!!.stops.map { it.walkWords })
    }
}
