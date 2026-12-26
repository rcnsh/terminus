package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.DayItem

class TodaySlotsTest {
    private fun trip(key: String, at: Long) =
        DayItem("class", key, key, "later", "PGP", at, null, null, false, "D2", timingText = null, timingStatus = null, removable = true)

    private val a = trip("a", 1)
    private val b = trip("b", 2)
    private val c = trip("c", 3)

    private fun List<TodaySlot>.shown() = map { it.key + if (it.folding) " folding" else if (it.note != null) " note" else "" }

    @Test
    fun aRemovedTripsUndoLineTakesItsRowsPlace() {
        val slots = TodaySlots()
        slots.of(listOf(a, b, c), null)
        assertEquals(listOf("a", "b note", "c"), slots.of(listOf(a, c), TodayNote(b, 1, "c")).shown())
    }

    @Test
    fun anUndoLineFoldsWhereItWasOnceItsTimeIsUp() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), TodayNote(b, 1, "c"))
        repeat(2) { assertEquals(listOf("a", "b folding", "c"), slots.of(listOf(a, c), null).shown()) }
    }

    @Test
    fun anUndoneTripIsItsRowAgain() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), TodayNote(b, 1, "c"))
        assertEquals(listOf("a", "b", "c"), slots.of(listOf(a, b, c), null).shown())
        assertEquals(listOf("a", "c"), slots.of(listOf(a, c), null).shown())
    }

    @Test
    fun theFirstUndoLineFoldsInOrderWhenASecondTripIsRemoved() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), TodayNote(b, 1, "c"))
        assertEquals(listOf("a note", "b folding", "c"), slots.of(listOf(c), TodayNote(a, 0, "c")).shown())
    }

    @Test
    fun aRemovalThatFailedSaysSoAboveTheRowItPutBack() {
        val slots = TodaySlots()
        slots.of(listOf(a, c), TodayNote(b, 1, "c"))
        val failed = TodayNote(b, 1, "b", failed = true)
        assertEquals(listOf("a", "failed:b note", "b", "c"), slots.of(listOf(a, b, c), failed).shown())
        assertEquals(listOf("a", "failed:b folding", "b", "c"), slots.of(listOf(a, b, c), null).shown())
    }
}
