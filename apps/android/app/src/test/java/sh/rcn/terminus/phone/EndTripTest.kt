package sh.rcn.terminus.phone

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.*

class EndTripTest {
    private val app = App()
    private val store
        get() = Store(app)

    private val now
        get() = ServerClock.now()

    init {
        setClock(Instant.parse("2026-08-27T01:00:00Z"))
        Net.install()
        forgetStatics()
        store.pairWith("A")
        store.liveUpdates = true
        store.leaveAlerts = true
    }

    @After fun realClock() = setClock(Instant.now())

    private fun setClock(at: Instant) =
        ServerClock.observe(DateTimeFormatter.RFC_1123_DATE_TIME.format(at.atOffset(ZoneOffset.UTC)), System.currentTimeMillis())

    private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()

    private fun trip(id: String?, phase: String = "heading", change: JSONObject.() -> Unit = {}): JSONObject =
        goldenJson("class-bus").apply {
            put("asOf", iso(now)).put("refreshAt", iso(now + 40 * 60_000))
            getJSONObject("card").put("tripId", id ?: JSONObject.NULL).put("phase", phase).put("staleAt", iso(now + 60_000))
            change()
        }

    private fun answered(json: JSONObject) = store.saveAnswer(json, System.currentTimeMillis(), sentWith = "A")!!

    private fun starts() = LiveService.mayStart(app)

    @Test
    fun endingOneTripKeepsItGoneWhileTheSwitchStaysOnAndTheNextTripStarts() {
        answered(trip(TODAY))
        assertTrue(starts())
        LiveService.endTrip(app, TODAY)
        assertTrue(store.liveUpdates)
        assertFalse(starts())
        for (phase in listOf("waiting", "riding", "missed", "due")) {
            answered(trip(TODAY, phase) { getJSONObject("card").put("title", "R2 · 09:18") })
            assertFalse(phase, starts())
        }
        answered(trip(NEXT, "due"))
        assertTrue(starts())
        answered(trip(TODAY))
        assertFalse("back to the ended trip", starts())
    }

    @Test
    fun aRestartRemembersTheEndedTripAndAnotherAccountDoesNot() {
        answered(trip(TODAY))
        LiveService.endTrip(app, TODAY)
        forgetStatics()
        store.token
        assertFalse(starts())
        store.clear()
        store.pairWith("A")
        store.liveUpdates = true
        answered(trip(TODAY))
        assertTrue(starts())
    }

    @Test
    fun theSameClassNextWeekStartsAndATripHomeStaysEndedPastMidnight() {
        LiveService.endTrip(app, TODAY)
        answered(trip("2026-09-03/4:600:UTOWN"))
        assertTrue(starts())
        LiveService.endTrip(app, HOME)
        answered(trip(HOME))
        assertFalse(store.hasEnded(null))
        assertTrue(store.hasEnded(store.lastAnswer()!!.first, now + 23 * HOUR))
        assertFalse("the service day is over", store.hasEnded(store.lastAnswer()!!.first, now + 24 * HOUR))
    }

    @Test
    fun aLatePressForAnEarlierTripLeavesTheTripNowShowing() {
        answered(trip(NEXT))
        LiveService.endTrip(app, TODAY)
        assertEquals(0, app.stoppedServices)
        assertTrue(starts())
        LiveService.endTrip(app, NEXT)
        assertEquals(1, app.stoppedServices)
        answered(trip(TODAY))
        assertFalse("both are ended", starts())
    }

    @Test
    fun anEndedTripWakesOnlyForTheNextOneAndOwesItUntilAnAnswerHasIt() {
        val ended = answered(trip(TODAY, "due") { getJSONObject("card").put("remindAt", iso(now + 5 * 60_000)) })
        LiveService.endTrip(app, TODAY)
        assertTrue(store.liveWakeOwed)
        assertEquals(ended.refreshAtMs, LiveService.betweenTripsWakeAt(ended, now, ended = true))
        assertEquals("not a minute from now", ended.refreshAtMs, LiveService.owedWakeAt(ended, now, ended = true))
        assertNull(LiveService.owedWakeAt(ended.copy(refreshAtMs = null), now, ended = true))
        LiveService.armOwed(app, ended)
        assertTrue("an answer for the ended trip still owes it", store.liveWakeOwed)
        LiveService.armOwed(app, answered(trip(NEXT, "idle")))
        assertFalse(store.liveWakeOwed)
    }

    @Test
    fun theDepartureReminderForAnEndedTripStillComes() {
        val answer = answered(trip(TODAY, "due") { put("leave", getJSONObject("leave").put("at", iso(now + 5 * 60_000))) })
        val soon = answer.copy(classAtMs = now + 30 * 60_000, card = answer.card!!.copy(remindAtMs = now))
        val reminds = { LeaveAlerts.decide(soon, LeaveAlerts.State(store.leaveAlerts, 0), showing = false, pushActive = true, now) }
        val before = reminds()
        assertTrue("$before", before is LeaveAlerts.Step.HeadsUp)
        LiveService.endTrip(app, TODAY)
        assertEquals(before, reminds())
    }

    @Test
    fun turningTheSwitchOnAgainInSettingsBringsTheTripBack() {
        answered(trip(TODAY))
        LiveService.endTrip(app, TODAY)
        store.forgetEnded()
        assertTrue(starts())
    }

    @Test
    fun android13IsNotToldToRefuseASwipe() {
        assertFalse(LiveService.staysOnSwipe(33))
        for (sdk in listOf(31, 32, 34, 37)) assertTrue("$sdk", LiveService.staysOnSwipe(sdk))
    }

    private companion object {
        const val TODAY = "2026-08-27/4:600:UTOWN"
        const val NEXT = "2026-08-27/4:840:COM3"
        const val HOME = "2026-08-27/home:evening"
        const val HOUR = 60 * 60_000L
    }
}
