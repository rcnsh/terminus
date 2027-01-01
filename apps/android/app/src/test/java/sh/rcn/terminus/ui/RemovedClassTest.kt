package sh.rcn.terminus.ui

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.RemovedItem
import sh.rcn.terminus.taken

class RemovedClassTest {
    private val day = Phone.whole
    private val rows = day.items
    private val cs2030 = rows[2]
    private val home = rows[1]
    private val without = day.copy(items = rows - cs2030)

    private fun keys(items: List<DayItem>) = Phone.keys(items)

    @Test
    fun aListAskedForBeforeARemovalDoesNotBringTheClassBack() {
        val before =
            Phone().apply {
                val list = ask()
                val gone = remove(cs2030)
                lands(day, list)
                assertEquals("while the server is asked", keys(without.items), shown)
                taken(gone)
                assertEquals("and with the next list failing", keys(without.items), shown)
            }
        assertEquals("nor on the widget or at the next start", keys(without.items), before.kept)
        val after =
            Phone().apply {
                val list = ask()
                taken(remove(cs2030))
                lands(day, list)
                assertEquals("once the server took it", keys(without.items), shown)
            }
        assertEquals(keys(without.items), after.kept)
    }

    @Test
    fun aListAskedForWhileTheServerIsAskedIsTooEarlyToo() {
        val phone = Phone()
        val gone = phone.remove(cs2030)
        val list = phone.ask()
        phone.taken(gone)
        phone.lands(day, list)
        assertEquals(keys(without.items), phone.shown)
    }

    @Test
    fun aListAskedForAfterwardsIsShownAsItIs() {
        for (list in listOf(without, day)) {
            val phone = Phone()
            phone.lands(list, phone.taken(phone.remove(cs2030)))
            assertEquals(keys(list.items), phone.shown)
            assertEquals(emptyList<Press>(), phone.state.presses)
            assertEquals(keys(list.items), phone.kept)
        }
    }

    @Test
    fun anUndoneClassIsInEveryList() {
        val asked =
            Phone().apply {
                val list = ask()
                val gone = remove(cs2030)
                undo()
                lands(day, list)
                assertEquals("asked for before", keys(rows), shown)
                taken(gone)
                assertEquals("the removal's reply came after the undo", keys(rows), shown)
                lands(day, ask())
            }
        assertEquals(keys(rows), asked.shown)
        val taken =
            Phone().apply {
                taken(remove(cs2030))
                undo()
                lands(day, ask())
            }
        assertEquals(keys(rows), taken.shown)
        assertEquals(keys(rows), taken.kept)
    }

    @Test
    fun theCardsUndoIsHiddenFromTheTapUnlessTheUndoFails() {
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        assertEquals("removed", emptySet<String>(), phone.state.undone())
        val undo = phone.undo()
        assertEquals("undone", setOf(cs2030.key), phone.state.undone())
        phone.remove(cs2030)
        assertEquals("removed again", emptySet<String>(), phone.state.undone())
        val again = phone.undo()
        phone.fails(undo)
        assertEquals("only the older undo failed", setOf(cs2030.key), phone.state.undone())
        phone.fails(again)
        assertEquals("the undo failed", emptySet<String>(), phone.state.undone())
    }

    @Test
    fun removedUndoneAndRemovedAgainStaysOutWhicheverReplyIsLast() {
        for (order in orders(listOf("first", "undo", "second"))) for (firstFails in listOf(false, true)) {
            val said = "replies $order, first removal ${if (firstFails) "failed" else "taken"}"
            val phone = Phone()
            val early = phone.ask()
            val first = phone.remove(cs2030)
            phone.undo()
            phone.lands(day, early)
            val second = phone.remove(cs2030)
            for (reply in order) {
                val next =
                    when {
                        reply == "undo" -> phone.ask()
                        reply == "second" -> phone.taken(second)
                        firstFails -> phone.fails(first)
                        else -> phone.taken(first)
                    }
                assertEquals("$said, after $reply", keys(without.items), phone.shown)
                val serverKnows = order.indexOf("second") <= order.indexOf(reply)
                phone.lands(if (serverKnows) without else day, next)
                assertEquals("$said, after the list for $reply", keys(without.items), phone.shown)
            }
            assertFalse(said, phone.said)
        }
    }

    @Test
    fun anEarlierRemovalFailingAfterTheUndoPutsTheClassBackWithoutAMessage() {
        val phone = Phone()
        val gone = phone.remove(cs2030)
        phone.undo()
        phone.fails(gone)
        assertEquals(keys(rows), phone.shown)
        assertEquals(emptyList<TodayNote>(), phone.state.removed)
        assertFalse(phone.said)
    }

    @Test
    fun aFailedRemovalComesBackInItsPlaceAsTheNewestListHasIt() {
        val moved = day.copy(items = rows.map { if (it == cs2030) it.copy(label = "CS2030 @ LT15") else it })
        for (item in rows) {
            val phone = Phone()
            val list = phone.ask()
            val gone = phone.remove(item)
            phone.lands(moved, list)
            assertEquals(keys(rows - item), phone.shown)
            phone.fails(gone)
            assertEquals(moved.items, phone.state.day!!.items)
            assertEquals(true to emptyList<TodayNote>(), phone.said to phone.state.removed)
            assertEquals(emptyList<Press>(), phone.state.presses)
        }
    }

    @Test
    fun oneRemovalFailingLeavesATakenOneOut() {
        for (list in listOf(true, false)) {
            val phone = Phone()
            val early = phone.ask()
            val (a, b) = listOf(phone.remove(rows[0]), phone.remove(cs2030))
            phone.taken(a)
            if (list) phone.lands(day, early)
            phone.fails(b)
            assertEquals(keys(rows - rows[0]), phone.shown)
        }
    }

    @Test
    fun theNextDaysListIsWholeThoughAKeyIsTheSame() {
        val tomorrow = day.copy(date = "2026-08-28")
        for (taken in listOf(true, false)) {
            val phone = Phone()
            val list = phone.ask()
            val gone = phone.remove(home)
            if (taken) phone.taken(gone)
            phone.lands(tomorrow, list)
            assertEquals(keys(rows), phone.shown)
            assertEquals(keys(rows), phone.kept)
            if (!taken) phone.fails(gone)
            assertEquals(tomorrow, phone.state.day)
        }
    }

    @Test
    fun aLineAboutYesterdaysClassGoesWithItsDay() {
        val tomorrow = day.copy(date = "2026-08-28")
        val midnight = java.time.Instant.parse("2026-08-27T16:00:00Z").toEpochMilli()
        val until = midnight - 60_000
        val phone = Phone()
        phone.taken(phone.remove(cs2030))
        fun names(state: UiState) = state.removed.map { it.item.key }
        assertEquals(listOf(cs2030.key), names(phone.state))
        phone.lands(without.copy(removed = listOf(RemovedItem(cs2030, until))), phone.ask())
        assertEquals("the same day's next list", listOf(cs2030.key), names(phone.state))
        assertEquals(listOf(cs2030.key), names(phone.state.onlyTodays(midnight - 1)))
        assertEquals("the day ended on screen", emptyList<String>(), names(phone.state.onlyTodays(midnight)))
        phone.lands(tomorrow, phone.ask())
        assertEquals("the new day's list came", emptyList<String>(), names(phone.state))
    }

    @Test
    fun everySkipTheListNamesCanBeUndoneOnItsOwnWhereverItWasMade() {
        val until = 1_000_000L
        val phone = Phone()
        val both = listOf(rows[0], cs2030)
        phone.lands(day.copy(items = rows - both.toSet(), removed = both.map { RemovedItem(it, until) }), phone.ask())
        assertEquals(keys(both), phone.state.removed.map { it.item.key })
        val undo = phone.undo(phone.state.removed.last())
        assertEquals("back in its place at once", keys(rows - rows[0]), phone.shown)
        assertEquals(listOf(rows[0].key), phone.state.removed.map { it.item.key })
        phone.fails(undo)
        assertEquals("the undo failed", keys(both), phone.state.removed.map { it.item.key })
        assertEquals(keys(rows - both.toSet()), phone.shown)
    }

    @Test
    fun anUndoLineGoesWhenItsTimeIsUpAndNotBefore() {
        val phone = Phone()
        val gone = phone.remove(cs2030)
        fun names(now: Long) = phone.state.withoutLateUndo(now).removed.map { it.item.key }
        assertEquals("the reply is not in", listOf(cs2030.key), names(Long.MAX_VALUE))
        phone.prefs.taken(gone.place)
        val taken = phone.state.taken(gone, untilMs = 600_000)
        for ((now, left) in listOf(599_999L to listOf(cs2030.key), 600_000L to emptyList(), 600_001L to emptyList())) {
            assertEquals("$now", left, taken.withoutLateUndo(now).removed.map { it.item.key })
            assertEquals("the class stays out", keys(without.items), keys(taken.withoutLateUndo(now).day!!.items))
        }
        phone.lands(without.copy(removed = listOf(RemovedItem(cs2030, 600_000))), phone.ask())
        for ((now, left) in listOf(599_999L to listOf(cs2030.key), 600_000L to emptyList(), 600_001L to emptyList())) assertEquals(
            "from the list, at $now",
            left,
            names(now),
        )
    }

    @Test
    fun theWidgetsRefreshNumbersItsRequestBeforeItAsks() {
        val refresh = File("src/main/java/sh/rcn/terminus/widget/Refresher.kt").readText().substringAfter("private suspend fun keepDay(")
        val at = listOf("val number = store.numberNextDay()", ".dayJson(", "store.saveDay(json, number, ").map(refresh::indexOf)
        assertTrue("$at", at.all { it >= 0 } && at == at.sorted())
    }
}
