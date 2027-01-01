package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TileFitTest {
    private val width = { text: String -> text.length }

    private fun lines(room: Int) = linesOf("Prince George's Park (PGP)", room, width)

    @Test
    fun aNameTakesTheLinesItsWordsNeed() {
        assertEquals(1, lines(26))
        assertEquals(2, lines(15))
        assertEquals(3, lines(10))
    }

    @Test
    fun aNameWithAWordWiderThanItsTileDoesNotFit() {
        assertNull(lines(7))
        assertFalse(allFit(listOf("Eusoff Hall", "Residential College 4"), 3, 10, width))
    }

    @Test
    fun aWalkBreaksOnlyAfterTheStop() {
        val walk = "PGP Foyer · 3\u00a0min\u00a0walk"
        assertEquals(2, linesOf(walk, 11, width))
        assertNull(linesOf(walk, 9, width))
    }

    @Test
    fun oneTextTooLongForItsLinesIsEnoughForOneColumn() {
        assertTrue(allFit(listOf("Eusoff Hall", "Kent Ridge Hall"), 2, 10, width))
        assertFalse(allFit(listOf("Eusoff Hall", "College of Alice & Peter Tan"), 2, 10, width))
    }
}
