package sh.rcn.terminus.ui

import androidx.compose.runtime.saveable.SaverScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionDialogTest {
    private val closedWithBack = PermissionDialog().asked(rationale = false).paused().answered(allowed = false, rationale = false)

    @Test
    fun theFirstDialogClosedWithoutAnAnswerIsAskedAgain() {
        assertFalse(closedWithBack.blocked)
        assertFalse(closedWithBack.asking)
    }

    @Test
    fun aRefusalAndroidWouldExplainIsAskedAgainAndTheNextOneIsNot() {
        val refused = PermissionDialog().asked(rationale = false).paused().answered(allowed = false, rationale = true)
        assertFalse(refused.blocked)
        assertTrue(refused.asked(rationale = true).paused().answered(allowed = false, rationale = false).blocked)
    }

    @Test
    fun anAskThatBringsUpNoDialogIsBlocked() {
        assertTrue(PermissionDialog().asked(rationale = false).answered(allowed = false, rationale = false).blocked)
    }

    @Test
    fun aSecondAskLeftUnansweredIsBlockedSoTheButtonNeverDoesNothingTwice() {
        assertTrue(closedWithBack.asked(rationale = false).paused().answered(allowed = false, rationale = false).blocked)
    }

    @Test
    fun onlyAnAndroidBlockCarriesOverToAnotherScreen() {
        assertFalse(closedWithBack.asked(false).paused().answered(false, false).confirmedBlocked)
        assertTrue(PermissionDialog().asked(true).paused().answered(false, false).confirmedBlocked)
        assertTrue(PermissionDialog().asked(false).answered(false, false).confirmedBlocked)
        assertFalse(PermissionDialog().asked(false).answered(true, false).confirmedBlocked)
    }

    @Test
    fun returningFromTheDialogKeepsLocalAndSharedBlocksUntilPermissionChanges() {
        val twice = closedWithBack.asked(false).paused().answered(false, false)
        assertTrue(twice.rechecked(false, false, known = false).blocked)
        assertFalse(twice.rechecked(true, false, known = false).blocked)
        val shared = PermissionDialog().rechecked(false, false, known = true)
        assertTrue(shared.blocked)
        assertFalse(shared.rechecked(false, true, known = true).blocked)
        assertFalse(shared.rechecked(false, false, known = false).blocked)
    }

    @Test
    fun allowingIsNeverBlocked() {
        assertFalse(closedWithBack.asked(rationale = false).paused().answered(allowed = true, rationale = false).blocked)
        assertFalse(PermissionDialog().asked(rationale = false).answered(allowed = true, rationale = false).blocked)
    }

    @Test
    fun onlyAPauseDuringAnAskCountsAsTheDialogAndEachAskStartsOver() {
        assertEquals(PermissionDialog(), PermissionDialog().paused())
        assertTrue(closedWithBack.shown)
        assertFalse(closedWithBack.asked(rationale = false).shown)
    }

    @Test
    fun itIsKeptAsItWas() {
        val kept = with(PermissionDialog.Saver) { SaverScope { true }.save(closedWithBack) }
        assertEquals(closedWithBack, PermissionDialog.Saver.restore(kept!!))
    }
}
