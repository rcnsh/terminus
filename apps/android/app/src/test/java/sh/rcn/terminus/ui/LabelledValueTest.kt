package sh.rcn.terminus.ui

import androidx.compose.ui.text.font.FontWeight
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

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
    fun rowsThatShareACardAllGoUnderWhenOneDoesNotFit() {
        val reminders = RowWidths(label = 150, value = 130)
        val location = RowWidths(label = 100, value = 130)
        assertFalse("location alone fits", ValueFit().under(276, 12, location.label, location.value))
        assertTrue("the longer one last", SharedFit(ValueFit(), listOf(location, reminders)).under(276, 12))
        val fit = ValueFit()
        assertTrue("the longer one first", SharedFit(fit, listOf(reminders, location)).under(276, 12))
        assertTrue("one turned on, still under", SharedFit(fit, listOf(RowWidths(150, 40), location)).under(276, 12))
        assertFalse("all beside when all fit", SharedFit(ValueFit(), listOf(RowWidths(150, 40), location)).under(276, 12))
    }

    @Test
    fun twoButtonsThatDoNotFitBesideTheirNameTakeBothRowsUnder() {
        val (askOnly, both) = RowWidths(150, 105) to RowWidths(150, 105 + 8 + 118)
        val location = RowWidths(100, 111)
        assertFalse("one button each", SharedFit(ValueFit(), listOf(askOnly, location)).under(276, 12))
        assertTrue("both buttons at 360 dp", SharedFit(ValueFit(), listOf(both, location)).under(276, 12))
        assertFalse("both on a wide screen", SharedFit(ValueFit(), listOf(both, location)).under(560, 12))
    }

    @Test
    fun aScreenReaderHearsTheNameAndTheValueOnceEach() {
        assertEquals("Language and time, Follow this phone", spokenRow("Language and time", "Follow this phone"))
        assertEquals("宿舍, 校外, 你的车站：UTown。", spokenRow("宿舍", "校外", "你的车站：UTown。"))
        assertEquals("Send feedback", spokenRow("Send feedback", null))
        assertEquals("Residence", spokenRow("Residence", ""))
    }

    @Test
    fun choicesAreMeasuredAsIfEachWereChosenSoChoosingOneMovesNothing() {
        val widths =
            choiceWidths(listOf("Slow", "Normal", "Fast")) { text, weight -> text.length * 10 + if (weight > FontWeight.Normal) 2 else 0 }
        assertEquals(listOf(42, 62, 42), widths)
        assertFalse("one that fits until it is chosen", sharesRow(183, widths))
    }

    @Test
    fun choicesShareARowOnlyWhenEachFitsItsShare() {
        assertTrue(sharesRow(300, listOf(60, 100, 40)))
        assertFalse(sharesRow(300, listOf(60, 101, 40)))
    }
}
