package sh.rcn.terminus

import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.ui.roadFor
import sh.rcn.terminus.widget.UPDATING

class KeptCardTest {
    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    private fun json(name: String) = JSONObject(File("../../../fixtures/answers/$name.json").readText())

    private val classBus = NextAnswer.parse(json("class-bus"))
    private val staleAt = classBus.card!!.staleAtMs!!
    private val free = NextAnswer.parse(json("free").apply { getJSONObject("card").remove("staleAt") })
    private val noCard = NextAnswer.parse(json("class-bus").apply { remove("card") })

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
            val aged = KeptCard.aged(answer, KeptCard.oldFrom(answer, at(answer.asOf)))
            val card = aged.card!!
            val walks = answer.card!!.onFoot != null
            assertEquals(name, if (walks) answer.card.heading else answer.title, aged.title)
            assertEquals(name, answer.card.heading.takeUnless { walks }, card.heading)
            assertEquals(name, answer.card.actions, card.actions)
            assertEquals(name, "", aged.detail)
            assertNull(name, card.compare)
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
                )
            assertEquals(name, emptyList<Any>(), current.filterNotNull())
        }
    }

    @Test
    fun anOldCardKeepsTheWalkAndLeadsWithWhereItGoes() {
        for (name in listOf("after-last-bus", "zh/after-last-bus", "walk-no-position", "class-walk")) {
            val answer = NextAnswer.parse(json(name))
            val aged = KeptCard.aged(answer, answer.card!!.staleAtMs!!)
            assertEquals(name, answer.card.onFoot, aged.card!!.onFoot)
            assertEquals(name, answer.card.walkTo, aged.card.walkTo)
            assertEquals(name, answer.card.heading, aged.title)
            assertNull(name, aged.card.heading)
        }
        assertEquals("Heading home", KeptCard.aged(NextAnswer.parse(json("after-last-bus")), 0).title)
    }

    @Test
    fun theWalkGoesOnceItsClassIsWellUnderWayOrTheDayIsOver() {
        val lesson = NextAnswer.parse(json("class-walk"))
        val over = lesson.classAtMs!! + OfflineDay.CLASS_GRACE_MS
        assertNotNull(KeptCard.aged(lesson, over - 1).card!!.onFoot)
        val gone = KeptCard.aged(lesson, over).card!!
        assertNull(gone.onFoot)
        assertNull("nor the button for a bus stop", gone.walkTo)
        val home = NextAnswer.parse(json("after-last-bus"))
        val midnight = at("2026-08-27T16:00:00Z")
        assertNotNull(KeptCard.aged(home, midnight - 1).card!!.onFoot)
        assertNull(KeptCard.aged(home, midnight).card!!.onFoot)
        assertEquals("a bus keeps its stop", classBus.card!!.walkTo, KeptCard.aged(classBus, staleAt).card!!.walkTo)
    }

    @Test
    fun theFirstFrameShowsTodaysCardOldOrNotAndNoOther() {
        assertEquals(classBus, KeptCard.toShow(classBus, staleAt - 1_000))
        assertEquals(classBus, KeptCard.toShow(classBus, at("2026-08-27T15:59:59Z")))
        assertNull(KeptCard.toShow(classBus, at("2026-08-27T16:00:00Z")))
        assertNull(KeptCard.toShow(null, staleAt))
    }

    @Test
    fun aTripStillUnderWayAtMidnightIsShownUntilItIsOver() {
        val midnight = at("2026-08-27T16:00:00Z")
        val riding = NextAnswer.parse(json("riding"))
        val ride = riding.card!!.ride!!.copy(boardMs = midnight - 10 * 60_000, arriveMs = midnight + 10 * 60_000)
        val late = riding.copy(asOf = "2026-08-27T15:55:00Z", classAtMs = null, card = riding.card.copy(ride = ride, staleAtMs = null))
        val over = ride.arriveMs + OfflineDay.CLASS_GRACE_MS
        assertEquals(late, KeptCard.toShow(late, midnight))
        assertFalse("nor is it old", KeptCard.old(late, midnight))
        assertEquals(over, KeptCard.oldFrom(late, midnight - 1))
        assertEquals(late, KeptCard.toShow(late, over - 1))
        assertNull(KeptCard.toShow(late, over))
        assertTrue(KeptCard.old(late, over))
        for (at in listOf(midnight, over - 1, over)) assertEquals(KeptCard.toShow(late, at), LiveService.showable(late, at))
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

    private val listAt = staleAt - 60_000

    @Test
    fun aListIsOldFifteenMinutesAfterItWasAnswered() {
        assertFalse(KeptCard.todayOld(listAt, listAt + 15 * 60_000 - 1_000, next = null))
        assertTrue(KeptCard.todayOld(listAt, listAt + 15 * 60_000, next = null))
        assertTrue("no time kept with it", KeptCard.todayOld(null, listAt, next = null))
    }

    @Test
    fun aListGoesOldWithTheCardAboveItUnlessItCameAfter() {
        assertFalse(KeptCard.todayOld(listAt, staleAt - 1_000, classBus))
        assertTrue(KeptCard.todayOld(staleAt - 1_000, staleAt, classBus))
        assertFalse(KeptCard.todayOld(staleAt + 1_000, staleAt + 2_000, classBus))
        assertTrue("an old card with no time of its own", KeptCard.todayOld(listAt, listAt + 1_000, noCard))
    }

    @Test
    fun aListAnsweredAfterMidnightIsNotOldBecauseLastNightsCardIs() {
        val midnight = at("2026-08-27T16:00:00Z")
        val staleInTheMorning = NextAnswer.parse(json("sgt-midnight").put("asOf", "2026-08-27T15:50:00Z"))
        assertTrue("goes stale after midnight", staleInTheMorning.card!!.staleAtMs!! > midnight + hour)
        val neverStale = free.copy(asOf = "2026-08-27T15:50:00Z")
        for (card in listOf(staleInTheMorning, neverStale)) for (old in listOf(KeptCard::todayOld, KeptCard::widgetTodayOld)) {
            assertFalse("the card is good until midnight", old(midnight - 2_000, midnight - 1_000, card))
            assertTrue("answered before the day ended", old(midnight - 1_000, midnight, card))
            assertFalse("answered as the day began", old(midnight, midnight + 1_000, card))
            assertFalse("a minute old", old(midnight + 300_000, midnight + 360_000, card))
        }
        assertTrue("and it ages as any list", KeptCard.todayOld(midnight, midnight + hour / 4, staleInTheMorning))
    }

    @Test
    fun aCardThatWentStaleBeforeMidnightStillDecidesByThatTime() {
        val now = at("2026-08-27T16:01:00Z")
        assertTrue(KeptCard.widgetTodayOld(staleAt - 1_000, staleAt + hour, classBus))
        val late = classBus.copy(asOf = "2026-08-27T15:30:00Z", card = classBus.card!!.copy(staleAtMs = at("2026-08-27T15:55:00Z")))
        assertFalse(KeptCard.todayOld(at("2026-08-27T15:56:00Z"), now, late))
        assertTrue(KeptCard.todayOld(at("2026-08-27T15:54:00Z"), now, late))
    }

    @Test
    fun aPhoneTenMinutesFastJudgesItsListByTheServersClock() {
        val phone = listAt + 10 * 60_000
        val clock = ClockSkew { phone + 6 * 60_000 }.apply { observe("Thu, 27 Aug 2026 01:00:00 GMT", at("2026-08-27T01:10:00Z")) }
        val kept = KeptCard.listAt(phone, clock)
        assertEquals(listAt, kept)
        assertFalse(KeptCard.todayOld(kept, clock.now(), next = null))
        assertNull(KeptCard.listAt(0, clock))
    }

    private val hour = 3_600_000L

    @Test
    fun aListFromTheFutureIsOldButAClockAFewSecondsOutIsNot() {
        for (old in listOf(KeptCard::todayOld, KeptCard::widgetTodayOld)) {
            assertTrue(old(listAt, listAt - 2 * hour, null))
            assertTrue(old(listAt, listAt - 61_000, null))
            assertFalse(old(listAt, listAt - 5_000, null))
        }
    }

    @Test
    fun aListKeptByAFastPhoneIsOfNoKnownTimeOnceItsClockIsPutRight() {
        val prefs = FakePrefs().apply { edit().putLong(Store.KEY_DAY_AT, listAt + 3 * hour).commit() }
        assertEquals("while the clock is still fast", listAt + 3 * hour, prefs.dayFetchedAt(listAt + 3 * hour))
        assertEquals("a few seconds of drift", listAt + 3 * hour, prefs.dayFetchedAt(listAt + 3 * hour - 5_000))
        assertEquals(0L, prefs.dayFetchedAt(listAt + hour))
        assertEquals("nor is it new when the clock catches up", 0L, prefs.dayFetchedAt(listAt + 3 * hour + 60_000))
        assertNull(KeptCard.listAt(prefs.dayFetchedAt(listAt + 3 * hour)))
    }

    @Test
    fun theLargeWidgetsListHasAnHourToBeReadAgainAndTwoToSpare() {
        assertFalse(KeptCard.widgetTodayOld(listAt, listAt + hour / 4, next = null))
        assertFalse(KeptCard.widgetTodayOld(listAt, listAt + hour + 15 * 60_000, next = null))
        assertFalse(KeptCard.widgetTodayOld(listAt, listAt + 3 * hour - 1, next = null))
        assertTrue(KeptCard.widgetTodayOld(listAt, listAt + 3 * hour, next = null))
        assertTrue(KeptCard.widgetTodayOld(null, listAt, next = null))
        assertTrue("an old card still ages a list from before it", KeptCard.widgetTodayOld(listAt, staleAt, classBus))
        assertFalse(KeptCard.widgetTodayOld(staleAt + 1_000, staleAt + 2_000, classBus))
    }

    @Test
    fun theListIsLookedAtAgainAtTheNextMomentThatCanTurnIt() {
        val aged = listAt + 15 * 60_000
        assertEquals(staleAt, KeptCard.todayOldFrom(listAt, listAt, classBus))
        assertEquals("a card already old turns nothing more", aged, KeptCard.todayOldFrom(listAt, staleAt + 1_000, classBus))
        assertEquals(aged, KeptCard.todayOldFrom(listAt, listAt, next = null))
    }

    @Test
    fun aClassTakenOffTodayIsNotOnTheWidgetOrAtTheNextStart() {
        val raw = JSONObject(File("../../../fixtures/answers/day.json").readText())
        val all = DayPlan.parse(raw).items.map { it.key }
        val prefs = FakePrefs()
        fun kept() = prefs.keptDay()?.items?.map { it.key }
        assertNull(kept())
        prefs.keepDay(raw, prefs.numberNextDay(), listAt, "en")
        assertEquals(all, kept())
        assertEquals(2, prefs.nextDay)
        prefs.taken(prefs.press("2026-08-27", all[1], off = true))
        assertEquals(all - all[1], kept())
        prefs.taken(prefs.press("2026-08-27", all[1], off = false))
        assertEquals("undone", all, kept())
        prefs.taken(prefs.press("2026-08-26", all[1], off = true))
        assertEquals("another day’s class", all, kept())
        prefs.taken(prefs.press("2026-08-27", all[1], off = true))
        prefs.keepDay(raw, prefs.numberNextDay(), listAt, "en")
        assertEquals("a new list is whole", all, kept())
    }

    @Test
    fun expiryAnEarlierDayAndAFailedRefreshAreToldApart() {
        val midnight = at("2026-08-27T16:00:00Z")
        val none = KeptCard.Standing(expired = false, earlierDay = false, refreshFailed = false)
        assertEquals(none, KeptCard.standing(classBus, staleAt - 1))
        assertEquals(none.copy(expired = true), KeptCard.standing(classBus, staleAt))
        val neverStale = classBus.copy(card = classBus.card!!.copy(staleAtMs = null, phase = "idle"))
        assertEquals(none, KeptCard.standing(neverStale, midnight - 1))
        assertEquals(none.copy(earlierDay = true), KeptCard.standing(neverStale, midnight))
        val failed = classBus.copy(refreshFailed = true)
        assertEquals(none.copy(refreshFailed = true), KeptCard.standing(failed, staleAt - 1))
        assertEquals(none.copy(expired = true, refreshFailed = true), KeptCard.standing(failed, staleAt))
        assertEquals(none.copy(refreshFailed = true), KeptCard.standing(classBus, staleAt - 1, "Offline"))
        assertEquals("a refresh under way has not failed", none, KeptCard.standing(classBus, staleAt - 1, UPDATING))
        assertTrue("but one that failed before it still has", KeptCard.standing(failed, staleAt - 1, UPDATING).refreshFailed)
        assertTrue("an answer with no card", KeptCard.standing(noCard, staleAt - 1).expired)
    }

    @Test
    fun onlyACurrentAnswerIsLive() {
        val place = NextAnswer.parse(json("place"))
        val journey = place.card!!.journey!!
        val old = place.card.staleAtMs!!
        assertTrue(journey.live)
        assertTrue(KeptCard.standing(place, old - 1).live(journey))
        assertFalse("expired", KeptCard.standing(place, old).live(journey))
        assertFalse("not refreshed", KeptCard.standing(place.copy(refreshFailed = true), old - 1).live(journey))
        assertFalse("an estimate never is", KeptCard.standing(place, old - 1).live(journey.copy(live = false)))
        for (live in listOf(true, false)) assertEquals(live, roadFor(journey, old - 1, live).bus!!.live)
    }

    @Test
    fun aFailedRefreshNeitherHidesNorAgesTheAnswerOrToday() {
        val midnight = at("2026-08-27T16:00:00Z")
        val failed = classBus.copy(refreshFailed = true)
        val listAt = staleAt - 60_000
        for (now in listOf(staleAt - 1, staleAt, midnight - 1, midnight)) {
            assertEquals(KeptCard.old(classBus, now), KeptCard.old(failed, now))
            assertEquals(KeptCard.oldFrom(classBus, now), KeptCard.oldFrom(failed, now))
            assertEquals(KeptCard.toShow(classBus, now) == null, KeptCard.toShow(failed, now) == null)
            assertEquals(LiveService.showable(classBus, now) == null, LiveService.showable(failed, now) == null)
            assertEquals(KeptCard.todayOld(listAt, now, classBus), KeptCard.todayOld(listAt, now, failed))
            assertEquals(KeptCard.widgetTodayOld(listAt, now, classBus), KeptCard.widgetTodayOld(listAt, now, failed))
            assertEquals(KeptCard.todayOldFrom(listAt, now, classBus), KeptCard.todayOldFrom(listAt, now, failed))
        }
    }
}
