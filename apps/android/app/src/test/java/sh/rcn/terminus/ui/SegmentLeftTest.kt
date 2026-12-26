package sh.rcn.terminus.ui

import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.assertEquals
import org.junit.Test

class SegmentLeftTest {
    @Test
    fun theHighlightStartsAtTheLeftWhenReadingLeftToRight() {
        assertEquals(0f, segmentLeft(0f, 2, LayoutDirection.Ltr), 0f)
        assertEquals(1f, segmentLeft(1f, 2, LayoutDirection.Ltr), 0f)
    }

    @Test
    fun theHighlightStartsAtTheRightWhenReadingRightToLeft() {
        assertEquals(1f, segmentLeft(0f, 2, LayoutDirection.Rtl), 0f)
        assertEquals(0.75f, segmentLeft(0.25f, 2, LayoutDirection.Rtl), 0f)
        assertEquals(0f, segmentLeft(1f, 2, LayoutDirection.Rtl), 0f)
    }
}
