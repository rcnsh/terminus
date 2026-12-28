package sh.rcn.terminus.widget

import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.widget.BaseWidget.Tap

class WidgetFrameTest {
    init {
        TestStrings.install()
    }

    private val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }
    private val day = DayPlan.parse(JSONObject(File(dir, "day.json").readText()))
    private val plan = NextAnswer.parse(JSONObject(File(dir, "class-bus.json").readText()))
    private val staleAt = plan.card!!.staleAtMs!!
    private val morning = Instant.parse("2026-08-27T01:05:00Z").toEpochMilli()

    private fun frame(
        answer: NextAnswer? = plan,
        error: String? = "No connection",
        now: Long = staleAt,
        live: Boolean = false,
        mode: Mode = Mode.Timetable,
        paired: Boolean = true,
    ) = BaseWidget.frame(paired, mode, answer, error, live, now) { day }

    @Test
    fun offlineWithThePlanOldTheDayPlanTakesOver() {
        assertNotNull(frame(now = maxOf(staleAt, morning)).offline)
        assertNotNull(frame(answer = null, now = morning).offline)
    }

    @Test
    fun theAnswerStaysWhileItHolds() {
        assertNull(frame(now = staleAt - 1).offline)
        assertNull(frame(error = null).offline)
        assertNull(frame(error = UPDATING).offline)
        assertNull(frame(mode = Mode.Nearby).offline)
        assertNull(frame(paired = false).offline)
        assertNull(BaseWidget.frame(true, Mode.Timetable, plan, "No connection", false, staleAt) { null }.offline)
    }

    @Test
    fun theDayPlanIsReadOnlyWhenNeeded() {
        var read = false
        BaseWidget.frame(true, Mode.Timetable, plan, null, false, staleAt) {
            read = true
            day
        }
        assertEquals(false, read)
    }

    @Test
    fun theLiveNotificationKeepsThePlanSoNoRefreshButton() {
        assertEquals(false, frame(live = true).refreshButton)
        assertEquals(true, frame(live = false).refreshButton)
        assertEquals(true, frame(live = true, mode = Mode.Nearby).refreshButton)
        assertEquals(false, frame(paired = false).refreshButton)
    }

    @Test
    fun askingForARefreshShowsTheButtonForIt() {
        assertEquals(false, frame(live = true, error = null, now = staleAt - 1).refreshButton)
        assertEquals(true, frame(live = true, error = null).refreshButton)
        assertEquals(false, frame(live = true, error = UPDATING).refreshButton)
        assertEquals(false, frame(live = true, error = null, answer = null).refreshButton)
    }

    @Test
    fun aCardFromAnEarlierDayIsNotDrawn() {
        val midnight = Instant.parse("2026-08-27T16:00:00Z").toEpochMilli()
        val rest = NextAnswer.parse(JSONObject(File(dir, "rest.json").readText()))
        for (kept in listOf(plan, rest)) {
            assertEquals(kept, frame(answer = kept, now = midnight - 1).answer)
            for (error in listOf(null, "No connection")) assertNull(frame(answer = kept, error = error, now = midnight).answer)
            assertNull(frame(answer = kept, mode = Mode.To(Destinations.Dest("place:mrt", "KR MRT")), now = midnight).answer)
        }
        val tomorrow = day.copy(date = "2026-08-28", items = day.items.map { it.copy(startsAtMs = it.startsAtMs + 86_400_000) })
        assertNotNull(BaseWidget.frame(true, Mode.Timetable, rest, "No connection", false, midnight) { tomorrow }.offline)
        assertEquals(true, frame(live = true, error = null, now = midnight).refreshButton)
    }

    @Test
    fun aRideAcrossMidnightIsDrawnAndSpokenUntilItIsOver() {
        TestStrings.install()
        val midnight = Instant.parse("2026-08-27T16:00:00Z").toEpochMilli()
        val riding = NextAnswer.parse(JSONObject(File(dir, "riding.json").readText()))
        val ride = riding.card!!.ride!!.copy(boardMs = midnight - 600_000, arriveMs = midnight + 600_000)
        val late = riding.copy(asOf = "2026-08-27T15:55:00Z", classAtMs = null, card = riding.card.copy(ride = ride, staleAtMs = null))
        val during = frame(answer = late, error = null, now = midnight + 60_000)
        assertEquals(late, during.answer)
        val said = Spoken.summary(true, during.answer, during.error, midnight + 60_000) { "00:10" }
        assertEquals(said, true, said.contains("Off at UTown"))
        assertNull(frame(answer = late, error = null, now = midnight + 3_600_000).answer)
    }

    @Test
    fun aHiddenCardAsksForATapUnlessOneIsBeingFetched() {
        val midnight = Instant.parse("2026-08-27T16:00:00Z").toEpochMilli()
        val place = Mode.To(Destinations.Dest("place:mrt", "KR MRT"))
        for (mode in listOf(Mode.Timetable, place)) {
            fun face(answer: NextAnswer?, error: String?): Face {
                val f = frame(answer = answer, error = error, mode = mode, now = midnight)
                return Face.of(true, mode, f.answer, f.error, f.offline, midnight) { "" }
            }
            val hidden = face(plan, null)
            assertEquals("Tap to refresh", hidden.headline)
            assertNull("said once", hidden.sub)
            assertEquals(false, hidden.placeholder)
            assertEquals("Loading…", face(plan, UPDATING).headline)
            assertEquals("Loading…", face(null, null).headline)
        }
        val said = Spoken.summary(true, null, frame(error = null, now = midnight).error, midnight) { "" }
        assertEquals("terminus. Tap to refresh.", said)
        assertNull("a card shown needs no tap", frame(error = null, now = staleAt - 1).error)
        assertNull("an unpaired phone asks to pair", frame(error = null, now = midnight, paired = false).error)
    }

    @Test
    fun aTapOpensTheSameView() {
        assertEquals(Tap.Plan, frame().tap)
        assertEquals(Tap.Nearby, frame(mode = Mode.Nearby).tap)
        assertEquals(Tap.Place("mrt"), frame(mode = Mode.To(Destinations.Dest("place:mrt", "KR MRT"))).tap)
        assertEquals(Tap.Stop("COM3", "COM 3"), frame(mode = Mode.To(Destinations.Dest("stop:COM3", "COM 3"))).tap)
    }

    @Test
    fun aFailureKeptWithThePlanBringsTheDayPlanWithNoErrorOrThroughARetry() {
        val failed = plan.copy(refreshFailed = true)
        val old = maxOf(staleAt, morning)
        val midnight = Instant.parse("2026-08-27T16:00:00Z").toEpochMilli()
        val tomorrow = day.copy(date = "2026-08-28", items = day.items.map { it.copy(startsAtMs = it.startsAtMs + 86_400_000) })
        for (error in listOf(null, UPDATING)) {
            assertNotNull("$error", frame(answer = failed, error = error, now = old).offline)
            assertNull("$error: still good", frame(answer = failed, error = error, now = staleAt - 1).offline)
            assertNull("$error: nothing has failed", frame(error = error, now = old).offline)
            assertNull("$error: nothing kept", frame(answer = null, error = error, now = old).offline)
            assertNull("$error: unpaired", frame(answer = failed, error = error, now = old, paired = false).offline)
            for (mode in listOf(Mode.Nearby, Mode.To(Destinations.Dest("place:mrt", "KR MRT")))) assertNull(
                "$error: ${mode.id}",
                frame(answer = failed, error = error, now = old, mode = mode).offline,
            )
            val hidden = BaseWidget.frame(true, Mode.Timetable, failed, error, false, midnight) { tomorrow }
            assertNull("$error: from an earlier day", hidden.answer)
            assertNotNull("$error: hidden", hidden.offline)
            assertNull("$error: no day kept", BaseWidget.frame(true, Mode.Timetable, failed, error, false, old) { null }.offline)
        }
    }
}
