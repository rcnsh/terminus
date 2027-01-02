package sh.rcn.terminus.widget

import android.content.ContextWrapper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.LaterBus
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.TestStrings

class NearbyViewTest {
    init {
        TestStrings.install()
    }

    private val fetched = 1_790_000_000_000L
    private val phone = ContextWrapper(null)

    private val stop =
        NearbyStop(
            "PGP",
            "PGP",
            200,
            true,
            listOf(
                BoardRow("D2", 200, "live", eta = "3 min"),
                BoardRow("A1", 500, "scheduled", eta = "~8 min"),
                BoardRow("E", null, "ended"),
            ),
        )
    private val quiet = NearbyStop("PGPR", "PGPR", 230, true, listOf(BoardRow("E", null, "ended")))
    private val morning =
        NearbyStop("UTOWN", "UTown", 90, true, listOf(BoardRow("A2", null, "", running = false, resumesAtMs = fetched + 20_000_000)))

    private fun view(vararg stops: NearbyStop, error: String? = null) =
        NearbyView(true, stops.toList(), stops.toList(), null, fetched, error)

    private val fromHome = NearHome("Near home", "Near home · PGP", "Location unavailable")

    private fun home(vararg stops: NearbyStop) =
        NearbyView.of(true, NearbyReply(stops.map { it.copy(walkS = null) }, fromHome), null, fetched, null, 0, fetched)

    @Test
    fun aBoardFromHomeIsTitledAndSpokenAsNearHome() {
        val v = home(stop)
        assertEquals("Near home · PGP", homeTitle(v))
        assertNull(homeTitle(view(stop)))
        assertNull(v.first!!.walkWords)
        assertEquals("Buses near home. At PGP: D2 3 min, A1 about 8 min.", nearbySpoken(phone, v, after(40)))
        assertEquals("Buses near home. The times at PGP are old.", nearbySpoken(phone, v, after(3_600)))
        assertEquals("Buses near home. At PGPR: no buses due.", nearbySpoken(phone, home(quiet), after(0)))
        TestStrings.install("values-zh")
        try {
            assertEquals("家附近的巴士。PGP 的时间已过时。", nearbySpoken(phone, v, after(3_600)))
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun aBusThatEndsHereIsSpokenSo() {
        val terminal =
            stop.copy(
                board = listOf(BoardRow("K", 200, "live", eta = "3 min", ends = true), BoardRow("A1", 500, "scheduled", eta = "~8 min"))
            )
        assertEquals("Buses near you. At PGP: K 3 min, Ends here. A1 about 8 min.", nearbySpoken(phone, view(terminal), after(40)))
    }

    @Test
    fun aFailedRefreshIsSpokenWithTheTimes() {
        val said = nearbySpoken(phone, view(stop, error = "Offline"), after(40))
        assertEquals("Buses near you. At PGP: D2 3 min, A1 about 8 min. Offline.", said)
        assertEquals("${spoken(40)} Updating.", nearbySpoken(phone, view(stop, error = UPDATING), after(40)))
    }

    @Test
    fun aBoardKeptWithoutItsOriginIsSpokenAsNearby() {
        val v = NearbyView.of(true, NearbyReply(listOf(stop), null, isPlaced = false), null, fetched, null, 0, fetched)
        assertEquals("Nearby. At PGP: D2 3 min, A1 about 8 min.", nearbySpoken(phone, v, after(40)))
        assertEquals("Nearby. The times at PGP are old.", nearbySpoken(phone, v, after(3_600)))
        TestStrings.install("values-zh")
        try {
            assertEquals("附近。PGP 的时间已过时。", nearbySpoken(phone, v, after(3_600)))
        } finally {
            TestStrings.install()
        }
    }

    private fun after(seconds: Int) = fetched + seconds * 1000L

    private fun spoken(seconds: Int, vararg stops: NearbyStop = arrayOf(stop)) = nearbySpoken(phone, view(*stops), after(seconds))

    @Test
    fun spokenBusesAreCountedDownOnThePhone() {
        assertEquals("Buses near you. At PGP: D2 3 min, A1 about 8 min.", spoken(40))
        assertEquals("Buses near you. At PGP: D2 2 min, A1 about 7 min.", spoken(90))
    }

    @Test
    fun aBusDueIsNowForAMinuteThenIsNotSpoken() {
        assertEquals("Buses near you. At PGP: D2 now, A1 about 4 min. These times are old.", spoken(259))
        assertEquals("Buses near you. At PGP: A1 about 3 min. These times are old.", spoken(300))
    }

    @Test
    fun theFollowingBusIsSpokenOnceTheFirstHasGone() {
        val two = stop.copy(board = listOf(BoardRow("D2", 60, "live", later = listOf(LaterBus(600, "live")))))
        assertEquals("Buses near you. At PGP: D2 8 min.", spoken(125, two))
    }

    @Test
    fun onlyBusesWithATimeAndThreeAtMost() {
        val busy = stop.copy(board = (1..4).map { BoardRow("S$it", it * 120, "live") })
        assertEquals("Buses near you. At PGP: S1 2 min, S2 4 min, S3 6 min.", spoken(0, busy))
        assertEquals("Buses near you. At PGPR: no buses due.", spoken(0, quiet))
    }

    @Test
    fun anOldBoardWithNothingLeftIsSpokenAsOld() {
        assertEquals("Buses near you. The times at PGP are old.", spoken(3_600))
        TestStrings.install("values-zh")
        try {
            assertEquals("附近的巴士。PGP 的时间已过时。", spoken(3_600))
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun anOldBoardWithNothingLeftAsksForARefresh() {
        val v = view(stop)
        assertNull(v.problem(after(60)))
        assertFalse(v.old(after(60)))
        assertTrue(v.old(after(3_600)))
        assertEquals("Tap ↻ to see the buses near you", v.problem(after(3_600)))
        assertEquals("No buses due", view(quiet).problem(after(60)))
        assertEquals("No live data", view(quiet.copy(available = false)).problem(after(60)))
    }

    @Test
    fun aWidgetWithNoRefreshButtonIsNotToldToPressOne() {
        val empty = NearbyView(true, null, null, null, null, null)
        assertEquals("Tap ↻ to see the buses near you", empty.problem(fetched))
        assertEquals("Tap to see the buses near you", empty.problem(fetched, button = false))
        assertEquals("Tap to see the buses near you", view(stop).problem(after(3_600), button = false))
        val mini =
            java.io
                .File("src/main/java/sh/rcn/terminus/widget/NearbyLayouts.kt")
                .readText()
                .substringAfter("fun NearbyMini(")
                .substringBefore("@Composable")
        assertFalse("RefreshButton" in mini)
        assertTrue("v.problem(now, buses, button = false)" in mini)
    }

    @Test
    fun firstBusesToComeAreNotOldUntilTheyHavePassed() {
        val v = view(morning)
        assertFalse(v.old(after(3_600)))
        assertNull(v.problem(after(3_600)))
        assertTrue(v.old(after(20_001)))
        assertEquals("Tap ↻ to see the buses near you", v.problem(after(20_001)))
    }

    @Test
    fun timesAreOldWhenOnlyTheSecondStopHasBuses() {
        val v = view(quiet, stop)
        val now = after(190)
        val beside = v.busesAt(stop, now)
        assertTrue(beside.isNotEmpty())
        assertTrue(v.old(now, v.buses(now) + beside))
        assertTrue(v.old(now, beside))
        assertFalse(v.old(after(170), v.buses(after(170)) + v.busesAt(stop, after(170))))
        val firstsBeside = view(morning, stop)
        assertTrue(firstsBeside.old(now, firstsBeside.buses(now) + beside))
        assertFalse("a first bus to come keeps its ink", firstsBeside.old(now, firstsBeside.buses(now)))
    }

    @Test
    fun busesAreMarkedLiveOnlyWhileTheBoardIsCurrent() {
        fun marked(v: NearbyView, seconds: Int) = v.buses(after(seconds)).filter { it.liveNow }.map { it.svc }
        assertEquals(listOf("D2"), marked(view(stop), 60))
        assertEquals(listOf("D2"), marked(view(stop, error = UPDATING), 60))
        assertEquals(emptyList<String>(), marked(view(stop, error = "Offline"), 60))
        assertEquals(emptyList<String>(), marked(view(stop), 190))
        val offline = view(stop, error = "Offline").buses(after(60))
        assertEquals("the times stay as they were", listOf(true, false), offline.map { it.live })
    }

    @Test
    fun noStopsIsNotAnOldBoard() {
        val v = view()
        assertFalse(v.old(after(3_600)))
        assertEquals("Offline", view(error = "Offline").problem(after(3_600)))
    }
}
