package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TileFitTest {
    private val breaksAnywhere = { text: String, room: Int ->
        val ends = mutableListOf<Int>()
        while ((ends.lastOrNull() ?: 0) < text.length) {
            val from = ends.lastOrNull() ?: 0
            val most = minOf(from + room, text.length)
            ends += (most downTo from + 1).firstOrNull { keepsWords(text, listOf(it)) } ?: most
        }
        ends
    }

    private fun fits(text: String, lines: Int, room: Int) = allFit(listOf(text), lines, room, breaksAnywhere)

    @Test
    fun aNameFitsInTheLinesItTakes() {
        val name = "Prince George's Park (PGP)"
        assertEquals(listOf(26 to 1, 16 to 2, 10 to 3), listOf(26, 16, 10).map { it to breaksAnywhere(name, it).size })
        assertTrue(fits(name, 2, 16))
        assertFalse(fits(name, 1, 16))
    }

    @Test
    fun aNameWithAWordWiderThanItsTileDoesNotFit() {
        assertFalse(fits("Prince George's Park (PGP)", 9, 7))
        assertFalse(allFit(listOf("Eusoff Hall", "Residential College 4"), 3, 10, breaksAnywhere))
    }

    @Test
    fun chineseWrapsBetweenItsCharactersButNotInsideAWordOrANumber() {
        assertTrue(fits("校外，或我自己选车站", 3, 6))
        assertFalse(fits("校外，或我自己选车站", 1, 6))
        assertTrue(fits("全部 15 个宿舍和学院", 3, 6))
        assertTrue(fits("住在 Eusoff 宿舍 1234", 4, 7))
        assertFalse(fits("住在 Eusoff 宿舍", 9, 5))
        assertFalse(fits("宿舍 1234567", 9, 5))
    }

    @Test
    fun aWalkBreaksOnlyAfterTheStop() {
        val walk = walkLine("PGP Foyer", unbroken("3 min walk"))
        assertTrue(fits(walk, 2, 12))
        assertFalse(fits(walk, 9, 9))
        assertEquals("PGP Foyer · 步\u2060行\u00a03\u00a0分\u2060钟", walkLine("PGP Foyer", unbroken("步行 3 分钟")))
    }

    @Test
    fun oneTextTooLongForItsLinesIsEnoughForOneColumn() {
        assertTrue(allFit(listOf("Eusoff Hall", "Kent Ridge Hall"), 2, 11, breaksAnywhere))
        assertFalse(allFit(listOf("Eusoff Hall", "College of Alice & Peter Tan"), 2, 11, breaksAnywhere))
    }
}
