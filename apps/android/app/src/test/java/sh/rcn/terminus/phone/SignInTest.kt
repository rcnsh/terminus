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
import sh.rcn.terminus.LogoutWorker
import sh.rcn.terminus.Session
import sh.rcn.terminus.SetupList
import sh.rcn.terminus.Store
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.Screen
import sh.rcn.terminus.ui.Showing
import sh.rcn.terminus.ui.SignIn
import sh.rcn.terminus.ui.stepForShare

class SignInTest {
    private class Phone(account: String?) {
        val app = App()
        val vm: AccountViewModel
        var signedIn = 0

        val state
            get() = vm.state.value

        val token
            get() = Store(app).token

        val givenBack
            get() = QuietWork.queued.map { it.workSpec.input.getString(LogoutWorker.TOKEN) }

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

        fun sends(): FakeConn {
            vm.beginSignIn()
            vm.sendSignIn(EMAIL) { signedIn++ }
            Net.settle()
            return asked("/api/auth/app/start")
        }

        fun entersCode(): FakeConn {
            answer(sends(), 200, """{"request":"R","poll":"P","match":42}""")
            assertEquals(SignIn.Waiting(EMAIL, 42), state.signIn)
            vm.enterCode("472958") { signedIn++ }
            Net.settle()
            return asked("/api/auth/app/code")
        }

        fun approves(code: FakeConn, outcome: String) =
            answer(code, 200, """{"status":"approved","token":"B","email":"$EMAIL","outcome":"$outcome"}""")

        fun next(path: String): FakeConn {
            val end = System.nanoTime() + 5_000_000_000
            while (Net.open().none { it.path == path }) {
                check(System.nanoTime() < end) { "no $path was asked for" }
                Pump.run(10)
            }
            Net.settle()
            return asked(path)
        }

        fun waits(pollEveryMs: Long) {
            vm.pollEveryMs = pollEveryMs
            answer(sends(), 200, """{"request":"R","poll":"P","match":42}""")
            assertEquals(SignIn.Waiting(EMAIL, 42), state.signIn)
        }

        fun polls(): FakeConn {
            waits(pollEveryMs = 20)
            return next("/api/auth/app/poll")
        }

        fun rests(ms: Long) {
            val end = System.nanoTime() + ms * 1_000_000
            while (System.nanoTime() < end) Pump.run(10)
            Net.settle()
        }

        fun asksWhichSetup() {
            approves(entersCode(), "choose")
            assertEquals(SignIn.Choose(EMAIL), state.signIn)
        }

        fun keepsThisPhones(): FakeConn {
            vm.choose(keepPhone = true) { signedIn++ }
            Net.settle()
            return asked("/api/auth/app/merge")
        }

        fun answersTheRest() {
            var n = 0
            while (Net.open().isNotEmpty()) {
                check(n++ < 20) { "requests without end" }
                val c = Net.open().first()
                if (c.path == "/api/me") answer(c, 200, """{"email":"$EMAIL","anonymous":false}""") else answer(c, 404, "{}")
            }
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
    fun backAndResumeShareOneCreationAndSignInWaitsForTheAnswers() =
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
            vm.beginSignIn()
            vm.sendSignIn(EMAIL) { signedIn++ }
            Net.settle()
            assertTrue(Net.open().none { it.path == "/api/auth/app/start" })
            answer(making, 200, """{"token":"A","profile":{},"profileVersion":"v1"}""")
            assertEquals(Showing.Welcome, Showing.of(true, true, false, Screen.Main, state.setupPaused))
            assertTrue(Store(app).setupPaused)
            assertTrue(Store(app).setupAnswers)
            val saving = asked("/api/me/profile")
            assertEquals("PUT", saving.requestMethod)
            assertTrue(Net.open().none { it.path == "/api/auth/app/start" })
            answer(saving, 200, saving.body.toString())
            val start = asked("/api/auth/app/start")
            assertEquals("Bearer A", start.props["authorization"])
            answer(start, 400, """{"error":"Try again"}""")
            vm.cancelSignIn()
            assertEquals("A", token)
            assertEquals(listOf("UTOWN"), state.profile?.homeStops)
            vm.start({}, {}) { error("reloaded") }
            assertFalse(Store(app).setupPaused)
        }

    @Test
    fun failedCreationDoesNotBlockEmailOrRetryWhenSending() =
        phone(null) {
            val making = startSetup()
            vm.pauseSetup()
            vm.beginSignIn()
            vm.sendSignIn(EMAIL) { signedIn++ }
            Net.settle()
            answer(making, 400, """{"error":"Unavailable"}""")
            assertNull(asked("/api/auth/app/start").props["authorization"])
            assertTrue(Net.open().none { it.path == "/api/auth/anon" })
            assertTrue(state.setupPaused)
        }

    @Test
    fun aRefusedSaveDoesNotBlockEmailOnceNothingIsLeftToSave() =
        phone(null) {
            answer(startSetup(), 200, """{"token":"A","profile":{},"profileVersion":"v1"}""")
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            Net.settle()
            answer(asked("/api/me/profile"), 400, """{"error":"Broken"}""")
            assertTrue(Net.open().none { it.path == "/api/me/profile" })
            vm.pauseSetup()
            vm.beginSignIn()
            vm.sendSignIn(EMAIL) { signedIn++ }
            Net.settle()
            assertEquals("Bearer A", asked("/api/auth/app/start").props["authorization"])
        }

    @Test
    fun savedAnswersAreKnownAfterARestartBeforeTheProfileLoads() =
        phone(null) {
            answer(startSetup(), 200, """{"token":"A","profile":{},"profileVersion":"v1"}""")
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
            answer(startSetup(), 200, """{"token":"A","profile":{},"profileVersion":"v1"}""")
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
            sharedLater.beginSignIn()
            sharedLater.pauseSetup()
            sharedLater.shared("https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1")
            assertTrue("a share during sign-in leaves the welcome screen behind it", sharedLater.state.value.setupPaused)
            close(sharedLater)
        }

    @Test
    fun resumingAfterAFreshLaunchReturnsToTheStepLeft() =
        phone(null) {
            val making = startSetup()
            vm.stepShown(1)
            assertEquals("no account to keep it against yet", 0, Store(app).setupStep)
            answer(making, 200, """{"token":"A","profile":{},"profileVersion":"v1"}""")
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
            Store(app).token = null
            assertTrue(Store(app).startWith("C"))
            assertEquals("another account starts at the first step", 0, Store(app).setupStep)
        }

    @Test
    fun aSharedTimetableOpensTheTimetableStepFromAnyStep() {
        for (step in 0..2) assertEquals(1, stepForShare(step, "https://nusmods.com/timetable/sem-1/share?CS2030=LAB:1"))
        for (step in 0..2) assertEquals(step, stepForShare(step, null))
    }

    @Test
    fun aFreshLaunchWithAnEmailAccountStaysInSetup() =
        phone("A") {
            Store(app).anonymous = false
            vm.openedAfresh()
            assertFalse(state.setupPaused)
        }

    @Test
    fun setupLeftByAnOlderVersionCountsAsHavingAnswers() =
        phone("A") {
            app.prefs.values.remove("setup-answers")
            assertTrue(Store(app).setupAnswers)
        }

    @Test
    fun aPausedSessionSurvivesRestartAndKeepsSetupOnlyWhenItsAnswersMove() {
        for (outcome in listOf("added-email", "moved-setup", "signed-in")) phone("A") {
            vm.pauseSetup()
            val restored = AccountViewModel(app)
            assertTrue(restored.state.value.setupPaused)
            assertFalse(restored.state.value.setupAnswers)
            close(restored)
            approves(entersCode(), outcome)
            answersTheRest()
            assertEquals("B", token)
            assertEquals(outcome != "signed-in", Store(app).needsSetup)
            assertFalse(Store(app).setupPaused)
            vm.pauseSetup()
            assertFalse(state.setupPaused)
        }
    }

    @Test
    fun backingOutWhileTheEmailIsAskedForDropsTheRequest() =
        phone(account = null) {
            val start = sends()
            assertTrue(state.busy)
            vm.cancelSignIn()
            Net.settle()
            val givenUp = start.ended
            answer(start, 200, """{"request":"R","poll":"P","match":42}""")
            assertNull("nobody is waiting for the email", state.signIn)
            assertFalse(state.busy)
            assertNull(state.message)
            assertTrue(givenUp)
            vm.beginSignIn()
            vm.enterCode("472958") { signedIn++ }
            Net.settle()
            assertEquals("and there is no request to check a code against", emptyList<FakeConn>(), Net.open())
        }

    @Test
    fun aCodeTakenAfterBackingOutSignsNobodyIn() =
        phone(account = null) {
            val code = entersCode()
            vm.cancelSignIn()
            Net.settle()
            approves(code, "created")
            assertNull(token)
            assertNull(state.email)
            assertNull(state.signIn)
            assertFalse(state.busy)
            assertEquals(0, signedIn)
            assertEquals("the sign-in nobody uses is ended", listOf("B"), givenBack)
        }

    @Test
    fun aCodeTakenAfterBackingOutSignsInWhenItEndedThisPhonesAccount() =
        phone(account = "A") {
            val code = entersCode()
            vm.cancelSignIn()
            Net.settle()
            approves(code, "signed-in")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(EMAIL, state.email)
            assertNull(state.signIn)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }

    @Test
    fun aCodeTakenAfterAskingForADifferentEmailAsksNoQuestion() =
        phone(account = "A") {
            val code = entersCode()
            vm.differentEmail()
            Net.settle()
            approves(code, "choose")
            assertEquals(SignIn.Email, state.signIn)
            assertFalse(state.busy)
            assertEquals("A", token)
            assertEquals(0, signedIn)
            assertEquals(listOf("B"), givenBack)
        }

    @Test
    fun aCodeRefusedBeforeBackingOutIsForgottenOnTheWay() =
        phone(account = null) {
            answer(entersCode(), 400, """{"error":"That code is not right."}""")
            assertEquals("That code is not right.", state.message)
            vm.cancelSignIn()
            assertNull(state.message)
        }

    @Test
    fun tooManyWrongCodesEndTheRequestAndSaySo() =
        phone(account = null) {
            vm.pollEveryMs = 20
            val code = entersCode()
            answer(code, 400, """{"status":"denied","error":"Too many wrong codes; start again."}""")
            Net.open().filter { it.path == "/api/auth/app/poll" }.forEach { answer(it, 200, """{"status":"denied"}""") }
            rests(100)
            assertEquals(SignIn.Email, state.signIn)
            assertEquals("Too many wrong codes; start again.", state.message)
            assertFalse(state.busy)
            assertTrue("asked no more", Net.open().none { it.path == "/api/auth/app/poll" })
        }

    @Test
    fun aCodeForAnExpiredRequestGoesBackToTheEmail() =
        phone(account = null) {
            answer(entersCode(), 400, """{"status":"expired","error":"That request expired; start again."}""")
            assertEquals(SignIn.Email, state.signIn)
            assertEquals(TestStrings.read("values").getValue("request_expired"), state.message)
            assertFalse(state.busy)
        }

    private fun Phone.codeExpiresWhileAPollIsOut(status: Int): FakeConn {
        val poll = polls()
        vm.enterCode("472958") { signedIn++ }
        Net.settle()
        answer(asked("/api/auth/app/code"), status, """{"status":"expired"}""")
        assertEquals(SignIn.Waiting(EMAIL, 42), state.signIn)
        assertNull(state.message)
        return poll
    }

    @Test
    fun aCodeWhoseApprovalThePollCollectedSignsIn() {
        for (status in listOf(200, 400)) phone(account = null) {
            approves(codeExpiresWhileAPollIsOut(status), "created")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(EMAIL, state.email)
            assertNull(state.signIn)
            assertFalse(state.busy)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }
    }

    @Test
    fun aCodeForAnExpiredRequestEndsItOnceThePollOutBringsNothing() {
        val nothing = listOf(Reply(200, """{"status":"pending"}"""), Reply(200, """{"status":"expired"}"""), Reply(0, "", lost = true))
        for (reply in nothing) phone(account = null) {
            codeExpiresWhileAPollIsOut(400).reply.complete(reply)
            Net.settle()
            assertEquals(SignIn.Email, state.signIn)
            assertEquals(TestStrings.read("values").getValue("request_expired"), state.message)
            assertFalse(state.busy)
            rests(100)
            assertEquals("asked no more", emptyList<FakeConn>(), Net.open())
        }
    }

    @Test
    fun aWrongCodeCanBeTriedAgain() =
        phone(account = null) {
            answer(entersCode(), 400, """{"status":"pending","error":"That code is not right."}""")
            assertEquals(SignIn.Waiting(EMAIL, 42), state.signIn)
            assertEquals("That code is not right.", state.message)
            assertFalse(state.busy)
        }

    @Test
    fun aCodeRefusedAfterBackingOutSaysNothing() =
        phone(account = null) {
            val code = entersCode()
            vm.cancelSignIn()
            Net.settle()
            answer(code, 400, """{"error":"That code is not right."}""")
            assertNull(state.message)
            assertNull(state.signIn)
            assertFalse(state.busy)
        }

    @Test
    fun aCodeTakenWhileWaitingSignsIn() =
        phone(account = null) {
            approves(entersCode(), "created")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(EMAIL, state.email)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }

    @Test
    fun aPollAnsweredAfterBackingOutSignsInWhenItEndedThisPhonesAccount() =
        phone(account = "A") {
            val poll = polls()
            vm.cancelSignIn()
            Net.settle()
            approves(poll, "signed-in")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(EMAIL, state.email)
            assertNull(state.signIn)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }

    @Test
    fun aPollAnsweredAfterBackingOutAsksNoQuestion() =
        phone(account = "A") {
            val poll = polls()
            vm.cancelSignIn()
            Net.settle()
            approves(poll, "choose")
            assertNull(state.signIn)
            assertFalse(state.busy)
            assertEquals("A", token)
            assertEquals(0, signedIn)
            assertEquals("the sign-in nobody uses is ended", listOf("B"), givenBack)
        }

    @Test
    fun aPollAnsweredAfterAskingForADifferentEmailSignsNobodyIn() =
        phone(account = null) {
            val poll = polls()
            vm.differentEmail()
            Net.settle()
            approves(poll, "created")
            assertEquals(SignIn.Email, state.signIn)
            assertNull(token)
            assertEquals(0, signedIn)
            assertEquals(listOf("B"), givenBack)
        }

    @Test
    fun aRequestBackedOutOfIsPolledNoMore() =
        phone(account = "A") {
            val poll = polls()
            vm.cancelSignIn()
            Net.settle()
            answer(poll, 200, """{"status":"pending"}""")
            rests(200)
            assertEquals(emptyList<FakeConn>(), Net.open())
            assertNull(state.signIn)
            assertNull(state.message)
        }

    @Test
    fun aRequestBackedOutOfBetweenPollsIsNotPolled() =
        phone(account = "A") {
            waits(pollEveryMs = 300)
            vm.cancelSignIn()
            rests(600)
            assertEquals(emptyList<FakeConn>(), Net.open())
            assertNull(state.signIn)
            assertNull(state.message)
        }

    @Test
    fun aPollAnsweredAfterSigningOutSignsNobodyIn() =
        phone(account = "A") {
            val poll = polls()
            Session.signOut(app)
            vm.reset()
            Net.settle()
            approves(poll, "signed-in")
            assertNull(token)
            assertNull(state.email)
            assertEquals(0, signedIn)
            assertEquals(listOf("A", "B"), givenBack)
        }

    @Test
    fun signingOutWhileTheTwoSetupsQuestionIsAskedEndsTheSignInItBrought() =
        phone(account = "A") {
            asksWhichSetup()
            Session.signOut(app)
            vm.reset()
            Net.settle()
            assertEquals(listOf("A", "B"), givenBack)
        }

    @Test
    fun backingOutOfTheTwoSetupsQuestionEndsTheSignInItBrought() =
        phone(account = "A") {
            asksWhichSetup()
            vm.cancelSignIn()
            Net.settle()
            assertNull(state.signIn)
            assertEquals("A", token)
            assertEquals(0, signedIn)
            assertEquals(listOf("B"), givenBack)
        }

    @Test
    fun backingOutWhileASetupIsBeingKeptLetsItFinish() =
        phone(account = "A") {
            asksWhichSetup()
            val merge = keepsThisPhones()
            vm.cancelSignIn()
            Net.settle()
            assertEquals("the sign-in may be the only one that still works", emptyList<String>(), givenBack)
            answer(merge, 200, "{}")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }

    @Test
    fun aSetupNotKeptAfterBackingOutEndsTheSignIn() =
        phone(account = "A") {
            asksWhichSetup()
            val merge = keepsThisPhones()
            vm.cancelSignIn()
            Net.settle()
            answer(merge, 400, """{"error":"That did not work."}""")
            assertEquals("A", token)
            assertNull(state.signIn)
            assertNull(state.message)
            assertEquals(0, signedIn)
            assertEquals(listOf("B"), givenBack)
        }

    @Test
    fun aSetupNotKeptWhileAskedSaysSoAndKeepsTheQuestion() =
        phone(account = "A") {
            asksWhichSetup()
            answer(keepsThisPhones(), 400, """{"error":"That did not work."}""")
            assertEquals(SignIn.Choose(EMAIL), state.signIn)
            assertEquals("That did not work.", state.message)
            assertFalse(state.busy)
            assertEquals(emptyList<String>(), givenBack)
            vm.cancelSignIn()
            Net.settle()
            assertEquals(listOf("B"), givenBack)
        }

    private companion object {
        const val EMAIL = "e0123456@u.nus.edu"
    }
}
