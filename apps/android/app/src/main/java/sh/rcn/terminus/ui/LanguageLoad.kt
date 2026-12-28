package sh.rcn.terminus.ui

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import sh.rcn.terminus.MapFiles

internal class LanguageLoad(
    private val scope: CoroutineScope,
    private val shown: () -> Boolean,
    private val current: () -> String = MapFiles::campusLang,
) {
    private var job: Job? = null
    private var asked: String? = null
    private var has: String? = null

    val loading: Boolean
        get() = job?.isActive == true

    fun took(lang: String) {
        has = lang
    }

    fun load(again: Boolean = false, work: suspend (lang: String, show: (() -> Unit) -> Unit) -> Unit) {
        val lang = current()
        if (again || asked != lang) job?.cancel()
        if (!again && (loading || (shown() && has == lang))) return
        asked = lang
        job = scope.launch {
            work(lang) { update ->
                if (!isActive) return@work
                if (lang != current()) return@work load(again, work)
                has = lang
                update()
            }
        }
    }
}
