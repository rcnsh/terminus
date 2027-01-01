package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.DayItem

class TodaySlotsTest {
    private fun trip(key: String, at: Long) = DayItem("class", key, key, key, "later", "PGP", at, null, null, "D2", removable = true)

    private val a = trip("a", 1)
    private val b = trip("b", 2)
    private val c = trip("c", 3)

    private fun List<TodaySlot>.shown() = map { it.key + if (it.folding) " folding" else if (it.note != null) " note" else "" }

    @Test
    fun aRemovedTripsUndoLineTakesItsRowsPlace() {
        val slots = TodaySlots()
        slots.of(listOf(a, b, c), emptyList())
        assertEquals(listOf("a", "b note", "c"), slots.of(listOf(a, c), listOf(TodayNote(b, "c"))).shown())
    }

    @Test
    fun anUndoLineFoldsWhereItWasOnceItsTimeIsUp() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), listOf(TodayNote(b, "c")))
        repeat(2) { assertEquals(listOf("a", "b folding", "c"), slots.of(listOf(a, c), emptyList()).shown()) }
    }

    @Test
    fun anUndoneTripIsItsRowAgain() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), listOf(TodayNote(b, "c")))
        assertEquals(listOf("a", "b", "c"), slots.of(listOf(a, b, c), emptyList()).shown())
        assertEquals(listOf("a", "c"), slots.of(listOf(a, c), emptyList()).shown())
    }

    @Test
    fun twoRemovedTripsEachKeepTheirUndoLineInOrder() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), listOf(TodayNote(b, "c")))
        val both = listOf(TodayNote(a, "c"), TodayNote(b, "c"))
        assertEquals(listOf("a note", "b note", "c"), slots.of(listOf(c), both).shown())
        assertEquals(listOf("a folding", "b note", "c"), slots.of(listOf(c), both.drop(1)).shown())
    }

    @Test
    fun anUndoLineFromTheListStandsByItsStart() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), listOf(TodayNote(b, "c")))
        assertEquals(listOf("a", "b note", "c"), slots.of(listOf(a, c), listOf(TodayNote(b, untilMs = 9))).shown())
        assertEquals(listOf("a", "b", "c note"), TodaySlots().of(listOf(a, b), listOf(TodayNote(c, untilMs = 9))).shown())
    }
}
