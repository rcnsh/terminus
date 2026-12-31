package sh.rcn.terminus.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource.Companion.UserInput
import androidx.compose.ui.unit.Velocity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OneSwipeTest {
    private class Screen(var stop: Float, private val stops: Float) {
        var section = 0f
        val flung = mutableListOf<Float>()
        private val usual = object : NestedScrollConnection {}
        val swipe =
            OneSwipe(usual, { section != 0f }) { velocity ->
                flung += velocity
                section = 0f
            }

        fun drag(vararg moves: Float) {
            swipe.begin()
            for (x in moves) {
                val left = x - swipe.onPreScroll(Offset(x, 0f), UserInput).x
                val next = (stop - left).coerceIn(0f, stops)
                val used = stop - next
                stop = next
                section += left - used - swipe.onPostScroll(Offset(used, 0f), Offset(left - used, 0f), UserInput).x
            }
        }

        fun lift(velocity: Float) = runBlocking { swipe.onPreFling(Velocity(velocity, 0f)).x }
    }

    @Test
    fun aSwipeWithAStopThatWayNeverMovesTheSection() {
        val at = Screen(stop = 60f, stops = 300f)
        at.drag(40f, 40f, 40f)
        assertEquals("the stop goes as far as it can", 0f, at.stop)
        assertEquals("and the rest is not passed on", 0f, at.section)
        assertFalse(at.swipe.movesPages)
        assertEquals("the stops settle themselves", 0f, at.lift(900f))
        assertTrue(at.flung.isEmpty())
    }

    @Test
    fun aSwipePastTheLastStopMovesTheSectionAndKeepsItsSpeed() {
        val at = Screen(stop = 300f, stops = 300f)
        at.drag(-40f, -40f)
        assertEquals(-80f, at.section)
        assertTrue(at.swipe.movesPages)
        assertEquals("the stops get none of the flick", -900f, at.lift(-900f))
        assertEquals(listOf(-900f), at.flung)
        assertFalse(at.swipe.movesPages)
    }

    @Test
    fun aFirstMoveTooSmallToShowNeverHoldsTheSwipeForTheStop() {
        val at = Screen(stop = 300f, stops = 300f)
        at.swipe.begin()
        assertEquals(0f, at.swipe.onPostScroll(Offset(-0.3f, 0f), Offset.Zero, UserInput).x)
        assertEquals("the section takes the rest", 0f, at.swipe.onPostScroll(Offset.Zero, Offset(-20f, 0f), UserInput).x)
        assertTrue(at.swipe.movesPages)
    }

    @Test
    fun turningBackInASectionSwipeNeverMovesTheStop() {
        val at = Screen(stop = 0f, stops = 300f)
        at.drag(40f, 40f, -30f, -200f)
        assertEquals(0f, at.stop)
        assertTrue(at.swipe.movesPages)
    }

    @Test
    fun theNextSwipeChoosesAgain() {
        val at = Screen(stop = 0f, stops = 300f)
        at.drag(40f)
        at.lift(0f)
        at.drag(-40f)
        assertEquals(40f, at.stop)
        assertFalse(at.swipe.movesPages)
        at.drag(40f)
        assertEquals("a swipe that never lifted does not hold the next one", 0f, at.stop)
        at.drag(40f)
        assertTrue(at.swipe.movesPages)
    }

    @Test
    fun aPageThatSettledAFractionOfAPixelOffIsNotMidSwipe() {
        assertFalse(betweenPages(0f))
        assertFalse(betweenPages(-0.5f / 1080))
        assertTrue(betweenPages(0.05f))
        assertTrue(betweenPages(-0.4f))
    }
}
