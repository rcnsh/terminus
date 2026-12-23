package sh.rcn.terminus

internal class DayAsk(
    private val fixComing: () -> Boolean,
    private val keptAt: () -> Fix?,
    private val send: (Fix?) -> Unit,
) {
    private class Held(val place: Fix?)

    private var held: Held? = null
    private var askedWithCard = false
    private var failed = false

    fun cardAsked(place: Fix?, again: Boolean, due: Boolean) {
        askedWithCard = false
        if (again) ask(place) else if (due || behind(place)) askOrHold(place)
    }

    fun cardAnswered(place: Fix?, due: Boolean) {
        if (due && !askedWithCard) askOrHold(place)
    }

    fun cardSettled() {
        held?.let { ask(it.place) }
    }

    fun landed(ok: Boolean) {
        failed = !ok
    }

    fun drop() {
        held = null
    }

    private fun behind(place: Fix?) = failed || (place?.usable == true && !near(keptAt(), place))

    private fun near(kept: Fix?, place: Fix) =
        kept != null && RoutePath.haversine(kept.lat, kept.lon, place.lat, place.lon) <= FirstFix.MOVED_M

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
}
