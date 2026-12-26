package sh.rcn.terminus.phone

import kotlinx.coroutines.test.internal.Pump
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel

class ImportErrorTest {
    private fun refused(): AccountViewModel {
        val app = App()
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        Net.onAsk = {}
        app.prefs.values["crash-reports"] = false
        Store(app).startWith("A")
        Pump.thread = Thread.currentThread()
        val vm = AccountViewModel(app)
        vm.import("https://example.com")
        Net.settle()
        Net.open().single { it.path == "/api/me/import" }.reply.complete(Reply(400, """{"error":"That is not a share link."}"""))
        Net.settle()
        return vm
    }

    @Test
    fun aFailedImportIsKeptApartFromWhatEveryStepSays() {
        val vm = refused()
        assertEquals("That is not a share link.", vm.state.value.importError)
        assertNull(vm.state.value.message)
    }

    @Test
    fun aFailedImportThatWasSeenIsForgottenWhenSetupEnds() {
        val vm = refused()
        vm.importErrorSeen()
        vm.setupLeft()
        assertNull(vm.state.value.importError)
    }

    @Test
    fun aFailedImportNobodySawIsLeftForSettingsToSay() {
        val vm = refused()
        vm.setupLeft()
        assertEquals("That is not a share link.", vm.state.value.importError)
    }
}
