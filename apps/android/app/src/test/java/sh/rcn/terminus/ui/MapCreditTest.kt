package sh.rcn.terminus.ui

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

class MapCreditTest {
    private fun lift(sheet: Int, height: Int = 800) = creditLift(height, top = 100, inset = 80, sheet, room = 56)

    @Test
    fun theCreditSitsOnTheOpenSheetAndUnderTheChips() {
        assertEquals("no sheet", 0, lift(0))
        assertEquals("its foot is behind the tabs already", 220, lift(300))
        assertEquals("a sheet that leaves no room", 164, lift(380, height = 400))
        assertEquals("nothing left at all", 0, lift(200, height = 200))
    }

    @Test
    fun theSheetLeavesTheCreditRoomInAShortWindow() {
        assertEquals("a phone", 480.dp, sheetMax(clear = 750.dp, inset = 48.dp))
        assertEquals("a short window", 312.dp, sheetMax(clear = 400.dp, inset = 48.dp))
        assertEquals("the buses come before the credit", 288.dp, sheetMax(clear = 330.dp, inset = 48.dp))
        assertEquals("all there is", 198.dp, sheetMax(clear = 198.dp, inset = 48.dp))
    }
}
