package sh.rcn.terminus.ui

import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import sh.rcn.terminus.Place
import sh.rcn.terminus.SearchRank
import sh.rcn.terminus.Target

internal enum class TripEnd {
    From,
    To,
}

internal data class TripEdit(
    val open: Boolean = false,
    val end: TripEnd = TripEnd.To,
    val choosingTo: Boolean = false,
    val from: Target.End? = null,
) {
    fun elsewhere(start: Target.End?): TripEdit =
        if (open && choosingTo) closed() else TripEdit(open = true, end = TripEnd.To, choosingTo = true, from = start)

    fun tapFrom(start: Target.End?): TripEdit =
        when {
            !open -> TripEdit(open = true, end = TripEnd.From, choosingTo = false, from = start)
            end == TripEnd.From -> back()
            else -> copy(end = TripEnd.From)
        }

    fun picked(start: Target.End?): TripEdit = copy(from = start).back()

    fun back(): TripEdit = if (choosingTo && end == TripEnd.From) copy(end = TripEnd.To) else closed()

    fun closed(): TripEdit = copy(open = false)

    fun startShown(planned: Target.End?): Target.End? = if (open && choosingTo) from else planned

    companion object {
        val Saver: Saver<TripEdit, Any> =
            listSaver(
                save = { listOf(it.open, it.end.name, it.choosingTo) + it.from.saved() },
                restore = { TripEdit(it[0] as Boolean, TripEnd.valueOf(it[1] as String), it[2] as Boolean, endOf(it.drop(3))) },
            )

        private fun Target.End?.saved(): List<String> =
            when (this) {
                null -> emptyList()
                is Target.SavedPlace -> listOf(key)
                is Target.Code -> listOf(code, label)
            }

        private fun endOf(saved: List<Any>): Target.End? =
            when (saved.size) {
                0 -> null
                1 -> Target.SavedPlace(saved[0] as String)
                else -> Target.Code(saved[0] as String, saved[1] as String)
            }
    }
}

internal fun savedPlaces(places: List<Place>, query: String): List<Place> =
    if (query.isBlank()) places else SearchRank.rank(places, query) { SearchRank.Key("place", "", it.label) }
