package sh.rcn.terminus

import org.json.JSONArray
import org.json.JSONObject

data class StartDay(val label: String, val untilMs: Long?)

data class StartWords(val fromMs: Long, val title: String, val days: List<StartDay>) {
    fun dayOf(row: BoardRow): StartDay? = days.firstOrNull { day ->
        day.untilMs == null || (row.resumesAtMs != null && row.resumesAtMs < day.untilMs)
    }
}

data class Starts(val heading: String, val words: List<StartWords>, val note: String? = null) {
    fun at(nowMs: Long): StartWords? = words.lastOrNull { it.fromMs <= nowMs } ?: words.firstOrNull()

    fun turnAfter(nowMs: Long): Long? = words.firstOrNull { it.fromMs > nowMs }?.fromMs

    companion object {
        fun parse(o: JSONObject?): Starts? {
            val words =
                o?.optJSONArray("words").objects().mapNotNull { w ->
                    StartWords(
                        w.optStringOrNull("from")?.let(::parseInstant) ?: return@mapNotNull null,
                        w.optString("title"),
                        w.optJSONArray("days").objects().map {
                            StartDay(it.optString("label"), it.optStringOrNull("until")?.let(::parseInstant))
                        },
                    )
                }
            return if (o == null || words.isEmpty()) null else Starts(o.optString("heading"), words, o.optStringOrNull("note"))
        }
    }
}

private fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONObject)

data class SplitBoard(val running: List<BoardRow>, val stopped: List<BoardRow>)

fun splitBoard(rows: List<BoardRow>, nowMs: Long): SplitBoard {
    val (due, stopped) = rows.partition { it.running || (it.resumesAtMs != null && it.resumesAtMs <= nowMs) }
    return SplitBoard(
        due.map { if (it.running) it else it.copy(running = true, quality = "scheduled") },
        stopped.sortedBy { it.resumesAtMs ?: Long.MAX_VALUE },
    )
}
