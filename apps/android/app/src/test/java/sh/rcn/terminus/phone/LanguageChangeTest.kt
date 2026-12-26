package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.R
import sh.rcn.terminus.Store

class LanguageChangeTest {
    @Test
    fun aFailedPairingIsForgottenWhenTheLanguageChanges() {
        val p = RealPhone()
        p.vm.unpair()
        p.vm.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(400, """{"error":"验证码不对或已失效"}"""))
        Net.settle()
        assertNotNull(p.vm.state.value.pairError)
        p.vm.languageChanged()
        assertNull(p.vm.state.value.pairError)
        close(p.vm)
    }

    @Test
    fun theReasonForASignOutStaysToBeSaidInTheNewLanguage() {
        val p = RealPhone()
        p.prefs.values["signed-out"] = Store.SIGNED_OUT_REMOVED
        p.prefs.values.remove("token")
        close(p.vm)
        p.start()
        val why = DeviceKind.word(R.string.signed_out_removed)
        assertEquals(why, p.vm.state.value.signedOut)
        p.vm.languageChanged()
        assertEquals(why, p.vm.state.value.signedOut)
        close(p.vm)
    }
}
