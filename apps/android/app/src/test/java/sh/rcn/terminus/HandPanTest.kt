package sh.rcn.terminus

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HandPanTest {
    private val hand = HandPan()

    @Test
    fun aDragEndsTheAim() {
        hand.touch()
        assertTrue(hand.endsAim(byGesture = true))
    }

    @Test
    fun aGestureLeftOverFromBeforeANewAimDoesNotEndIt() {
        hand.touch()
        hand.newAim()
        assertFalse(hand.endsAim(byGesture = true))
        hand.touch()
        assertTrue(hand.endsAim(byGesture = true))
    }

    @Test
    fun theMapMovingItselfUnderAFingerDoesNotEndTheAim() {
        hand.touch()
        assertFalse(hand.endsAim(byGesture = false))
    }
}
