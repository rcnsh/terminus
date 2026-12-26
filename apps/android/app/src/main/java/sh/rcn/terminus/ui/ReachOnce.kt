package sh.rcn.terminus.ui

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapLatest

@OptIn(ExperimentalCoroutinesApi::class)
internal suspend fun reachOnce(places: Flow<Int>, go: suspend (Int) -> Unit) {
    places
        .mapLatest {
            try {
                go(it)
            } catch (_: CancellationException) {
                currentCoroutineContext().ensureActive()
            }
        }
        .first()
}
