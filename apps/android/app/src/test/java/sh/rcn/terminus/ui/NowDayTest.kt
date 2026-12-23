package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.KeptCard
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

    @Test fun aNewAccountsDayIsWaitedFor() = assertEquals(Today.Waiting, UiState(paired = true).withoutAccount().today)
}
