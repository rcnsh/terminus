package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.FakePrefs

class LabelledValueTest {
    private fun under(label: Int, value: Int, room: Int = 276) = ValueFit().under(room, gap = 12, label = label, value = value)

    @Test
    fun aValueThatFitsStaysBesideItsName() {
        assertFalse(under(label = 130, value = 120))
        assertFalse("to the last pixel", under(label = 130, value = 134))
    }

    @Test
    fun aValueThatDoesNotFitGoesUnderItsName() {
        assertTrue("one pixel over", under(label = 130, value = 135))
        assertTrue("a long name leaves no room", under(label = 270, value = 10))
    }

    @Test
    fun aRowWithNoValueNeverStacks() {
        assertFalse(under(label = 400, value = 0))
    }

    @Test
    fun aRowThatStackedStaysStackedWhileItsValueChanges() {
        val fit = ValueFit()
        assertFalse(fit.under(276, 12, 130, 100))
        assertTrue(fit.under(276, 12, 130, 200))
        assertTrue("a shorter value", fit.under(276, 12, 130, 100))
        assertFalse("a wider window", fit.under(700, 12, 130, 200))
        assertTrue("and back", fit.under(276, 12, 130, 200))
    }

    @Test
    fun aRowWaitingForItsValueTakesTheShapeItLastHadAtThisTextSize() {
        val look = "3.0/2.0/en-SG,zh-Hans-SG"
        val prefs = FakePrefs()
        val stacked = RowShape(look, 678, under = true, height = 238)
        RowShapes(prefs).keep("Trips", stacked)
        assertEquals(stacked, RowShapes(prefs).last("Trips", look))
        assertNull("another text size", RowShapes(prefs).last("Trips", "3.0/1.0/en-SG,zh-Hans-SG"))
        assertNull("another row", RowShapes(prefs).last("Devices", look))
        val beside = stacked.copy(under = false, height = 108)
        RowShapes(prefs).keep("Trips", beside)
        assertEquals(beside, RowShapes(prefs).last("Trips", look))
    }

    @Test
    fun aShapeThatCannotBeReadIsNoShape() {
        for (kept in listOf(null, "", "678", "678,238,true", "x,238,true,look")) assertNull(kept, RowShape.of(kept, "look"))
    }

    @Test
    fun aScreenReaderHearsTheNameAndTheValueOnceEach() {
        assertEquals("Language and time, Follow this phone", spokenRow("Language and time", "Follow this phone"))
        assertEquals("宿舍, 校外, 你的车站：UTown。", spokenRow("宿舍", "校外", "你的车站：UTown。"))
        assertEquals("Send feedback", spokenRow("Send feedback", null))
        assertEquals("Residence", spokenRow("Residence", ""))
    }

    @Test
    fun choicesShareARowOnlyWhenEachFitsItsShare() {
        assertTrue(sharesRow(300, listOf(60, 100, 40)))
        assertFalse(sharesRow(300, listOf(60, 101, 40)))
    }
}
