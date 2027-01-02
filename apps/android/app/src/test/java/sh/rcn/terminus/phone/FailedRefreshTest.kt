package sh.rcn.terminus.phone

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.holdLive
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.UPDATING

class FailedRefreshTest {
    private val p = RealPhone()
    private val store = Store(p.app).apply { leaveAlerts = true }
    private val failures = listOf(Reply(500, "{}"), Reply(200, "{"), Reply(0, "", lost = true))

    @After fun close() = close(p.vm)

    private fun card(label: String) = p.srv.card().apply { getJSONObject("dest").put("label", label) }

    private fun kept() = store.lastAnswer()!!.first

    private fun FakeConn.gets(r: Reply) {
        reply.complete(r)
        Net.settle()
    }

    private fun FakeConn.says(label: String) = gets(Reply(200, card(label).toString(), headers = p.srv.headers()))

    private fun background(returned: (NextAnswer?) -> Unit = {}): FakeConn {
        val before = p.cards()
        p.widget.launch { returned(Refresher.refresh(p.app, fast = true, extras = false, force = true)) }
        Net.settle()
        return p.cards().single { it !in before }
    }

    private fun foreground(): FakeConn {
        val before = p.cards()
        p.vm.load(restart = true)
        Net.settle()
        return p.cards().single { it !in before }
    }

    @Test
    fun aBackgroundFailureOlderThanTheAnswerKeptSaysNothingAndSetsNoRetry() {
        for (late in failures) {
            var returned: NextAnswer? = null
            val old = background { returned = it }
            Thread.sleep(5)
            foreground().says("newer")
            val alarm = store.refreshAlarmAt
            old.gets(late)
            assertNull("${late.status}", store.lastError)
            assertFalse("${late.status}", kept().refreshFailed)
            assertEquals("${late.status}", 0, store.refreshFailures)
            assertEquals("${late.status}: the newer answer's alarm stands", alarm, store.refreshAlarmAt)
            assertEquals("${late.status}: it hands back the newer answer", "newer", returned?.destLabel)
            p.answerAll()
        }
    }

    @Test
    fun aBackgroundFailureNewerThanTheAnswerKeptIsSaidAndRetried() {
        var returned: NextAnswer? = kept()
        val asked = background { returned = it }
        asked.gets(Reply(0, "", lost = true))
        assertNotNull(store.lastError)
        assertTrue(kept().refreshFailed)
        assertEquals(1, store.refreshFailures)
        assertTrue(store.refreshAlarmAt > System.currentTimeMillis())
        assertNull(returned)
    }

    @Test
    fun aTapThatReusesARecentAnswerAsksForNothingAndStaysUnconfirmedUntilOneComes() {
        background().gets(Reply(0, "", lost = true))
        assertTrue(kept().refreshFailed)
        p.widget.launch { Refresher.refreshTapped(p.app) }
        Net.settle()
        assertTrue("the recent answer is reused", p.cards().isEmpty())
        assertEquals("it stops saying it is updating and says again that it failed", "Offline", Refresher.says(store))
        assertTrue("nothing has confirmed it", kept().refreshFailed)
        background().says("confirmed")
        assertFalse(kept().refreshFailed)
        assertNull(store.lastError)
    }

    @Test
    fun aRetryUnderWayDoesNotConfirmAnything() {
        background().gets(Reply(0, "", lost = true))
        val before = Store.answerChanges.value
        store.tapAskedAt = System.currentTimeMillis()
        assertEquals(UPDATING, Refresher.says(store))
        assertTrue(kept().refreshFailed)
        assertEquals(before, Store.answerChanges.value)
    }

    @Test
    fun theRunningNotificationFollowsTheAppsAnswerWithoutPollingSooner() {
        background().gets(Reply(0, "", lost = true))
        val drawn = Channel<Boolean>(Channel.UNLIMITED)
        val wake = Channel<Unit>(Channel.CONFLATED)
        runBlocking {
            val held =
                async(Dispatchers.Unconfined) {
                    holdLive(600_000, wake, Store.answerChanges) {
                        val answer = kept()
                        drawn.trySend(KeptCard.standing(answer, p.srv.now).unconfirmed)
                        Long.MAX_VALUE
                    }
                }
            suspend fun next() = withTimeout(5_000) { drawn.receive() }
            assertTrue("drawn during the back-off", next())
            foreground().says("saved by the app")
            assertFalse("the app's answer confirms it", next())
            foreground().gets(Reply(0, "", lost = true))
            assertTrue("the app's failure takes it back", next())
            foreground().gets(Reply(0, "", lost = true))
            p.answerAll()
            assertTrue("a failure already shown is not drawn again", drawn.tryReceive().isFailure)
            assertTrue("no request of its own", p.cards().isEmpty())
            assertFalse("the wait goes on", held.isCompleted)
            wake.trySend(Unit)
            assertTrue("a start still ends it", withTimeout(5_000) { held.await() })
        }
    }

    @Test
    fun drawingAgainDoesNotMoveTheNextPoll() = runBlocking {
        var drawn = 0
        val start = System.nanoTime()
        val polls =
            withTimeout(5_000) {
                holdLive(400, Channel(), Store.answerChanges) {
                    drawn++
                    100
                }
            }
        val tookMs = (System.nanoTime() - start) / 1_000_000
        assertTrue(polls)
        assertTrue("drawn at the end of its countdown: $drawn", drawn in 2..4)
        assertTrue("$tookMs", tookMs in 390 until 4_000)
    }

    @Test
    fun aTripTheAppSaysIsOverEndsTheNotification() = runBlocking {
        val ended = withTimeout(5_000) { holdLive(600_000, Channel(), Store.answerChanges) { null } }
        assertFalse(ended)
    }

    @Test
    fun workAfterAnAnswerIsSavedThatBreaksIsNotAFailedRefresh() {
        val later = java.time.Instant.ofEpochMilli(p.srv.now + 600_000).toString()
        for (step in listOf("Push.stale", "LeaveAlerts.arm", "LiveService\$Companion.armOwed")) {
            for ((from, ask) in listOf("widget" to { background() }, "app" to ::foreground)) {
                val asked = ask()
                store.liveWakeOwed = true
                p.app.broke = 0
                p.app.breaks = step
                asked.gets(Reply(200, card("saved").put("refreshAt", later).toString(), headers = p.srv.headers()))
                p.app.breaks = null
                val name = "$step, $from"
                if (from == "widget" || step != "Push.stale") assertTrue("$name: it broke", p.app.broke > 0)
                assertEquals(name, "saved", kept().destLabel)
                assertFalse(name, kept().refreshFailed)
                assertNull(name, store.lastError)
                assertEquals(name, 0, store.refreshFailures)
                assertEquals("$name: the steps after it still run", "armOwed" in step, store.liveWakeOwed)
                if (from == "app") {
                    val state = p.vm.state.value
                    assertNull(name, state.error)
                    assertEquals(name, "saved", state.nextAnswer?.destLabel)
                    assertFalse(name, state.nextAnswer!!.refreshFailed)
                }
                p.answerAll()
            }
        }
    }

    @Test
    fun workAfterAnAnswerIsSavedCanStillBeCancelled() {
        Refresher.afterSave { error("broken") }
        assertThrows(CancellationException::class.java) { Refresher.afterSave { throw CancellationException("left") } }
    }

    private val shown
        get() = p.vm.state.value.answers.getValue(Target.Plan)

    private val lost = Reply(0, "", lost = true)

    @Test
    fun aWidgetsFailureReachesTheAppStillOpen() {
        val gym = Target.SavedPlace("gym")
        p.vm.select(gym)
        Net.settle()
        p.cards().single().says("gym")
        assertFalse(shown.refreshFailed)
        background().gets(lost)
        assertTrue("the plan, though another card is open", shown.refreshFailed)
        assertFalse("not the open card", p.vm.state.value.answers.getValue(gym).refreshFailed)
        assertNull(p.vm.state.value.error)
        assertTrue("no request of its own", p.cards().isEmpty())
        background().says("widget's")
        assertTrue("the widget's answer says nothing of the one shown", shown.refreshFailed)
        p.vm.select(Target.Plan)
        Net.settle()
        p.cards().single().says("app's")
        assertFalse(shown.refreshFailed)
    }

    @Test
    fun aFailureForAnotherAnswerDoesNotMarkTheOneShown() {
        val before = shown
        background().says("widget's")
        background().gets(lost)
        assertTrue(kept().refreshFailed)
        assertEquals(before, shown)
    }

    private fun askedAfterPresses(): FakeConn {
        p.remove(KEYS[2])
        val older = p.signals().single()
        p.remove(KEYS[0])
        p.signals().single { it !== older }.says("newer")
        older.says("older")
        p.lists().forEach { p.answerList(it, early = false, fate = Fate.Taken) }
        return p.cards().single()
    }

    @Test
    fun aCardAskedForAfterAPressThatFailsIsUnconfirmed() {
        for (failure in failures) {
            val asked = askedAfterPresses()
            Thread.sleep(5)
            assertFalse(shown.refreshFailed)
            asked.gets(failure)
            assertTrue("${failure.status}", shown.refreshFailed)
            assertTrue("${failure.status}", kept().refreshFailed)
            assertNull("${failure.status}", p.vm.state.value.error)
            assertTrue("${failure.status}: not asked again", p.cards().isEmpty())
            p.srv.skipped.clear()
            foreground().says("again")
            p.answerAll()
        }
    }

    @Test
    fun aCardAskedForAfterAPressThatFailsLateMarksNothingNewer() {
        val asked = askedAfterPresses()
        Thread.sleep(5)
        foreground().says("newest")
        asked.gets(lost)
        assertEquals("newest", shown.destLabel)
        assertFalse(shown.refreshFailed)
        assertFalse(kept().refreshFailed)
    }

    @Test
    fun aCardAskedForAfterAPressThatIsCancelledOrSignedOutMarksNothing() {
        askedAfterPresses()
        p.reopen(killed = false)
        assertFalse(kept().refreshFailed)
        p.answerAll()
        p.srv.skipped.clear()
        foreground().says("again")
        p.answerAll()
        askedAfterPresses().gets(Reply(401, "{}"))
        assertNull(store.lastAnswer())
        assertNull(store.failedAnswer())
        assertFalse(p.vm.state.value.paired)
    }
}
