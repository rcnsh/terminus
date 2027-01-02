package sh.rcn.terminus.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.LaterBus
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.OffHours
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.parseInstant

class NearbyBoardTest {
    private val fetched = 1_000_000L

    private val utown =
        NearbyStop(
            "UTOWN",
            "UTown",
            120,
            true,
            listOf(
                BoardRow(
                    "D2",
                    370,
                    "live",
                    color = "#8e44c9",
                    towards = listOf("University Health Centre", "COM 3"),
                    crowd = "medium",
                    later = listOf(LaterBus(960, "live")),
                ),
                BoardRow(
                    "D1",
                    190,
                    "live",
                    color = "#ec4fa0",
                    towards = listOf("Yusof Ishak House", "COM 3"),
                    crowd = "low",
                    later = listOf(LaterBus(660, "scheduled"), LaterBus(1140, "live")),
                ),
                BoardRow("R1", 540, "scheduled", towards = listOf("Yusof Ishak House", "Prince George's Park")),
                BoardRow("E", null, "ended"),
            ),
        )

    @Test
    fun soonestFirstWithTheirClockTimes() {
        val buses = NearbyBoard.buses(utown, fetched, fetched)
        assertEquals(listOf("D1", "D2", "R1"), buses.map { it.svc })
        assertEquals(fetched + 190_000, buses[0].atMs)
        assertEquals(listOf(fetched + 660_000, fetched + 1_140_000), buses[0].later)
        assertEquals("Yusof Ishak House", buses[0].next)
        assertEquals("COM 3", buses[0].end)
        assertEquals(0xFFEC4FA0L, buses[0].color)
    }

    @Test
    fun aBusStaysAMinuteAfterItsDueThenTheNextTakesItsPlace() {
        val due = fetched + 190_000
        assertEquals(due, NearbyBoard.buses(utown, fetched, due + 59_000).first { it.svc == "D1" }.atMs)
        val d1 = NearbyBoard.buses(utown, fetched, due + 61_000).first { it.svc == "D1" }
        assertEquals(fetched + 660_000, d1.atMs)
        assertEquals(listOf(fetched + 1_140_000), d1.later)
        assertFalse(d1.live)
        assertNull(d1.crowd)
    }

    @Test
    fun aServiceWithEveryBusGoneIsDropped() {
        val buses = NearbyBoard.buses(utown, fetched, fetched + 600_000)
        assertFalse(buses.any { it.svc == "R1" })
        assertEquals(listOf("D1", "D2"), buses.map { it.svc })
    }

    @Test
    fun theEndIsNamedOnlyWhenTwoBusesShownStopNextAtTheSamePlace() {
        val buses = NearbyBoard.buses(utown, fetched, fetched)
        val d1 = buses.first { it.svc == "D1" }
        val r1 = buses.first { it.svc == "R1" }
        val d2 = buses.first { it.svc == "D2" }
        assertEquals("COM 3", NearbyBoard.endIfNeeded(d1, buses))
        assertEquals("Prince George's Park", NearbyBoard.endIfNeeded(r1, buses))
        assertNull(NearbyBoard.endIfNeeded(d2, buses))
        assertNull(NearbyBoard.endIfNeeded(d1, listOf(d1, d2)))
    }

    @Test
    fun theSameNextStopAndEndNeedsNoEnd() {
        val a = StopBus("A1", 0, false, 0, true, null, "LT27", "Kent Ridge Bus Terminal", false, emptyList())
        val k = a.copy(svc = "K")
        assertNull(NearbyBoard.endIfNeeded(a, listOf(a, k)))
    }

    @Test
    fun redrawnWhenItsBusGoes() {
        val buses = NearbyBoard.buses(utown, fetched, fetched)
        assertEquals(fetched + 190_000 + NearbyBoard.GONE_MS, NearbyBoard.redrawAt(buses, fetched))
        assertEquals(fetched + 370_000 + NearbyBoard.GONE_MS, NearbyBoard.redrawAt(buses, fetched + 250_000))
        assertNull(NearbyBoard.redrawAt(emptyList(), fetched))
    }

    @Test
    fun redrawnAsEachMinuteGoesUntilTheTimesAreOld() {
        val buses = NearbyBoard.buses(utown, fetched, fetched)
        val old = fetched + 180_000
        val moments = generateSequence(fetched) { NearbyBoard.redrawAt(buses, it, old) }.drop(1).take(6).toList()
        assertEquals(listOf(10_000, 60_000, 70_000, 120_000, 130_000, 250_000).map { fetched + it }, moments)
    }

    @Test
    fun minuteRedrawsDontFetchTheBoardAgain() {
        var fetchedAt = fetched
        var now = fetched
        val redraws = mutableListOf<Long>()
        val fetches = mutableListOf<Long>()
        while (true) {
            now = NearbyBoard.boardRedrawAt(listOf(utown), fetchedAt, now, exact = true) ?: break
            if (now > fetched + 600_000) break
            redraws += now - fetched
            if (now - fetchedAt >= 60_000 && now >= NearbyBoard.boardRefetchAt(listOf(utown), fetchedAt)) {
                fetches += now - fetched
                fetchedAt = now
            }
        }
        assertEquals(listOf(180_000L, 360_000L, 540_000L), fetches)
        assertEquals(listOf(10_000L, 60_000L, 70_000L, 120_000L, 130_000L, 180_000L), redraws.take(6))
    }

    @Test
    fun minutesRoundDownAndStopFarOff() {
        val at = fetched + 3_600_000
        assertEquals(6, NearbyBoard.minutesLeft(at, at - 6 * 60_000 - 59_000))
        assertEquals(6, NearbyBoard.minutesLeft(at, at - 6 * 60_000))
        assertEquals(5, NearbyBoard.minutesLeft(at, at - 6 * 60_000 + 1))
        assertEquals(0, NearbyBoard.minutesLeft(at, at - 59_999))
        assertEquals(0, NearbyBoard.minutesLeft(at, at + 10_000))
        assertEquals(14, NearbyBoard.minutesLeft(at, at - NearbyBoard.MINUTES_MS + 1))
        assertNull(NearbyBoard.minutesLeft(at, at - NearbyBoard.MINUTES_MS))
    }

    private val night =
        NearbyStop(
            "PGPF",
            "PGP Foyer",
            240,
            true,
            listOf(
                BoardRow(
                    "A2",
                    null,
                    "",
                    towards = listOf("TCOMS", "Kent Ridge Bus Terminal"),
                    running = false,
                    stopped = "notYet",
                    resumesAtMs = fetched + 20_000_000,
                ),
                BoardRow("K", null, "", endsHere = true, running = false, stopped = "notYet", resumesAtMs = fetched + 19_000_000),
                BoardRow("E", null, "", running = false, stopped = "noService"),
            ),
        )

    @Test
    fun withNothingRunningEachServicesFirstBusSoonestFirst() {
        val buses = NearbyBoard.buses(night, fetched, fetched, skewMs = 2_000)
        assertEquals(listOf("K", "A2"), buses.map { it.svc })
        assertTrue(buses.all { it.first && !it.live })
        assertEquals(fetched + 19_000_000 - 2_000, buses[0].atMs)
        assertEquals("TCOMS", buses[1].next)
    }

    @Test
    fun onceEveryServiceHasClosedTheWidgetTurnsToItsFirstBusesByTheAlarmThatCannotAsk() {
        for (skew in listOf(0L, 90_000L, -90_000L)) {
            fun row(svc: String, closes: Long, starts: Long) =
                BoardRow(svc, 60, "live", offHours = listOf(OffHours(fetched + skew + closes, fetched + skew + starts)))
            val rows = listOf(row("D1", 300_000, 30_000_000), row("K", 200_000, 29_000_000))
            val open = stop("UTOWN", rows = rows)
            val shown = { stop: NearbyStop, ms: Long -> NearbyBoard.buses(stop, fetched, fetched + ms, skew).map { it.svc to it.first } }
            assertEquals(emptyList<Pair<String, Boolean>>(), shown(open, 299_999))
            assertEquals(listOf("K" to true, "D1" to true), shown(open, 300_000))
            assertEquals(listOf("D1" to true), shown(open, 29_000_000))
            val turns = { stop: NearbyStop, ms: Long -> NearbyBoard.silentRedrawAt(listOf(stop), fetched, fetched + ms, true, skew) }
            assertEquals(fetched + 300_000, turns(open, 200_000))
            assertEquals("the first buses go a minute after their times", fetched + 29_060_000, turns(open, 28_999_999))
            assertEquals(fetched + 30_060_000, turns(open, 29_060_000))
            assertNull(turns(open, 30_060_000))
            for (ms in listOf(200_000L, 300_000L, 28_999_999L)) assertNull(
                "not by the alarm that may fetch",
                NearbyBoard.drawnRedrawAt(listOf(open), fetched, fetched + ms, true, skew),
            )
            assertEquals("the first bus has gone", fetched + 120_000, NearbyBoard.boardRefetchAt(listOf(open), fetched, skew))
            val unknown = stop("UTOWN", rows = rows + BoardRow("151", null, "unknown"))
            assertEquals(emptyList<Pair<String, Boolean>>(), shown(unknown, 300_000))
            assertNull(turns(unknown, 200_000))
        }
    }

    @Test
    fun startTimesAreRedrawnAtSingaporesMidnightWithoutBeingFetched() {
        TestStrings.install()
        val at = { iso: String -> parseInstant(iso)!! }
        val midnight = at("2026-10-07T16:00:00Z")
        val kept = at("2026-10-07T15:58:00Z")
        val row = BoardRow("D1", null, "ended", running = false, stopped = "ended", resumesAtMs = at("2026-10-07T23:15:00Z"))
        val stops = listOf(stop("UTOWN", rows = listOf(row)))
        val clockIs = { skew: Long -> ServerClock.observe("Wed, 07 Oct 2026 15:58:00 GMT", kept - skew) }
        try {
            for (skew in listOf(0L, 90_000L, -90_000L)) {
                clockIs(skew)
                val fetched = kept - skew
                val turns = NearbyBoard.silentRedrawAt(stops, fetched, fetched, true, skew)!!
                assertEquals(midnight - skew, turns)
                val label = { now: Long -> firstLabels(NearbyBoard.buses(stops[0], fetched, now, skew).single(), now)[0] }
                assertEquals("Starts tomorrow", label(turns - 1))
                assertEquals("Starts today", label(turns))
                assertNull("the alarm that may fetch is next", NearbyBoard.silentRedrawAt(stops, fetched, turns, true, skew))
                assertEquals(
                    "and it still goes off when the first bus has gone",
                    at("2026-10-07T23:16:00Z") - skew,
                    NearbyBoard.boardRedrawAt(stops, fetched, fetched + WidgetModes.NEARBY_OLD_MS, true, skew),
                )
                val old = fetched + WidgetModes.NEARBY_OLD_MS
                assertEquals(
                    "the alarm that may fetch is left as it was",
                    old,
                    NearbyBoard.boardRedrawAt(stops, fetched, fetched, true, skew),
                )
                assertEquals(old, NearbyBoard.boardRefetchAt(stops, fetched, skew))
            }
        } finally {
            clockIs(0)
        }
        assertNull("no start is shown", NearbyBoard.silentRedrawAt(listOf(utown), fetched, fetched, true))
    }

    @Test
    fun theStartOfAServiceStoppedWhenItWasReadStaysWithTheAlarmThatMayFetch() {
        val starts = fetched + 30_000_000
        val stopped = BoardRow("R1", null, "ended", running = false, stopped = "ended", resumesAtMs = starts)
        val open = BoardRow("D1", 60, "live", offHours = listOf(OffHours(fetched + 300_000, starts + 600_000)))
        val stops = listOf(stop("UTOWN", rows = listOf(open, stopped)))
        val after = fetched + 200_000
        assertEquals("no start is drawn while D1 runs", emptyList<StopBus>(), NearbyBoard.buses(stops[0], fetched, after))
        assertEquals(starts + NearbyBoard.GONE_MS, NearbyBoard.drawnRedrawAt(stops, fetched, after, true))
        assertEquals("closing", fetched + 300_000, NearbyBoard.silentRedrawAt(stops, fetched, after, true))
        assertNull(NearbyBoard.silentRedrawAt(stops, fetched, starts - 1_000, true))
        assertEquals("D1's start was not read", starts + 660_000, NearbyBoard.silentRedrawAt(stops, fetched, starts + 60_000, true))
    }

    @Test
    fun aRunningBusHidesTheFirstBuses() {
        val mixed = night.copy(board = night.board + BoardRow("D2", 300, "live", towards = listOf("TCOMS", "COM 3")))
        assertEquals(listOf("D2"), NearbyBoard.buses(mixed, fetched, fetched).map { it.svc })
    }

    @Test
    fun aRunningServiceWithNoTimesIsNotAStopThatHasClosed() {
        val down = night.copy(available = false, board = night.board + BoardRow("D2", null, "unknown"))
        assertEquals(emptyList<StopBus>(), NearbyBoard.buses(down, fetched, fetched))
    }

    @Test
    fun aBusEndingHereNamesNoNextStopButTheOneAfterItDoes() {
        val row =
            BoardRow(
                "D2",
                60,
                "live",
                towards = listOf("COM 3", "UTown"),
                via = listOf("S 17"),
                ends = true,
                later = listOf(LaterBus(900, "live")),
            )
        val stop = night.copy(board = listOf(row))
        val ending = NearbyBoard.buses(stop, fetched, fetched).single()
        assertEquals(Triple(true, null, emptyList<String>()), Triple(ending.endsHere, ending.next, ending.via))
        val after = NearbyBoard.buses(stop, fetched, fetched + 200_000).single()
        assertEquals(Triple(false, "COM 3", listOf("S 17")), Triple(after.endsHere, after.next, after.via))
    }

    @Test
    fun aFirstBusPastIsntShown() {
        assertEquals(listOf("A2"), NearbyBoard.buses(night, fetched, fetched + 19_500_000).map { it.svc })
    }

    @Test
    fun pagesCountRound() {
        val buses = NearbyBoard.buses(utown, fetched, fetched)
        assertEquals(listOf("D1", "D2"), NearbyBoard.page(buses, 2, 0).buses.map { it.svc })
        val second = NearbyBoard.page(buses, 2, 1)
        assertEquals(listOf("R1"), second.buses.map { it.svc })
        assertEquals(1 to 2, second.page to second.pages)
        assertEquals(listOf("D1", "D2"), NearbyBoard.page(buses, 2, 2).buses.map { it.svc })
        assertEquals(listOf("R1"), NearbyBoard.page(buses, 2, -1).buses.map { it.svc })
        assertEquals(1, NearbyBoard.page(emptyList(), 2, 3).pages)
    }

    private fun stop(code: String, opposite: String? = null, rows: List<BoardRow> = emptyList()) =
        NearbyStop(code, code, 60, true, rows, opposite = opposite)

    @Test
    fun besideIsTheOppositeStopAcrossTheRoad() {
        val bus = listOf(BoardRow("A1", 120, "live"))
        val stops = listOf(stop("YIH", opposite = "YIH-OPP"), stop("CLB", rows = bus), stop("YIH-OPP"))
        assertEquals("YIH-OPP", NearbyBoard.beside(stops) { NearbyBoard.buses(it, fetched, fetched) }?.code)
    }

    @Test
    fun withNoOppositeStopBesideIsTheNextStopWithABus() {
        val bus = listOf(BoardRow("D2", 120, "live"))
        val stops = listOf(stop("COM3"), stop("TCOMS"), stop("BIZ2", rows = bus))
        assertEquals("BIZ2", NearbyBoard.beside(stops) { NearbyBoard.buses(it, fetched, fetched) }?.code)
        assertNull(NearbyBoard.beside(stops.take(2)) { NearbyBoard.buses(it, fetched, fetched) })
    }

    @Test
    fun theOppositeStopsBusesAreRedrawnWhereverItIsInTheList() {
        val near = stop("YIH", opposite = "YIH-OPP", rows = listOf(BoardRow("A1", 900, "live")))
        val opposite = stop("YIH-OPP", opposite = "YIH", rows = listOf(BoardRow("A2", 30, "live")))
        val others = listOf(stop("CLB", rows = listOf(BoardRow("D1", 800, "live"))), stop("LT13"))
        val goes = fetched + 30_000 + NearbyBoard.GONE_MS
        for (stops in listOf(listOf(near, others[0], opposite), listOf(near) + others + opposite)) {
            assertEquals(goes, NearbyBoard.boardRedrawAt(stops, fetched, fetched, exact = false))
            assertEquals(goes, NearbyBoard.drawnRedrawAt(stops, fetched, fetched, exact = false))
            assertEquals(goes, NearbyBoard.boardRefetchAt(stops, fetched))
        }
    }

    @Test
    fun aStopNoWidgetDrawsCausesNoRedraw() {
        val bus = { svc: String, s: Int -> listOf(BoardRow(svc, s, "live")) }
        val stops =
            listOf(
                stop("YIH", opposite = "YIH-OPP", rows = bus("A1", 900)),
                stop("CLB", rows = bus("D1", 60)),
                stop("LT13", rows = bus("D2", 30)),
                stop("YIH-OPP", opposite = "YIH", rows = bus("A2", 800)),
            )
        assertEquals(fetched + 60_000 + NearbyBoard.GONE_MS, NearbyBoard.boardRedrawAt(stops, fetched, fetched, exact = false))
        assertEquals("a tile's extra stop is redrawn, not fetched", fetched + 180_000, NearbyBoard.boardRefetchAt(stops, fetched))
    }

    @Test
    fun aBusKeepsThePlacesItPasses() {
        val row = BoardRow("A2", 120, "live", via = listOf("Science", "Kent Ridge MRT", "PGP"))
        val b = NearbyBoard.buses(stop("YIH-OPP", rows = listOf(row)), fetched, fetched).single()
        assertEquals(listOf("Science", "Kent Ridge MRT", "PGP"), b.via)
    }
}

class NearbyFitTest {
    private val sky = 72f

    @Test
    fun oneRowTall() {
        assertEquals(NearbyFit.Kind.MINI, NearbyFit.of(186f, 100f, sky).kind)
        assertEquals(NearbyFit(NearbyFit.Kind.BAR, cols = 2), NearbyFit.of(387f, 100f, sky))
    }

    @Test
    fun narrowIsRows() {
        assertEquals(NearbyFit(NearbyFit.Kind.ROWS, rows = 3), NearbyFit.of(186f, 212f, sky))
        assertEquals(NearbyFit(NearbyFit.Kind.ROWS, rows = 3), NearbyFit.of(286f, 212f, sky))
    }

    @Test
    fun fourByTwoIsThreeTilesAndThePager() {
        assertEquals(NearbyFit(NearbyFit.Kind.TILES, cols = 3, rows = 1, pager = true), NearbyFit.of(387f, 212f, sky))
    }

    @Test
    fun narrowerIsTwoAcross() {
        assertEquals(NearbyFit(NearbyFit.Kind.TILES, cols = 2, rows = 1, pager = true), NearbyFit.of(320f, 196f, sky))
    }

    @Test
    fun shorterHasNoRoomForThePager() {
        assertFalse(NearbyFit.of(320f, 184f, sky).pager)
    }

    @Test
    fun fourByThreeIsTwoRowsWithTheRestUnderThem() {
        val fit = NearbyFit.of(387f, 324f, sky)
        assertEquals(NearbyFit(NearbyFit.Kind.TILES, cols = 3, rows = 2, footer = true), fit)
        assertEquals(6, fit.shown)
    }

    @Test
    fun tallerTakesAnotherRow() {
        assertEquals(NearbyFit(NearbyFit.Kind.TILES, cols = 3, rows = 3, footer = true), NearbyFit.of(387f, 436f, sky))
    }

    @Test
    fun tooShortForATileIsRows() {
        assertEquals(NearbyFit.Kind.ROWS, NearbyFit.of(320f, 150f, sky).kind)
    }

    @Test
    fun bothSidesAtFourByTwo() {
        val sky = NearbyFit.SIDES_SKY_DP
        assertEquals(NearbyFit(NearbyFit.Kind.SIDES, cols = 2, rows = 4), NearbyFit.sides(387f, 212f, sky, newcomer = false))
        assertEquals(NearbyFit(NearbyFit.Kind.SIDES, cols = 2, rows = 3), NearbyFit.sides(387f, 212f, sky, newcomer = true))
    }

    @Test
    fun bothSidesNeedTheWidthAndTwoRows() {
        val sky = NearbyFit.SIDES_SKY_DP
        assertNull(NearbyFit.sides(286f, 212f, sky, newcomer = false))
        assertNull(NearbyFit.sides(387f, 100f, sky, newcomer = false))
        assertNull(NearbyFit.sides(387f, 130f, sky, newcomer = true))
        assertEquals(5, NearbyFit.sides(387f, 436f, sky, newcomer = false)!!.rows)
    }

    @Test
    fun anEstimateIsNeverNow() {
        TestStrings.install()
        assertEquals("now", NearbyBoard.minutesWords(0, live = true))
        assertEquals("6 min", NearbyBoard.minutesWords(6, live = true))
        assertEquals("~1 min", NearbyBoard.minutesWords(0, live = false))
        assertEquals("~6 min", NearbyBoard.minutesWords(6, live = false))
        TestStrings.install("values-zh")
        try {
            assertEquals("约 1 分钟", NearbyBoard.minutesWords(0, live = false))
        } finally {
            TestStrings.install()
        }
    }
}
