package sh.rcn.terminus

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.ui.codeTyped

class PairCodeTest {
    private fun type(s: String, start: String = "") = s.fold(start) { code, c -> codeEdit(code, code + c) }

    @Test
    fun typingFillsTheBoxesOneByOne() {
        assertEquals("7", codeEdit("", "7"))
        assertEquals("7K", codeEdit("7", "7k"))
        assertEquals("7KQ2XM", type("7kq2xm"))
    }

    @Test
    fun typingPastTheLastBoxDoesNothing() {
        assertEquals("7KQ2XM", type("A", "7KQ2XM"))
    }

    @Test
    fun theCursorStaysAfterTheLastLetter() {
        fun after(before: String, now: String) = codeTyped(TextFieldValue(before), TextFieldValue(now, TextRange(now.length)))
        for ((before, now) in listOf("7K" to "7Kq", "" to "Your code is 7KQ2XM.", "7KQ2XM" to "7KQ2XMA", "7KQ" to "7K")) {
            val typed = after(before, now)
            assertEquals("$now over $before", TextRange(typed.text.length), typed.selection)
        }
    }

    @Test
    fun deletingStepsBack() {
        assertEquals("7KQ2X", codeEdit("7KQ2XM", "7KQ2X"))
        assertEquals("", codeEdit("7", ""))
    }

    @Test
    fun aPastedCodeSpreadsOverTheBoxes() {
        assertEquals("7KQ2XM", codeEdit("", "7KQ2XM"))
        assertEquals("7KQ2XM", codeEdit("", "7kq2xm"))
        assertEquals("7KQ2XM", codeEdit("", " 7KQ2XM\n"))
    }

    @Test
    fun aPastedCodeKeepsOnlyTheCodeFromAroundIt() {
        assertEquals("7KQ2XM", codeEdit("", "Your terminus code: 7KQ2XM"))
        assertEquals("7KQ2XM", codeEdit("", "Pair terminus with code 7KQ2XM. It works for 10 minutes."))
        assertEquals("7KQ2XM", codeEdit("", "Your code is 7KQ2XM within 10 minutes"))
        assertEquals("7KQ2XM", codeEdit("", "你的配对代码是 7KQ2XM。"))
    }

    @Test
    fun aCodePastedInPiecesOrSplitStillFits() {
        assertEquals("7KQ2XM", codeEdit("", "7KQ 2XM"))
        assertEquals("7KQ2XM", codeEdit("", "7KQ-2XM"))
        assertEquals("7KQ", codeEdit("", "7KQ"))
        assertEquals("7KQ2XM", codeEdit("7KQ", "7KQ2XM"))
    }

    @Test
    fun aPasteOverWhatWasTypedReplacesIt() {
        assertEquals("7KQ2XM", codeEdit("AB", "AB7KQ2XM"))
        assertEquals("7KQ2XM", codeEdit("ABCDEF", "ABCDEF7KQ2XM"))
    }
}
