package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.R
import sh.rcn.terminus.Store

class LeavingPairingTest {
    private fun refuse() {
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(400, """{"error":"that code is wrong or has expired"}"""))
        Net.settle()
    }

    @Test
    fun pairingDiscardsAnswersOnlyAfterConfirmationAndSuccessfulStorage() {
        val p = RealPhone()
        val store = Store(p.app)
        store.anonymous = true
        store.needsSetup = true
        store.rememberSetup(paused = true, answers = true)
        p.vm.submitPair("ABC234", discardAnswers = true)
        Net.settle()
        assertEquals("ABC234", p.vm.state.value.pendingPair?.code)
        assertTrue(Net.open().none { it.path == "/api/pair" })
        p.vm.dismissPairLink()
        assertTrue(store.setupPaused)
        p.vm.checkPairLink("DEF567")
        Net.settle()
        Net.open().single { it.path == "/api/pair/check" }.reply.complete(Reply(200, """{"account":"me@example.org"}"""))
        Net.settle()
        assertEquals("me@example.org", p.vm.state.value.pendingPair?.account)
        assertTrue(Net.open().none { it.path == "/api/pair" })
        p.vm.pair("DEF567")
        Net.settle()
        refuse()
        assertEquals("A", store.token)
        assertTrue(store.setupAnswers)
        assertTrue(store.setupPaused)
        assertTrue(Net.open().none { it.path == "/api/auth/app/merge" })
        p.vm.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(200, """{"token":"B"}"""))
        Net.settle()
        assertEquals("B", store.token)
        assertFalse(store.setupPaused)
        assertFalse(store.needsSetup)
        val merge = Net.open().single { it.path == "/api/auth/app/merge" }
        assertEquals("Bearer B", merge.props["authorization"])
        assertEquals("A", merge.body.getString("anon"))
        assertEquals("account", merge.body.getString("keep"))
        merge.reply.complete(Reply(400, """{"error":"Unavailable"}"""))
        Net.settle()
        assertNull(p.vm.state.value.pairError)
        assertEquals("B", store.token)
        p.answerAll()
        close(p.vm)
    }

    @Test
    fun aWrongCodeIsForgottenOnTheWayBackToWelcome() {
        val p = RealPhone()
        p.vm.unpair()
        p.vm.pair("ABC234")
        Net.settle()
        refuse()
        assertNotNull(p.vm.state.value.pairError)
        p.vm.leavePairing()
        assertNull(p.vm.state.value.pairError)
        close(p.vm)
    }

    @Test
    fun aRefusalThatComesAfterLeavingIsNotSaidButTheNextOneIs() {
        val p = RealPhone()
        p.vm.unpair()
        p.vm.pair("ABC234")
        Net.settle()
        p.vm.leavePairing()
        refuse()
        assertFalse(p.vm.state.value.pairing)
        assertNull(p.vm.state.value.pairError)
        p.vm.pair("DEF567")
        Net.settle()
        refuse()
        assertNotNull(p.vm.state.value.pairError)
        close(p.vm)
    }

    @Test
    fun aRefusalIsSaidWhenPairingWasOpenedAgainBeforeItCame() {
        val p = RealPhone()
        p.vm.unpair()
        p.vm.pair("ABC234")
        Net.settle()
        p.vm.leavePairing()
        p.vm.openPairing()
        refuse()
        assertNotNull(p.vm.state.value.pairError)
        close(p.vm)
    }

    @Test
    fun theReasonForASignOutStays() {
        val p = RealPhone()
        p.prefs.values["signed-out"] = Store.SIGNED_OUT_REMOVED
        p.prefs.values.remove("token")
        close(p.vm)
        p.start()
        p.vm.leavePairing()
        assertEquals(DeviceKind.word(R.string.signed_out_removed), p.vm.state.value.signedOut)
        close(p.vm)
    }
}
