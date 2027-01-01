package sh.rcn.terminus

import org.json.JSONArray
import org.json.JSONObject

internal data class TodayWord(val tripId: String, val fromMs: Long, val arrived: String?, val line: String?) {
    private val date
        get() = tripId.substringBefore('/')

    fun outlives(newer: TodayWord) = tripId != newer.tripId && date >= newer.date

    fun on(item: DayItem): DayItem =
        when {
            arrived != null -> item.copy(line = arrived, arrived = true, leaveAtMs = null, svc = null, leaveStop = null, onBus = null)
            item.arrived -> item.copy(line = line, arrived = false)
            else -> item
        }

    fun kept(): JSONObject = JSONObject().put("trip", tripId).put("from", fromMs).putOpt("arrived", arrived).putOpt("line", line)

    companion object {
        fun of(card: Card?, askedAtMs: Long, landedAtMs: Long): TodayWord? =
            card?.tripId?.let {
                TodayWord(
                    it,
                    if (card.arrivedText != null) landedAtMs else askedAtMs,
                    card.arrivedText,
                    card.line.takeIf { card.leaveBy != null },
                )
            }

        fun read(kept: String?): List<TodayWord> = runCatching {
            val all = JSONArray(kept.orEmpty())
            (0 until all.length()).map(all::getJSONObject).map {
                TodayWord(it.getString("trip"), it.getLong("from"), it.optStringOrNull("arrived"), it.optStringOrNull("line"))
            }
        }
            .getOrDefault(emptyList())
    }
}

internal fun List<TodayWord>.on(day: DayPlan): DayPlan {
    if (isEmpty()) return day
    val said = associateBy { it.tripId }
    return day.copy(items = day.items.map { item -> said["${day.date}/${item.key}"]?.on(item) ?: item })
}
