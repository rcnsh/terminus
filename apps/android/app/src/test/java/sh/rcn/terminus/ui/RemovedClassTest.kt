package sh.rcn.terminus.ui

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DayItem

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
            assertFalse(said, phone.state.removed!!.failed)
        }
    }

    @Test
    fun anEarlierRemovalFailingAfterTheUndoPutsTheClassBackWithoutAMessage() {
        val phone = Phone()
        val gone = phone.remove(cs2030)
        phone.undo()
        phone.fails(gone)
        assertEquals(keys(rows), phone.shown)
        assertNull(phone.state.removed)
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
            assertEquals(item.key to true, phone.state.removed!!.let { it.item.key to it.failed })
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
        for (failed in listOf(true, false)) {
            val phone = Phone()
            val gone = phone.remove(cs2030)
            if (failed) phone.fails(gone) else phone.taken(gone)
            val said = phone.state.removed!!
            assertEquals(failed, said.failed)
            phone.lands(if (failed) day else without, phone.ask())
            assertEquals("the same day's next list", said, phone.state.removed)
            assertEquals(said, phone.state.onlyTodays(midnight - 1).removed)
            assertNull("the day ended on screen", phone.state.onlyTodays(midnight).removed)
            phone.lands(tomorrow, phone.ask())
            assertNull("the new day's list came", phone.state.removed)
        }
    }

    @Test
    fun theWidgetsRefreshNumbersItsRequestBeforeItAsks() {
        val refresh = File("src/main/java/sh/rcn/terminus/widget/Refresher.kt").readText().substringAfter("private suspend fun keepDay(")
        val at = listOf("val number = store.numberNextDay()", ".dayJson(", "store.saveDay(json, number, ").map(refresh::indexOf)
        assertTrue("$at", at.all { it >= 0 } && at == at.sorted())
    }
}
