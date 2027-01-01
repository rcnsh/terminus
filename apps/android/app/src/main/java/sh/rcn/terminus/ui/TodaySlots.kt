package sh.rcn.terminus.ui

import sh.rcn.terminus.DayItem

internal data class TodaySlot(val item: DayItem, val note: TodayNote? = null, val folding: Boolean = false) {
    val key: String
        get() = item.key
}

internal class TodaySlots {
    private var last = listOf<TodayNote>()
    private var folding = listOf<TodayNote>()

    fun of(items: List<DayItem>, notes: List<TodayNote>): List<TodaySlot> {
        val shown = (items + notes.map { it.item }).map { it.key }.toSet()
        folding = (folding + last).distinctBy { it.item.key }.filter { it.item.key !in shown }
        last = notes
        val rows = folding.map { TodaySlot(it.item, it, folding = true) } + notes.map { TodaySlot(it.item, it) }
        val at = rows.sortedBy { it.item.startsAtMs }.groupBy { it.note!!.place(items) }
        return (0..items.size).flatMap { i -> at[i].orEmpty() + listOfNotNull(items.getOrNull(i)?.let { TodaySlot(it) }) }
    }

    private fun TodayNote.place(items: List<DayItem>): Int =
        items.indexOfFirst { it.key == before }.takeIf { before != null && it >= 0 }
            ?: items.indexOfFirst { it.startsAtMs > item.startsAtMs }.takeIf { it >= 0 }
            ?: items.size
}
