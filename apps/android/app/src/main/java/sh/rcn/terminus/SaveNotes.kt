package sh.rcn.terminus

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

sealed interface SaveNote {
    data object Saving : SaveNote

    data class Saved(val time: Int) : SaveNote

    data class NotSaved(val why: String) : SaveNote
}

internal class SaveNotes(
    private val scope: CoroutineScope,
    private val show: (SaveNote) -> Unit,
    private val showing: () -> SaveNote?,
    private val slowMs: Long = 1_000,
) {
    private var slow: Job? = null
    private var times = 0

    var owed = false
        private set

    private val lostShows
        get() = showing() is SaveNote.NotSaved

    val saysSaved
        get() = owed && !lostShows

    fun changed() {
        owed = true
        if (slow == null)
            slow = scope.launch {
                delay(slowMs)
                if (!lostShows) show(SaveNote.Saving)
            }
    }

    fun saved(more: Boolean) {
        if (!owed || more) return
        val says = saysSaved
        forget()
        if (says) show(SaveNote.Saved(++times))
    }

    fun refused(why: String) {
        forget()
        show(SaveNote.NotSaved(why))
    }

    fun forget() {
        owed = false
        slow?.cancel()
        slow = null
    }
}
