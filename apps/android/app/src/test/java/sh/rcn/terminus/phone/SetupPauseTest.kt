@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import androidx.work.impl.QuietWork
import java.io.File
import java.io.IOException
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Campus
import sh.rcn.terminus.Leaving
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.SetupList
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.MainViewModel
import sh.rcn.terminus.ui.Screen
import sh.rcn.terminus.ui.Showing
import sh.rcn.terminus.ui.offersSkip
import sh.rcn.terminus.ui.stepForShare

private const val MADE = """{"token":"A","me":{"devices":1,"onboarding":"full"},"profile":{},"profileVersion":"v1"}"""
private const val CLASSES =
    """{"share":"s","trips":[{"day":1,"arriveByMin":600,"endMin":720,"to":"COM3","label":"CS2030","venue":"COM3"}],"unresolved":[]}"""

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

    private fun Phone.startSetup(onMade: () -> Unit = {}): FakeConn {
        vm.start({}, onMade) {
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
    fun skippingAsTheAccountIsKeptWaitsForTheHomeStopBeforeAskingForTheCard() =
        phone(null) {
            val main = MainViewModel(app)
            val other = MainViewModel(app)
            try {
                val making = startSetup(main::accountMade)
                vm.edit { it.setHomeStops(listOf("UTOWN")) }
                making.reply.complete(Reply(200, MADE))
                val end = System.nanoTime() + 5_000_000_000
                while (token == null) {
                    check(System.nanoTime() < end)
                    Pump.run(0)
                }
                vm.finishSetup(Leaving.SKIP, main::afterSetup)
                Net.settle()
                other.load()
                Net.settle()
                val profile = "/api/me/profile"
                assertTrue(state.setupDone)
                assertFalse(Store(app).needsSetup)
                vm.setupLeft()
                assertNull(state.leaving)
                val saving = asked(profile)
                assertEquals("PUT", saving.requestMethod)
                assertTrue(saving.body.toString().contains("UTOWN"))
                assertTrue(Net.open().none { it.path == "/api/me/next" })
                saving.reply.complete(Reply(200, saving.body.toString(), headers = mapOf("etag" to "v2")))
                Net.settle()
                val seen = asked(profile)
                assertTrue(Net.open().none { it.path == "/api/me/next" })
                answer(seen, 200, seen.body.toString())
                assertEquals("Bearer A", asked("/api/me/next").props["authorization"])
            } finally {
                close(other)
                close(main)
            }
        }

    @Test
    fun anImportBeingSavedWhenSetupIsSkippedComesBeforeTheCard() =
        phone(null) {
            val main = MainViewModel(app)
            try {
                val making = startSetup(main::accountMade)
                vm.import("https://example.com")
                answer(making, 200, MADE)
                answer(asked(PREVIEW), 200, adds())
                val importing = asked(APPLY)
                vm.finishSetup(Leaving.SKIP, main::afterSetup)
                Net.settle()
                assertEquals(Leaving.SKIP to false, state.run { leaving to setupDone })
                assertTrue(Net.open().none { it.path == "/api/me/next" || it.path == "/api/me/day" })
                importing.reply.complete(Reply(200, applied(), headers = mapOf("etag" to "v2")))
                Net.settle()
                val saving = asked("/api/me/profile")
                assertEquals("PUT", saving.requestMethod)
                answer(saving, 200, saving.body.toString())
                assertEquals("Bearer A", asked("/api/me/next").props["authorization"])
            } finally {
                close(main)
            }
        }

    @Test
    fun anImportThatFailsWhileSetupIsBeingLeftKeepsSetupOnItsStepUntilItIsLeftAgain() {
        val changed = """{"error":"your timetable changed","preview":${replaces("b")}}"""
        for (from in Leaving.entries) for (answers in
            listOf<(FakeConn) -> Unit>(
                { it.reply.completeExceptionally(IOException("reset")) },
                { it.reply.complete(Reply(409, changed)) },
                { it.reply.complete(Reply(502, """{"error":"NUSMods did not answer"}""")) },
            )) phone(null) {
            val main = MainViewModel(app)
            try {
                val making = startSetup(main::accountMade)
                vm.import("https://example.com")
                answer(making, 200, MADE)
                answer(asked(PREVIEW), 200, adds())
                vm.finishSetup(from, main::afterSetup)
                Net.settle()
                assertEquals(from, state.leaving)
                answers(asked(APPLY))
                Net.settle()
                assertEquals(null to false, state.run { leaving to setupDone })
                assertTrue(Store(app).needsSetup)
                assertTrue((state.review?.error ?: state.importError) != null)
                vm.cancelImport()
                vm.finishSetup(from, main::afterSetup)
                Net.settle()
                assertTrue(state.setupDone)
                assertFalse(Store(app).needsSetup)
            } finally {
                close(main)
            }
        }
    }

    @Test
    fun leavingSetupWhileALinkIsReadImportsNothing() {
        for (leave in listOf<Phone.() -> Unit>({ vm.pauseSetup() }, { vm.finishSetup(Leaving.SKIP) {} })) phone(null) {
            val making = startSetup()
            vm.import("https://example.com")
            answer(making, 200, MADE)
            val reading = asked(PREVIEW)
            leave()
            Net.settle()
            answer(reading, 200, adds())
            assertTrue(Net.conns.none { it.path == APPLY })
            assertNull(state.review)
            assertFalse(state.importing)
        }
        phone(null) {
            val making = startSetup()
            vm.import("https://example.com")
            vm.pauseSetup()
            answer(making, 200, MADE)
            assertTrue("not even read, once it was left", Net.conns.none { it.path == PREVIEW })
        }
    }

    @Test
    fun pausingBeforeTheProfileLoadsKeepsTheOtherWindowsAnswers() =
        phone("A") {
            val other = AccountViewModel(app)
            try {
                other.openedAfresh()
                Store(app).rememberSetup(false, true)
                other.start({}, {})
                other.pauseSetup()
                Net.settle()
                assertTrue(Store(app).setupAnswers)
            } finally {
                close(other)
            }
        }

    @Test
    fun finishingInAnotherWindowWaitsForTheFirstWindowsChoices() =
        phone(null) {
            val main = MainViewModel(app)
            val other = AccountViewModel(app)
            try {
                answer(startSetup(), 200, MADE)
                other.start({}, {})
                vm.edit { it.setHomeStops(listOf("UTOWN")) }
                Net.settle()
                val saving = asked("/api/me/profile")
                other.finishSetup(Leaving.SKIP, main::afterSetup)
                Net.settle()
                assertTrue(Net.open().none { it.path == "/api/me/next" || it.path == "/api/me/day" })
                answer(saving, 200, saving.body.toString())
                assertEquals("Bearer A", asked("/api/me/next").props["authorization"])
            } finally {
                close(other)
                close(main)
            }
        }

    @Test
    fun aSecondTryAfterTheKeyCouldNotBeKeptCarriesOnWithSetup() =
        phone(null) {
            val making = startSetup()
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            app.prefs.full = true
            answer(making, 200, MADE)
            app.prefs.full = false
            assertNull(token)
            vm.tryAgain()
            Net.settle()
            answer(asked("/api/auth/anon"), 200, MADE.replace("\"A\"", "\"A2\""))
            assertEquals("A2", token)
            assertFalse(state.setupPaused)
            assertEquals(listOf("UTOWN"), state.profile?.homeStops)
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

    private fun Phone.answerReads() {
        Net.open().filter { it.path == "/api/me/profile" && it.requestMethod == "GET" }.forEach { answer(it, 200, "{}") }
    }

    private fun Phone.homeFails(status: Int, onMade: () -> Unit = {}) {
        answer(startSetup(onMade), 200, MADE)
        vm.edit { it.setHomeStops(listOf("UTOWN")) }
        Net.settle()
        answer(asked("/api/me/profile"), status, """{"error":"broken"}""")
        answerReads()
        assertTrue(state.saveNote is SaveNote.NotSaved)
    }

    @Test
    fun aHomeSentAgainAsSetupEndsIsNotSaidToBeUnsavedUnlessItFailsAgain() {
        for (isSaved in listOf(true, false)) phone(null) {
            homeFails(500)
            vm.finishSetup(Leaving.LAST_BUTTON) {}
            Net.settle()
            assertTrue(state.setupDone)
            assertNull("the app opens without the old failure", state.saveNote)
            answerReads()
            val again = asked("/api/me/profile")
            assertEquals(listOf("UTOWN"), ProfileDoc(JSONObject(again.body.toString())).homeStops)
            answer(again, if (isSaved) 200 else 500, if (isSaved) again.body.toString() else """{"error":"broken"}""")
            answerReads()
            assertEquals(isSaved, state.saveNote == null)
            assertEquals(if (isSaved) listOf("UTOWN") else emptyList(), state.profile?.homeStops)
        }
    }

    private fun Phone.fails(save: FakeConn) {
        answer(save, 500, """{"error":"broken"}""")
        answerReads()
    }

    private fun Phone.put(): FakeConn {
        answerReads()
        return asked("/api/me/profile").also { assertEquals("PUT", it.requestMethod) }
    }

    private fun FakeConn.doc() = ProfileDoc(JSONObject(body.toString()))

    @Test
    fun continueOrBackBeforeTheSaveFailsSendsTheHomeOnceMoreAndASecondFailureIsSaid() =
        phone(null) {
            answer(startSetup(), 200, MADE)
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            Net.settle()
            val first = put()
            vm.saveNow()
            Net.settle()
            fails(first)
            assertNull("it is being sent again", state.saveNote)
            val again = put()
            assertEquals(listOf("UTOWN"), again.doc().homeStops)
            fails(again)
            assertTrue(state.saveNote is SaveNote.NotSaved)
            assertTrue("it waits for the next press", Net.open().none { it.path == "/api/me/profile" })
            vm.saveNow()
            Net.settle()
            val next = put()
            answer(next, 200, next.body.toString())
            assertNull(state.saveNote)
            assertEquals(listOf("UTOWN"), state.profile?.homeStops)
        }

    @Test
    fun aHomeThatWaitsIsSentOnceByChoosingItAgainAndNotAgainOnceSaved() =
        phone(null) {
            homeFails(500)
            val choose = { vm.edit { it.setHomeStops(listOf("UTOWN")) } }
            assertTrue("it waits", Net.open().none { it.path == "/api/me/profile" })
            choose()
            Net.settle()
            val again = put()
            assertEquals(listOf("UTOWN"), again.doc().homeStops)
            answer(again, 200, again.body.toString())
            choose()
            Net.settle()
            assertTrue(Net.open().none { it.path == "/api/me/profile" })
        }

    @Test
    fun importOrItsConfirmationBeforeTheSaveFailsSendsTheHomeOnceMoreAndSaysNothing() {
        for (confirms in listOf(false, true)) phone(null) {
            answer(startSetup(), 200, MADE)
            if (confirms) {
                vm.import("https://example.com")
                Net.settle()
                answer(asked(PREVIEW), 200, replaces())
            }
            vm.edit { it.setHomeStops(listOf("UTOWN")) }
            Net.settle()
            val first = put()
            if (confirms) vm.confirmImport() else vm.import("https://example.com")
            Net.settle()
            fails(first)
            assertNull(state.saveNote)
            val reads = { Net.open().any { it.path == if (confirms) APPLY else PREVIEW } }
            if (confirms) {
                assertTrue("the import does not wait for a home that failed", reads())
                assertTrue("the home waits for the import", Net.open().none { it.path == "/api/me/profile" })
                answer(asked(APPLY), 200, applied(profile = CLASSES))
                assertEquals(listOf("UTOWN"), put().doc().homeStops)
            } else {
                assertEquals(listOf("UTOWN"), put().doc().homeStops)
                assertFalse(reads())
                fails(put())
                assertTrue(state.saveNote is SaveNote.NotSaved)
                assertTrue(reads())
            }
        }
    }

    @Test
    fun leavingSetupWithAHomeThatWaitsAndAnImportBeingSavedSavesBothInOrder() {
        for (asks in listOf(false, true)) for (lands in listOf(true, false)) phone(null) {
            val main = MainViewModel(app)
            try {
                homeFails(500, main::accountMade)
                vm.import("https://example.com")
                Net.settle()
                fails(put())
                answer(asked(PREVIEW), 200, if (asks) replaces() else adds())
                if (asks) {
                    assertEquals(listOf("UTOWN"), state.profile?.homeStops)
                    assertTrue(state.saveNote is SaveNote.NotSaved)
                    vm.confirmImport()
                    Net.settle()
                }
                fails(put())
                val importing = asked(APPLY)
                vm.finishSetup(Leaving.LAST_BUTTON, main::afterSetup)
                Net.settle()
                assertTrue(Net.open().none { it.path == "/api/me/profile" || it.path == "/api/me/next" })
                if (lands) importing.reply.complete(Reply(200, applied(profile = CLASSES), headers = mapOf("etag" to "v2")))
                else importing.reply.complete(Reply(502, """{"error":"NUSMods did not answer"}"""))
                Net.settle()
                assertEquals(lands, state.setupDone)
                val saving = put()
                assertEquals(listOf("UTOWN"), saving.doc().homeStops)
                assertTrue("the card waits for the home", Net.open().none { it.path == "/api/me/next" })
                if (lands) assertEquals(listOf("CS2030"), saving.doc().trips.map { it.label })
                answer(saving, 200, saving.body.toString())
                Net.open().filter { it.path == "/api/me/profile" }.forEach { answer(it, 200, it.body.toString()) }
                assertNull(state.saveNote)
                assertEquals(listOf("UTOWN"), state.profile?.homeStops)
                if (lands) asked("/api/me/next") else assertEquals("NUSMods did not answer.", state.review?.error ?: state.importError)
            } finally {
                close(main)
            }
        }
    }

    @Test
    fun aHomeTheServerRefusedIsStillSaidToBeUnsavedAfterSetup() =
        phone(null) {
            homeFails(400)
            vm.finishSetup(Leaving.LAST_BUTTON) {}
            Net.settle()
            answerReads()
            val mark = asked("/api/me/profile")
            answer(mark, 200, mark.body.toString())
            assertTrue(state.saveNote is SaveNote.NotSaved)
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

    @Test
    fun `the last step offers no skip, unless its profile has not loaded or the skip is under way`() {
        for (step in 0..1) for (loaded in listOf(true, false)) assertTrue(offersSkip(step, loaded, null))
        assertFalse(offersSkip(2, true, null))
        assertFalse(offersSkip(2, true, Leaving.LAST_BUTTON))
        assertTrue(offersSkip(2, false, null))
        assertTrue(offersSkip(2, true, Leaving.SKIP))
    }
}
