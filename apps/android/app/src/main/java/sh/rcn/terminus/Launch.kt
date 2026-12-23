package sh.rcn.terminus

import kotlinx.coroutines.delay

internal suspend fun whileCardShows(load: (waiting: Boolean) -> Unit, restMs: () -> Long) {
    load(true)
    while (true) {
        delay(restMs())
        load(false)
    }
}
