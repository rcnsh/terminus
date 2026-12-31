package sh.rcn.terminus

object SearchRank {
    const val MAX = 8

    private val KINDS = listOf("timetable", "place", "class", "service", "stop", "landmark", "building", "room")

    private const val WS = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF"
    private val GAPS = Regex("[$WS\\-_]+")
    private val WORDS = Regex("[$WS()·,/&-]+")

    data class Key(
        val kind: String,
        val code: String,
        val label: String,
        val aliases: List<String> = emptyList(),
        val codes: List<String> = emptyList(),
    )

    private fun kindRank(kind: String): Int = KINDS.indexOf(kind).let { if (it < 0) KINDS.size else it }

    private fun norm(s: String) = s.lowercase().replace(GAPS, "")

    private fun trim(s: String) = s.trim { it.isWhitespace() || it == '\uFEFF' }

    fun score(key: Key, query: String): Int {
        val q = trim(query).lowercase()
        if (q.isEmpty()) return -1
        val names = listOf(key.code.lowercase(), key.label.lowercase()) + key.aliases.map { it.lowercase() }
        val nq = norm(q)
        val codes = if (nq.isNotEmpty()) (listOf(key.code) + key.codes).map(::norm) else emptyList()
        return when {
            names.any { it == q } || nq in codes -> 0
            names.any { it.startsWith(q) } || codes.any { it.startsWith(nq) } -> 1
            names.any { n -> n.split(WORDS).any { it.isNotEmpty() && it.startsWith(q) } } -> 2
            names.any { it.contains(q) } -> 3
            else -> -1
        }
    }

    fun <T> rank(items: List<T>, query: String, max: Int = MAX, key: (T) -> Key): List<T> {
        val q = trim(query)
        return items
            .asSequence()
            .map { it to key(it) }
            .filter { (_, k) -> k.kind != "room" || q.length >= 2 }
            .map { (item, k) -> Triple(item, k, score(k, q)) }
            .filter { it.third >= 0 }
            .toList()
            .sortedWith(compareBy({ it.third }, { kindRank(it.second.kind) }, { it.second.label.length }))
            .take(max)
            .map { it.first }
    }

    private val PLACES = setOf("landmark", "building", "room")
    private const val SHORT_LIST = 3

    fun <T> headed(ranked: List<T>, kind: (T) -> String): List<Pair<String, List<T>>> {
        val places = ranked.map(kind).filter { it in PLACES }
        val shared = places.size <= SHORT_LIST && places.distinct().size > 1
        return ranked.groupBy { item -> kind(item).let { if (shared && it in PLACES) "places" else it } }.toList()
    }

    fun <T, K> grouped(ranked: List<T>, kind: (T) -> K): List<T> = ranked.groupBy(kind).values.flatten()
}
