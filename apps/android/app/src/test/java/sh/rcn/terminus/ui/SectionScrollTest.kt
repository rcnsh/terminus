package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class SectionScrollTest {
    @Test
    fun eachPageStopsAtItsOwnBottomDuringASwipe() {
        assertEquals(0, sectionOffset(scroll = 900, top = 200, height = 1800, viewport = 800))
        assertEquals(900, sectionOffset(scroll = 900, top = 200, height = 600, viewport = 800))
        assertEquals(500, sectionOffset(scroll = 900, top = 200, height = 1000, viewport = 800))
        assertEquals(0, sectionOffset(scroll = 0, top = 200, height = 600, viewport = 800))
    }
}
