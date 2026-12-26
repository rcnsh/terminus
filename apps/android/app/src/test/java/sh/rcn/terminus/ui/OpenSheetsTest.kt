package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.LiveBus
import sh.rcn.terminus.MapStop

class OpenSheetsTest {
    private val map = MapUi(campus = CampusMap(listOf(MapStop("PGP", "PGP", 1.29, 103.78, listOf("D2"))), emptyMap()))
    private val bus = map.copy(buses = listOf(LiveBus("b1", 1.29, 103.78, null, true, null, null)), sheet = MapSheet.Bus("b1"))

    @Test
    fun aClosedSheetKeepsWhatItShowedToSlideAwayWith() {
        val sheets = OpenSheets()
        assertTrue(sheets.follow(bus))
        assertFalse(sheets.follow(map))
        assertSame(bus, sheets.drawn)
    }

    @Test
    fun aBusOrStopThatIsNotThereOpensNothing() {
        val sheets = OpenSheets()
        assertFalse(sheets.follow(map.copy(sheet = MapSheet.Bus("gone"))))
        assertFalse(sheets.follow(map.copy(sheet = MapSheet.Stop("NOWHERE"))))
        assertEquals(0, sheets.opened)
    }

    @Test
    fun oneSheetInPlaceOfAnotherIsTheSameOpening() {
        val sheets = OpenSheets()
        sheets.follow(bus)
        sheets.follow(map.copy(sheet = MapSheet.Stop("PGP")))
        assertEquals(1, sheets.opened)
        sheets.follow(map)
        sheets.follow(bus)
        assertEquals(2, sheets.opened)
    }
}
