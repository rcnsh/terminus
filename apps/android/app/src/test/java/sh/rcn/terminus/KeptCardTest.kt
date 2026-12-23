package sh.rcn.terminus

import android.content.SharedPreferences
import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KeptCardTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    private fun json(name: String) = JSONObject(File("../../../fixtures/answers/$name.json").readText())

    private val classBus = NextAnswer.parse(json("class-bus"))
    private val staleAt = classBus.card!!.staleAtMs!!
    private val free = NextAnswer.parse(json("free").apply { getJSONObject("card").remove("staleAt") })
    private val noCard = NextAnswer.parse(json("class-bus").apply { remove("card") })

    @Test
    fun aCardIsOldFromTheMomentItGoesStale() {
        assertFalse(KeptCard.old(classBus, staleAt - 1_000))
        assertTrue(KeptCard.old(classBus, staleAt + 1_000))
    }

    @Test
    fun aCardThatNeverGoesStaleIsOldFromTheNextDayInSingapore() {
        assertNull(free.card!!.staleAtMs)
        assertFalse(KeptCard.old(free, at("2026-08-27T15:59:59Z")))
        assertTrue(KeptCard.old(free, at("2026-08-27T16:00:00Z")))
    }

    @Test fun anAnswerWithNoCardIsOld() = assertTrue(KeptCard.old(noCard, at("2026-08-27T01:00:01Z")))

    @Test
    fun aPhoneTenMinutesFastJudgesItsCardByTheServersClock() {
        val clock = ClockSkew { staleAt - 60_000 + 10 * 60_000 }
        assertTrue(KeptCard.old(classBus, clock.now()))
        clock.observe("Thu, 27 Aug 2026 01:00:00 GMT", at("2026-08-27T01:10:00Z"))
        assertFalse(KeptCard.old(classBus, clock.now()))
    }

    @Test
    fun theClocksSkewIsKeptAgainOnceASignOutHasClearedIt() {
        val prefs = FakePrefs()
        val clock = ClockSkew { 0 }.apply { keepIn(prefs) }
        val hear = { clock.observe("Thu, 27 Aug 2026 01:00:00 GMT", at("2026-08-27T01:10:00Z")) }
        hear()
        prefs.values.clear()
        hear()
        assertEquals(-600_000L, ClockSkew { 0 }.apply { keepIn(prefs) }.skewMs)
    }

    @Test
    fun anOldCardKeepsItsTitleAndNothingThatReadsAsNow() {
        val names = File("../../../fixtures/answers").list()!!.filter { it.endsWith(".json") }.map { it.removeSuffix(".json") }
        val answers = names.filter { json(it).has("mode") }.map { it to NextAnswer.parse(json(it)) }
        assertTrue(answers.any { it.second.card?.ride != null } && answers.any { it.second.arrived } && answers.any { it.second.isFree })
        for ((name, answer) in answers) {
            val aged = KeptCard.aged(answer)
            val card = aged.card!!
            assertEquals(name, answer.clockLabel { "$it" }, aged.clockLabel { "$it" })
            assertEquals(name, answer.card!!.heading, card.heading)
            assertEquals(name, answer.card.actions, card.actions)
            assertEquals(name, "", aged.detail)
            val current =
                listOf(
                    aged.timingText,
                    aged.phaseText,
                    aged.crowdText,
                    aged.qualityText,
                    card.notice,
                    card.warning,
                    card.ride,
                    card.journey,
                    card.upcoming,
                    card.step,
                )
            assertEquals(name, emptyList<Any>(), current.filterNotNull())
        }
    }

    @Test
    fun theFirstFrameShowsTodaysCardOldOrNotAndNoOther() {
        assertEquals(classBus, KeptCard.toShow(classBus, staleAt - 1_000))
        assertEquals(classBus, KeptCard.toShow(classBus, at("2026-08-27T15:59:59Z")))
        assertNull(KeptCard.toShow(classBus, at("2026-08-27T16:00:00Z")))
        assertNull(KeptCard.toShow(null, staleAt))
    }

    @Test
    fun theDayPlanIsShownOnlyOnItsOwnDay() {
        val day = DayPlan.parse(json("day"))
        val noon = at("${day.date}T04:00:00Z")
        assertNotNull(KeptCard.today(day, noon))
        assertNull(KeptCard.today(day, noon + 24 * 3_600_000))
        assertNull(KeptCard.today(day.copy(date = null), noon))
    }

    @Test
    fun aCardOnScreenIsLookedAtAgainWhenItGoesStaleOrTheDayEnds() {
        val now = at("2026-08-27T01:00:00Z")
        assertEquals(staleAt, KeptCard.oldFrom(classBus, now))
        assertEquals(at("2026-08-27T16:00:00Z"), KeptCard.oldFrom(free, now))
    }

    private class FakePrefs : SharedPreferences {
        val values = mutableMapOf<String, Any?>()

        override fun getAll(): MutableMap<String, *> = values

        override fun getString(key: String, default: String?) = values[key] as String? ?: default

        override fun getStringSet(key: String, default: MutableSet<String>?) = default

        override fun getInt(key: String, default: Int) = values[key] as Int? ?: default

        override fun getLong(key: String, default: Long) = values[key] as Long? ?: default

        override fun getFloat(key: String, default: Float) = default

        override fun getBoolean(key: String, default: Boolean) = values[key] as Boolean? ?: default

        override fun contains(key: String) = key in values

        override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener) = Unit

        override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener) = Unit

        override fun edit() =
            object : SharedPreferences.Editor {
                private fun put(key: String, value: Any?) = apply { values[key] = value }

                override fun putString(key: String, value: String?) = put(key, value)

                override fun putStringSet(key: String, value: MutableSet<String>?) = put(key, value)

                override fun putInt(key: String, value: Int) = put(key, value)

                override fun putLong(key: String, value: Long) = put(key, value)

                override fun putFloat(key: String, value: Float) = put(key, value)

                override fun putBoolean(key: String, value: Boolean) = put(key, value)

                override fun remove(key: String) = apply { values.remove(key) }

                override fun clear() = apply { values.clear() }

                override fun commit() = true

                override fun apply() = Unit
            }
    }
}
