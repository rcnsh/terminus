package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Test

class SkeletonLeavesTest {
    private fun after(shown: Boolean, came: Boolean = true, still: Boolean = false) =
        SkeletonLeaves().run {
            leaving(waiting = true, came = false, still)
            this.shown = shown
            this to leaving(waiting = false, came, still)
        }

    @Test
    fun aSkeletonOnScreenLeavesBeforeTheCard() {
        val (skeleton, leaving) = after(shown = true)
        assertEquals(true, leaving)
        assertEquals("still leaving", true, skeleton.leaving(waiting = false, came = true, still = false))
        skeleton.shown = false
        skeleton.gone()
        assertEquals("gone", false, skeleton.leaving(waiting = false, came = true, still = false))
    }

    @Test
    fun aCardThatNeverWaitedComesAtOnce() {
        assertEquals("before the bars showed", false, after(shown = false).second)
        assertEquals("animations off", false, after(shown = true, still = true).second)
        assertEquals("kept from last time", false, SkeletonLeaves().leaving(waiting = false, came = true, still = false))
    }

    @Test
    fun aFailedLoadSaysSoAtOnce() {
        assertEquals(false, after(shown = true, came = false).second)
    }

    @Test
    fun anotherPlaceBringsTheBarsBack() {
        val (skeleton) = after(shown = true)
        assertEquals(false, skeleton.leaving(waiting = true, came = false, still = false))
    }
}
