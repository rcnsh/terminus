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
    private fun imports(reply: Reply, seen: String = adds(), before: (AccountViewModel) -> Unit = {}): AccountViewModel {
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
        Net.open().single { it.path == PREVIEW }.reply.complete(reply.takeIf { it.status != 200 } ?: Reply(200, seen))
        Net.settle()
        if (reply.status == 200) Net.open().single { it.path == APPLY }.reply.complete(reply)
        Net.settle()
        return vm
    }

    private fun reimporting(needsReimport: Boolean) =
        imports(Reply(200, applied(needsReimport = needsReimport))) { vm ->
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
        assertTrue(reimporting(true).state.value.needsReimport)
        assertFalse(reimporting(false).state.value.needsReimport)
    }

    private fun AccountViewModel.importsAgain(term: String, needsReimport: Boolean) {
        import("https://example.com/2")
        Net.settle()
        Net.open().single { it.path == PREVIEW }.reply.complete(Reply(200, adds()))
        Net.settle()
        Net.open().single { it.path == APPLY }.reply.complete(Reply(200, applied(term, needsReimport)))
        Net.settle()
    }

    @Test
    fun anAccountReadBeforeAnImportSaysNothingOfIt() {
        val vm = reimporting(true)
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

    private fun imported(unplaced: String = "", seen: String = adds()) =
        imports(Reply(200, applied(profile = """{"share":"s","trips":[{},{},{}],"unresolved":[$unplaced]}""")), seen).state.value

    @Test
    fun anySuccessfulImportSaysWhatWasAddedAndLeftOut() {
        val whole = imported()
        assertTrue(whole.timetableSaved)
        assertEquals("what was added, not all there is", 2 to emptyList<Any>(), whole.imported?.run { classes to leftOut })
        val pending = imported(unplaced = """{"module":"CS2030","day":1,"arriveByMin":600,"endMin":660,"venue":"E-Hybrid_C"}""")
        assertTrue(pending.timetableSaved)
        assertEquals("E-Hybrid_C", pending.unplaced.single().venue)
        val warned = imported(seen = adds(group("needsStop", 1, "1 class needs a stop"), group("online", 1, "1 class online", "Not added")))
        assertEquals(listOf("1 class online. Not added."), warned.imported?.leftOut?.map { it.said })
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
