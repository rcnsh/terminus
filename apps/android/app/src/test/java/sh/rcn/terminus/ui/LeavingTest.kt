package sh.rcn.terminus.ui

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan

class LeavingTest {
    private val day = DayPlan.parse(JSONObject(File("../../../fixtures/answers/day.json").readText()))
    private val rows = day.items
    private val open = UiState(day = day)

    private fun <T> orders(of: List<T>): List<List<T>> =
        if (of.size < 2) listOf(of) else of.flatMap { first -> orders(of - first).map { listOf(first) + it } }

    private fun picked(n: Int, from: List<DayItem> = rows): List<List<DayItem>> =
        if (n == 0) listOf(emptyList()) else from.flatMapIndexed { i, row -> picked(n - 1, from.drop(i + 1)).map { listOf(row) + it } }

    private fun UiState.failed(press: Press) = failed(press, newest = true)

    private fun UiState.press(items: List<DayItem>): Pair<UiState, Map<DayItem, Press>> {
        var s = this
        val gone = items.associateWith { item -> s.toRemove(item) { s.presses.size + 1 }!!.also { s = s.removing(it) } }
        return s to gone
    }

    private fun UiState.shown() = day?.items?.map { it.key }

    private fun keys(items: List<DayItem>) = items.map { it.key }

    @Test
    fun theFixtureHasFourClassesToRemove() {
        assertEquals(4, rows.size)
        assertTrue(rows.all { it.removable })
    }

    @Test
    fun twoAndThreeRemovalsThatFailComeBackInOrderWhicheverFailsFirst() {
        for (some in picked(2) + picked(3)) for (pressed in orders(some)) for (failing in orders(some)) {
            var (s, gone) = open.press(pressed)
            val out = some.toMutableList()
            for (item in failing) {
                s = s.failed(gone.getValue(item))
                out -= item
                assertEquals("pressed ${keys(pressed)}, failing ${keys(failing)}", keys(rows - out.toSet()), s.shown())
                assertEquals(TodayNote(item, gone.getValue(item).at, before = item.key, failed = true), s.removed)
            }
            assertEquals(emptyList<Press>(), s.presses)
        }
    }

    @Test
    fun aRefreshThatDropsARowLeavesTheOthersInTheirOrder() {
        for (some in picked(2)) for (pressed in orders(some)) for (failing in orders(some)) for (dropped in rows - some.toSet()) {
            val (s, gone) = open.press(pressed)
            val (first, second) = failing.map(gone::getValue)
            val left = rows - dropped
            val before = s.copy(day = day.copy(items = left - some.toSet())).failed(first).failed(second)
            val between = s.failed(first).copy(day = day.copy(items = left - second.item)).failed(second)
            for (after in listOf(before, between)) assertEquals(
                "pressed ${keys(pressed)}, failing ${keys(failing)}, dropped ${dropped.key}",
                keys(left),
                after.shown(),
            )
        }
    }

    @Test
    fun aRowThatCameWithARefreshIsPlacedByItsStart() {
        val new = rows[1].copy(key = "new", startsAtMs = rows[1].startsAtMs + 60_000)
        for (failing in orders(rows.take(3))) {
            var (s, gone) = open.press(rows.take(3))
            s = s.copy(day = day.copy(items = listOf(new, rows[3])))
            for (item in failing) s = s.failed(gone.getValue(item))
            assertEquals("failing ${keys(failing)}", keys(listOf(rows[0], rows[1], new, rows[2], rows[3])), s.shown())
        }
    }

    @Test
    fun aRemovalTheServerTookStaysOutWhenAnotherFails() {
        val (s, gone) = open.press(listOf(rows[1], rows[0]))
        assertEquals(keys(rows - rows[1]), s.taken(gone.getValue(rows[1])).failed(gone.getValue(rows[0])).shown())
    }

    @Test
    fun aRowTheRefreshPutBackIsNotShownTwice() {
        val (s, gone) = open.press(rows.take(2))
        assertEquals(keys(rows), s.copy(day = day).failed(gone.getValue(rows[0])).failed(gone.getValue(rows[1])).shown())
    }

    @Test
    fun aFailureAfterTheDayChangedLeavesTheNewDayAlone() {
        val tomorrow = day.copy(items = rows.takeLast(1), date = "2026-08-28")
        for (failing in orders(rows.take(2))) {
            val (s, gone) = open.press(rows.take(2))
            for (now in listOf(tomorrow, null)) {
                val after = failing.fold(s.copy(day = now)) { was, item -> was.failed(gone.getValue(item)) }
                assertEquals(now, after.day)
                assertNull("no note about yesterday's class", after.removed)
            }
        }
    }

    @Test
    fun aClassRemovedOnTheNewDayRemembersThatDayOnly() {
        val (s, _) = open.press(rows.take(2))
        val tomorrow = day.copy(items = rows.takeLast(2), date = "2026-08-28")
        assertEquals(tomorrow.items, s.copy(day = tomorrow).toRemove(rows.last()) { 9 }!!.whole)
    }

    @Test fun anotherAccountHasNothingLeaving() = assertEquals(emptyList<Press>(), open.press(rows).first.withoutAccount().presses)
}
