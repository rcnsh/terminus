@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.work.impl.QuietWork
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.LogoutWorker
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store
import sh.rcn.terminus.TicketFile
import sh.rcn.terminus.ui.AccountState
import sh.rcn.terminus.ui.PendingPair

class PairingTest {
    private val p = RealPhone()
    private val store = Store(p.app)

    private val state
        get() = p.vm.state.value

    private val logouts
        get() = QuietWork.queued.map { store.logout(it.workSpec.input.getString(LogoutWorker.PENDING)!!)!! }

    private val unpaired
        get() = logouts.map { it.token }

    @Before fun quiet() = QuietWork.queued.clear()

    @After fun over() = close(p.vm)

    private fun asked(path: String) = Net.open().single { it.path == path }

    private fun answer(path: String, status: Int, json: String): FakeConn {
        val c = asked(path)
        c.reply.complete(Reply(status, json))
        Net.settle()
        return c
    }

    private fun checks(code: String = "ABC234", answers: Boolean = false) {
        p.vm.checkPair(code, answers)
        Net.settle()
    }

    private fun pairs(code: String = "ABC234") {
        p.vm.pair(code)
        Net.settle()
    }

    private fun startsAfresh() {
        p.vm.signedOut()
        QuietWork.queued.clear()
        Net.settle()
    }

    private val wrong = """{"error":"that code is wrong or has expired"}"""
    private val full = """{"error":"that timetable is already on 5 devices, the most there can be; remove one in Devices first"}"""

    @Test
    fun aNewPhoneIsToldWhoMadeTheCodeBeforeItPairs() {
        startsAfresh()
        checks()
        assertTrue(state.pairing)
        val check = answer("/api/pair/check", 200, """{"name":"Pixel 9","platform":"android","paired":false}""")
        assertNull(check.props["authorization"])
        assertEquals(PendingPair("ABC234", "Pixel 9"), state.pendingPair)
        assertFalse(state.pairing)
        assertTrue("nothing is paired before the confirmation", Net.open().none { it.path == "/api/pair" })
        assertNull(store.token)
        pairs()
        assertNull(state.pendingPair)
        answer("/api/pair", 200, """{"token":"B"}""")
        assertEquals("B", store.token)
        assertTrue(state.paired)
        assertEquals("there is no earlier timetable to leave", emptyList<String>(), unpaired)
    }

    @Test
    fun aPhoneWithATimetableIsToldPairingReplacesItAndLeavesItOnlyOnceTheNewKeyIsKept() {
        checks()
        val check = answer("/api/pair/check", 200, """{"name":"Safari on Mac","platform":"web","paired":false}""")
        assertEquals("the server can say whether they already share one", "Bearer A", check.props["authorization"])
        assertEquals(PendingPair("ABC234", "Safari on Mac", replaces = true), state.pendingPair)
        pairs()
        assertEquals("A", store.token)
        assertEquals(emptyList<String>(), unpaired)
        answer("/api/pair", 200, """{"activate":true,"token":"B"}""")
        assertEquals("A", store.token)
        assertEquals(emptyList<String>(), unpaired)
        val confirmed = answer("/api/me", 200, """{"devices":5}""")
        assertEquals("GET", confirmed.requestMethod)
        assertEquals("activate=1", confirmed.url.query)
        assertEquals("Bearer B", confirmed.props["authorization"])
        assertEquals("B", store.token)
        assertEquals(listOf("A"), unpaired)
        assertTrue(logouts.single().replaced)
        assertNull("the old timetable is off the screen", state.answer)
    }

    @Test
    fun anUnfinishedSetupIsReplacedOnlyWhenItHasAnswers() {
        for (answers in listOf(true, false)) {
            store.needsSetup = true
            checks(answers = answers)
            answer("/api/pair/check", 200, """{"name":"Pixel 9","paired":false}""")
            assertEquals(answers, state.pendingPair?.replaces)
            p.vm.dismissPairLink()
            assertNull(state.pendingPair)
        }
        assertEquals("A", store.token)
        assertTrue(store.needsSetup)
    }

    @Test
    fun aPhoneAlreadyOnThatTimetableIsToldSoAndNothingElseHappens() {
        checks()
        answer("/api/pair/check", 200, """{"name":"iPhone","platform":"ios","paired":true}""")
        assertTrue(state.pendingPair!!.already)
        p.vm.dismissPairLink()
        Net.settle()
        assertEquals("A", store.token)
        assertEquals(emptyList<String>(), unpaired)
        assertTrue(Net.open().none { it.path == "/api/pair" })
    }

    @Test
    fun aFullTimetableIsSaidAndThePhoneKeepsItsOwn() {
        checks()
        answer("/api/pair/check", 200, """{"name":"iPhone","paired":false}""")
        pairs()
        answer("/api/pair", 409, full)
        assertEquals("That timetable is already on 5 devices, the most there can be; remove one in Devices first.", state.pairError)
        assertFalse(state.pairing)
        assertEquals("A", store.token)
        assertEquals(emptyList<String>(), unpaired)
    }

    @Test
    fun aWrongCodeIsSaidWithoutAskingToConfirm() {
        checks()
        answer("/api/pair/check", 400, wrong)
        assertEquals("That code is wrong or has expired.", state.pairError)
        assertNull(state.pendingPair)
        assertEquals("A", store.token)
        checks()
        assertNull("said again, not left standing", state.pairError)
        answer("/api/pair/check", 400, wrong)
        assertNotNull(state.pairError)
    }

    @Test
    fun aServerWithoutActivationNeverReceivesTheNewToken() {
        pairs()
        answer("/api/pair", 200, """{"token":"B"}""")
        assertTrue(Net.open().none { it.path == "/api/me" })
        assertNotNull(state.pairError)
        assertEquals("A", store.token)
        assertEquals(emptyList<String>(), unpaired)
    }

    @Test
    fun aLostReplyKeepsTheKeyThePhoneHas() {
        pairs()
        asked("/api/pair").reply.complete(Reply(0, "", lost = true))
        Net.settle()
        assertEquals("A", store.token)
        assertNotNull(state.pairError)
        assertEquals(emptyList<String>(), unpaired)
    }

    @Test
    fun aRejectedOrOfflineKeyLeavesSetupAndItsBackupAlone() {
        store.needsSetup = true
        store.rememberSetup(paused = true, answers = true)
        store.rememberStep(2)
        store.keepTicket("OLD", givenTo = "A")
        for (failure in
            listOf(
                Reply(401, "{}"),
                Reply(500, "{}"),
                Reply(200, "{"),
                Reply(200, "{}"),
                Reply(200, """{"devices":0}"""),
                Reply(200, """{"devices":6}"""),
                Reply(200, """{"devices":1.5}"""),
                Reply(200, """{"devices":"2"}"""),
                Reply(200, """{"devices":null}"""),
                Reply(200, """{"devices":true}"""),
                Reply(200, """{"devices":-1}"""),
                Reply(200, """{"devices":4294967297}"""),
                Reply(0, "", lost = true),
            )) {
            pairs()
            answer("/api/pair", 200, """{"activate":true,"token":"B"}""")
            asked("/api/me").reply.complete(failure)
            Net.settle()
            assertNotNull(failure.text, state.pairError)
            assertFalse(state.pairing)
            assertEquals("A", store.token)
            assertTrue(store.setupPaused)
            assertEquals(2, store.setupStep)
            assertTrue(store.keepsTicket)
            assertFalse("A" in unpaired)
        }
    }

    @Test
    fun confirmationCannotReplaceAnotherAccountThatArrivedFirst() {
        pairs()
        answer("/api/pair", 200, """{"activate":true,"token":"B"}""")
        store.pairWith("C")
        answer("/api/me", 200, """{"devices":2}""")
        assertEquals("C", store.token)
        assertTrue("the window shows the one that arrived", state.justPaired)
        assertFalse(state.pairing)
        assertEquals(listOf("B"), unpaired)
        assertFalse(logouts.single().replaced)
    }

    @Test
    fun killingTheAppDuringConfirmationReopensTheOldTimetable() {
        store.keepTicket("OLD", givenTo = "A")
        pairs()
        answer("/api/pair", 200, """{"activate":true,"token":"B"}""")
        asked("/api/me")
        assertEquals("B", store.logout(store.pendingLogouts().single())!!.token)
        p.reopen(killed = true)
        QuietWork.queued.clear()
        Session.resumeLogouts(p.app)
        assertEquals(listOf("B"), unpaired)
        assertFalse(logouts.single().replaced)
        assertEquals("A", store.token)
        assertTrue(store.keepsTicket)
        assertTrue(state.paired)
        assertFalse("A" in unpaired)
    }

    @Test
    fun aCrashAfterCommittingTheNewKeyLeavesOnlyTheOldKeyToEnd() {
        val pending = store.stageLogout("B", Servers.base)
        assertTrue(store.pairWith("B", replacing = "A", pending = pending))
        p.reopen(killed = true)
        assertEquals("B", store.token)
        Session.resumeLogouts(p.app)
        assertEquals(listOf("A"), unpaired)
        assertTrue(logouts.single().replaced)
    }

    @Test
    fun pairingEndsAnUnfinishedSetupAndItsRestoreTicket() {
        store.needsSetup = true
        store.rememberSetup(paused = true, answers = true)
        store.keepTicket("OLD", givenTo = "A")
        pairs()
        answer("/api/pair", 200, """{"activate":true,"token":"B"}""")
        answer("/api/me", 200, """{"devices":1}""")
        assertFalse(store.setupPaused)
        assertFalse(store.needsSetup)
        assertNull(TicketFile.of(p.app).read(Servers.base))
        val ticket = answer("/api/me/restore-ticket", 200, """{"ticket":"NEW"}""")
        assertEquals("Bearer B", ticket.props["authorization"])
        assertEquals("NEW", TicketFile.of(p.app).read(Servers.base))
    }

    @Test
    fun leavingThePairScreenForgetsAnErrorAndACheckStillOnItsWay() {
        startsAfresh()
        checks()
        answer("/api/pair/check", 400, wrong)
        assertNotNull(state.pairError)
        p.vm.leavePairing()
        assertNull(state.pairError)
        checks()
        p.vm.leavePairing()
        answer("/api/pair/check", 200, """{"name":"Pixel 9","paired":false}""")
        assertNull("nobody is waiting to confirm", state.pendingPair)
        assertFalse(state.pairing)
        checks()
        p.vm.leavePairing()
        answer("/api/pair/check", 400, wrong)
        assertNull(state.pairError)
        checks()
        p.vm.leavePairing()
        p.vm.openPairing()
        answer("/api/pair/check", 400, wrong)
        assertNotNull("opened again before the refusal came", state.pairError)
    }

    @Test
    fun theReasonForLosingThePairingStays() {
        p.prefs.values["signed-out"] = Store.SIGNED_OUT_REMOVED
        p.prefs.values.remove("token")
        forgetStatics()
        close(p.vm)
        p.start()
        p.vm.leavePairing()
        assertEquals(DeviceKind.word(R.string.signed_out_removed), state.signedOut)
    }

    @Test
    fun pairingKeepsATimetableSharedToTheAppToAskAboutAndNothingSetupHeld() {
        val link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        val setup =
            AccountState(
                deviceCount = 1,
                profile = ProfileDoc(JSONObject("""{"homeWalkMin":9}""")),
                importing = true,
                sharedLink = link,
                setupDue = true,
                accountLate = true,
                busy = true,
            )
        assertEquals(AccountState(sharedLink = link, setupDone = true), setup.paired())
    }

    @Test
    fun anUpdateDropsTheEmailAnOlderVersionKept() {
        val token = p.prefs.values["token"]
        p.prefs.values["email"] = "a@example.com"
        p.prefs.values["anonymous"] = false
        close(p.vm)
        p.start()
        assertFalse("email" in p.prefs.values)
        assertFalse("anonymous" in p.prefs.values)
        assertEquals(token, p.prefs.values["token"])
    }

    @Test
    fun aPairedPhoneThatPairsAgainLeavesThePairScreenOnlyOnceItHasTheNewTimetable() {
        p.vm.openPairing()
        checks()
        answer("/api/pair/check", 200, """{"name":"Pixel 9","paired":false}""")
        pairs()
        assertFalse(state.justPaired)
        answer("/api/pair", 409, full)
        assertFalse("still on the pair screen with the reason", state.justPaired)
        assertNotNull(state.pairError)
        pairs()
        answer("/api/pair", 200, """{"activate":true,"token":"B"}""")
        answer("/api/me", 200, """{"devices":2}""")
        assertTrue(state.justPaired)
        p.vm.pairingShown()
        assertFalse(state.justPaired)
    }
}
