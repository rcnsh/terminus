package sh.rcn.terminus

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

sealed interface SaveNote {
    data object Saving : SaveNote

    data class NotSaved(val why: String) : SaveNote
}

internal class SaveNotes(
    private val scope: CoroutineScope,
    private val show: (SaveNote?) -> Unit,
    private val showing: () -> SaveNote?,
    private val slowMs: Long = 1_000,
) {
    private var slow: Job? = null

    var owed = false
        private set

    private val lostShows
        get() = showing() is SaveNote.NotSaved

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
        forget()
        if (showing() is SaveNote.Saving) show(null)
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
