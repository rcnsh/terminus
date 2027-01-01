package sh.rcn.terminus.phone

import java.io.IOException
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel

private const val LINK = "https://example.com"

class ImportReviewTest {
    private val app = App()
    private val all = java.util.concurrent.CopyOnWriteArrayList<String>()
    private val vm: AccountViewModel

    init {
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        Net.onAsk = { all += it.path }
        app.prefs.values["crash-reports"] = false
        Store(app).startWith("A")
        Pump.thread = Thread.currentThread()
        vm = AccountViewModel(app)
        vm.refresh()
        Net.settle()
        answer("/api/me", 200, ME)
        answer("/api/me/profile", 200, SAVED)
    }

    private val state
        get() = vm.state.value

    private fun open(path: String) = Net.open().filter { it.path == path }

    private fun sent(path: String) = all.count { it == path }

    private fun answer(path: String, status: Int, json: String) {
        open(path).single().reply.complete(Reply(status, json, headers = mapOf("etag" to "v2")))
        Net.settle()
    }

    private fun lose(path: String) {
        open(path).single().reply.completeExceptionally(IOException("reset"))
        Net.settle()
    }

    private fun import(link: String = LINK) {
        vm.import(link)
        Net.settle()
    }

    private fun confirm() {
        vm.confirmImport()
        Net.settle()
    }

    private fun asks() {
        import()
        answer(PREVIEW, 200, replaces())
    }

    private fun classes() = state.profile?.trips?.map { it.label }

    @Test
    fun aLinkThatRemovesAClassShowsTheServersWordsAndSavesNothingUntilItIsConfirmed() {
        asks()
        val review = state.review!!
        assertEquals("Replace imported classes?" to "Replace", review.preview.run { title to action })
        assertEquals(listOf("missing", "removed", "kept"), review.preview.groups.map { it.kind })
        assertEquals("Wed 09:00 · LT19", review.preview.groups[1].classes.single().where)
        assertEquals("Mon 10:00" to "Skipped", review.preview.groups[2].classes.single().run { where to note })
        assertEquals(0, sent(APPLY))
        assertEquals(listOf("CS2030", "MA2001"), classes())
        confirm()
        assertEquals(LINK to "a", open(APPLY).single().body.run { getString("share") to getString("review") })
        assertTrue(state.review!!.saving)
        answer(APPLY, 200, applied(profile = AFTER))
        assertNull(state.review)
        assertEquals(listOf("CS2030"), classes())
        assertEquals(1, state.imported?.classes)
        assertEquals(listOf("1 module not found. XX9999 has no classes in Semester 1."), state.imported?.leftOut?.map { it.said })
    }

    @Test
    fun cancellingTheQuestionSendsNothingMoreAndKeepsTheTimetable() {
        asks()
        val before = all.size
        vm.cancelImport()
        confirm()
        assertNull(state.review)
        assertEquals(before, all.size)
        assertEquals(listOf("CS2030", "MA2001"), classes())
    }

    @Test
    fun aPreviewThatLandsAfterItWasCancelledChangesNothing() {
        for (json in listOf(adds(), replaces())) {
            import()
            val reading = open(PREVIEW).single()
            vm.cancelImport()
            assertFalse(state.importing)
            reading.reply.complete(Reply(200, json))
            Net.settle()
            assertNull(state.review)
            assertNull(state.importError)
        }
        assertEquals(0, sent(APPLY))
        import("$LINK/2")
        answer(PREVIEW, 200, replaces("b"))
        assertEquals("the next link is the one asked about", "b", state.review?.preview?.review)
    }

    @Test
    fun anAccountSwitchEndsTheQuestionAndTheReading() {
        import()
        val reading = open(PREVIEW).single()
        assertTrue(Store(app).pairWith("B"))
        Net.settle()
        reading.reply.complete(Reply(200, adds()))
        Net.settle()
        assertEquals(0, sent(APPLY))
        assertNull(state.review)
    }

    @Test
    fun signingOutWithTheQuestionOpenSendsNothing() {
        asks()
        vm.reset()
        confirm()
        assertNull(state.review)
        assertEquals(0, sent(APPLY))
    }

    @Test
    fun twoQuickTapsSendOneApply() {
        asks()
        vm.confirmImport()
        vm.confirmImport()
        Net.settle()
        confirm()
        vm.cancelImport()
        assertEquals(1, sent(APPLY))
        assertNotNull("it cannot be closed once it is being saved", state.review)
    }

    @Test
    fun aTimetableChangedMeanwhileAsksAgainWithTheNewPreview() {
        asks()
        confirm()
        answer(APPLY, 409, CHANGED)
        assertEquals("Your timetable changed.", state.review?.error)
        assertEquals("Update", state.review?.preview?.action)
        assertEquals(listOf("CS2030", "MA2001"), classes())
        confirm()
        assertEquals("b", JSONObject(open(APPLY).single().body.toString()).getString("review"))
    }

    @Test
    fun anImportThatOnlyAddsAsksWhenTheTimetableChangedMeanwhile() {
        import()
        answer(PREVIEW, 200, adds())
        answer(APPLY, 409, """{"error":"what this link imports changed","preview":${adds()}}""")
        assertEquals("What this link imports changed.", state.review?.error)
        assertEquals(1, sent(APPLY))
    }

    @Test
    fun aLostReplyIsSentAgainFromTheQuestion() {
        asks()
        confirm()
        val first = open(APPLY).single().body.toString()
        lose(APPLY)
        assertNotNull(state.review?.error)
        confirm()
        assertEquals(first, open(APPLY).single().body.toString())
        answer(APPLY, 200, applied(profile = AFTER, already = true))
        assertNull(state.review)
        assertEquals(listOf("CS2030"), classes())
        assertEquals(1, sent(PREVIEW))
    }

    @Test
    fun aLostReplyIsSentAgainByImportWhenNothingWasAsked() {
        import()
        answer(PREVIEW, 200, adds())
        val first = open(APPLY).single().body.toString()
        lose(APPLY)
        assertNotNull(state.importError)
        import()
        assertEquals(first, open(APPLY).single().body.toString())
        answer(APPLY, 200, applied(profile = AFTER, already = true))
        assertNull(state.importError)
        assertEquals(1, sent(PREVIEW))
    }

    @Test
    fun anotherLinkAfterALostReplyIsPreviewedFirst() {
        import()
        answer(PREVIEW, 200, adds())
        lose(APPLY)
        import("$LINK/2")
        assertEquals("$LINK/2", open(PREVIEW).single().body.getString("share"))
        assertEquals(1, sent(APPLY))
        answer(PREVIEW, 200, replaces())
    }

    @Test
    fun cancellingAfterALostReplyOrA409ReadsTheTimetableOnce() {
        for (end in listOf<() -> Unit>({ lose(APPLY) }, { answer(APPLY, 409, CHANGED) })) {
            asks()
            confirm()
            val before = sent("/api/me/profile")
            end()
            assertEquals(before, sent("/api/me/profile"))
            vm.cancelImport()
            Net.settle()
            assertEquals(before + 1, sent("/api/me/profile"))
            answer("/api/me", 200, ME)
            answer("/api/me/profile", 200, AFTER)
            assertEquals(listOf("CS2030"), classes())
        }
    }

    @Test
    fun aRefusalIsSaidInTheServersWordsWhereTheRiderIs() {
        for (status in listOf(400, 409, 413, 422, 502)) {
            import()
            answer(PREVIEW, status, """{"error":"refused with $status"}""")
            assertEquals("Refused with $status.", state.importError)
            asks()
            confirm()
            answer(APPLY, status, """{"error":"refused with $status"}""")
            assertEquals("Refused with $status.", state.review?.error)
            vm.cancelImport()
            Net.settle()
            open("/api/me/profile").forEach { it.reply.complete(Reply(200, SAVED)) }
            Net.settle()
        }
    }

    private fun savesAndLeaves() {
        import()
        answer(PREVIEW, 200, adds())
        vm.leaveImport()
    }

    private fun said() = (state.saveNote as? SaveNote.NotSaved)?.also { vm.saveNoteShown(it) }?.why

    @Test
    fun aQuestionA409OpensAfterThePageWasLeftWaitsThereAndTheReasonIsSaidOnce() {
        savesAndLeaves()
        answer(APPLY, 409, CHANGED)
        assertNull(state.question)
        assertEquals(state.review?.error, said())
        assertNotNull(state.review?.error)
        vm.leaveImport()
        assertNull(state.question)
        vm.importPageShown()
        assertEquals("b", state.question?.preview?.review)
        assertNull("said once", said())
        confirm()
        assertEquals("b", open(APPLY).single().body.getString("review"))
        answer(APPLY, 200, applied(profile = AFTER))
        assertEquals(listOf("CS2030"), classes())
    }

    @Test
    fun aFailedSaveIsSaidOnceWhereTheRiderIsAndKeptOnItsPage() {
        savesAndLeaves()
        lose(APPLY)
        assertNotNull(state.importError)
        assertEquals(state.importError, said())
        vm.importPageShown()
        assertNull(said())
        import()
        lose(APPLY)
        assertNotNull(state.importError)
        assertNull("the page says it", said())
    }

    @Test
    fun aSaveThatFailsAfterThePageWasLeftKeepsItsLinkForTheForm() {
        for (fail in listOf({ lose(APPLY) }, { answer(APPLY, 409, CHANGED) })) {
            import("$LINK/2")
            answer(PREVIEW, 200, adds())
            vm.leaveImport()
            fail()
            assertEquals("$LINK/2", state.linkShown)
            vm.importPageShown()
            assertEquals("$LINK/2", state.linkShown)
            vm.leaveImport()
            assertEquals("once seen, leaving ends it", state.profile?.share.orEmpty(), state.linkShown)
            open("/api/me").forEach { it.reply.complete(Reply(200, ME)) }
            open("/api/me/profile").forEach { it.reply.complete(Reply(200, SAVED)) }
            Net.settle()
        }
    }

    @Test
    fun leavingThePageEndsAnOpenQuestion() {
        asks()
        vm.leaveImport()
        assertNull(state.review)
        assertEquals(0, sent(APPLY))
    }

    @Test
    fun aNewSharedLinkReplacesAQuestionThatWaits() {
        savesAndLeaves()
        answer(APPLY, 409, CHANGED)
        vm.shared("$LINK/2")
        Net.settle()
        assertNull(state.review)
        assertTrue(state.sharedWaits)
    }

    @Test
    fun aSharedLinkAsksEvenWhenItOnlyAdds() {
        vm.shared(LINK)
        assertTrue(state.sharedNew)
        vm.importShared()
        Net.settle()
        answer(PREVIEW, 200, adds())
        assertEquals("Add 2 classes?", state.review?.preview?.title)
        assertEquals(0, sent(APPLY))
        vm.cancelImport()
        assertEquals("the form keeps the link", LINK to false, state.run { sharedLink to sharedNew })
    }

    @Test
    fun aLinkSharedWhileAnotherIsSavedIsStillAskedAbout() {
        import()
        answer(PREVIEW, 200, adds())
        vm.shared("$LINK/2")
        answer(APPLY, 200, applied(profile = AFTER))
        assertEquals("$LINK/2" to true, state.run { sharedLink to sharedNew })
        vm.importShared()
        Net.settle()
        assertEquals("$LINK/2", open(PREVIEW).single().body.getString("share"))
        answer(PREVIEW, 200, replaces("b"))
        assertEquals("b", state.review?.preview?.review)
        assertEquals(1, sent(APPLY))
    }

    @Test
    fun aLinkSharedWhileAnotherIsSavedWaitsForTheQuestionA409Opens() {
        for (finish in listOf<() -> Unit>({ vm.cancelImport() }, { confirmAgain() })) {
            import()
            answer(PREVIEW, 200, adds())
            vm.shared("$LINK/2")
            assertFalse(state.sharedWaits)
            answer(APPLY, 409, CHANGED)
            assertFalse("the first question is still open", state.sharedWaits)
            vm.importShared()
            assertTrue("asking too early does not lose it", state.sharedNew)
            finish()
            Net.settle()
            assertTrue(state.sharedWaits)
            vm.importShared()
            Net.settle()
            Net.open()
                .filter { it.path.startsWith("/api/me") && it.requestMethod == "GET" }
                .forEach { it.reply.complete(Reply(200, SAVED)) }
            Net.settle()
            assertEquals("$LINK/2", open(PREVIEW).single().body.getString("share"))
            answer(PREVIEW, 200, replaces("c"))
            assertEquals("c", state.review?.preview?.review)
            vm.cancelImport()
            vm.dismissShared()
            Net.settle()
        }
    }

    private fun confirmAgain() {
        confirm()
        answer(APPLY, 200, applied(profile = AFTER))
    }

    @Test
    fun aLinkSharedDuringASaveThatFailsIsAskedAboutThoughThePageWasLeft() {
        import()
        answer(PREVIEW, 200, adds())
        vm.shared("$LINK/2")
        vm.leaveImport()
        lose(APPLY)
        assertEquals(state.importError, said())
        vm.importShared()
        Net.settle()
        answer(PREVIEW, 200, replaces("b"))
        assertEquals("b", state.question?.preview?.review)
        vm.cancelImport()
        Net.settle()
        assertNull("asked once", state.review)
        assertFalse(state.sharedWaits)
    }

    @Test
    fun sharingTheLinkThatIsBeingSavedDoesNotHoldBackTheNextOne() {
        import()
        answer(PREVIEW, 200, adds())
        vm.shared(LINK)
        answer(APPLY, 200, applied(profile = AFTER))
        vm.importShared()
        assertEquals(null to false, state.run { sharedLink to sharedNew })
    }

    @Test
    fun aChangeMadeWhileAnImportIsSavedStaysOnTopOfIt() {
        import()
        answer(PREVIEW, 200, adds())
        vm.edit { it.homeWalkMin = 9 }
        Net.settle()
        assertTrue("held until the import answers", open("/api/me/profile").none { it.requestMethod == "PUT" })
        answer(APPLY, 200, applied(profile = AFTER))
        assertEquals(9, state.profile?.homeWalkMin)
        val saving = open("/api/me/profile").single { it.requestMethod == "PUT" }
        assertEquals(
            listOf("CS2030"),
            JSONObject(saving.body.toString()).getJSONArray("trips").let { a ->
                List(a.length()) { a.getJSONObject(it).getString("label") }
            },
        )
        saving.reply.complete(Reply(200, AFTER, headers = mapOf("etag" to "v3")))
        Net.settle()
    }

    private companion object {
        const val ME = """{"devices":2,"needsReimport":false,"term":"Semester 1"}"""

        fun lesson(label: String) = """{"day":1,"arriveByMin":600,"endMin":720,"to":"COM3","label":"$label","venue":"COM3"}"""

        val SAVED = """{"share":"old","trips":[${lesson("CS2030")},${lesson("MA2001")}],"unresolved":[]}"""
        val CHANGED = """{"error":"your timetable changed","preview":${replaces("b", "Update")}}"""
        val AFTER = """{"share":"$LINK","trips":[${lesson("CS2030")}],"unresolved":[]}"""
    }
}
