package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.ui.MapAim
import sh.rcn.terminus.ui.MapSheet
import sh.rcn.terminus.ui.MapViewModel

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

    private val MapViewModel.ui
        get() = state.value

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
