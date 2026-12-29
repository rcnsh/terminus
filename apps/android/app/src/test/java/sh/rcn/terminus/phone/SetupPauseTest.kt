@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import androidx.work.impl.QuietWork
import java.io.File
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Campus
import sh.rcn.terminus.SetupList
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.Screen
import sh.rcn.terminus.ui.Showing
import sh.rcn.terminus.ui.stepForShare

private const val MADE = """{"token":"A","me":{"devices":1,"onboarding":"full"},"profile":{},"profileVersion":"v1"}"""

class SetupPauseTest {
    private class Phone(account: String?) {
        val app = App()
        val vm: AccountViewModel

        val state
            get() = vm.state.value

        val token
            get() = Store(app).token

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            QuietWork.queued.clear()
            app.prefs.values["crash-reports"] = false
            if (account != null) Store(app).startWith(account)
            Pump.thread = Thread.currentThread()
            vm = AccountViewModel(app)
            Net.settle()
        }

        fun asked(path: String) = Net.open().single { it.path == path }

        fun answer(c: FakeConn, status: Int, json: String) {
            c.reply.complete(Reply(status, json))
            Net.settle()
        }

        fun close(model: ViewModel = vm) {
            val clear = ViewModel::class.java.declaredMethods.first { it.name.startsWith("clear") && it.parameterCount == 0 }
            clear.isAccessible = true
            clear.invoke(model)
            Net.conns.forEach { it.disconnect() }
            Net.settle()
        }
    }

    private fun phone(account: String?, test: Phone.() -> Unit) {
        val p = Phone(account)
        try {
            p.test()
        } finally {
            p.close()
        }
    }

    private fun Phone.startSetup(): FakeConn {
        vm.start({}, {}) {
            val fixtures = File("../../../fixtures/setup")
            SetupList(
                Campus.parse(JSONObject(File(fixtures, "campus-en.json").readText())),
                JSONObject(File(fixtures, "profile.json").readText()),
            )
        }
        Net.settle()
        return asked("/api/auth/anon")
    }

    @Test
    fun backAndResumeShareOneCreationAndKeepTheAnswers() =
        phone(null) {
            val making = startSetup()
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            vm.pauseSetup()
            assertTrue(state.setupAnswers)
            assertEquals(Showing.Welcome, Showing.of(false, true, true, Screen.Main, state.setupPaused))
            vm.start({}, { error("made twice") }) { error("reloaded") }
            assertFalse(state.setupPaused)
            assertEquals(listOf("UTOWN"), state.profile?.homeStops)
            assertEquals(making, asked("/api/auth/anon"))
            vm.pauseSetup()
            answer(making, 200, MADE)
            assertEquals(Showing.Welcome, Showing.of(true, true, false, Screen.Main, state.setupPaused))
            assertTrue(Store(app).setupPaused)
            assertTrue(Store(app).setupAnswers)
            val saving = asked("/api/me/profile")
            assertEquals("PUT", saving.requestMethod)
            answer(saving, 200, saving.body.toString())
            assertEquals("A", token)
            assertEquals(listOf("UTOWN"), state.profile?.homeStops)
            vm.start({}, {}) { error("reloaded") }
            assertFalse(Store(app).setupPaused)
        }

    @Test
    fun savedAnswersAreKnownAfterARestartBeforeTheProfileLoads() =
        phone(null) {
            answer(startSetup(), 200, MADE)
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            Net.settle()
            val put = asked("/api/me/profile")
            answer(put, 200, put.body.toString())
            assertTrue(Store(app).setupAnswers)
            val restarted = AccountViewModel(app)
            Net.settle()
            assertNull(restarted.state.value.profile)
            restarted.pauseSetup()
            assertTrue(restarted.state.value.setupAnswers)
            close(restarted)
        }

    @Test
    fun aFreshLaunchDuringSetupOpensOnWelcomeAndResumesUnlessATimetableWasShared() =
        phone(null) {
            answer(startSetup(), 200, MADE)
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            Net.settle()
            val put = asked("/api/me/profile")
            answer(put, 200, put.body.toString())
            fun shows(model: AccountViewModel) = Showing.of(true, true, false, Screen.Main, model.state.value.setupPaused)

            val sharing = AccountViewModel(app)
            sharing.shared("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1")
            sharing.openedAfresh()
            assertEquals(Showing.Setup, shows(sharing))
            close(sharing)

            val reopened = AccountViewModel(app)
            assertEquals("the system restored the app", Showing.Setup, shows(reopened))
            reopened.openedAfresh()
            assertEquals(Showing.Welcome, shows(reopened))
            assertTrue(reopened.state.value.setupAnswers)
            reopened.start({}, { error("made twice") }) { error("reloaded") }
            assertEquals(Showing.Setup, shows(reopened))
            assertEquals("A", token)
            reopened.openedAfresh()
            assertEquals(Showing.Welcome, shows(reopened))
            Net.settle()
            assertTrue(Store(app).setupPaused)
            reopened.shared("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1")
            assertEquals("a share delivered to the open app", Showing.Setup, shows(reopened))
            Net.settle()
            assertFalse(Store(app).setupPaused)
            reopened.openedAfresh()
            assertEquals(Showing.Setup, shows(reopened))
            reopened.dismissShared()
            reopened.openedAfresh()
            Net.settle()
            assertTrue(Store(app).setupPaused)
            close(reopened)

            val sharedLater = AccountViewModel(app)
            assertEquals(Showing.Welcome, shows(sharedLater))
            sharedLater.shared("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1")
            sharedLater.openedAfresh()
            assertEquals("a share after an unresumed reopen", Showing.Setup, shows(sharedLater))
            Net.settle()
            assertFalse(Store(app).setupPaused)
            close(sharedLater)
        }

    @Test
    fun resumingAfterAFreshLaunchReturnsToTheStepLeft() =
        phone(null) {
            val making = startSetup()
            vm.stepShown(1)
            assertEquals("no account to keep it against yet", 0, Store(app).setupStep)
            answer(making, 200, MADE)
            assertEquals(1, Store(app).setupStep)

            val reopened = AccountViewModel(app)
            reopened.openedAfresh()
            assertFalse(reopened.state.value.setupAnswers)
            assertTrue("past the first step with nothing chosen", reopened.state.value.resumesSetup)
            assertEquals(1, reopened.state.value.setupStep)
            reopened.stepShown(0)
            assertFalse(reopened.state.value.resumesSetup)
            close(reopened)
            assertFalse(AccountViewModel(app).also { it.openedAfresh() }.also { close(it) }.state.value.resumesSetup)

            vm.stepShown(2)
            Store(app).needsSetup = false
            assertEquals("setup is over", 0, Store(app).setupStep)
            Store(app).needsSetup = true
            Store(app).pairWith("B")
            Store(app).clear()
            assertTrue(Store(app).startWith("C"))
            assertEquals("another account starts at the first step", 0, Store(app).setupStep)
        }

    @Test
    fun aSharedTimetableOpensTheTimetableStepFromAnyStep() {
        for (step in 0..2) assertEquals(1, stepForShare(step, "https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1"))
        for (step in 0..2) assertEquals(step, stepForShare(step, null))
    }

    @Test
    fun setupLeftByAnOlderVersionCountsAsHavingAnswers() =
        phone("A") {
            app.prefs.values.remove("setup-answers")
            assertTrue(Store(app).setupAnswers)
        }

    @Test
    fun aFailedCreationLeavesThePauseAndIsTriedAgainOnlyWhenAsked() =
        phone(null) {
            val making = startSetup()
            vm.pauseSetup()
            answer(making, 400, """{"error":"Unavailable"}""")
            assertTrue(state.setupPaused)
            assertTrue(Net.open().none { it.path == "/api/auth/anon" })
            vm.tryAgain()
            Net.settle()
            asked("/api/auth/anon")
        }

    @Test
    fun aPausedSetupSurvivesARestart() =
        phone("A") {
            vm.pauseSetup()
            val restored = AccountViewModel(app)
            assertTrue(restored.state.value.setupPaused)
            assertFalse(restored.state.value.setupAnswers)
            close(restored)
            Store(app).pairWith("B")
            assertFalse(Store(app).setupPaused)
            assertFalse(Store(app).needsSetup)
        }

    @Test
    fun anAccountJustMadeIsOnOneDevice() =
        phone(null) {
            answer(startSetup(), 200, MADE)
            assertEquals(1, state.deviceCount)
        }
}
