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
    private fun imports(reply: Reply, before: (AccountViewModel) -> Unit = {}): AccountViewModel {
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
        before(vm)
        vm.import("https://example.com")
        Net.settle()
        Net.open().single { it.path == "/api/me/import" }.reply.complete(reply)
        Net.settle()
        return vm
    }

    private fun reimporting(field: String) =
        imports(Reply(200, """{"profile":{},"term":"Semester 1","missing":[],"unresolved":[]$field}""")) { vm ->
            vm.refresh()
            Net.settle()
            meSays(true)
            Net.open().filter { it.path != "/api/me" }.forEach { it.reply.complete(Reply(404, "{}")) }
            Net.settle()
            assertTrue(vm.state.value.needsReimport)
        }

    private fun meSays(needsReimport: Boolean) {
        val me = """{"email":null,"anonymous":true,"needsReimport":$needsReimport,"term":"Semester 1"}"""
        Net.open().single { it.path == "/api/me" }.reply.complete(Reply(200, me))
        Net.settle()
    }

    @Test
    fun anImportOfAnEndedSemesterStillAsksForAReimport() {
        assertTrue(reimporting(""","needsReimport":true,"reimportReason":"ended"""").state.value.needsReimport)
        assertFalse(reimporting(""","needsReimport":false,"reimportReason":null""").state.value.needsReimport)
    }

    @Test
    fun anImportFromAnOlderServerReadsTheAccountAgain() {
        for (due in listOf(true, false)) {
            val vm = reimporting("")
            meSays(due)
            assertEquals(due, vm.state.value.needsReimport)
        }
    }

    private fun AccountViewModel.importsAgain(term: String, needsReimport: Boolean) {
        import("https://example.com/2")
        Net.settle()
        val reply = """{"profile":{},"term":"$term","missing":[],"unresolved":[],"needsReimport":$needsReimport}"""
        Net.open().single { it.path == "/api/me/import" }.reply.complete(Reply(200, reply))
        Net.settle()
    }

    @Test
    fun anAccountReadForAnOlderImportSaysNothingOfTheNewerOne() {
        val vm = reimporting("")
        vm.importsAgain("Semester 2", needsReimport = false)
        assertEquals("Semester 2", vm.state.value.term)
        meSays(true)
        assertEquals("Semester 2" to false, vm.state.value.run { term to needsReimport })
    }

    @Test
    fun anAccountReadBeforeAnImportSaysNothingOfIt() {
        val vm = reimporting(""","needsReimport":true""")
        vm.refresh()
        Net.settle()
        vm.importsAgain("Semester 2", needsReimport = false)
        meSays(true)
        assertEquals("Semester 2" to false, vm.state.value.run { term to needsReimport })
        vm.refresh()
        Net.settle()
        Net.open().filter { it.path != "/api/me" }.forEach { it.reply.complete(Reply(404, "{}")) }
        meSays(true)
        assertEquals("a later read is believed", "Semester 1" to true, vm.state.value.run { term to needsReimport })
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
