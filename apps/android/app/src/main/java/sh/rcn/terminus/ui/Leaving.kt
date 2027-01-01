package sh.rcn.terminus.ui

import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.KeptDay

data class Press(
    val item: DayItem,
    val at: Int,
    val date: String?,
    val whole: List<DayItem>,
    val place: Int,
    val off: Boolean = true,
) {
    fun sameTrip(other: Press) = item.key == other.item.key && date == other.date
}

private fun List<DayItem>.putBack(gone: Press): List<DayItem> {
    if (any { it.key == gone.item.key }) return this
    val places = gone.whole.withIndex().associate { (place, row) -> row.key to place }
    val its = places.getValue(gone.item.key)
    val at = indexOfLast { row -> places[row.key]?.let { it < its } ?: (row.startsAtMs < gone.item.startsAtMs) } + 1
    return take(at) + gone.item + drop(at)
}

private fun DayPlan.without(keys: Set<String>) = copy(items = items.filter { it.key !in keys })

private fun List<Press>.lastOn(press: Press) = lastOrNull(press::sameTrip)

private fun List<Press>.off(date: String?) = filter { it.off && it.date == date && lastOn(it) === it }

private fun UiState.hidden() = copy(day = day?.let { d -> d.without(presses.off(d.date).map { it.item.key }.toSet()) })

fun UiState.toRemove(item: DayItem, place: (date: String?) -> Int?): Press? {
    val day = day ?: return null
    val at = day.items.indexOfFirst { it.key == item.key }.takeIf { it >= 0 } ?: return null
    val whole = presses.off(day.date).filter { it.item.key != item.key }.fold(day.items) { rows, gone -> rows.putBack(gone) }
    return place(day.date)?.let { Press(item, at, day.date, whole, it) }
}

fun UiState.removing(gone: Press): UiState =
    copy(
            removed = TodayNote(gone.item, gone.at, day?.items?.getOrNull(gone.at + 1)?.key),
            presses = presses + gone,
        )
        .hidden()

fun UiState.toUndo(note: TodayNote, place: (date: String?) -> Int?): Press? {
    val date = presses.lastOrNull { it.item.key == note.item.key }?.date ?: day?.date
    return place(date)?.let { Press(note.item, note.at, date, emptyList(), it, off = false) }
}

fun UiState.undoing(undo: Press): UiState = copy(removed = null, presses = presses + undo)

fun UiState.undone(): Set<String> = presses.groupBy { it.item.key }.filterValues { !it.last().off }.keys

fun UiState.taken(press: Press): UiState = copy(presses = presses.filter { !it.sameTrip(press) || it.place >= press.place })

fun UiState.failed(press: Press, newest: Boolean): UiState {
    val key = press.item.key
    val held = presses.firstOrNull { it.place == press.place }
    val rest = copy(presses = presses.filter { it !== held })
    val last = rest.presses.lastOn(press)
    val day = day?.takeIf { it.date == press.date }
    return when {
        !press.off || last?.off == true -> rest.hidden()
        last != null -> if (day == null) rest else rest.copy(day = day.copy(items = day.items.putBack(held ?: press)))
        held == null -> this
        day == null -> rest.copy(removed = removed?.takeIf { it.item.key != key })
        !newest -> rest.copy(day = day.copy(items = day.items.putBack(held)), removed = removed?.takeIf { it.item.key != key })
        else ->
            rest.copy(
                day = day.copy(items = day.items.putBack(held)),
                removed = TodayNote(held.item, press.at, before = key, failed = true),
            )
    }
}

fun UiState.withoutFailure(key: String): UiState = copy(removed = removed?.takeIf { !it.failed || it.item.key != key })

fun UiState.saying(kept: DayPlan): UiState {
    val shown = day?.takeIf { it.date == kept.date } ?: return this
    val said = kept.items.associateBy { it.key }
    val rows =
        shown.items.map { row ->
            val now = said[row.key]?.takeIf { it.arrived || row.arrived } ?: return@map row
            row.copy(
                line = now.line,
                arrived = now.arrived,
                leaveAtMs = now.leaveAtMs,
                svc = now.svc,
                leaveStop = now.leaveStop,
                onBus = now.onBus,
            )
        }
    return if (rows == shown.items) this else copy(day = shown.copy(items = rows))
}

fun UiState.listed(kept: KeptDay): UiState {
    val list = kept.plan
    val still =
        presses
            .filter { it.place in kept.places }
            .map { press ->
                val row = list.items.firstOrNull { press.off && it.key == press.item.key && list.date == press.date }
                if (row == null) press else press.copy(item = row, whole = list.items)
            }
    val note = removed?.takeIf { day?.date == list.date && !(it.failed && list.items.none { row -> row.key == it.item.key }) }
    return copy(day = list, presses = still, removed = note).hidden()
}
