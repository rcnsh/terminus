package sh.rcn.terminus

import kotlin.math.pow
import org.json.JSONArray
import org.json.JSONObject

internal const val HOME_PLACE = "_home"

internal data class SavedMatch(val place: Place, val destinations: List<Destination>)

internal fun elsewhereResults(
    places: List<Place>,
    profile: ProfileDoc?,
    campus: List<Destination>,
    query: String,
): Pair<List<SavedMatch>, List<Pair<String, List<Destination>>>> {
    val saved = profile?.places.orEmpty().associate { it.key to it.to }
    val matches = places.map { place ->
        val codes = if (place.key == HOME_PLACE) profile?.homeStops.orEmpty() else listOfNotNull(saved[place.key])
        SavedMatch(
            place,
            codes.mapNotNull { code -> campus.firstOrNull { it.code == code && (it.kind == "stop" || it.kind == "landmark") } },
        )
    }
    val shortcuts =
        SearchRank.rank(matches, query) { match ->
            val aliases = match.destinations.flatMap { listOf(it.code, it.label) + it.aliases }
            SearchRank.Key("place", match.place.label, match.place.label, aliases)
        }
    val results =
        rankDestinations(campus, query).filterNot { d ->
            shortcuts.any { it.place.key != HOME_PLACE && it.place.label.equals(d.label, ignoreCase = true) && d in it.destinations }
        }
    return shortcuts to SearchRank.headed(results) { it.kind }
}

object Destinations {
    private const val HALF_LIFE_DAYS = 14.0
    private const val MAX_KEPT = 30
    const val MAX_ADDED = 5

    data class Dest(val id: String, val label: String)

    data class Use(val label: String, val count: Double, val lastMs: Long)

    fun placeId(key: String) = "place:$key"

    fun stopId(code: String) = "stop:$code"

    fun rank(places: List<Place>, added: List<Dest>, used: Map<String, Use>, now: Long): List<Dest> {
        val saved =
            places
                .mapIndexed { i, p -> Triple(Dest(placeId(p.key), p.label), i, used[placeId(p.key)]) }
                .sortedWith(
                    compareByDescending<Triple<Dest, Int, Use?>> { (_, _, u) -> u?.let { weight(it, now) } ?: 0.0 }.thenBy { it.second }
                )
                .map { it.first }
        return (saved + added).distinctBy { it.label.lowercase() }
    }

    fun favourite(places: List<Place>, label: String, codes: List<String> = emptyList()): Place? = places.find { p ->
        (codes + label).any { it.equals(p.label, ignoreCase = true) }
    }

    fun add(added: List<Dest>, dest: Dest, places: List<Place>, codes: List<String> = emptyList()): List<Dest> {
        if (favourite(places, dest.label, codes) != null) return added
        val rest = added.filterNot { it.id in codes.map(::stopId) }
        return if (rest.any { it.id == dest.id }) rest else (listOf(dest) + rest).take(MAX_ADDED)
    }

    fun parseAdded(raw: String?): List<Dest> = runCatching {
        val a = JSONArray(raw ?: return emptyList())
        (0 until a.length()).map { a.getJSONObject(it).let { o -> Dest(o.getString("id"), o.getString("l")) } }
    }
        .getOrDefault(emptyList())

    fun serialiseAdded(added: List<Dest>): String = JSONArray(added.map { JSONObject().put("id", it.id).put("l", it.label) }).toString()

    fun weight(u: Use, now: Long): Double {
        val days = (now - u.lastMs).coerceAtLeast(0) / 86_400_000.0
        return u.count * 0.5.pow(days / HALF_LIFE_DAYS)
    }

    fun note(used: Map<String, Use>, dest: Dest, now: Long): Map<String, Use> {
        val before = used[dest.id]
        val next = used + (dest.id to Use(dest.label, (before?.let { weight(it, now) } ?: 0.0) + 1, now))
        return if (next.size <= MAX_KEPT) next
        else next.entries.sortedByDescending { weight(it.value, now) }.take(MAX_KEPT).associate { it.toPair() }
    }

    fun parse(raw: String?): Map<String, Use> {
        if (raw.isNullOrEmpty()) return emptyMap()
        return runCatching {
                val o = JSONObject(raw)
                o.keys().asSequence().associateWith { k ->
                    val u = o.getJSONObject(k)
                    Use(u.getString("l"), u.getDouble("n"), u.getLong("t"))
                }
            }
            .getOrDefault(emptyMap())
    }

    fun serialise(used: Map<String, Use>): String {
        val o = JSONObject()
        for ((k, u) in used) o.put(k, JSONObject().put("l", u.label).put("n", u.count).put("t", u.lastMs))
        return o.toString()
    }
}
