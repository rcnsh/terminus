@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.work.impl.QuietWork
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.Fix
import sh.rcn.terminus.Leaving
import sh.rcn.terminus.R
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.Leave
import sh.rcn.terminus.ui.MainViewModel

class TwoWindowsTest {
    private val p = RealPhone()
    private val store = Store(p.app)
    private val account = AccountViewModel(p.app)
    private val second = MainViewModel(p.app)
    private val secondAccount = AccountViewModel(p.app)

    init {
        QuietWork.queued.clear()
        Net.settle()
    }

    private val first
        get() = p.vm.state.value

    @After
    fun over() {
        listOf(secondAccount, second, account, p.vm).forEach(::close)
    }

    private fun removed() {
        runBlocking { Session.rejected(p.app, store.token) }
        Net.settle()
    }

    @Test
    fun everyWindowSaysWhyThePhoneWasSignedOut() {
        removed()
        val why = DeviceKind.word(R.string.signed_out_removed)
        for (window in listOf(first, second.state.value)) {
            assertFalse(window.paired)
            assertEquals(why, window.signedOut)
        }
        assertNull("the next launch does not repeat it", store.takeSignedOut())
    }

    @Test
    fun aWindowLeftOnTheWelcomeScreenFollowsAPairingInAnother() {
        removed()
        second.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(200, """{"token":"B"}"""))
        Net.settle()
        assertEquals("B", store.token)
        assertTrue(second.state.value.paired)
        assertTrue(first.paired)
        assertFalse(first.justPaired)
        assertTrue(second.state.value.justPaired)
        assertNull(first.signedOut)
        assertTrue(account.state.value.setupDone)
        assertEquals("only the pairing window asks for the first card", listOf("Bearer B"), p.cards().map { it.props["authorization"] })
    }

    @Test
    fun aLatePairingFailureCannotInterruptTheNextCheck() {
        p.vm.pair("ABC234")
        Net.settle()
        val old = Net.open().single { it.path == "/api/pair" }
        second.signedOut()
        Net.settle()
        p.vm.checkPair("DEF567", answers = false)
        Net.settle()
        old.reply.complete(Reply(400, """{"error":"that code is wrong or has expired"}"""))
        Net.settle()
        assertNull(first.pairError)
        assertTrue(first.pairing)
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"name":"Pixel","paired":false}"""))
        Net.settle()
        assertEquals("DEF567", first.pendingPair?.code)
    }

    @Test
    fun aLateActivationCannotUnlockTheNextPairing() {
        p.vm.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(200, """{"activate":true,"token":"B"}"""))
        Net.settle()
        val old = Net.open().single { it.path == "/api/me" }
        second.signedOut()
        Net.settle()
        p.vm.pair("DEF567")
        Net.settle()
        old.reply.complete(Reply(200, """{"devices":2}"""))
        Net.settle()
        assertTrue(first.pairing)
        assertNull(store.token)
        assertFalse(first.justPaired)
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(200, """{"token":"C"}"""))
        Net.settle()
        assertEquals("C", store.token)
        assertTrue(first.justPaired)
        assertFalse(second.state.value.justPaired)
    }

    @Test
    fun twoVisibleWindowsShareTheFirstCardAndDay() {
        removed()
        second.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(200, """{"token":"B"}"""))
        Net.settle()
        second.load()
        p.vm.load()
        Net.settle()
        assertEquals(1, p.cards().size)
        assertEquals(1, p.lists().size)
        p.answerCard(p.cards().single(), Fate.Taken)
        assertNotNull(first.answer)
        assertEquals(first.answer, second.state.value.answer)
        p.answerList(p.lists().single(), false, Fate.Taken)
        assertNotNull(first.day)
        assertEquals(first.day, second.state.value.day)
    }

    @Test
    fun theCardCanArriveBeforeTheSecondWindowOpensAndTheDayIsStillShared() {
        removed()
        second.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(200, """{"token":"B"}"""))
        Net.settle()
        p.answerCard(p.cards().single(), Fate.Taken)
        second.load()
        p.vm.load()
        Net.settle()
        assertTrue(p.cards().isEmpty())
        assertEquals(1, p.lists().size)
        assertEquals(second.state.value.answer, first.answer)
        p.answerList(p.lists().single(), false, Fate.Taken)
        assertEquals(second.state.value.day, first.day)
    }

    @Test
    fun aWindowOpenedWithTheFirstAnswerSharesThePendingDay() {
        store.pairWith("B")
        Net.settle()
        second.load()
        Net.settle()
        p.answerCard(p.cards().single(), Fate.Taken)
        val late = MainViewModel(p.app)
        try {
            late.load()
            Net.settle()
            assertTrue(p.cards().isEmpty())
            p.answerList(p.lists().single(), false, Fate.Taken)
            assertNotNull(late.state.value.day)
        } finally {
            close(late)
        }
    }

    @Test
    fun bothWindowsGetTheDayWhenLocationArrivesAfterTheFirstCard() {
        store.pairWith("B")
        Net.settle()
        val location = CompletableDeferred<Fix?>()
        val fixes = MainViewModel::class.java.getDeclaredField("fixes").apply { isAccessible = true }.get(second)
        val shared = fixes.javaClass.getDeclaredField("shared").apply { isAccessible = true }.get(fixes)
        shared.javaClass.getDeclaredField("running").apply { isAccessible = true }.set(shared, location)
        second.load()
        p.vm.load()
        Net.settle()
        p.answerCard(p.cards().single(), Fate.Taken)
        assertNotNull(first.answer)
        assertTrue(p.lists().isEmpty())
        location.complete(Fix(1.2949, 103.7749, 10.0))
        Net.settle()
        p.answerCard(p.cards().single(), Fate.Taken)
        p.answerList(p.lists().single(), false, Fate.Taken)
        assertNotNull(second.state.value.day)
        assertEquals(second.state.value.day, first.day)
    }

    @Test
    fun thePreviousAccountsConfirmationCannotDeleteOrUnpairTheNewOne() {
        val generation = account.state.value.generation
        store.pairWith("B")
        Net.settle()
        for (way in Leave.entries) account.leaveAccount(way, generation) { error("left") }
        Net.settle()
        assertTrue(Net.open().none { it.path == "/api/auth/logout" || it.requestMethod == "DELETE" })
        assertFalse(account.state.value.ending)
    }

    @Test
    fun aNewSetupAnswerRequiresConfirmationAgain() {
        store.needsSetup = true
        p.vm.checkPair("ABC234", answers = false)
        Net.settle()
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"name":"Pixel 9","paired":false}"""))
        Net.settle()
        val before = requireNotNull(first.pendingPair)
        assertFalse(before.replaces)
        store.rememberSetup(false, true)
        p.vm.pair(before)
        Net.settle()
        assertTrue(Net.open().none { it.path == "/api/pair" })
        assertEquals(true, first.pendingPair?.replaces)
    }

    @Test
    fun finishingAnEmptySetupChangesTheConfirmationBeforeItCanReplaceTheAccount() {
        store.needsSetup = true
        p.vm.checkPair("ABC234", answers = false)
        Net.settle()
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"name":"Pixel 9","paired":false}"""))
        Net.settle()
        val before = requireNotNull(first.pendingPair)
        assertFalse(before.replaces)
        store.needsSetup = false
        Net.settle()
        assertEquals(true, first.pendingPair?.replaces)
        p.vm.pair(before)
        Net.settle()
        assertTrue(Net.open().none { it.path == "/api/pair" })
    }

    @Test
    fun aStaleDialogCannotReplaceAnAccountThatArrivesBeforeTheTap() {
        p.vm.checkPair("ABC234", answers = false)
        Net.settle()
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"name":"Pixel 9","paired":false}"""))
        Net.settle()
        val before = requireNotNull(first.pendingPair)
        store.pairWith("C")
        p.vm.pair(before)
        Net.settle()
        assertTrue(Net.open().none { it.path == "/api/pair" })
        assertEquals("C", store.token)
    }

    @Test
    fun removalCannotCancelTheReplacementOrLeaveItsWidgetSignedOut() {
        val job = CoroutineScope(Dispatchers.Main.immediate).launch { Session.rejected(p.app, "A") }
        val end = System.nanoTime() + 5_000_000_000
        while (store.token != null) {
            check(System.nanoTime() < end)
            Thread.yield()
        }
        assertTrue(store.pairWith("B"))
        store.refreshAlarmAt = 1234L
        Net.settle()
        assertTrue(job.isCompleted)
        assertEquals("B", store.token)
        assertNull(store.lastError)
        assertEquals(1234L, store.refreshAlarmAt)
    }

    @Test
    fun anAlreadyPairedReplyBelongsOnlyToTheAccountThatAsked() {
        p.vm.checkPair("ABC234", answers = false)
        Net.settle()
        val check = Net.open().single { it.path == "/api/pair/check" }
        assertEquals("Bearer A", check.props["authorization"])
        store.pairWith("B")
        Net.settle()
        check.reply.complete(Reply(200, """{"name":"Pixel 9","paired":true}"""))
        Net.settle()
        assertNull(first.pendingPair)
        assertFalse(first.pairing)
        assertNull(first.pairError)
    }

    @Test
    fun aWindowOnTheOldTimetableDropsItWhenAnotherPairsWithANewOne() {
        assertNotNull(first.answer)
        store.pairWith("B")
        Net.settle()
        assertNull(first.answer)
        assertTrue(first.paired)
    }

    @Test
    fun aSetupStartedInAnotherWindowWaitsOnTheWelcomeScreenUntilItIsDone() {
        removed()
        store.startWith("B")
        Net.settle()
        assertTrue(first.paired)
        assertTrue(account.state.value.setupPaused)
        assertFalse("the setup going on is not marked as left", store.setupPaused)
        assertTrue("pairing here warns that it replaces the setup", account.state.value.setupAnswers)
        assertTrue("opening it shows setup, not the tabs", account.state.value.setupDue)
        store.needsSetup = false
        Net.settle()
        assertFalse(account.state.value.setupPaused)
        assertTrue(account.state.value.setupDone)
        assertFalse(account.state.value.setupDue)
        assertTrue("the card is asked for once it shows, after the choices are saved", p.cards().isEmpty())
    }

    @Test
    fun aSetupTakenUpInAnotherWindowKeepsItsStepAnswersAndSharedLink() {
        removed()
        account.shared("https://nusmods.com/x")
        store.startWith("B")
        Net.settle()
        store.rememberSetup(paused = false, answers = true)
        store.rememberStep(1)
        assertEquals("https://nusmods.com/x", account.state.value.sharedLink)
        account.start({}, {}) { error("reloaded") }
        Net.settle()
        assertEquals(1, account.state.value.setupStep)
        assertTrue(account.state.value.setupAnswers)
        assertTrue(store.setupAnswers)
        assertFalse(store.setupPaused)
    }

    @Test
    fun aPairingWaitingToBeConfirmedWarnsOnceASetupStartsElsewhere() {
        removed()
        p.vm.checkPair("ABC234", answers = false)
        Net.settle()
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"name":"Pixel 9","paired":false}"""))
        Net.settle()
        assertEquals(false, first.pendingPair?.replaces)
        store.startWith("B")
        Net.settle()
        assertEquals(true, first.pendingPair?.replaces)
    }

    @Test
    fun aCheckStillOnItsWayWarnsWhenASetupStartsElsewhereMeanwhile() {
        removed()
        p.vm.checkPair("ABC234", answers = false)
        Net.settle()
        store.startWith("B")
        Net.settle()
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"name":"Pixel 9","paired":false}"""))
        Net.settle()
        assertEquals(true, first.pendingPair?.replaces)
    }

    @Test
    fun finishingSetupDoesNotHideAnAccountThatArrivedMeanwhile() {
        removed()
        store.startWith("B")
        Net.settle()
        var left = false
        store.pairWith("C")
        account.finishSetup(Leaving.SKIP) { left = true }
        Net.settle()
        assertFalse(left)
        assertTrue(account.state.value.setupDone)
        assertTrue(first.paired)
    }

    @Test
    fun clearingWhatIsLeftWhileSignedOutIsNoChangeOfSession() {
        removed()
        val before = store.session.value
        store.clear()
        assertEquals(before, store.session.value)
    }
}
