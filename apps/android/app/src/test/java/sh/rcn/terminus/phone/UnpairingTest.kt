@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.work.Data
import androidx.work.ListenableWorker.Result
import androidx.work.impl.QuietWork
import androidx.work.workDataOf
import java.util.concurrent.CompletableFuture
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.LogoutWorker
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.Leave

class UnpairingTest {
    private val app = App()
    private val stub = "http://localhost:8787"

    @Before
    fun quiet() {
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        QuietWork.queued.clear()
    }

    private fun sent(input: Data, reply: Reply, attempts: Int = 0): Pair<Result, List<String>> {
        val asked = mutableListOf<String>()
        Net.onAsk = {
            asked += "${it.url} ${it.props["authorization"]}"
            it.reply.complete(reply)
        }
        val done = CompletableFuture.supplyAsync { runBlocking { LogoutWorker(app, QuietWork.params(input, attempts)).doWork() } }.get()
        Net.onAsk = {}
        Net.settle()
        return done to asked
    }

    private val lost = Reply(0, "", lost = true)

    @Test
    fun aReplacementThatFailsIsAskedOnceAndStaysQueued() {
        val once = listOf("${BuildConfig.SITE}/api/auth/logout?replaced=1 Bearer T")
        val store = Store(app)
        store.startWith("T")
        val pending = store.stageLogout("B", BuildConfig.SITE)
        store.pairWith("B", replacing = "T", pending = pending)
        val input = LogoutWorker.input(pending)
        assertEquals(Result.retry() to once, sent(input, lost))
        assertEquals(Result.retry() to once, sent(input, Reply(503, "{}")))
        assertEquals(Result.success() to once, sent(input, Reply(200, "{}")))
        assertNull(store.logout(pending))
        assertEquals(Result.success() to emptyList<String>(), sent(input, Reply(200, "{}")))
    }

    @Test
    fun aReplacementStillPendingAfterTenRetriesResumesOnTheNextLaunch() {
        val store = Store(app)
        store.startWith("A")
        val pending = store.stageLogout("B", BuildConfig.SITE)
        store.pairWith("B", replacing = "A", pending = pending)
        val input = LogoutWorker.input(pending)
        val once = listOf("${BuildConfig.SITE}/api/auth/logout?replaced=1 Bearer A")
        assertEquals(Result.success() to once, sent(input, Reply(503, "{}"), attempts = 10))
        forgetStatics()
        Session.resumeLogouts(app)
        assertEquals(input, QuietWork.queued.single().workSpec.input)
        assertEquals(Result.success() to once, sent(input, Reply(200, "{}")))
        assertNull(store.logout(pending))
        assertEquals("B", store.token)
    }

    @Test
    fun anUnpairingQueuedBy3122GoesToTheSite() {
        val old = workDataOf("token" to "T")
        assertEquals(Result.success(), sent(old, lost, attempts = 10).first)
        assertTrue(Store(app).pendingLogouts().isEmpty())
        assertEquals(Result.success() to listOf("${BuildConfig.SITE}/api/auth/logout Bearer T"), sent(old, Reply(200, "{}")))
    }

    @Test
    fun aTokenOfAServerThisBuildDoesNotKnowIsSentNowhere() {
        assertEquals(
            Result.success() to emptyList<String>(),
            sent(LogoutWorker.input(Store(app).stageLogout("T", "https://evil.example")), Reply(200, "{}")),
        )
    }

    @Test
    fun choosingAnotherServerInTheMenuSwitchesTimetableAndAnUnpairingGoesToTheOneChosen() {
        app.prefs.values["crash-reports"] = false
        Store(app).startWith("SITE")
        try {
            assertTrue(Servers.choose(app, stub))
            assertNull(Store(app).token)
            Store(app).startWith("STUB")
            val pending = Store(app).stageLogout("UNCONFIRMED", Servers.base)
            Session.giveBack(app, pending)
            val queued = QuietWork.queued.single().workSpec.input
            assertEquals(LogoutWorker.input(pending), queued)
            assertTrue(Servers.choose(app, BuildConfig.SITE))
            assertEquals(Result.success() to listOf("$stub/api/auth/logout?discard=1 Bearer UNCONFIRMED"), sent(queued, Reply(401, "{}")))
            assertNull(Store(app).logout(pending))
        } finally {
            Servers.choose(app, BuildConfig.SITE)
        }
        assertEquals("SITE", Store(app).token)
    }

    @Test
    fun unpairingWaitsForTheServerAndKeepsTheLastDevice() {
        val phone = RealPhone()
        val account = AccountViewModel(phone.app)
        val store = Store(phone.app)
        store.keepTicket("OLD", givenTo = "A")
        fun unpair(): FakeConn {
            account.leaveAccount(Leave.Unpair, account.state.value.generation, phone.vm::signedOut)
            account.leaveAccount(Leave.Unpair, account.state.value.generation, phone.vm::signedOut)
            Net.settle()
            val request = Net.open().single { it.path == "/api/auth/logout" }
            assertEquals("POST", request.requestMethod)
            assertNull(request.url.query)
            assertEquals("Bearer A", request.props["authorization"])
            assertTrue(account.state.value.ending)
            assertEquals("A", store.token)
            assertTrue(phone.vm.state.value.paired)
            return request
        }
        try {
            unpair().reply.complete(lost)
            Net.settle()
            assertTrue(store.keepsTicket)
            assertFalse(account.state.value.ending)
            account.countDevices()
            Net.settle()
            val stale = Net.open().single { it.path == "/api/me/devices" }
            unpair().reply.complete(Reply(409, "{}"))
            Net.settle()
            assertEquals("A", store.token)
            assertTrue(store.keepsTicket)
            assertEquals(TestStrings.read("values").getValue("unpair_last_device"), account.state.value.message)
            stale.reply.complete(Reply(200, """{"devices":[{"id":"a"},{"id":"b"}]}"""))
            Net.settle()
            assertEquals(1, account.state.value.deviceCount)
            Net.open()
                .single { it.path == "/api/me/devices" }
                .reply
                .complete(Reply(200, """{"devices":[{"id":"a"},{"id":"c"},{"id":"d","installing":true}]}"""))
            Net.settle()
            assertEquals(2, account.state.value.deviceCount)
            unpair().reply.complete(Reply(200, "{}"))
            Net.settle()
            assertNull(store.token)
            assertFalse(store.keepsTicket)
            assertFalse(phone.vm.state.value.paired)
            assertTrue(QuietWork.queued.isEmpty())
        } finally {
            close(account)
            close(phone.vm)
        }
    }

    @Test
    fun aLateUnpairingCannotClearAnotherSetup() {
        val phone = RealPhone()
        val account = AccountViewModel(phone.app)
        try {
            account.leaveAccount(Leave.Unpair, account.state.value.generation, phone.vm::signedOut)
            Net.settle()
            Store(phone.app).pairWith("B")
            Net.open().single { it.path == "/api/auth/logout" }.reply.complete(Reply(200, "{}"))
            Net.settle()
            assertEquals("B", Store(phone.app).token)
        } finally {
            close(account)
            close(phone.vm)
        }
    }

    @Test
    fun aPhoneUpdatedFrom3122StaysPaired() {
        Store(app).startWith("SITE")
        app.prefs.values -= "token-of"
        app.prefs.values["server"] = "https://old.example"
        forgetStatics()
        Servers.init(app)
        assertEquals(BuildConfig.SITE, Servers.base)
        assertEquals("SITE", Store(app).token)
    }
}
