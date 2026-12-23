package sh.rcn.terminus

import kotlinx.coroutines.delay

internal class LaunchAsk(private val load: () -> Unit, private val asking: () -> Boolean) {
    private var launched = false
    private var askedAhead = false

    fun launched(onCard: Boolean) {
        if (launched) return
        launched = true
        if (!onCard) return
        load()
        askedAhead = asking()
    }

    fun takeAskedAhead(): Boolean = askedAhead.also { askedAhead = false }

    fun left() {
        askedAhead = false
    }
}

internal suspend fun whileCardShows(askedAhead: Boolean, load: (waiting: Boolean) -> Unit, restMs: () -> Long) {
    if (!askedAhead) load(true)
    while (true) {
        delay(restMs())
        load(false)
    }
}
