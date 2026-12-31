package sh.rcn.terminus

import java.io.File
import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OfflineDayTest {
    init {
        TestStrings.install()
    }

    private val dir = listOf("../../../fixtures", "../../fixtures").map(::File).first { it.isDirectory }
    private val spec = JSONObject(File(dir, "offline-day.json").readText())
    private val day = DayPlan.parse(JSONObject(File(dir, spec.getString("day")).readText()))

    private fun edited(name: String): DayPlan {
        val json = JSONObject(File(dir, spec.getString("day")).readText())
        val first = json.getJSONArray("items").getJSONObject(0)
        val edit = spec.getJSONObject("edits").getJSONObject(name)
        edit.keys().forEach { first.put(it, edit.get(it)) }
        return DayPlan.parse(json)
    }

    private fun ms(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test
    fun theDayPlanGivesTheNextThingAtEachMoment() {
        assertEquals("2026-08-27", day.date)
        checkCases(spec.getJSONArray("cases"), day)
    }

    private val needsStop = spec.getJSONObject("needsStop")
    private val lessonDay = DayPlan.parse(JSONObject(File(dir, needsStop.getString("day")).readText()))

    @Test fun aClassWithNoStopIsShownOnlyOnceNoTripIsLeft() = checkCases(needsStop.getJSONArray("cases"), lessonDay)

    private fun checkCases(cases: JSONArray, kept: DayPlan) {
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val edit = c.optStringOrNull("edit")
            val at = "${edit ?: "as kept"} ${c.getString("at")}"
            val without = c.optJSONArray("without").stringList()
            val shown = edit?.let(::edited) ?: kept.copy(items = kept.items.filter { it.key !in without })
            val got = OfflineDay.next(shown, ms(c.getString("at")))
            if (c.isNull("key")) {
                assertNull(at, got)
                continue
            }
            assertEquals(at, c.getString("key"), got?.item?.key)
            val step =
                when (val name = c.getString("step")) {
                    "leaveBy" -> OfflineDay.Step.LeaveBy
                    "leaveNow" -> OfflineDay.Step.LeaveNow
                    "onBus" -> OfflineDay.Step.OnBus
                    "noLeave" -> OfflineDay.Step.NoLeave
                    "home" -> OfflineDay.Step.Home
                    "lesson" -> OfflineDay.Step.Lesson
                    else -> error("no such step: $name")
                }
            assertEquals(at, step, got?.step)
        }
    }

    @Test
    fun theWidgetIsRedrawnWhenTheLineMovesOn() {
        assertEquals(ms("2026-08-27T01:36:40Z"), OfflineDay.nextChangeAt(day, ms("2026-08-27T01:00:00Z")))
        assertNull(OfflineDay.nextChangeAt(day, ms("2026-08-27T08:10:00Z")))
    }

    @Test
    fun linesAreWordedLikeTheTodayList() {
        val hhmm = { at: Long ->
            java.time.format.DateTimeFormatter.ofPattern("HH:mm").format(Instant.ofEpochMilli(at).atOffset(java.time.ZoneOffset.ofHours(8)))
        }
        val first = OfflineDay.lines(OfflineDay.next(day, ms("2026-08-27T01:00:00Z"))!!, hhmm)
        assertEquals("GEA1000 @ UTown · starts 10:00", first.head)
        assertEquals("Leave by ~09:36", first.big)
        assertEquals("R2 from PGP", first.how)
        val walk = OfflineDay.lines(OfflineDay.next(day, ms("2026-08-27T05:10:00Z"))!!, hhmm)
        assertEquals("Leave by ~13:41", walk.big)
        assertEquals("Walk", walk.how)
        val home = OfflineDay.lines(OfflineDay.next(day, ms("2026-08-27T07:30:00Z"))!!, hhmm)
        assertEquals("15:00", home.head)
        assertEquals("Home, from COM 3", home.big)
        assertNull(home.how)
    }

    private fun withClass(now: String, change: (DayItem) -> DayItem): OfflineDay.Pick {
        val edited = day.copy(items = listOf(change(day.items.first())) + day.items.drop(1))
        return OfflineDay.next(edited, ms(now))!!
    }

    private val sgt = { at: Long -> Instant.ofEpochMilli(at).atOffset(java.time.ZoneOffset.ofHours(8)).toLocalTime().toString() }

    @Test
    fun aClassWithNoLeaveByIsNotToldToLeave() {
        val pick = withClass("2026-08-27T01:00:00Z") { it.copy(leaveAtMs = null, svc = null, leaveStop = null, line = null) }
        assertEquals(OfflineDay.Step.NoLeave, pick.step)
        assertEquals(OfflineDay.Lines("starts 10:00", "GEA1000 @ UTown", null), OfflineDay.lines(pick, sgt))
    }

    @Test
    fun onTheBusTheOfflinePlanSaysSoUntilItArrives() {
        val line = "On the R2 · Off at UTown · Arrive 09:51"
        val arrive = ms("2026-08-27T01:51:30Z")
        val aboard = { it: DayItem -> it.copy(leaveAtMs = null, svc = null, line = line, onBus = OnBus(arrive)) }
        val pick = withClass("2026-08-27T01:45:00Z", aboard)
        assertEquals(OfflineDay.Lines("starts 10:00", "GEA1000 @ UTown", line), OfflineDay.lines(pick, sgt))
        assertNull(OfflineDay.lines(withClass("2026-08-27T01:52:00Z", aboard), sgt).how)
        val edited = day.copy(items = listOf(aboard(day.items.first())))
        assertEquals(arrive, OfflineDay.nextChangeAt(edited, ms("2026-08-27T01:45:00Z")))
    }

    @Test
    fun aRideWithNoArrivalTimeIsRedrawnWhenTheClassStarts() {
        val start = ms("2026-08-27T02:00:00Z")
        val open = { it: DayItem -> it.copy(line = "On the R2 · Off at UTown", onBus = OnBus(null)) }
        val edited = day.copy(items = listOf(open(day.items.first()).copy(leaveAtMs = null)))
        assertEquals(start, OfflineDay.nextChangeAt(edited, ms("2026-08-27T01:45:00Z")))
    }

    @Test
    fun aClassWithNoStopSaysSoOfflineUntilItEnds() {
        val alone = lessonDay.copy(items = lessonDay.items.filter { it.kind == "lesson" })
        val now = ms("2026-08-27T02:30:00Z")
        assertEquals(OfflineDay.Lines("starts 11:00", "HSI1000", "Needs a stop"), OfflineDay.lines(OfflineDay.next(alone, now)!!, sgt))
        assertEquals(ms("2026-08-27T05:00:00Z"), OfflineDay.nextChangeAt(alone, now))
    }

    @Test
    fun aPublicBusIsMarkedOffline() {
        val json = JSONObject(File(dir, spec.getString("day")).readText())
        json.getJSONArray("items").getJSONObject(0).getJSONObject("leave").put("svc", "95").put("paid", true)
        val paid = OfflineDay.next(DayPlan.parse(json), ms("2026-08-27T01:00:00Z"))!!
        assertEquals("95 ($) from PGP", OfflineDay.lines(paid, sgt).how)
    }
}
