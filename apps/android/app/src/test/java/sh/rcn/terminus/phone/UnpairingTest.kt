@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.work.Data
import androidx.work.ListenableWorker.Result
import androidx.work.impl.QuietWork
import androidx.work.workDataOf
import java.util.concurrent.CompletableFuture
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.LogoutWorker
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store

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

    private fun sent(input: Data, reply: Reply): Pair<Result, List<String>> {
        val asked = mutableListOf<String>()
        Net.onAsk = {
            asked += "${it.url} ${it.props["authorization"]}"
            it.reply.complete(reply)
        }
        val done = CompletableFuture.supplyAsync { runBlocking { LogoutWorker(app, QuietWork.params(input)).doWork() } }.get()
        Net.onAsk = {}
        Net.settle()
        return done to asked
    }

    private val lost = Reply(0, "", lost = true)

    @Test
    fun anUnpairingThatFailsIsAskedOnceAndStaysQueued() {
        val once = listOf("${BuildConfig.SITE}/api/auth/logout Bearer T")
        val input = LogoutWorker.input("T", BuildConfig.SITE)
        assertEquals(Result.retry() to once, sent(input, lost))
        assertEquals(Result.retry() to once, sent(input, Reply(503, "{}")))
        assertEquals(Result.success() to once, sent(input, Reply(401, "{}")))
        assertEquals(Result.success() to once, sent(input, Reply(200, "{}")))
    }

    @Test
    fun anUnpairingQueuedBy3122GoesToTheSite() {
        val old = workDataOf("token" to "T")
        assertEquals(Result.success() to listOf("${BuildConfig.SITE}/api/auth/logout Bearer T"), sent(old, Reply(200, "{}")))
    }

    @Test
    fun aTokenOfAServerThisBuildDoesNotKnowIsSentNowhere() {
        assertEquals(Result.success() to emptyList<String>(), sent(LogoutWorker.input("T", "https://evil.example"), Reply(200, "{}")))
    }

    @Test
    fun choosingAnotherServerInTheMenuSwitchesTimetableAndAnUnpairingGoesToTheOneChosen() {
        app.prefs.values["crash-reports"] = false
        Store(app).startWith("SITE")
        try {
            assertTrue(Servers.choose(app, stub))
            assertNull(Store(app).token)
            Store(app).startWith("STUB")
            Session.signOut(app)
            val queued = QuietWork.queued.single().workSpec.input
            assertEquals(LogoutWorker.input("STUB", stub), queued)
            assertEquals(Result.success() to listOf("$stub/api/auth/logout Bearer STUB"), sent(queued, Reply(200, "{}")))
        } finally {
            Servers.choose(app, BuildConfig.SITE)
        }
        assertEquals("SITE", Store(app).token)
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
