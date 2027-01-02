package sh.rcn.terminus

object SearchRank {
    const val MAX = 8

    private val KINDS = listOf("timetable", "place", "class", "service", "stop", "landmark", "building", "room")

    private const val WS = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF"
    private val GAPS = Regex("[$WS\\-_]+")
    private val WORDS = Regex("[$WS()·,/&-]+")
    private val LEFT_OUT = Regex("['\"._]")

    data class Key(
        val kind: String,
        val code: String,
        val label: String,
        val aliases: List<String> = emptyList(),
        val codes: List<String> = emptyList(),
    )

    private fun kindRank(kind: String): Int = KINDS.indexOf(kind).let { if (it < 0) KINDS.size else it }

    private val FULL_WIDTH = Regex("[\\uFF01-\\uFF5E]")
    private val MARKS =
        listOf(
            Regex("[\\u2018-\\u201B\\u02BC\\u2032\\u00B4`]") to "'",
            Regex("[\\u201C-\\u201F\\u2033]") to "\"",
            Regex("[\\u2010-\\u2015\\u2212]+") to "-",
            Regex("[\\u3002\\uFF61]") to ".",
            Regex("[$WS]") to " ",
            Regex("(?<=[^ ])\\.(?= |$)") to "",
        )

    fun plain(s: String): String {
        if (s.all { it in ' '..'~' && it != '.' && it != '`' }) return s
        val narrow = s.replace(FULL_WIDTH) { (it.value[0] - 0xFEE0).toString() }
        return MARKS.fold(narrow) { text, (typed, mark) -> text.replace(typed, mark) }
    }

    private fun folded(s: String) = plain(s).lowercase()

    private fun norm(s: String) = folded(s).replace(GAPS, "")

    private fun bareWords(s: String) = folded(s).split(WORDS).map { it.replace(LEFT_OUT, "") }.filter { it.isNotEmpty() }

    fun score(key: Key, query: String): Int {
        val q = folded(query).trim()
        if (q.isEmpty()) return -1
        val names = (listOf(key.code, key.label) + key.aliases).map(::folded)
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

    fun scoreBare(key: Key, query: String): Int {
        val q = bareWords(query).joinToString(" ")
        if (q.isEmpty()) return -1
        val starts =
            (listOf(key.code, key.label) + key.aliases + key.codes).map { name ->
                val words = bareWords(name)
                words.indices.indexOfFirst { words.drop(it).joinToString(" ").startsWith(q) }
            }
        return if (0 in starts) 4 else if (starts.any { it > 0 }) 5 else -1
    }

    fun <T> rank(items: List<T>, query: String, max: Int = MAX, key: (T) -> Key): List<T> {
        val q = plain(query).trim()
        val shown = items.map { it to key(it) }.filter { (_, k) -> k.kind != "room" || q.length >= 2 }
        val scored = { by: (Key, String) -> Int ->
            shown.map { (item, k) -> Triple(item, k, by(k, q)) }.filter { it.third >= 0 }
        }
        return scored(::score)
            .ifEmpty { scored(::scoreBare) }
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
