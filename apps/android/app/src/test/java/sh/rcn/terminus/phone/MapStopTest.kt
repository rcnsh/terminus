package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.MapStop
import sh.rcn.terminus.R
import sh.rcn.terminus.StopSummary
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.splitBoard
import sh.rcn.terminus.ui.BusStatus
import sh.rcn.terminus.ui.MapAim
import sh.rcn.terminus.ui.MapSheet
import sh.rcn.terminus.ui.MapViewModel
import sh.rcn.terminus.ui.boardNote
import sh.rcn.terminus.ui.isLost
import sh.rcn.terminus.ui.summaryNote
import sh.rcn.terminus.ui.words

class MapStopTest {
    private val board =
        """{"stop": {"code": "COM3", "name": "COM 3"}, "board": [{"svc": "D2", "etaS": 120, "quality": "live", "later": [], "next": true}], "available": true}"""

    private fun map(test: StopsPhone.(MapViewModel) -> Unit) = phone {
        val map = MapViewModel(app)
        try {
            test(map)
        } finally {
            close(map)
        }
    }

    private fun StopsPhone.gets(map: MapViewModel, status: Int, json: String) {
        opens { map.refreshBoard() }
        answer(asked("/api/arrivals").single(), status, json)
    }

    @Test
    fun theOpenStopTappedAgainKeepsItsTimesAndTheBusItCameFrom() = map { map ->
        val bus = MapSheet.Bus("b1")
        map.showStop("COM3", bus)
        gets(map, 200, board)
        map.openStop("COM3")
        assertEquals(listOf("D2" to true), map.state.value.board?.rows?.map { it.svc to it.next })
        assertEquals(MapSheet.Stop("COM3", bus), map.state.value.sheet)
    }

    @Test
    fun anotherStopTappedStartsWithNoTimes() = map { map ->
        map.openStop("COM3")
        gets(map, 200, board)
        map.openStop("UTOWN")
        assertNull(map.state.value.board)
        assertEquals(MapSheet.Stop("UTOWN"), map.state.value.sheet)
    }

    @Test
    fun aMapThatFailedHasNotFailedAgainWhileItIsAskedForAgain() = map { map ->
        fun offline() {
            while (Net.open().isNotEmpty()) {
                Net.open().first().disconnect()
                Net.settle()
            }
        }
        repeat(2) {
            map.open(dark = false, zh = false)
            Net.settle()
            assertFalse("asked for, not answered", map.state.value.failed)
            offline()
            assertTrue(map.state.value.failed)
        }
    }

    @Test
    fun anOldEmptyListOfBusesDoesNotSayNoneAreRunning() = map { map ->
        val bus = """{"id": "b1", "lat": 1.3, "lon": 103.77}"""
        map.choose("D1")
        for ((available, stale, buses, says) in
            listOf(
                listOf(true, false, "", BusStatus.NoneRunning),
                listOf(true, true, "", BusStatus.Old),
                listOf(true, true, bus, BusStatus.Running(1)),
                listOf(false, false, "", BusStatus.Unavailable),
            )) {
            opens { map.refreshBuses() }
            answer(
                asked("/api/buses").single(),
                200,
                """{"svc": "D1", "available": $available, "stale": $stale, "buses": [$buses]}""",
            )
            assertEquals(says, map.ui.busStatus)
            assertEquals("the words below a count", stale == true && buses == bus, map.ui.busesStale)
        }
    }

    private val MapViewModel.ui
        get() = state.value

    private val com3 = MapStop("COM3", "COM 3", 1.2949, 103.7737, listOf("D1", "D2"))

    private fun summary(map: MapViewModel) =
        StopSummary.of(com3, map.ui.board, null, following = false, isLost(map.ui)).words(summaryNote(map.ui), stopped = null).shown

    @Test
    fun timesThatCouldNotBeRefreshedGoUntilTheyCanBe() = map { map ->
        val failures =
            listOf<Pair<Int, (FakeConn) -> Unit>>(
                R.string.map_times_need_connection to { it.disconnect() },
                R.string.map_times_failed to { answer(it, 503, "{}") },
                R.string.map_times_failed to { answer(it, 200, "<html>") },
            )
        map.openStop("COM3")
        try {
            for (language in listOf("values", "values-zh")) {
                TestStrings.install(language)
                for ((says, fail) in failures) {
                    gets(map, 200, board)
                    assertTrue(summary(map), "2" in summary(map))
                    opens { map.refreshBoard() }
                    fail(asked("/api/arrivals").single())
                    Net.settle()
                    assertEquals(L.s(R.string.pull_failed), summary(map))
                    assertEquals("the open sheet says why", says, boardNote(map.ui))
                }
                gets(map, 200, board)
                assertNull(boardNote(map.ui))
                assertTrue(summary(map), "2" in summary(map))
            }
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun theOpenListOfAStopKeepsWhenAClosedServiceStartsWhateverFails() = map { map ->
        val off = """"offHours": [{"from": "2026-10-07T15:00:00.000Z", "until": "2126-10-07T23:15:00.000Z"}]"""
        val rows =
            """{"svc": "D2", "etaS": null, "quality": "scheduled", $off}, {"svc": "D1", "etaS": 120, "quality": "live", "next": true}"""
        val words =
            """{"from": "2026-10-07T15:00:00.000Z", "title": "1 service starts later", "days": [{"label": "Later", "until": null}]}"""
        val starts = """{"heading": "Service starts", "words": [$words]}"""
        map.openStop("COM3")
        gets(map, 200, """{"stop": {"code": "COM3"}, "board": [$rows], "starts": $starts, "available": true}""")
        val failures =
            listOf<Pair<Int, (FakeConn) -> Unit>>(
                R.string.map_times_need_connection to { it.disconnect() },
                R.string.map_times_failed to { answer(it, 503, "{}") },
                R.string.map_times_failed to { answer(it, 200, "<html>") },
            )
        for ((says, fail) in failures) {
            opens { map.refreshBoard() }
            fail(asked("/api/arrivals").single())
            Net.settle()
            assertEquals(says, boardNote(map.ui))
            val kept = map.ui.board!!
            assertEquals(listOf("D2"), splitBoard(kept.rows, System.currentTimeMillis()).stopped.map { it.svc })
            assertEquals("Service starts", kept.starts?.heading)
            assertEquals("the other’s old time is gone", L.s(R.string.pull_failed), summary(map))
        }
    }

    @Test
    fun anAnswerThatFailsAfterAnotherStopWasOpenedSaysNothingAboutThatOne() = map { map ->
        for (fail in listOf<(FakeConn) -> Unit>({ it.disconnect() }, { answer(it, 503, "{}") }, { answer(it, 200, board) })) {
            map.openStop("COM3")
            opens { map.refreshBoard() }
            val late = asked("/api/arrivals").single()
            map.openStop("UTOWN")
            fail(late)
            Net.settle()
            assertEquals(R.string.refreshing, boardNote(map.ui))
            assertNull(map.ui.board)
        }
    }

    @Test
    fun timesKeptSinceTheLastAnswerAreAged() = map { map ->
        map.openStop("COM3")
        gets(map, 200, board)
        val kept = map.ui.board!!
        assertEquals("live", kept.aged(kept.gotMs!! + 15_000).rows.single().quality)
        val old = kept.aged(kept.gotMs!! + 60_000).rows.single()
        assertEquals("stale" to 60, old.quality to old.etaS)
    }

    @Test
    fun aServiceChosenWithAStopOpenFoldsItsSheetAndAimsAtTheLine() = map { map ->
        map.openStop("COM3")
        map.unfold(true)
        assertEquals(MapSheet.Stop("COM3", open = true), map.ui.sheet)
        map.choose("D2")
        assertEquals(MapSheet.Stop("COM3", line = true), map.ui.sheet)
        assertEquals("D2", (map.ui.aim as MapAim.Line).svc)
        map.unfold(true)
        map.unfold(false)
        assertEquals(MapSheet.Stop("COM3", line = true), map.ui.sheet)
        map.choose("D2")
        assertEquals(MapSheet.Stop("COM3"), map.ui.sheet)
        assertEquals("COM3", (map.ui.aim as MapAim.Stop).code)
    }

    @Test
    fun everySelectionIsANewAimAndARidersOwnMoveEndsIt() = map { map ->
        val turns = mutableListOf<Int>()
        fun aimed() = turns.add(map.ui.aim!!.turn)
        map.openStop("COM3")
        aimed()
        map.openStop("COM3")
        aimed()
        for (svc in listOf("D1", "A2", "D2")) {
            map.choose(svc)
            aimed()
        }
        assertEquals("each one takes over from the last", turns.sorted().distinct(), turns)
        assertEquals("D2", (map.ui.aim as MapAim.Line).svc)
        map.movedByHand()
        assertNull(map.ui.aim)
        gets(map, 200, board)
        assertNull("arrivals do not bring it back", map.ui.aim)
        map.unfold(true)
        assertNull(map.ui.aim)
        map.openStop("UTOWN")
        assertEquals("UTOWN", (map.ui.aim as MapAim.Stop).code)
    }

    @Test
    fun aClosedSheetLeavesTheMapWhereItIsButKeepsAChosenLine() = map { map ->
        map.openStop("COM3")
        map.closeSheet()
        assertNull(map.ui.aim)
        map.openStop("COM3")
        map.choose("D2")
        map.closeSheet()
        assertEquals("D2", (map.ui.aim as MapAim.Line).svc)
    }

    @Test
    fun unfoldingAsksForNothingMore() = map { map ->
        map.openStop("COM3")
        gets(map, 200, board)
        map.unfold(true)
        map.unfold(false)
        assertEquals("none beyond the first", 0, asked("/api/arrivals").size)
        assertEquals(0, asked("/api/buses").size)
        assertEquals(listOf("D2"), map.ui.board?.rows?.map { it.svc })
    }
}
