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
        val me = """{"devices":1,"needsReimport":$needsReimport,"term":"Semester 1"}"""
        Net.open().single { it.path == "/api/me" }.reply.complete(Reply(200, me))
        Net.settle()
    }

    @Test
    fun anImportOfAnEndedSemesterStillAsksForAReimport() {
        assertTrue(reimporting(""","needsReimport":true,"reimportReason":"ended"""").state.value.needsReimport)
        assertFalse(reimporting(""","needsReimport":false,"reimportReason":null""").state.value.needsReimport)
    }

    private fun AccountViewModel.importsAgain(term: String, needsReimport: Boolean) {
        import("https://example.com/2")
        Net.settle()
        val reply = """{"profile":{},"term":"$term","missing":[],"unresolved":[],"needsReimport":$needsReimport}"""
        Net.open().single { it.path == "/api/me/import" }.reply.complete(Reply(200, reply))
        Net.settle()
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

    private fun imported(unplaced: String = "", missing: String = "", more: String = "") =
        imports(Reply(200, """{"profile":{"share":"s"},"term":"Semester 1","missing":[$missing],"unresolved":[$unplaced]$more}"""))
            .state
            .value

    @Test
    fun anySuccessfulImportIsSavedWithItsWarnings() {
        val whole = imported()
        assertTrue(whole.timetableSaved)
        assertEquals(0, whole.imported?.outsideNetwork)
        val pending = imported(unplaced = """{"module":"CS2030","day":1,"arriveByMin":600,"endMin":660,"venue":"E-Hybrid_C"}""")
        assertTrue(pending.timetableSaved)
        assertEquals("E-Hybrid_C", pending.unplaced.single().venue)
        val warned = imported(missing = "\"CS9999\"", more = ""","dropped":2,"outsideNetwork":3""")
        assertTrue(warned.timetableSaved)
        assertEquals(Triple(listOf("CS9999"), 2, 3), warned.imported?.run { Triple(missing, dropped, outsideNetwork) })
        assertFalse(refused().state.value.timetableSaved)
    }

    @Test
    fun aSavedTimetableKeepsTheImportFoldedUntilItIsNeeded() {
        val saved = imported()
        assertFalse(saved.importOpen(changing = false))
        assertTrue(saved.importOpen(changing = true))
        assertTrue(saved.copy(needsReimport = true).importOpen(changing = false))
        assertTrue(saved.copy(sharedLink = "https://example.com/2").importOpen(changing = false))
        assertTrue(saved.copy(importError = "No").importOpen(changing = false))
        assertTrue(saved.copy(importing = true).importOpen(changing = false))
        assertTrue(refused().state.value.importOpen(changing = false))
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
