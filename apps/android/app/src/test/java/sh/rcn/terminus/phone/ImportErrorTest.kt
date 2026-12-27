package sh.rcn.terminus.phone

import kotlinx.coroutines.test.internal.Pump
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel

class ImportErrorTest {
    private fun imports(reply: Reply): AccountViewModel {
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
        Net.open().single { it.path == "/api/me/import" }.reply.complete(reply)
        Net.settle()
        return vm
    }

    private fun refused() = imports(Reply(400, """{"error":"That is not a share link."}"""))

    private fun imported(unplaced: String = "", missing: String = "") =
        imports(Reply(200, """{"profile":{},"imported":1,"term":"Semester 1","missing":[$missing],"unresolved":[$unplaced]}""")).state.value

    @Test
    fun continueLeavesTheTimetableOnlyWhenTheWholeImportWasPlaced() {
        assertTrue(imported().importedWhole)
        val lost = imported(unplaced = """{"module":"CS2030","day":1,"arriveByMin":600,"endMin":660,"venue":"X1"}""")
        assertEquals(1, lost.unplaced.size)
        assertFalse(lost.importedWhole)
        assertFalse(imported(missing = "\"CS9999\"").importedWhole)
        assertFalse(refused().state.value.importedWhole)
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
