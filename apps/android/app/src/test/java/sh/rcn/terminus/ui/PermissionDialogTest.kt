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
    fun aPromptClosedWithBackIsAskedAgainHoweverOftenItIsClosed() {
        var dialog = PermissionDialog()
        repeat(6) {
            dialog = dialog.asked(rationale = false).paused().answered(allowed = false, rationale = false)
            assertFalse("closed ${it + 1} times", dialog.blocked)
        }
    }

    @Test
    fun aPromptClosedAfterOneRefusalIsAskedAgain() {
        val refused = PermissionDialog().asked(rationale = false).paused().answered(allowed = false, rationale = true)
        assertFalse(refused.asked(rationale = true).paused().answered(allowed = false, rationale = true).blocked)
    }

    @Test
    fun aPromptAndroidHasBlockedIsKnownAtTheFirstTapWithNothingSaved() {
        val afterBack = closedWithBack.rechecked(allowed = false, rationale = false, known = false)
        assertFalse(afterBack.blocked)
        assertTrue(afterBack.asked(rationale = false).answered(allowed = false, rationale = false).blocked)
    }

    @Test
    fun aSavedBlockHoldsUntilAndroidWouldAskAgainOrAllowsIt() {
        val saved = PermissionDialog().rechecked(allowed = false, rationale = false, known = true)
        assertTrue(saved.blocked)
        assertFalse(saved.rechecked(allowed = true, rationale = false, known = true).blocked)
        assertFalse(saved.rechecked(allowed = false, rationale = true, known = true).blocked)
        assertFalse(saved.rechecked(allowed = false, rationale = false, known = false).blocked)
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
        assertEquals(
            "a page drawn again starts its count again",
            closedWithBack.copy(unanswered = 0),
            PermissionDialog.Saver.restore(kept!!),
        )
    }
}
