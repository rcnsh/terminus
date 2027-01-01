package sh.rcn.terminus.ui

import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.input.key.Key
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WherePickerTest {
    private val picked = "Information Systems and Analytics Teaching Lab 1 (ISA T-Lab 1)"

    private fun press(key: Key, shift: Boolean = false): Pair<Boolean, List<FocusDirection>> {
        val moves = mutableListOf<FocusDirection>()
        return oneLineKey(key, shift) { moves += it } to moves
    }

    @Test
    fun tabLeavesTheFieldAndIsNeverTyped() {
        assertEquals(true to listOf(FocusDirection.Next), press(Key.Tab))
        assertEquals(true to listOf(FocusDirection.Previous), press(Key.Tab, shift = true))
    }

    @Test
    fun enterTypesNothingAndStays() {
        for (key in listOf(Key.Enter, Key.NumPadEnter)) assertEquals(true to emptyList<FocusDirection>(), press(key))
    }

    @Test
    fun otherKeysAreTheFieldsOwn() {
        for (key in listOf(Key.A, Key.Spacebar, Key.Backspace, Key.DirectionDown)) assertFalse(press(key).first)
    }

    @Test
    fun aPastedTabOrLineBreakLeavesThePickedPlace() {
        for (pasted in listOf("\t", "\n", "\r\n")) assertEquals(picked, onOneLine(picked + pasted))
        assertEquals("UTown", onOneLine("UTown"))
    }

    @Test
    fun wherePickerUsesBoth() {
        val field =
            File("src/main/java/sh/rcn/terminus/ui/Pickers.kt")
                .readText()
                .substringAfter("fun WherePicker(")
                .substringBefore("supportingText?.invoke()")
        assertTrue("val typed = onOneLine(it)" in field)
        assertTrue("onPreviewKeyEvent { event ->" in field)
        assertTrue("oneLineKey(event.key, event.isShiftPressed)" in field)
        assertTrue("focus.moveFocus(it)" in field)
    }
}
