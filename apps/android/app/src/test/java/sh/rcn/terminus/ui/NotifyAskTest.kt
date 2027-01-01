package sh.rcn.terminus.ui

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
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
        assertEquals("closed again and again", NotifyAccess.Ask, notAllowed.access(leave, afterPrompts(false, false, false)))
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
    fun theSwitchSentToSettingsTurnsOnWhenItComesBackAllowed() = page {
        notify.turn(leave)
        notify.openSettings(leave)
        assertEquals(listOf<String?>(null), opened)
        phone = allowed
        comeBack()
        assertEquals(listOf(leave), turnedOn)
        assertEquals("nothing is left to warn about", emptySet<String>(), notify.refused)
        assertTrue(notify.justAllowed)
    }

    @Test
    fun allowingWithoutBeingSentClearsTheWarningAndTurnsNothingOn() = page {
        notify.turn(leave)
        assertEquals(setOf(leave), notify.refused)
        phone = allowed
        comeBack()
        assertEquals(emptyList<String>(), turnedOn)
        assertEquals(emptySet<String>(), notify.refused)
    }

    @Test
    fun comingBackStillBlockedKeepsTheWarningAndForgetsTheVisit() = page {
        notify.turn(leave)
        notify.openSettings(leave)
        comeBack()
        assertEquals(setOf(leave), notify.refused)
        phone = allowed
        comeBack()
        assertEquals("allowed later, by some other way", emptyList<String>(), turnedOn)
    }

    @Test
    fun comingBackToAPromptAndroidWouldShowAgainDropsTheWarning() = page {
        notify.turn(leave)
        notify.openSettings(leave)
        prompt.wontShow = false
        prompt.refusals = 1
        comeBack()
        assertEquals(emptySet<String>(), notify.refused)
        assertEquals(emptyList<String>(), turnedOn)
    }

    @Test
    fun onlyTheSwitchWhoseButtonWasPressedTurnsOn() = page {
        notify.turn(leave)
        notify.turn(live)
        notify.openSettings(leave)
        phone = allowed.copy(channelsOff = setOf(leave))
        comeBack()
        assertEquals("the one tapped last, which the button is for", listOf(live), turnedOn)
        assertEquals("its own channel is still blocked", setOf(leave), notify.refused)
    }

    @Test
    fun openingOneChannelsPageIsForThatSwitchOnly() = page {
        phone = allowed.copy(channelsOff = setOf(leave, live))
        notify.turn(leave)
        notify.turn(live)
        notify.openSettings(leave)
        assertEquals(listOf<String?>(leave), opened)
        phone = allowed
        comeBack()
        assertEquals(listOf(leave), turnedOn)
    }

    @Test
    fun aTapIsForgottenWhenItsPageTabOrAccountIsLeft() {
        val ways = mapOf<String, suspend Page.() -> Unit>("the page" to { leaveAndReturn() }, "the account" to { account++ })
        for ((left, leave) in ways) page {
            notify.turn(this@NotifyAskTest.leave)
            leave()
            settle()
            assertEquals(left, emptySet<String>(), notify.refused)
            notify.turn(live)
            notify.openSettings(live)
            phone = allowed
            comeBack()
            assertEquals(left, listOf(live), turnedOn)
        }
    }

    @Test
    fun aSwitchSentToSettingsIsForgottenWhenItsPageIsLeft() = page {
        notify.turn(leave)
        notify.openSettings(leave)
        leaveAndReturn()
        phone = allowed
        comeBack()
        assertEquals(emptyList<String>(), turnedOn)
    }

    @Test
    fun turningASwitchOffWhileBlockedForgetsItsTapAndItsWarning() = page {
        notify.turn(leave)
        notify.openSettings(leave)
        notify.turnedOff(leave)
        assertEquals(emptySet<String>(), notify.refused)
        phone = allowed
        comeBack()
        assertEquals(emptyList<String>(), turnedOn)
    }

    @Test
    fun aChangeBesideAnOpenAppIsSeenWhenItsWindowIsUsedAgain() = page {
        phone = allowed
        comeBack()
        window.isWindowFocused = false
        phone = allowed.copy(channelsOff = setOf(live))
        settle()
        assertEquals("nothing is asked while the other app has the focus", NotifyAccess.Allowed, notify.access(live))
        window.isWindowFocused = true
        settle()
        assertEquals(NotifyAccess.ChannelBlocked, notify.access(live))
        assertTrue(notify.channelOff(live, setOf(leave, live)))
        window.isWindowFocused = false
        settle()
        phone = allowed
        window.isWindowFocused = true
        settle()
        assertFalse("the warning goes too", notify.channelOff(live, setOf(leave, live)))
    }

    @Test
    fun theSystemPromptTurnsOnTheSwitchThatAskedOnlyWhenAllowed() =
        page(FakePrompt(37)) {
            notify.turn(live)
            assertEquals(1, prompt.launched)
            prompt.closedWithBack()
            assertEquals(emptyList<String>(), turnedOn)
            notify.turn(live)
            phone = allowed
            prompt.given()
            assertEquals(listOf(live), turnedOn)
        }

    @Test
    fun before16ASecondSilentAskOffersSettingsWithoutSayingAnythingIsBlocked() {
        for (sdk in listOf(33, 35)) page(FakePrompt(sdk, wontShow = true)) {
            notify.turn(leave)
            assertFalse("$sdk, one tap", notify.offersSettings)
            notify.turn(leave)
            assertTrue("$sdk, two taps", notify.offersSettings)
            assertEquals("it still asks", NotifyAccess.Ask, notify.access(leave))
            assertEquals("nothing is warned about", emptySet<String>(), notify.refused)
            notify.openSettings(leave)
            assertEquals("the app's page", listOf<String?>(null), opened)
            comeBack()
            assertTrue("back with nothing changed", notify.offersSettings)
            notify.openSettings(leave)
            phone = allowed
            comeBack()
            assertEquals(listOf(leave), turnedOn)
            assertFalse("$sdk, allowed", notify.offersSettings)
        }
    }

    @Test
    fun from16ABlockedPromptIsKnownAtTheFirstTapAndNeverOffersBoth() {
        for (sdk in listOf(36, 37)) page(FakePrompt(sdk, wontShow = true)) {
            notify.turn(leave)
            assertEquals("$sdk", NotifyAccess.AppBlocked, notify.access(leave))
            assertFalse("$sdk", notify.offersSettings)
        }
    }

    @Test
    fun settingsOfferedAfterSilentAsksIsForTheSwitchTappedLast() =
        page(FakePrompt(35)) {
            notify.turn(leave)
            prompt.closedWithBack()
            notify.turn(live)
            prompt.closedWithBack()
            assertTrue(notify.offersSettings)
            notify.openSettings(leave)
            phone = allowed
            comeBack()
            assertEquals(listOf(live), turnedOn)
        }

    @Test
    fun theOfferOfSettingsGoesWhenItsPageIsLeftAndTheCountStartsAgain() =
        page(FakePrompt(35)) {
            repeat(2) {
                notify.turn(leave)
                prompt.closedWithBack()
            }
            assertTrue(notify.offersSettings)
            leaveAndReturn()
            assertFalse("another page since", notify.offersSettings)
            notify.turn(leave)
            prompt.closedWithBack()
            assertFalse("once on this visit", notify.offersSettings)
            notify.turn(leave)
            prompt.closedWithBack()
            assertTrue(notify.offersSettings)
        }

    @Test
    fun allowingWithoutTheOfferedButtonTurnsNothingOn() =
        page(FakePrompt(35)) {
            repeat(2) {
                notify.turn(leave)
                prompt.closedWithBack()
            }
            assertTrue(notify.offersSettings)
            phone = allowed
            comeBack()
            assertEquals("allowed without the button", emptyList<String>(), turnedOn)
            assertFalse(notify.offersSettings)
        }

    private fun slow(sdk: Int) = FakePrompt(sdk, showsAtOnce = false)

    @Test
    fun aSecondTapBeforeTheQuestionShowsChangesNothingOnEitherSwitch() {
        for (sdk in listOf(33, 35, 36, 37)) for (first in listOf(leave, live)) for (second in listOf(leave, live)) {
            val taps = "$sdk, $first then $second"
            page(slow(sdk)) {
                notify.turn(first)
                notify.turn(second)
                prompt.shows()
                assertEquals(taps, 1, prompt.launched)
                phone = allowed
                prompt.given()
                assertEquals("$taps, allowed", listOf(first), turnedOn)
            }
            page(slow(sdk)) {
                notify.turn(first)
                notify.turn(second)
                prompt.shows()
                prompt.closedWithBack()
                assertEquals("$taps, Back", NotifyAccess.Ask, notify.access(first))
                assertEquals("$taps, Back", emptySet<String>(), notify.refused)
                assertFalse("$taps, Back is not kept as a block", prompt.knownBlocked)
                assertFalse("$taps, one question is one", notify.offersSettings)
                notify.turn(second)
                phone = allowed
                prompt.given()
                assertEquals("$taps, asked again", listOf(second), turnedOn)
            }
        }
    }

    @Test
    fun turnOnTappedTwiceAsksOnceAndTurnsNoOtherSwitchOn() =
        page(slow(37)) {
            notify.turn(live)
            prompt.shows()
            prompt.cancelled()
            notify.ask()
            notify.ask()
            prompt.shows()
            assertEquals(2, prompt.launched)
            phone = allowed
            prompt.given()
            assertEquals("the cancelled tap is over", emptyList<String>(), turnedOn)
        }

    @Test
    fun aCancelledQuestionTurnsNothingOnAndCanBeAskedAgain() =
        page(FakePrompt(37)) {
            notify.turn(leave)
            prompt.cancelled()
            assertEquals(NotifyAccess.Ask, notify.access(leave))
            assertFalse(prompt.knownBlocked)
            assertEquals(emptyList<String>(), turnedOn)
            notify.turn(leave)
            phone = allowed
            prompt.given()
            assertEquals(listOf(leave), turnedOn)
        }

    @Test
    fun anAppStoppedWithItsQuestionOpenCanAskAgain() =
        page(FakePrompt(37)) {
            notify.turn(leave)
            prompt.goneWithoutAnswer()
            comeBack()
            assertEquals(NotifyAccess.Ask, notify.access(leave))
            notify.turn(live)
            assertEquals(2, prompt.launched)
            phone = allowed
            prompt.given()
            assertEquals(listOf(live), turnedOn)
        }

    @Test
    fun aPageRedrawnWithItsQuestionOpenTakesTheAnswer() =
        page(FakePrompt(37)) {
            notify.turn(live)
            redrawnWhileAway {
                phone = allowed
                prompt.givenWhileThePageIsAway()
            }
            assertEquals(listOf(live), turnedOn)
        }

    @Test
    fun aPageRedrawnWhoseQuestionNeverAnswersCanAskAgain() =
        page(FakePrompt(37)) {
            notify.turn(leave)
            redrawnWhileAway { prompt.goneWithoutAnswer() }
            notify.turn(leave)
            assertEquals(2, prompt.launched)
            prompt.closedWithBack()
            assertEquals(NotifyAccess.Ask, notify.access(leave))
            assertFalse(prompt.knownBlocked)
        }

    private class Focus : WindowInfo {
        override var isWindowFocused by mutableStateOf(true)
    }

    private class Front : LifecycleOwner {
        override val lifecycle = LifecycleRegistry.createUnsafe(this).apply { currentState = Lifecycle.State.RESUMED }
    }

    private inner class Page(private val clock: BroadcastFrameClock, val prompt: FakePrompt) {
        var phone = notAllowed
            set(value) {
                field = value
                prompt.granted = value.permitted
            }

        var account by mutableStateOf(1)
        var shown by mutableStateOf(true)
        lateinit var notify: NotifyAsk
        val opened = mutableListOf<String?>()
        val turnedOn = mutableListOf<String>()
        val window = Focus()
        val app = Front()

        @Composable
        fun Shown() {
            val saved = rememberSaveableStateHolder()
            if (!shown) return
            saved.SaveableStateProvider("Settings") {
                notify =
                    rememberNotifyAsk(
                        account,
                        status = { phone },
                        open = { opened += it },
                        permission = { onAnswered ->
                            DisposableEffect(Unit) {
                                prompt.deliverWaiting()
                                onDispose {}
                            }
                            rememberPermissionAsk(prompt).also {
                                prompt.ask = it
                                prompt.onAnswered = onAnswered
                            }
                        },
                        onTurnOn = { turnedOn += it },
                    )
            }
        }

        suspend fun settle() =
            repeat(3) {
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }

        suspend fun comeBack() {
            app.lifecycle.currentState = Lifecycle.State.STARTED
            settle()
            app.lifecycle.currentState = Lifecycle.State.RESUMED
            settle()
        }

        suspend fun redrawnWhileAway(meanwhile: () -> Unit) {
            app.lifecycle.currentState = Lifecycle.State.STARTED
            shown = false
            settle()
            meanwhile()
            shown = true
            settle()
            app.lifecycle.currentState = Lifecycle.State.RESUMED
            settle()
        }

        suspend fun leaveAndReturn() {
            shown = false
            settle()
            shown = true
            settle()
        }
    }

    private fun blockedPrompt() = FakePrompt(37, wontShow = true, knownBlocked = true)

    private fun page(prompt: FakePrompt = blockedPrompt(), steps: suspend Page.() -> Unit): Unit = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        val page = Page(clock, prompt)
        val composition = Composition(Nothing(), recomposer)
        composition.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides page.app, LocalWindowInfo provides page.window) { page.Shown() }
        }
        try {
            page.settle()
            page.steps()
        } finally {
            composition.dispose()
            recomposer.cancel()
            running.cancelAndJoin()
        }
    }

    private class Nothing : AbstractApplier<Any>(Any()) {
        override fun insertTopDown(index: Int, instance: Any) {}

        override fun insertBottomUp(index: Int, instance: Any) {}

        override fun remove(index: Int, count: Int) {}

        override fun move(from: Int, to: Int, count: Int) {}

        override fun onClear() {}
    }

    @Test
    fun onlyWhatTheRiderTurnedOnIsWarnedAbout() {
        assertEquals(emptySet<String>(), notifyWanted(leaveAlerts = false, liveUpdates = false))
        assertEquals(setOf(leave), notifyWanted(leaveAlerts = true, liveUpdates = false))
        assertEquals(setOf(leave, live), notifyWanted(leaveAlerts = true, liveUpdates = true))
    }

    @Test
    fun aBlockedSwitchKeepsItsChoiceAndIsNotCountedAsWorking() {
        val chosen = UiState(leaveAlerts = true, liveUpdates = true, notifiable = setOf(live))
        assertTrue(chosen.leaveAlerts)
        assertEquals(setOf(live), chosen.working)
        assertEquals(emptySet<String>(), chosen.copy(notifiable = emptySet()).working)
        assertEquals("allowed but not chosen", emptySet<String>(), UiState(notifiable = setOf(leave, live)).working)
    }
}
