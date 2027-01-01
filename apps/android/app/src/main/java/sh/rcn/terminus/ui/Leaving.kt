package sh.rcn.terminus.ui

import sh.rcn.terminus.CardAction
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.KeptDay
import sh.rcn.terminus.NextAnswer

data class Press(
    val item: DayItem,
    val before: String?,
    val date: String?,
    val whole: List<DayItem>,
    val place: Int,
    val off: Boolean = true,
    val untilMs: Long? = null,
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
    return place(day.date)?.let { Press(item, day.items.getOrNull(at + 1)?.key, day.date, whole, it) }
}

fun UiState.removing(gone: Press): UiState = copy(presses = presses + gone).hidden()

data class TodayNote(val item: DayItem, val before: String? = null, val untilMs: Long? = null)

val UiState.removed: List<TodayNote>
    get() {
        val day = day ?: return emptyList()
        val pressed = presses.off(day.date).map { TodayNote(it.item, it.before, it.untilMs) }
        val known = pressed.map { it.item.key }.toSet() + undone() + day.items.map { it.key }
        return pressed + day.removed.filterNot { it.item.key in known }.map { TodayNote(it.item, untilMs = it.untilMs) }
    }

fun UiState.withoutLateUndo(now: Long): UiState =
    copy(
        day = day?.let { d -> d.copy(removed = d.removed.filter { it.untilMs > now }) },
        presses = presses.filterNot { it.off && it.untilMs != null && it.untilMs <= now },
        answers = answers.mapValues { (_, answer) -> answer.withoutActions { it.untilMs != null && it.untilMs <= now } },
    )

fun UiState.undoEnds(): List<Long> =
    removed.mapNotNull { it.untilMs } + answers.values.flatMap { a -> a.card?.actions.orEmpty().mapNotNull { it.untilMs } }

private fun NextAnswer.withoutActions(over: (CardAction) -> Boolean): NextAnswer =
    if (card?.actions.orEmpty().none(over)) this else copy(card = card?.copy(actions = card.actions.filterNot(over)))

internal fun withoutUndoIn(answer: NextAnswer?, today: Set<String>): NextAnswer? = answer?.withoutActions {
    it.id == "reset" && it.trip in today
}

fun NextAnswer.undoEndsAt(trip: String): Long? = card?.actions?.firstOrNull { it.id == "reset" && it.trip == trip }?.untilMs

fun NextAnswer.hasNoUndoFor(trip: String, untilMs: Long?): Boolean {
    val actions = card?.actions ?: return false
    val newest = actions.firstOrNull { it.id == "reset" } ?: return true
    return actions.any { it.id == "skipped" && it.trip == trip } || (newest.untilMs ?: Long.MAX_VALUE) < (untilMs ?: 0)
}

fun UiState.toUndo(note: TodayNote, place: (date: String?) -> Int?): Press? {
    val date = presses.lastOrNull { it.item.key == note.item.key }?.date ?: day?.date
    return place(date)?.let { Press(note.item, null, date, emptyList(), it, off = false) }
}

fun UiState.undoing(undo: Press): UiState = copy(presses = presses + undo)

fun UiState.undone(): Set<String> = presses.groupBy { it.item.key }.filterValues { !it.last().off }.keys

fun UiState.taken(press: Press, untilMs: Long? = null): UiState =
    copy(
        presses =
            presses
                .filter { !it.sameTrip(press) || it.place >= press.place }
                .map { if (it.place == press.place) it.copy(untilMs = untilMs) else it }
    )

fun UiState.failed(press: Press): UiState {
    val held = presses.firstOrNull { it.place == press.place }
    val rest = copy(presses = presses.filter { it !== held })
    val last = rest.presses.lastOn(press)
    val day = day?.takeIf { it.date == press.date }
    return when {
        !press.off || last?.off == true -> rest.hidden()
        held == null && last == null -> this
        day == null -> rest
        else -> rest.copy(day = day.copy(items = day.items.putBack(held ?: press)))
    }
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
    return copy(day = list, presses = still).hidden()
}
