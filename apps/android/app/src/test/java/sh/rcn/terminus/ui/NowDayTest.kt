package sh.rcn.terminus.ui

import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.Target

class NowDayTest {
    private val item =
        DayItem("class", "k", "GEA1000", "next", "PGP", "UTown", 1_000L, null, null, false, "D2", timingText = null, timingStatus = null)
    private val removed = TodayNote(item, 0, null)

    @Test fun aDayWithItemsIsOne() = assertTrue(UiState(day = DayPlan(listOf(item), null)).hasDay)

    @Test fun aDayEmptiedWithItsUndoShowingIsStillOne() = assertTrue(UiState(day = DayPlan(emptyList(), null), removed = removed).hasDay)

    @Test
    fun aRemovalWithNoDayIsNot() {
        assertFalse(UiState(day = null, removed = removed).hasDay)
        assertFalse(UiState(day = DayPlan(emptyList(), null)).hasDay)
    }

    private val now = 1_790_000_000_000L
    private val rows = listOf(item)

    private fun kept(items: List<DayItem>, daysAgo: Int = 0) = DayPlan(items, null, OfflineDay.sgtDate(now - daysAgo * 86_400_000L))

    private fun opened(kept: DayPlan?) =
        UiState(loading = true, day = KeptCard.today(kept, now), dayExpected = KeptCard.dayExpected(kept, now))

    private fun at1024(s: UiState) = Widths.nowColumn(1_024f, s.today != Today.None)

    @Test
    fun theFirstFrameDecidesFromTheKeptDay() {
        val frames =
            listOf(
                Triple(kept(rows), Today.Rows, Widths.WIDE_COLUMN),
                Triple(kept(emptyList()), Today.None, Widths.COLUMN),
                Triple(kept(rows, daysAgo = 1), Today.Waiting, Widths.WIDE_COLUMN),
                Triple(kept(emptyList(), daysAgo = 1), Today.None, Widths.COLUMN),
                Triple(null, Today.Waiting, Widths.WIDE_COLUMN),
            )
        for ((kept, today, column) in frames) {
            val first = opened(kept)
            assertEquals("$kept", today, first.today)
            assertEquals("$kept", column, at1024(first))
        }
    }

    @Test fun theDaysRowsTakeTheSkeletonsPlace() = assertEquals(Today.Rows, opened(null).copy(day = kept(rows)).today)

    @Test
    fun anEmptyDayGivesUpItsPaneWithTheCardsAnswerNotBefore() {
        val empty = opened(null).copy(day = kept(emptyList()))
        assertEquals(Today.Waiting, empty.today)
        assertEquals(Today.None, empty.copy(loading = false, askedAt = 1).today)
        assertEquals("the card failed", Today.None, empty.copy(loading = false).today)
        assertEquals("a later refresh brings nothing back", Today.None, empty.copy(loading = true, askedAt = 1).today)
    }

    @Test
    fun aFailedDayKeepsItsPaneWithNothingInIt() {
        val failed = opened(null).copy(loading = false, dayFailed = true)
        assertEquals(Today.Blank, failed.today)
        assertEquals(Widths.WIDE_COLUMN, at1024(failed))
        assertEquals(Today.Rows, failed.copy(day = kept(rows), dayFailed = false).today)
    }

    @Test
    fun aPlaceWhoseCardAsksForNoDayHasNoPaneForOne() = assertEquals(Today.None, opened(null).copy(target = Target.SavedPlace("home")).today)

    private val min = 60_000L
    private val card =
        NextAnswer.parse(JSONObject(File("../../../fixtures/answers/class-bus.json").readText())).let {
            it.copy(asOf = Instant.ofEpochMilli(now - 20 * min).toString(), card = it.card!!.copy(staleAtMs = now - 5 * min))
        }
    private val fresh = card.copy(asOf = Instant.ofEpochMilli(now).toString(), card = card.card!!.copy(staleAtMs = now + 10 * min))

    private fun reopened(next: NextAnswer, listMin: Long) =
        UiState(loading = true, answers = mapOf(Target.Plan to next), day = kept(rows), dayAt = now - listMin * min)

    private fun UiState.muted(at: Long = now) = KeptCard.todayOld(dayAt, at, nextAnswer)

    private fun UiState.cardCame() = copy(answers = mapOf(Target.Plan to fresh), loading = false)

    private fun UiState.listCame() = copy(day = kept(rows), dayAt = now)

    @Test
    fun theRowsGoGreyAndComeBackWithTheirOwnAnswer() {
        assertFalse("kept card and list still good", reopened(fresh, listMin = 5).muted())
        val old = reopened(card, listMin = 20)
        assertTrue("both on their way", old.muted())
        assertTrue("card first", old.cardCame().muted())
        assertFalse("then the list", old.cardCame().listCame().muted())
        assertFalse("list first", old.listCame().muted())
        assertFalse("then the card", old.listCame().cardCame().muted())
        assertFalse("card first, over a list under 15 minutes old", reopened(card, listMin = 14).cardCame().muted())
    }

    @Test
    fun aFailedRequestLeavesTheRowsAsOldAsTheyAre() {
        val failed = reopened(card, listMin = 20).copy(loading = false, error = "Offline")
        assertTrue("both failed", failed.muted())
        assertFalse("only the card failed", failed.listCame().muted())
        val listFailed = reopened(card, listMin = 5).cardCame()
        assertFalse("only the list failed", listFailed.muted())
        assertFalse(listFailed.muted(now + 9 * min))
        assertTrue("until it is 15 minutes old", listFailed.muted(now + 10 * min))
    }

    @Test
    fun anOpenScreensRowsGoGreyInTheMomentItsCardDoes() {
        val open = UiState(answers = mapOf(Target.Plan to fresh), day = kept(rows), dayAt = now)
        assertFalse(open.muted(now + 10 * min - 1))
        assertTrue(open.muted(now + 10 * min))
        assertFalse(open.muted(KeptCard.todayOldFrom(now, now, fresh) - 1))
        assertTrue(open.muted(KeptCard.todayOldFrom(now, now, fresh)))
    }

    @Test
    fun anotherChipsOldCardSaysNothingAboutTheDay() {
        val home = Target.SavedPlace("home")
        val s = reopened(card, listMin = 8)
        assertTrue(s.muted())
        assertFalse(s.copy(target = home, answers = s.answers + (home to card)).muted())
    }

    @Test
    fun takingAClassOffLeavesTheRestAsOldAsTheyWere() {
        val s = reopened(card, listMin = 20)
        assertTrue(s.copy(day = kept(emptyList()), removed = removed).muted())
        assertTrue(s.copy(removed = null).muted())
    }

    @Test
    fun aListOnScreenWhenTheClockGoesBackStaysOldUntilTheNextAnswer() {
        val s = reopened(fresh, listMin = 0)
        assertEquals(now, s.onlyTodays(now - 5_000).dayAt)
        val back = s.onlyTodays(now - 3 * 60 * min)
        assertTrue(back.day != null && back.muted(now - 3 * 60 * min))
        assertTrue("nor is it new when the clock catches up", back.muted(now + min))
        assertFalse(back.listCame().muted())
    }

    private fun at(time: String) = Instant.parse(time).toEpochMilli()

    private val midnight = at("2026-08-27T16:00:00Z")

    private val lateEvening =
        UiState(
            paired = true,
            error = "Offline",
            answers =
                mapOf(
                    Target.Plan to card.copy(asOf = "2026-08-27T15:30:00Z", card = card.card!!.copy(staleAtMs = at("2026-08-27T15:45:00Z")))
                ),
            fetchedAt = at("2026-08-27T15:30:00Z"),
            day = DayPlan(rows, null, "2026-08-27"),
            dayAt = at("2026-08-27T15:50:00Z"),
            removed = removed,
        )

    @Test
    fun anOpenScreenLetsYesterdayGoAtMidnight() {
        assertEquals("nothing goes a moment before", lateEvening, lateEvening.withoutEarlierDay(midnight - 1))
        val after = lateEvening.withoutEarlierDay(midnight)
        assertEquals(listOf(null, null, null, null), listOf(after.day, after.answer, after.fetchedAt, after.removed))
        assertEquals("today's rows are still to come", Today.Waiting, after.today)
        assertEquals("and without a connection", Today.Blank, after.copy(dayFailed = true).today)
        assertEquals("as when the app is opened", lateEvening.onlyTodays(midnight), after)
        assertEquals("said again at the next minute", after, after.withoutEarlierDay(midnight + min))
    }

    @Test
    fun todaysListIsLeftAsItIs() {
        val today =
            lateEvening.copy(day = lateEvening.day!!.copy(date = "2026-08-28"), answers = emptyMap(), dayAt = midnight, fetchedAt = null)
        for (s in
            listOf(
                today,
                today.copy(day = DayPlan(emptyList(), null, "2026-08-28"), removed = null, loading = true, dayExpected = true),
            )) for (now in listOf(midnight, midnight + 12 * 60 * min, midnight + 24 * 60 * min - 1)) assertEquals(
            s,
            s.withoutEarlierDay(now),
        )
    }

    @Test
    fun theCardAndTheListEachGoWithTheirOwnDay() {
        val todays = card.copy(asOf = "2026-08-27T16:00:01Z")
        val listLate = lateEvening.copy(answers = mapOf(Target.Plan to todays)).withoutEarlierDay(midnight + min)
        assertEquals(listOf(null, todays), listOf(listLate.day, listLate.answer))
        val cardLate = lateEvening.copy(day = DayPlan(rows, null, "2026-08-28")).withoutEarlierDay(midnight + min)
        assertEquals(listOf("2026-08-28", null), listOf(cardLate.day!!.date, cardLate.answer))
    }

    @Test
    fun aScreenWithNoCardStillSaysWhy() {
        val offline = UiState(paired = true, error = "Offline", dayFailed = true)
        assertEquals(offline, offline.withoutEarlierDay(midnight))
        val next = lateEvening.withoutEarlierDay(midnight).copy(error = "Offline", dayFailed = true)
        assertEquals("the first request after midnight failed", next, next.withoutEarlierDay(midnight + min))
    }

    @Test
    fun theScreensMinuteTurnsAtMidnightInSingapore() {
        for (early in listOf(1L, 500, 59_999, 60_000)) assertEquals(early, untilNextMinute(midnight - early))
        assertEquals("woken at midnight, not again at once", 60_000L, untilNextMinute(midnight))
    }

    @Test
    fun theOpenScreenDrawsOnlyWhatIsOfTheDay() {
        val screen = File("src/main/java/sh/rcn/terminus/ui/MainScreen.kt").readText().substringAfter("internal fun MainScreen(")
        assertTrue("    held: UiState,\n" in screen.substringBefore(") {"))
        assertEquals("drawn from what is of the day alone", 3, Regex("\\bheld\\b").findAll(screen.substringBefore("\n}\n")).count())
        val start =
            listOf(
                "val minute = minutely()",
                "val now = ServerClock.now()",
                "val date = OfflineDay.sgtDate(now)",
                "val state = remember(held, date) { held.withoutEarlierDay(now) }",
                "LaunchedEffect(date) { vm.dayEnded() }",
                "whileCardShows(",
            )
        assertEquals(start.map(screen::indexOf).sorted(), start.map(screen::indexOf))
        assertTrue(start.all { it in screen })
        val model = File("src/main/java/sh/rcn/terminus/ui/MainViewModel.kt").readText()
        val landed = model.substringAfter("it.listed(kept)").substringBefore("doubted.taken")
        assertTrue("a list asked for before midnight and answered after", ".withoutEarlierDay(ServerClock.now())" in landed)
    }

    @Test fun anotherAccountStartsWithNoListTime() = assertEquals(null, reopened(card, listMin = 20).withoutAccount().dayAt)

    @Test fun aNewAccountsDayIsWaitedFor() = assertEquals(Today.Waiting, UiState(paired = true).withoutAccount().today)
}
