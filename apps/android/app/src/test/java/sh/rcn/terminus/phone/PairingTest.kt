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
import sh.rcn.terminus.Store
import sh.rcn.terminus.TicketFile
import sh.rcn.terminus.ui.AccountState
import sh.rcn.terminus.ui.PendingPair

class PairingTest {
    private val p = RealPhone()
    private val store = Store(p.app)

    private val state
        get() = p.vm.state.value

    private val unpaired
        get() = QuietWork.queued.map { it.workSpec.input.getString(LogoutWorker.TOKEN) }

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
        p.vm.unpair()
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
        answer("/api/pair", 200, """{"token":"B"}""")
        assertEquals("B", store.token)
        assertEquals(listOf("A"), unpaired)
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
    fun aLostReplyKeepsTheKeyThePhoneHas() {
        pairs()
        asked("/api/pair").reply.complete(Reply(0, "", lost = true))
        Net.settle()
        assertEquals("A", store.token)
        assertNotNull(state.pairError)
        assertEquals(emptyList<String>(), unpaired)
    }

    @Test
    fun pairingEndsAnUnfinishedSetupAndItsRestoreTicket() {
        store.needsSetup = true
        store.rememberSetup(paused = true, answers = true)
        store.keepTicket("OLD", givenTo = "A")
        pairs()
        answer("/api/pair", 200, """{"token":"B"}""")
        assertFalse(store.setupPaused)
        assertFalse(store.needsSetup)
        assertNull(TicketFile.of(p.app).read(sh.rcn.terminus.Servers.base))
        val ticket = answer("/api/me/restore-ticket", 200, """{"ticket":"NEW"}""")
        assertEquals("Bearer B", ticket.props["authorization"])
        assertEquals("NEW", TicketFile.of(p.app).read(sh.rcn.terminus.Servers.base))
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
        answer("/api/pair", 200, """{"token":"B"}""")
        assertTrue(state.justPaired)
        p.vm.pairingShown()
        assertFalse(state.justPaired)
    }
}
