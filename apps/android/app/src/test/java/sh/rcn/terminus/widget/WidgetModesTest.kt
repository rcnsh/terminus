package sh.rcn.terminus.widget

import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.mutablePreferencesOf
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.TestStrings

class WidgetModesTest {
    init {
        TestStrings.install()
    }

    private val now = 1_790_000_000_000L
    private val utown = Mode.To(Destinations.Dest("place:utown", "UTown"))

    @Test
    fun anInexactRedrawStepsCloserSoItIsNeverLaterThanACountdownsSlack() {
        val at = now + 10 * 60_000L
        assertEquals(at, WidgetModes.stepTo(at, now, exact = true))
        var t = now
        var steps = 0
        while (true) {
            val step = WidgetModes.stepTo(at, t, exact = false)
            if (step == at) break
            assertTrue(step - t + (step - t) <= at - t)
            t = step + (step - t)
            steps++
        }
        assertTrue(at - t <= WidgetModes.LAST_STEP_MS)
        assertTrue(steps in 1..12)
    }

    @Test
    fun anExactRedrawHasAnInexactOneBehindItInCaseAlarmsAndRemindersIsTurnedOff() {
        val at = now + 60_000L
        assertEquals(at + 120_000L, WidgetModes.backstopAt(at, exact = true))
        assertNull(WidgetModes.backstopAt(at, exact = false))
        assertNull(WidgetModes.backstopAt(null, exact = true))
    }

    @Test
    fun asManyButtonsAsFitAndNoneIfTimetableAndNearbyDont() {
        val labels = listOf("Timetable", "Nearby", "KR MRT", "The Deck", "UTown")
        assertEquals(5, WidgetModes.fitting(labels, 420f))
        assertEquals(4, WidgetModes.fitting(labels, 400f))
        assertEquals(3, WidgetModes.fitting(labels, 250f))
        assertEquals(1, WidgetModes.fitting(labels, 120f))
    }

    @Test
    fun chineseLabelsTakeTheirFullWidth() {
        assertEquals(1, WidgetModes.fitting(listOf("课表", "附近"), 113f))
        assertEquals(2, WidgetModes.fitting(listOf("课表", "附近"), 115f))
        val labels = listOf("课表", "附近", "图书馆", "宿舍楼", "体育馆", "食堂")
        assertEquals("all six would be cut at the end", 4, WidgetModes.fitting(labels, 315f))
        assertEquals(2, WidgetModes.fitting(listOf("KR MRT", "MRT 站"), 148f))
        assertEquals(1, WidgetModes.fitting(listOf("KR MRT", "MRT 站"), 146f))
    }

    @Test
    fun modesSurviveBeingStored() {
        assertEquals(Mode.Timetable, Mode.of(null, null))
        assertEquals(Mode.Nearby, Mode.of("nearby", "Nearby"))
        assertEquals(utown, Mode.of("place:utown", "UTown"))
        assertEquals(sh.rcn.terminus.Target.Code("COM3", "COM 3"), (Mode.of("stop:COM3", "COM 3") as Mode.To).target)
        assertEquals(Mode.Timetable, Mode.of("place:utown", null))
    }

    @Test
    fun aChosenPlaceStandsForHalfAnHourThenTheTimetable() {
        assertEquals(utown, WidgetModes.effective(utown, now - 10 * 60_000, null, rowShown = true, now = now))
        assertEquals(Mode.Timetable, WidgetModes.effective(utown, now - 31 * 60_000, null, rowShown = true, now = now))
    }

    @Test
    fun tooSmallForTheButtonsMeansTheTimetable() {
        assertEquals(Mode.Timetable, WidgetModes.effective(Mode.Nearby, now - 60_000, null, rowShown = false, now = now))
    }

    @Test
    fun theButtonsShowOnlyWhereTheWidgetHasRoomForThem() {
        assertFalse(WidgetModes.rowShown(400f, 100f, large = true))
        assertFalse(WidgetModes.rowShown(200f, 200f, large = true))
        assertTrue(WidgetModes.rowShown(300f, 200f, large = true))
        assertFalse(WidgetModes.rowShown(300f, 200f, large = false))
        assertTrue(WidgetModes.rowShown(300f, 300f, large = false))
    }

    @Test
    fun aTripThatBecomesDueTakesTheWidgetBack() {
        val leaveAt = now + 3 * 60_000
        val plan = NextAnswer.parse(JSONObject(answer(leaveAt, "due")))
        assertEquals(Mode.Timetable, WidgetModes.effective(utown, now - 10 * 60_000, plan, rowShown = true, now = now))
        assertEquals(utown, WidgetModes.effective(utown, now - 30_000, plan, rowShown = true, now = now))
        val fast = 5 * 60_000L
        assertEquals(
            Mode.Timetable,
            WidgetModes.effective(utown, now + fast - 3 * 60_000, plan, rowShown = true, now = now + fast) { it + fast },
        )
    }

    private fun answer(leaveAt: Long, phase: String) =
        """{
        "label":"D2 · 9:41","detail":"","quality":"live","asOf":"${java.time.Instant.ofEpochMilli(now)}",
        "arrivals":[],"stop":{"code":"PGP","name":"PGP","confidence":1},"places":[],
        "leave":{"at":"${java.time.Instant.ofEpochMilli(leaveAt)}","svc":"D2","stop":"PGP"},
        "card":{"kind":"trip","phase":"$phase","actions":[],"remindAt":"${java.time.Instant.ofEpochMilli(leaveAt - 5 * 60_000)}"}
    }"""

    @Test
    fun theNewestAddedPlaceKeepsTheLastButton() {
        val fav = listOf("KR MRT", "UTown", "The Deck").map { Mode.To(Destinations.Dest("place:$it", it)) }
        val com3 = Mode.To(Destinations.Dest("stop:COM3", "COM 3"))
        val all = listOf(Mode.Timetable, Mode.Nearby) + fav + com3
        assertEquals(listOf("Timetable", "Nearby", "KR MRT", "COM 3"), WidgetModes.pick(all, com3, 330f).map { it.label })
        assertEquals(all, WidgetModes.pick(all, com3, 600f))
        assertEquals(listOf("Timetable", "Nearby", "KR MRT", "UTown"), WidgetModes.pick(all.dropLast(1), null, 330f).map { it.label })
        val many = listOf(Mode.Timetable, Mode.Nearby) + (1..10).map { Mode.To(Destinations.Dest("stop:S$it", "S$it")) }
        assertEquals(WidgetModes.MAX_BUTTONS, WidgetModes.pick(many, null, 2000f).size)
        assertEquals(listOf("Timetable", "Nearby"), WidgetModes.pick(all, com3, 175f).map { it.label })
    }

    @Test
    fun aChosenWidgetIsRedrawnAsItsTimesAgeAndItsChoiceRunsOut() {
        assertEquals(now + WidgetModes.NEARBY_OLD_MS, WidgetModes.redrawAt(Mode.Nearby, now, now, null, now))
        val leaveAt = now + 10 * 60_000
        val place = NextAnswer.parse(JSONObject(answer(leaveAt, "idle")))
        assertEquals(leaveAt, WidgetModes.redrawAt(utown, now, now, place, now))
        assertEquals(now + WidgetModes.KEEP_MS, WidgetModes.redrawAt(utown, now, now, place, leaveAt))
        assertEquals(null, WidgetModes.redrawAt(utown, now, now, place, now + WidgetModes.KEEP_MS))
    }

    @Test
    fun aRequestGivenUpLeavesANewerTapsWordAndARealProblemAlone() {
        val newer = mutablePreferencesOf(WidgetModes.MODE_AT to now + 5, WidgetModes.MODE_ERROR to UPDATING)
        WidgetModes.gaveUp(newer, now)
        assertEquals(UPDATING, newer[WidgetModes.MODE_ERROR])
        val failed = mutablePreferencesOf(WidgetModes.MODE_AT to now, WidgetModes.MODE_ERROR to "Offline")
        WidgetModes.gaveUp(failed, now)
        assertEquals("Offline", failed[WidgetModes.MODE_ERROR])
        val own = mutablePreferencesOf(WidgetModes.MODE_AT to now, WidgetModes.MODE_ERROR to UPDATING)
        WidgetModes.gaveUp(own, now)
        assertEquals("Couldn't load", own[WidgetModes.MODE_ERROR])
    }

    @Test
    fun forgetLeavesNothingOfTheOldAccount() {
        val keys =
            listOf(WidgetModes, NearbySwap).flatMap { o ->
                o.javaClass.declaredFields
                    .filter { Preferences.Key::class.java.isAssignableFrom(it.type) }
                    .map { f ->
                        f.isAccessible = true
                        f.get(o) as Preferences.Key<*>
                    }
            }
        assertTrue("found the keys: $keys", keys.size >= 9)
        val prefs = mutablePreferencesOf()
        @Suppress("UNCHECKED_CAST")
        for (k in keys) {
            if (k.name.endsWith("-at") || k.name.endsWith("-fetched")) prefs[k as Preferences.Key<Long>] = now
            else prefs[k as Preferences.Key<String>] = "place:utown"
        }
        assertEquals(keys.size, prefs.asMap().size)
        WidgetModes.forget(prefs)
        assertEquals(emptyMap<Preferences.Key<*>, Any>(), prefs.asMap())
    }
}
