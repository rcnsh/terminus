package sh.rcn.terminus

internal class DayAsk(
    private val fixComing: () -> Boolean,
    private val keptAt: () -> Fix?,
    private val now: () -> Long,
    private val send: (Fix?) -> Unit,
) {
    private class Held(val place: Fix?)

    private var held: Held? = null
    private var askedWithCard = false
    private var waiting = false
    private var failures = 0
    private var failedAt = 0L

    fun cardAsked(place: Fix?, again: Boolean, due: Boolean, waiting: Boolean) {
        askedWithCard = false
        this.waiting = waiting
        if (again) ask(place) else if ((due || behind(place)) && !resting()) askOrHold(place)
    }

    fun cardAnswered(place: Fix?, due: Boolean) {
        if (due && !askedWithCard && !resting()) askOrHold(place)
    }

    fun cardSettled() {
        held?.let { ask(it.place) }
    }

    fun landed(ok: Boolean) {
        failures = if (ok) 0 else failures + 1
        failedAt = now()
    }

    fun drop() {
        held = null
    }

    private fun behind(place: Fix?) = failures > 0 || (place?.usable == true && !samePlace(keptAt(), place))

    private fun resting() = !waiting && failures > 0 && now() - failedAt < restMs(failures)

    private fun askOrHold(place: Fix?) {
        if (place?.usable != true && fixComing()) {
            held = Held(place)
            askedWithCard = true
        } else ask(place)
    }

    private fun ask(place: Fix?) {
        held = null
        askedWithCard = true
        send(place)
    }

    companion object {
        private const val FIRST_REST_MS = 25_000L
        private const val MAX_REST_MS = 5 * 60_000L

        fun restMs(failures: Int) = (FIRST_REST_MS shl (failures - 1).coerceIn(0, 4)).coerceAtMost(MAX_REST_MS)

        fun samePlace(a: Fix?, b: Fix?) =
            if (a == null || b == null) a == b else RoutePath.haversine(a.lat, a.lon, b.lat, b.lon) <= FirstFix.MOVED_M
    }
}
