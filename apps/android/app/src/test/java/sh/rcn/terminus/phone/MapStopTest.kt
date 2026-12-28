package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.ui.MapSheet
import sh.rcn.terminus.ui.MapViewModel

class MapStopTest {
    private val board =
        """{"stop": {"code": "COM3", "name": "COM 3"}, "board": [{"svc": "D2", "etaS": 120, "quality": "live", "later": []}], "available": true}"""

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
        assertEquals(listOf("D2"), map.state.value.board?.rows?.map { it.svc })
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
}
