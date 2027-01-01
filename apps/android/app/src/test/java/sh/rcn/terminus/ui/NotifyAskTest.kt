package sh.rcn.terminus.ui

import androidx.compose.runtime.saveable.SaverScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.LiveService

class NotifyAskTest {
    private val leave = LeaveAlerts.CHANNEL
    private val live = LiveService.CHANNEL
    private val notAllowed = NotifyStatus(permitted = false, appOn = false)
    private val allowed = NotifyStatus(permitted = true, appOn = true)

    private fun NotifyStatus.asks(promptBlocked: Boolean = false) = { channel: String -> access(channel, promptBlocked) }

    private fun afterPrompts(vararg rationaleAfter: Boolean): Boolean {
        var dialog = PermissionDialog()
        var rationale = false
        for (after in rationaleAfter) {
            dialog = dialog.asked(rationale).paused().answered(allowed = false, rationale = after)
            rationale = after
        }
        return dialog.blocked
    }

    @Test
    fun androidIsAskedUntilItWouldNoLongerShowThePrompt() {
        assertEquals("never asked", NotifyAccess.Ask, notAllowed.access(leave, afterPrompts()))
        assertEquals("closed with Back", NotifyAccess.Ask, notAllowed.access(leave, afterPrompts(false)))
        assertEquals("refused once", NotifyAccess.Ask, notAllowed.access(leave, afterPrompts(true)))
        assertEquals("closed, then refused once", NotifyAccess.Ask, notAllowed.access(leave, afterPrompts(false, true)))
        assertEquals("refused twice", NotifyAccess.AppBlocked, notAllowed.access(leave, afterPrompts(true, false)))
    }

    @Test
    fun androidBefore13HasNoPromptSoItsSwitchIsBlocked() {
        val off = NotifyStatus(permitted = true, appOn = false)
        assertEquals(NotifyAccess.AppBlocked, off.access(leave, promptBlocked = false))
        assertFalse(off.allowed)
    }

    @Test
    fun oneBlockedChannelLeavesTheOtherAlone() {
        for ((blocked, other) in listOf(leave to live, live to leave)) {
            val status = allowed.copy(channelsOff = setOf(blocked))
            assertEquals(NotifyAccess.ChannelBlocked, status.access(blocked, false))
            assertEquals(NotifyAccess.Allowed, status.access(other, false))
            assertTrue("the app itself is allowed", status.allowed)
        }
    }

    @Test
    fun theSwitchSentToSettingsTurnsOnWhenItComesBackAllowed() {
        val taps = NotifyTaps().blocked(leave).opened(leave, notAllowed.asks(promptBlocked = true))
        assertEquals(listOf(leave), taps.turnsOn(allowed.asks()))
        assertEquals("nothing is left to warn about", NotifyTaps(), taps.returned(allowed.asks()))
    }

    @Test
    fun allowingWithoutBeingSentClearsTheWarningAndTurnsNothingOn() {
        val taps = NotifyTaps().blocked(leave)
        assertEquals(emptyList<String>(), taps.turnsOn(allowed.asks()))
        assertEquals(NotifyTaps(), taps.returned(allowed.asks()))
    }

    @Test
    fun aSwitchNobodyTappedStaysOff() {
        val taps = NotifyTaps().blocked(live).opened(live, notAllowed.asks(promptBlocked = true))
        assertEquals(listOf(live), taps.turnsOn(allowed.asks()))
        assertEquals(emptyList<String>(), NotifyTaps().opened(leave, notAllowed.asks(promptBlocked = true)).turnsOn(allowed.asks()))
    }

    @Test
    fun comingBackStillBlockedKeepsTheWarningAndForgetsTheVisit() {
        val blocked = notAllowed.asks(promptBlocked = true)
        val back = NotifyTaps().blocked(leave).opened(leave, blocked).returned(blocked)
        assertEquals(NotifyTaps(blocked = setOf(leave)), back)
        assertEquals("allowed later, by some other way", emptyList<String>(), back.turnsOn(allowed.asks()))
    }

    @Test
    fun comingBackToAPromptAndroidWouldShowAgainDropsTheWarning() {
        val back = NotifyTaps().blocked(leave).opened(leave, notAllowed.asks(promptBlocked = true)).returned(notAllowed.asks())
        assertEquals(NotifyTaps(), back)
    }

    @Test
    fun allowingTheAppLeavesAChannelThatIsStillBlocked() {
        val sent = NotifyTaps().blocked(leave).blocked(live).opened(leave, notAllowed.asks(promptBlocked = true))
        val now = allowed.copy(channelsOff = setOf(leave)).asks()
        assertEquals(listOf(live), sent.turnsOn(now))
        assertEquals(NotifyTaps(blocked = setOf(leave)), sent.returned(now))
    }

    @Test
    fun openingOneChannelsPageIsForThatSwitchOnly() {
        val both = allowed.copy(channelsOff = setOf(leave, live)).asks()
        val sent = NotifyTaps().blocked(leave).blocked(live).opened(live, both)
        assertEquals(listOf(live), sent.turnsOn(allowed.asks()))
    }

    @Test
    fun theVisitSurvivesAndroidEndingTheAppMeanwhile() {
        val sent = NotifyTaps().blocked(leave).opened(leave, notAllowed.asks(promptBlocked = true))
        val kept = with(NotifyTaps.Saver) { SaverScope { true }.save(sent) }
        assertEquals(sent, NotifyTaps.Saver.restore(kept!!))
    }

    @Test
    fun onlyWhatTheRiderTurnedOnIsWarnedAbout() {
        assertEquals(emptySet<String>(), notifyWanted(leaveAlerts = false, liveUpdates = false))
        assertEquals(setOf(leave), notifyWanted(leaveAlerts = true, liveUpdates = false))
        assertEquals(setOf(leave, live), notifyWanted(leaveAlerts = true, liveUpdates = true))
    }
}
