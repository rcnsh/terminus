package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WidthsTest {
    @Test
    fun revealTheChipBeforeTheFadeAndKeepVisibleChipsStill() {
        assertEquals(47, chipOffset(0, 200, 32, 140, 75))
        assertEquals(47, chipOffset(47, 200, 32, 140, 75))
        assertEquals(10, chipOffset(400, 200, 32, 10, 75))
        assertEquals(0, chipOffset(100, 200, 32, 0, 75))
        assertEquals(300, chipOffset(0, 200, 32, 300, 195))
    }

    @Test
    fun fromSixHundredIsMedium() {
        for (dp in listOf(600f, 618f, 673f, 799f)) assertEquals(Width.Medium, Widths.of(dp))
    }

    @Test
    fun theRailComesWithMedium() {
        assertFalse(Widths.of(599f).rail)
        assertTrue(Widths.of(600f).rail)
        assertTrue(Widths.of(1280f).rail)
    }

    @Test
    fun theMapSheetFloatsFromSevenHundred() {
        assertFalse(Widths.floatingSheet(699f))
        assertTrue(Widths.floatingSheet(700f))
        assertTrue(Widths.floatingSheet(1280f))
    }

    @Test
    fun nowWidensItsColumnOnlyWhenWideWithADay() {
        assertEquals(560f, Widths.nowColumn(412f, day = true))
        assertEquals(560f, Widths.nowColumn(700f, day = true))
        assertEquals(1040f, Widths.nowColumn(800f, day = true))
        assertEquals(560f, Widths.nowColumn(1280f, day = false))
    }

    @Test
    fun sheetsKeepToTheColumnFromMedium() {
        assertEquals(412f, Widths.sheetMax(412f))
        assertEquals(560f, Widths.sheetMax(600f))
        assertEquals(560f, Widths.sheetMax(1280f))
    }

    @Test
    fun underFiveHundredTallIsShort() {
        for (dp in listOf(412f, 360f, 499.9f)) assertTrue(Widths.short(dp))
        for (dp in listOf(500f, 915f, 800f, 1280f)) assertFalse(Widths.short(dp))
    }

    @Test
    fun noticesGoUnderTheCardWhenShort() {
        assertEquals(Notices.UnderCard, Widths.notices(412f))
        assertEquals(Notices.AboveChips, Widths.notices(915f))
        assertEquals(Notices.AboveChips, Widths.notices(0f))
    }

    @Test
    fun aPhoneStaysUprightAndATabletTurns() {
        for (dp in listOf(412, 360, 599)) assertTrue(Widths.upright(dp))
        for (dp in listOf(600, 701, 800, 0)) assertFalse(Widths.upright(dp))
    }
}
