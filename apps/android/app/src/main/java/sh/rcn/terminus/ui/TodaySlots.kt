package sh.rcn.terminus.ui

import sh.rcn.terminus.DayItem

internal data class TodaySlot(val item: DayItem, val note: TodayNote? = null, val folding: Boolean = false) {
    val key: String
        get() = if (note?.failed == true) "failed:${item.key}" else item.key
}

internal class TodaySlots {
    private var last: TodayNote? = null
    private var folding = listOf<TodayNote>()

    fun of(items: List<DayItem>, note: TodayNote?): List<TodaySlot> {
        val was = last
        if (was != null && was != note) folding = folding + was
        last = note
        val rows = items.map { it.key }.toSet()
        folding = folding.filter { (it.failed || it.item.key !in rows) && !it.sameSlot(note) }.distinctBy { it.item.key to it.failed }
        val notes = (folding.map { TodaySlot(it.item, it, folding = true) } + listOfNotNull(note?.let { TodaySlot(it.item, it) }))
        val at = notes.sortedBy { it.item.startsAtMs }.groupBy { it.note!!.place(items) }
        return (0..items.size).flatMap { i -> at[i].orEmpty() + listOfNotNull(items.getOrNull(i)?.let { TodaySlot(it) }) }
    }

    private fun TodayNote.sameSlot(other: TodayNote?) = other != null && other.item.key == item.key && other.failed == failed

    private fun TodayNote.place(items: List<DayItem>): Int =
        items.indexOfFirst { it.key == before }.takeIf { before != null && it >= 0 } ?: minOf(at, items.size)
}
