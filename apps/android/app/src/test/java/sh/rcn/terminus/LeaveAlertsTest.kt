package sh.rcn.terminus

import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.LeaveAlerts.State
import sh.rcn.terminus.LeaveAlerts.Step

class LeaveAlertsTest {
    init {
        TestStrings.install()
    }

    private val now = 1_790_000_000_000L
    private val classAt = now + 40 * 60_000

    private fun iso(ms: Long) = Instant.ofEpochMilli(ms).toString()

    private fun plan(
        leaveAt: Long,
        remindAt: Long? = leaveAt - 5 * 60_000,
        remind: Boolean = true,
        phase: String = "idle",
        nextChangeAt: Long? = null,
        leaveBy: String? = "Leave by 09:38",
        actions: String = "[]",
    ) =
        NextAnswer.parse(
            JSONObject(
                """{"label":"R2 · 9:42","detail":"","quality":"live","mode":"trip",
            "leave":{"at":"${iso(leaveAt)}","svc":"R2","stop":"PGP"},
            "timing":{"classAt":"${iso(classAt)}"},
            "card":{"kind":"class","phase":"$phase","actions":$actions,"remind":$remind,
              "leaveBy":${leaveBy?.let { "\"$it\"" } ?: "null"},
              "remindAt":${remindAt?.let { "\"${iso(it)}\"" } ?: "null"},
              "nextChangeAt":${nextChangeAt?.let { "\"${iso(it)}\"" } ?: "null"}}}"""
            )
        )

    private val fresh = State(alertsOn = true, notifiedFor = 0L)

    private fun run(answer: NextAnswer, state: State, at: Long, showing: Boolean = true): Pair<Step, State> {
        val step = LeaveAlerts.decide(answer, state, showing, pushActive = false, now = at)
        return step to if (step is Step.HeadsUp) state.copy(notifiedFor = step.trip) else state
    }

    @Test
    fun aLeaveTimeThatMovesIsNotASecondHeadsUp() {
        val (first, after) = run(plan(leaveAt = now + 4 * 60_000), fresh, now)
        assertTrue(first is Step.HeadsUp)
        val (second, _) = run(plan(leaveAt = now + 9 * 60_000), after, now + 60_000)
        assertEquals(Step.Follow(post = true, checkAt = null), second)
        val (third, _) = run(plan(leaveAt = now + 9 * 60_000), after, now + 60_000, showing = false)
        assertEquals(Step.Follow(post = false, checkAt = null), third)
    }

    private fun feedDownPlan(leaveAt: Long, remindAt: Long? = leaveAt - 5 * 60_000) =
        NextAnswer.parse(
            JSONObject(
                """{"label":"R2 · ~9:42","detail":"","quality":"scheduled","mode":"trip",
            "leave":{"at":"${iso(leaveAt)}","svc":"R2","stop":"PGP","estimated":true},
            "card":{"kind":"class","phase":"idle","remind":true,"leaveBy":"Leave by ~09:38",
              "actions":[{"id":"skipped","label":"Not going","trip":"4:600:UTOWN"}],
              "remindAt":${remindAt?.let { "\"${iso(it)}\"" } ?: "null"}}}"""
            )
        )

    @Test
    fun withTheFeedDownAMovingReminderIsStillOneHeadsUp() {
        val (first, after) = run(feedDownPlan(leaveAt = now + 4 * 60_000), fresh, now)
        assertTrue("$first", first is Step.HeadsUp)
        val (second, _) = run(feedDownPlan(leaveAt = now + 7 * 60_000), after, now + 60_000, showing = false)
        assertEquals(Step.Follow(post = false, checkAt = null), second)
        val actions = """[{"id":"skipped","label":"Not going","trip":"4:600:UTOWN"}]"""
        val (third, _) = run(plan(leaveAt = now + 7 * 60_000, actions = actions), after, now + 60_000, showing = false)
        assertEquals(Step.Follow(post = false, checkAt = null), third)
        val (fourth, _) = run(plan(leaveAt = now + 7 * 60_000, actions = actions), State(true, classAt), now + 60_000, showing = false)
        assertEquals(Step.Follow(post = false, checkAt = null), fourth)
    }

    @Test
    fun theSameClassNextWeekIsRemindedAgain() {
        val week = 7 * 24 * 60 * 60_000L
        val (first, after) = run(feedDownPlan(leaveAt = now + 4 * 60_000), fresh, now)
        assertTrue("$first", first is Step.HeadsUp)
        val (next, _) = run(feedDownPlan(leaveAt = now + week + 4 * 60_000), after, now + week, showing = false)
        assertTrue("$next", next is Step.HeadsUp)
    }

    @Test
    fun aDismissedHeadsUpStopsTheFollowUpChecks() {
        val a = plan(leaveAt = now + 4 * 60_000, nextChangeAt = now + 5 * 60_000)
        assertEquals(Step.Follow(false, null), LeaveAlerts.decide(a, State(true, classAt), showing = false, pushActive = false, now = now))
    }

    @Test
    fun nothingOnceTheClassHasStarted() {
        assertEquals(Step.StopChecking, run(plan(leaveAt = now - 10 * 60_000), fresh, classAt).first)
        assertEquals(Step.StopChecking, run(plan(leaveAt = now - 10 * 60_000), fresh, classAt + 1).first)
    }

    @Test
    fun remindersOffForTheTripCancelEverything() {
        assertEquals(Step.Cancel, run(plan(leaveAt = now + 4 * 60_000, remindAt = null, remind = false), fresh, now).first)
        assertEquals(Step.Cancel, run(plan(leaveAt = now + 4 * 60_000, remind = false), State(true, classAt), now).first)
    }

    @Test
    fun alertsOffStopTheCheck() {
        assertEquals(Step.StopChecking, run(plan(leaveAt = now + 4 * 60_000), State(alertsOn = false, notifiedFor = 0L), now).first)
    }

    @Test
    fun aReminderAheadFetchesFreshTimesTwoMinutesBefore() {
        val remindAt = now + 3 * 60_000
        assertEquals(Step.CheckAt(remindAt - 2 * 60_000), run(plan(leaveAt = remindAt + 5 * 60_000), fresh, now).first)
        assertTrue(run(plan(leaveAt = now + 6 * 60_000), fresh, now).first is Step.HeadsUp)
    }

    @Test
    fun withExactAlarmsTheHeadsUpWaitsForRemindAt() {
        val exact = fresh.copy(exact = true)
        val a = plan(leaveAt = now + 6 * 60_000)
        assertEquals(Step.PostAt(now + 60_000), run(a, exact, now).first)
        assertEquals(Step.HeadsUp(classAt, now + 6 * 60_000), run(a, exact, now + 60_000).first)
    }

    @Test
    fun nothingToSayIsTriedAgainThenGivenUp() {
        val quiet = plan(leaveAt = now + 4 * 60_000, leaveBy = null, nextChangeAt = now + 30_000)
        assertEquals(Step.CheckAt(now + 2 * 60_000), run(quiet, fresh, now).first)
        assertEquals(
            Step.CheckAt(now + 5 * 60_000 + 2_000),
            run(plan(leaveAt = now + 4 * 60_000, leaveBy = null, nextChangeAt = now + 5 * 60_000), fresh, now).first,
        )
        assertEquals(Step.StopChecking, run(plan(leaveAt = now + 4 * 60_000, leaveBy = null), fresh, now).first)
        val unsaid = plan(leaveAt = now + 30 * 60_000, remindAt = now - 60_000, leaveBy = null)
        assertEquals(Step.GiveUp(classAt), run(unsaid, fresh, now + 11 * 60_000).first)
    }

    @Test
    fun aLeaveTimeAlreadyPastHasNoLeaveNowAlarm() {
        assertEquals(Step.HeadsUp(classAt, null), run(plan(leaveAt = now - 1), fresh, now).first)
    }

    @Test
    fun afterTheHeadsUpTheNextChangeIsCheckedWithoutPush() {
        val change = now + 5 * 60_000
        val a = plan(leaveAt = now + 4 * 60_000, nextChangeAt = change)
        val noted = State(true, classAt)
        assertEquals(Step.Follow(true, change + 2_000), LeaveAlerts.decide(a, noted, showing = true, pushActive = false, now = now))
        assertEquals(Step.Follow(true, null), LeaveAlerts.decide(a, noted, showing = true, pushActive = true, now = now))
    }

    @Test
    fun arrivedEndsAFollowedTripOnly() {
        val a = plan(leaveAt = now - 60_000, remindAt = null, phase = "arrived")
        assertEquals(Step.Cancel, run(a, State(true, classAt), now, showing = true).first)
        assertEquals(Step.Keep, run(a, fresh, now).first)
    }

    @Test
    fun aReminderFromAnAnswerThatWasNotRefreshedSaysSo() {
        val a = golden("class-bus")
        val old = a.card!!.staleAtMs!!
        fun body(a: NextAnswer, now: Long) = LeaveAlerts.words(a, KeptCard.standing(a, now).checked(0) { "09:01" }, now)!!
        val good = body(a, old - 1)
        assertEquals(a.leaveHeadline(old - 1) to a.catchLine, good)
        val unconfirmed = good.first to "Not confirmed · last checked 09:01 · ${good.second}"
        assertEquals(unconfirmed, body(a.copy(refreshFailed = true), old - 1))
        assertEquals(unconfirmed, body(a, old))
    }

    @Test
    fun onlyAnAlertAlreadyGivenForThisTripIsDrawnAgainWhenARefreshFails() {
        val a = plan(leaveAt = now + 4 * 60_000, nextChangeAt = now + 5 * 60_000)
        val given = State(alertsOn = true, notifiedFor = classAt)
        assertTrue(LeaveAlerts.isAbout(a, given, now))
        assertTrue("until the class starts", LeaveAlerts.isAbout(a, given, classAt - 1))
        assertFalse(LeaveAlerts.isAbout(a, given, classAt))
        assertFalse("not given yet", LeaveAlerts.isAbout(a, fresh, now))
        assertFalse("another trip's", LeaveAlerts.isAbout(a, given.copy(notifiedFor = classAt + 1), now))
        assertFalse("alerts off", LeaveAlerts.isAbout(a, given.copy(alertsOn = false), now))
        assertFalse("no reminder wanted", LeaveAlerts.isAbout(plan(leaveAt = now + 4 * 60_000, remind = false), given, now))
    }
}
