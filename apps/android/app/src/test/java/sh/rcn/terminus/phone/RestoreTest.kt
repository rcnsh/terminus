@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.work.impl.QuietWork
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.internal.Pump
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.w3c.dom.Element
import sh.rcn.terminus.Leaving
import sh.rcn.terminus.LogoutWorker
import sh.rcn.terminus.RestoreTicket
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store
import sh.rcn.terminus.TicketFile
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.Leave
import sh.rcn.terminus.ui.MainViewModel
import sh.rcn.terminus.ui.Restore

class RestoreTest {
    private val app = App()
    private val store = Store(app)
    private val file = File(app.filesDir, TicketFile.PATH)
    private var vm: MainViewModel? = null

    private val state
        get() = vm!!.state.value

    private val unpaired
        get() = QuietWork.queued.map { store.logout(it.workSpec.input.getString(LogoutWorker.PENDING)!!)!!.token }

    @Before
    fun quiet() {
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        Net.onAsk = {}
        QuietWork.queued.clear()
        app.prefs.values["crash-reports"] = false
        Pump.thread = Thread.currentThread()
    }

    @After
    fun over() {
        vm?.let { close(it) }
        Net.conns.forEach { it.disconnect() }
        Net.settle()
    }

    private fun opens() {
        vm?.let { close(it) }
        vm = MainViewModel(app)
        Net.settle()
    }

    private fun backedUp(ticket: String = "OLD", server: String = Servers.base) = TicketFile.of(app).keep(server, ticket)

    private fun kept() = TicketFile.of(app).read(Servers.base)

    private fun asked(path: String) = Net.open().single { it.path == path }

    private fun answer(path: String, status: Int, json: String): FakeConn {
        val c = asked(path)
        c.reply.complete(Reply(status, json, lost = status == 0))
        Net.settle()
        return c
    }

    private fun asksForATicket() {
        CoroutineScope(Dispatchers.Main).launch { RestoreTicket.keep(app) }
        Net.settle()
    }

    @Test
    fun aRestoredPhoneRejoinsBeforeTheWelcomeScreen() {
        backedUp()
        opens()
        assertEquals(Restore.Asking, state.restore)
        val sent = answer("/api/restore", 200, """{"token":"B","ticket":"NEW"}""")
        assertEquals("OLD", sent.body.getString("ticket"))
        assertTrue("the server trades a ticket for a phone only", sent.props["x-terminus-client"]!!.startsWith("android/"))
        assertNull(sent.props["authorization"])
        assertEquals("B", store.token)
        assertEquals("NEW", kept())
        assertTrue(state.paired)
        assertNull(state.restore)
        assertTrue("whether setup was finished is asked", store.setupUnknown)
        assertEquals("the new key is used at once", "Bearer B", asked("/api/me/next").props["authorization"])
        assertTrue("it has its own ticket already", Net.open().none { it.path == "/api/me/restore-ticket" })
        assertEquals("the old phone keeps working", emptyList<String>(), unpaired)
    }

    @Test
    fun aPairingCodeArrivingDuringRestoreChecksTheRestoredAccountOnce() {
        backedUp()
        opens()
        val main = requireNotNull(vm)
        main.checkPair("ABC234", answers = false)
        answer("/api/restore", 200, """{"token":"B","ticket":"NEW"}""")
        assertTrue(state.pairing)
        assertFalse(state.justPaired)
        main.checkPair("DEF567", answers = false)
        Net.settle()
        val check = answer("/api/pair/check", 200, """{"name":"Pixel","paired":false}""")
        assertEquals("Bearer B", check.props["authorization"])
        assertEquals("ABC234", state.pendingPair?.code)
        assertFalse(state.pairing)
    }

    @Test
    fun aRestoredPhoneReplacesTheCardAndDayWhenSetupIsRequired() {
        backedUp()
        opens()
        answer("/api/restore", 200, """{"token":"B","ticket":"NEW"}""")
        val main = requireNotNull(vm)
        val other = MainViewModel(app)
        val account = AccountViewModel(app)
        try {
            val before = asked("/api/me/next")
            val day = asked("/api/me/day")
            other.load()
            account.settleSetup()
            Net.settle()
            answer("/api/me", 200, """{"devices":1,"onboarding":"full"}""")
            assertTrue(store.needsSetup)
            assertTrue(before.ended)
            assertTrue(day.ended)
            account.finishSetup(Leaving.SKIP, main::afterSetup)
            other.load()
            main.load()
            Net.settle()
            assertFalse(store.needsSetup)
            assertEquals("Bearer B", asked("/api/me/next").props["authorization"])
            assertEquals("Bearer B", asked("/api/me/day").props["authorization"])
        } finally {
            close(account)
            close(other)
        }
    }

    @Test
    fun aLateRefusalCannotEraseTheTicketRestoredInAnotherWindow() {
        backedUp()
        opens()
        val first = asked("/api/restore")
        val other = MainViewModel(app)
        try {
            Net.settle()
            val second = Net.open().single { it.path == "/api/restore" && it !== first }
            first.reply.complete(Reply(200, """{"token":"B","ticket":"NEW"}"""))
            Net.settle()
            assertTrue(store.keepsTicket)
            second.reply.complete(Reply(400, """{"error":"that restore ticket no longer works"}"""))
            Net.settle()
            assertTrue(store.keepsTicket)
            assertEquals("NEW", kept())
            assertNull(other.state.value.restore)
        } finally {
            close(other)
        }
    }

    @Test
    fun aRefusedTicketIsForgottenAndTheWelcomeScreenShown() {
        backedUp()
        opens()
        answer("/api/restore", 400, """{"error":"that restore ticket no longer works"}""")
        assertNull(state.restore)
        assertFalse(state.paired)
        assertFalse(file.exists())
        opens()
        assertNull(state.restore)
        assertEquals(emptyList<FakeConn>(), Net.open())
    }

    @Test
    fun aTicketIsKeptWhenTheServerCannotBeReachedOrTheTimetableIsFull() {
        backedUp()
        opens()
        answer("/api/restore", 0, "")
        assertTrue(state.restore is Restore.Failed)
        assertEquals("OLD", kept())
        vm!!.restore()
        Net.settle()
        assertEquals(Restore.Asking, state.restore)
        answer("/api/restore", 409, """{"error":"that timetable is already on 5 devices"}""")
        assertEquals(Restore.Failed("That timetable is already on 5 devices."), state.restore)
        assertEquals("OLD", kept())
        vm!!.leaveRestore()
        assertNull(state.restore)
        assertEquals("the next launch tries again", "OLD", kept())
        vm!!.restore()
        vm!!.restore()
        Net.settle()
        answer("/api/restore", 200, """{"token":"B","ticket":"NEW"}""")
        assertEquals("B", store.token)
    }

    @Test
    fun aPhoneThatCannotReadItsKeyTradesItsTicket() {
        store.startWith("A")
        store.keepTicket("OLD", givenTo = "A")
        app.prefs.values["answer"] = "{}"
        app.prefs.values["token"] = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        forgetStatics()
        opens()
        assertNotNull("said if the ticket is no use", state.signedOut)
        assertEquals(Restore.Asking, state.restore)
        assertNull(app.prefs.values["answer"])
        answer("/api/restore", 200, """{"token":"B","ticket":"NEW"}""")
        assertNull(state.signedOut)
        assertEquals("B", store.token)
    }

    @Test
    fun aPhoneWithAKeyOrWithoutATicketRestoresNothing() {
        opens()
        assertNull(state.restore)
        store.startWith("A")
        backedUp()
        opens()
        assertNull(state.restore)
        assertTrue(Net.open().none { it.path == "/api/restore" })
    }

    @Test
    fun aTicketOfAnotherServerIsSentNowhere() {
        backedUp(server = "https://elsewhere.example")
        opens()
        assertNull(state.restore)
        assertEquals(emptyList<FakeConn>(), Net.open())
    }

    @Test
    fun aPhoneAsksOnceForATicketAndAgainOnlyForAnotherKey() {
        store.startWith("A")
        asksForATicket()
        asksForATicket()
        assertEquals("Bearer A", answer("/api/me/restore-ticket", 200, """{"ticket":"T1"}""").props["authorization"])
        assertEquals("T1", kept())
        asksForATicket()
        assertEquals(emptyList<FakeConn>(), Net.open())
        store.pairWith("B")
        assertNull("the ticket went with its key", kept())
        asksForATicket()
        assertEquals("Bearer B", asked("/api/me/restore-ticket").props["authorization"])
    }

    @Test
    fun aConsumedTicketIsReplacedOnceEvenWithOverlappingAccountReads() {
        store.startWith("A")
        store.keepTicket("OLD", givenTo = "A")
        val account = AccountViewModel(app)
        try {
            account.refresh()
            Net.settle()
            val slow = asked("/api/me")
            assertNull(slow.url.query)
            account.refresh()
            Net.settle()
            val missing = Reply(200, """{"hasRestoreTicket":false}""")
            Net.open().single { it.path == "/api/me" && it !== slow }.reply.complete(missing)
            Net.settle()
            asksForATicket()
            assertEquals("Bearer A", answer("/api/me/restore-ticket", 200, """{"ticket":"NEW"}""").props["authorization"])
            assertEquals("NEW", kept())
            slow.reply.complete(missing)
            Net.settle()
            assertTrue(Net.open().none { it.path == "/api/me/restore-ticket" })
        } finally {
            close(account)
        }
    }

    @Test
    fun losingTheNewTicketReplyLeavesNoConsumedTicketToBlockTheNextTry() {
        store.startWith("A")
        store.keepTicket("OLD", givenTo = "A")
        val account = AccountViewModel(app)
        try {
            account.refresh()
            Net.settle()
            answer("/api/me", 200, """{"hasRestoreTicket":false}""")
            answer("/api/me/restore-ticket", 0, "")
            assertNull(kept())
            assertTrue(Net.open().none { it.path == "/api/me/restore-ticket" })
            asksForATicket()
            answer("/api/me/restore-ticket", 200, """{"ticket":"NEW"}""")
            assertEquals("NEW", kept())
        } finally {
            close(account)
        }
    }

    @Test
    fun aTicketThatComesAfterTheKeyIsGoneIsNotKept() {
        store.startWith("A")
        asksForATicket()
        Session.clearLocal(app)
        answer("/api/me/restore-ticket", 200, """{"ticket":"T1"}""")
        assertFalse(file.exists())
    }

    @Test
    fun unpairingDeletingAndBeingRemovedForgetTheTicket() {
        val ways =
            mapOf<String, () -> Unit>(
                "unpair" to
                    {
                        val account = AccountViewModel(app)
                        account.leaveAccount(Leave.Unpair, account.state.value.generation, vm!!::signedOut)
                        Net.settle()
                        answer("/api/auth/logout", 200, "{}")
                        close(account)
                    },
                "delete" to { vm!!.signedOut() },
                "removed elsewhere" to { store.signOutIf("A") },
            )
        for ((name, leave) in ways) {
            store.startWith("A")
            store.keepTicket("T1", givenTo = "A")
            opens()
            leave()
            Net.settle()
            assertFalse(name, file.exists())
            opens()
            assertNull(name, state.restore)
        }
    }

    @Test
    fun theKeyIsNeverWrittenToTheFileTheBackupCarries() {
        val key = "KEY-0f8a71c2"
        store.startWith(key)
        store.keepTicket("T1", givenTo = key)
        val sealed = app.prefs.values.getValue("token") as String
        val written = app.filesDir.walk().filter { it.isFile }.associate { it.relativeTo(app.filesDir).path to it.readText() }
        assertEquals("${Servers.base}\nT1\n", written.getValue(TicketFile.PATH))
        for ((path, text) in written) for (secret in listOf(key, sealed)) assertFalse(path, secret in text)
    }

    private fun xml(path: String): Element =
        DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File("src/main/$path")).documentElement

    private fun Element.children() = (0 until childNodes.length).map(childNodes::item).filterIsInstance<Element>()

    @Test
    fun aBackupAndAMoveToANewPhoneCarryTheTicketAndNothingElse() {
        val manifest = xml("AndroidManifest.xml").children().single { it.tagName == "application" }
        assertEquals("true", manifest.getAttribute("android:allowBackup"))
        assertEquals("@xml/data_extraction_rules", manifest.getAttribute("android:dataExtractionRules"))
        val rules = xml("res/xml/data_extraction_rules.xml").children()
        assertEquals(listOf("cloud-backup", "device-transfer"), rules.map { it.tagName })
        for (rule in rules) {
            val carried = rule.children().map { Triple(it.tagName, it.getAttribute("domain"), it.getAttribute("path")) }
            assertEquals(rule.tagName, listOf(Triple("include", "file", TicketFile.PATH)), carried)
        }
    }
}
