package sh.rcn.terminus.ui

import androidx.compose.runtime.saveable.SaverScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Target

class TripEditTest {
    private val com3 = Target.Code("COM3", "COM 3")
    private val gym = Target.SavedPlace("gym")

    @Test
    fun elsewhereOpensOnToAndAStartChosenFirstReturnsToIt() {
        val opened = TripEdit().elsewhere(null)
        assertEquals(TripEdit(open = true, end = TripEnd.To, choosingTo = true), opened)
        val start = opened.tapFrom(null)
        assertEquals(TripEnd.From, start.end)
        val picked = start.picked(com3)
        assertTrue(picked.open)
        assertEquals(TripEnd.To, picked.end)
        assertEquals("shown before there is a search", com3, picked.startShown(null))
        assertNull("back to automatic", picked.tapFrom(null).picked(null).startShown(null))
        assertFalse(picked.elsewhere(null).open)
    }

    @Test
    fun aStartChangedOverACardClosesThePicker() {
        val editing = TripEdit().tapFrom(gym)
        assertEquals(TripEdit(open = true, end = TripEnd.From, choosingTo = false, from = gym), editing)
        assertEquals("the card's own until it changes", gym, editing.startShown(gym))
        assertFalse(editing.picked(com3).open)
        assertFalse(editing.tapFrom(gym).open)
    }

    @Test
    fun changeOpensOnTheStartOfTheTripOnScreenAndClosesAgain() {
        val editing = TripEdit().changeStart(null)
        assertEquals(TripEdit(open = true, end = TripEnd.From, choosingTo = false), editing)
        assertFalse(editing.changeStart(null).open)
        assertFalse(editing.picked(com3).open)
        assertEquals("Elsewhere gives way to it", editing, TripEdit().elsewhere(gym).changeStart(null))
    }

    @Test
    fun aClosedPickerForgetsAStartThatWasNeverUsed() {
        val left = TripEdit().elsewhere(null).tapFrom(null).picked(com3).closed()
        assertNull(left.startShown(null))
        assertNull(left.elsewhere(null).from)
    }

    @Test
    fun backLeavesTheStartBeforeThePicker() {
        val start = TripEdit().elsewhere(null).tapFrom(null)
        assertEquals(TripEnd.To, start.back().end)
        assertTrue(start.back().open)
        assertFalse(start.back().back().open)
    }

    @Test
    fun aHalfMadeSearchIsKept() {
        for (from in listOf(null, com3, gym)) {
            val edit = TripEdit(open = true, end = TripEnd.From, choosingTo = true, from = from)
            val saved = with(TripEdit.Saver) { SaverScope { true }.save(edit) }!!
            assertEquals(edit, TripEdit.Saver.restore(saved))
        }
    }
}
