package sh.rcn.terminus

import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

data class Limits(
    val pinnedStops: Int = 8,
    val label: Int = 60,
    val places: Int = 12,
    val placeLabel: Int = 24,
    val homeWalkMin: IntRange = 0..30,
) {
    companion object {
        val DEFAULT = Limits()

        fun parse(o: JSONObject?): Limits {
            if (o == null) return DEFAULT
            fun n(key: String, fallback: Int) = o.optInt(key, fallback).takeIf { it > 0 } ?: fallback
            val walk = o.optJSONObject("homeWalkMin")
            val min = walk?.optInt("min", DEFAULT.homeWalkMin.first) ?: DEFAULT.homeWalkMin.first
            val max = walk?.optInt("max", DEFAULT.homeWalkMin.last) ?: DEFAULT.homeWalkMin.last
            return Limits(
                pinnedStops = n("pinnedStops", DEFAULT.pinnedStops),
                label = n("label", DEFAULT.label),
                places = n("places", DEFAULT.places),
                placeLabel = n("placeLabel", DEFAULT.placeLabel),
                homeWalkMin = if (max >= min) min..max else DEFAULT.homeWalkMin,
            )
        }
    }
}

data class Unplaced(val module: String, val venue: String, val day: Int, val arriveByMin: Int, val endMin: Int?, val offCampus: Boolean) {
    val lesson
        get() = Lesson(module, venue, day, arriveByMin, endMin)
}

private fun JSONArray.unplaced(i: Int, skipped: Boolean): Unplaced? {
    val u = getJSONObject(i)
    if (u.optBoolean("skipped") != skipped) return null
    return Unplaced(
        u.getString("module"),
        u.getString("venue"),
        u.getInt("day"),
        u.getInt("arriveByMin"),
        if (u.has("endMin")) u.getInt("endMin") else null,
        u.optBoolean("offCampus"),
    )
}

private val CLASS_STOP_FIELDS = setOf("to", "chosenStop")

class ProfileDoc(json: JSONObject) {
    val json = json.apply { makeWhole(this) }

    fun copy() = ProfileDoc(JSONObject(json.toString()))

    val limits: Limits
        get() = Limits.parse(json.optJSONObject("limits"))

    val homeStops: List<String>
        get() = json.optJSONObject("home")?.optJSONArray("stops").stringList()

    fun setHomeStops(stops: List<String>) = setHome(stops, residence = null)

    fun setResidence(r: Residence) {
        setHome(r.stops, r.code)
        homeWalkMin = r.walkMin
    }

    fun livesIn(r: Residence) = sameJson(copy().apply { setResidence(r) }.json.opt("home"), json.opt("home"))

    private fun setHome(stops: List<String>, residence: String?) {
        val unique = stops.distinct().take(3)
        val home = JSONObject().put("stops", JSONArray(unique)).put("residence", residence ?: JSONObject.NULL)
        json.put("home", if (unique.isEmpty()) JSONObject.NULL else home)
    }

    var pinnedStops: List<String>
        get() = json.optJSONArray("pinnedStops").stringList()
        set(v) {
            json.put("pinnedStops", JSONArray(v.distinct().take(limits.pinnedStops)))
        }

    var lang: String
        get() = json.optString("lang", "auto")
        set(v) {
            json.put("lang", v)
        }

    var clock: String
        get() = json.optString("clock", "auto")
        set(v) {
            json.put("clock", v)
        }

    var homeWalkMin: Int
        get() = json.optInt("homeWalkMin", 5)
        set(v) {
            json.put("homeWalkMin", v.coerceIn(limits.homeWalkMin))
        }

    var walkPace: String
        get() = json.optString("walkPace", "normal")
        set(v) {
            json.put("walkPace", v)
        }

    var publicBuses: Boolean
        get() = json.optBoolean("publicBuses", false)
        set(v) {
            json.put("publicBuses", v)
        }

    var preferBus: Boolean
        get() = json.optBoolean("preferBus", true)
        set(v) {
            json.put("preferBus", v)
        }

    var gapHours: Double
        get() = json.optDouble("gapHours", 2.0)
        set(v) {
            json.put("gapHours", v.coerceIn(0.5, 12.0))
        }

    var dayStartMin: Int
        get() = json.optInt("dayStartMin", 6 * 60)
        set(v) {
            json.put("dayStartMin", v)
        }

    var dayEndMin: Int
        get() = json.optInt("dayEndMin", 18 * 60)
        set(v) {
            json.put("dayEndMin", v)
        }

    val share: String?
        get() = json.optStringOrNull("share")

    val seen: List<String>
        get() = json.optJSONArray("seen").stringList()

    fun markSeen(name: String) {
        json.put("seen", JSONArray((seen + name).distinct()))
    }

    val trips: List<TimetableClass>
        get() = trips("trips")

    val manual: List<TimetableClass>
        get() = trips("manual")

    val unplaced: List<Unplaced>
        get() = unplaced(skipped = false)

    val skipped: List<Unplaced>
        get() = unplaced(skipped = true)

    private fun unplaced(skipped: Boolean): List<Unplaced> {
        val rows = json.optJSONArray("unresolved") ?: return emptyList()
        return (0 until rows.length()).mapNotNull { rows.unplaced(it, skipped) }
    }

    fun resolve(u: Unplaced, to: String?) {
        val (rows, index) = findUnplaced(u, skipped = false) ?: return
        val row = rows.getJSONObject(index)
        if (to == null) {
            row.put("skipped", true)
        } else {
            rows.remove(index)
            val room = if (u.venue.startsWith("E-Hybrid", ignoreCase = true)) u.venue else u.venue.substringBefore('-')
            val placed = TimetableClass(u.day, u.arriveByMin, u.endMin, to, "${u.module} @ $room", u.venue)
            addClass("trips", placed, weeks = row.opt("weeks"))
        }
    }

    fun restoreSkipped(u: Unplaced) {
        val (rows, index) = findUnplaced(u, skipped = true) ?: return
        rows.getJSONObject(index).remove("skipped")
    }

    private fun findUnplaced(u: Unplaced, skipped: Boolean): Pair<JSONArray, Int>? {
        val rows = json.optJSONArray("unresolved") ?: JSONArray()
        val index = (0 until rows.length()).firstOrNull { rows.unplaced(it, skipped) == u }
        if (index == null) missed = true
        return index?.let { rows to it }
    }

    fun addManual(t: TimetableClass) = addClass("manual", t)

    private fun addClass(field: String, t: TimetableClass, weeks: Any? = null) {
        val list = json.optJSONArray(field) ?: JSONArray()
        list.put(t.copy(label = oneLine(t.label), venue = oneLine(t.venue)).toJson().putOpt("weeks", weeks))
        json.put(field, list)
    }

    fun classAt(imported: Boolean, index: Int): JSONObject? =
        json.optJSONArray(if (imported) "trips" else "manual")?.optJSONObject(index)?.let { JSONObject(it.toString()) }

    fun classKey(imported: Boolean, index: Int): String? {
        val list = json.optJSONArray(if (imported) "trips" else "manual") ?: return null
        val seen = list.optJSONObject(index) ?: return null
        val named =
            JSONObject().apply { seen.keys().asSequence().filter { it !in CLASS_STOP_FIELDS }.sorted().forEach { put(it, seen.get(it)) } }
        return JSONObject().put("imported", imported).put("seen", named).put("nth", alike(list, seen).indexOf(index)).toString()
    }

    fun rowsWithout(rows: Map<String, String>, imported: Boolean, index: Int): Map<String, String> =
        (trips.indices.map { classKey(true, it) } + manual.indices.map { classKey(false, it) })
            .filterNotNull()
            .mapNotNull { key -> classKeyWithout(key, imported, index)?.let { it to rowId(rows, key) } }
            .toMap()

    private class Alike(val imported: Boolean, val list: JSONArray, val at: List<Int>, val nth: Int)

    private fun alikeTo(key: String): Alike? {
        val named = runCatching { JSONObject(key) }.getOrNull() ?: return null
        val seen = named.optJSONObject("seen") ?: return null
        val imported = named.optBoolean("imported")
        val list = json.optJSONArray(if (imported) "trips" else "manual") ?: return null
        return Alike(imported, list, alike(list, seen), named.optInt("nth"))
    }

    fun classWithKey(key: String): Pair<Boolean, Int>? =
        alikeTo(key)?.let { same -> same.at.getOrNull(same.nth)?.let { same.imported to it } }

    fun openClass(key: String, to: String?): Pair<Boolean, Int>? {
        val same = alikeTo(key) ?: return null
        val there = same.at.filter { same.list.getJSONObject(it).optString("to") == to }
        val at = same.at.getOrNull(same.nth)?.takeIf { it in there } ?: there.firstOrNull() ?: same.at.singleOrNull()
        return at?.let { same.imported to it }
    }

    fun openKeyWithout(key: String, to: String?, imported: Boolean, index: Int): String? =
        openClass(key, to)?.let { (list, at) -> classKey(list, at) }?.let { classKeyWithout(it, imported, index) }

    fun classKeyWithout(key: String, imported: Boolean, index: Int): String? {
        val (inImported, at) = classWithKey(key) ?: return null
        if (inImported != imported) return key
        if (at == index) return null
        val removed = classAt(imported, index) ?: return key
        return copy().also { it.removeClass(imported, index, removed) }.classKey(imported, if (index < at) at - 1 else at)
    }

    fun leavingWithout(leaving: Map<String, String>, imported: Boolean, index: Int): Map<String, String> =
        leaving.entries
            .mapNotNull { (key, to) -> (if (classWithKey(key) == null) key else classKeyWithout(key, imported, index))?.let { it to to } }
            .toMap()

    fun setClassStop(imported: Boolean, index: Int, seen: JSONObject, to: String) {
        val list = json.optJSONArray(if (imported) "trips" else "manual") ?: return run { missed = true }
        val row = list.getJSONObject(find(list, index, seen) ?: return)
        row.put("to", to)
        if (imported) row.put("chosenStop", true)
    }

    fun removeClass(imported: Boolean, index: Int, seen: JSONObject) {
        val list = json.optJSONArray(if (imported) "trips" else "manual") ?: return run { missed = true }
        val same = (0 until list.length()).filter { sameJson(list.optJSONObject(it), seen) }
        val at = if (index in same) index else same.firstOrNull() ?: return run { missed = true }
        list.remove(at)
    }

    fun removal(key: String, to: String): ProfileChange {
        val named = classWithKey(key)
        val seen = named?.let { (imported, index) -> classAt(imported, index) }
        if (seen == null || seen.optString("to") != to) return { it.missed = true }
        return { it.removeClass(named.first, named.second, seen) }
    }

    var missed = false
        private set

    var placesFull = false
        private set

    private fun alike(list: JSONArray, seen: JSONObject): List<Int> =
        (0 until list.length()).filter { i -> list.optJSONObject(i)?.let { sameJson(it, seen, except = CLASS_STOP_FIELDS) } == true }

    private fun find(list: JSONArray, index: Int, seen: JSONObject): Int? {
        val same = alike(list, seen)
        val exact = same.filter { sameJson(list.optJSONObject(it), seen) }
        if (index in exact) return index
        return exact.firstOrNull()
            ?: same.singleOrNull()
            ?: run {
                missed = true
                null
            }
    }

    val places: List<SavedPlace>
        get() {
            val a = json.optJSONArray("places") ?: return emptyList()
            return (0 until a.length()).map {
                a.getJSONObject(it).let { p -> SavedPlace(p.getString("key"), p.getString("label"), p.getString("to")) }
            }
        }

    fun placeLabel(label: String) = label.trim().cut(limits.placeLabel)

    fun addPlace(label: String, to: String) {
        if (places.any { it.to == to }) return
        if (places.size >= limits.places) return run { placesFull = true }
        val list = json.optJSONArray("places") ?: JSONArray()
        list.put(JSONObject().put("key", placeKey(label, places.map { it.key })).put("label", placeLabel(label)).put("to", to))
        json.put("places", list)
    }

    fun removePlace(key: String): RemovedPlace? {
        val a = json.optJSONArray("places") ?: return null
        val all = (0 until a.length()).map { a.getJSONObject(it) }
        val index = all.indexOfFirst { it.optString("key") == key }
        if (index < 0) return null
        json.put("places", JSONArray(all.filterIndexed { i, _ -> i != index }))
        val u = json.optJSONArray("usual")
        val usual = if (u == null) emptyList() else (0 until u.length()).map { u.getJSONObject(it) }
        if (u != null) json.put("usual", JSONArray(usual.filter { it.optString("place") != key }))
        return RemovedPlace(
            index,
            JSONObject(all[index].toString()),
            usual.filter { it.optString("place") == key }.map { JSONObject(it.toString()) },
        )
    }

    fun removePlaceAt(to: String): RemovedPlace? = places.firstOrNull { it.to == to }?.let { removePlace(it.key) }

    fun restorePlace(r: RemovedPlace) {
        val now = places
        if (now.any { it.to == r.place.optString("to") }) return
        if (now.size >= limits.places) return run { placesFull = true }
        val was = r.place.optString("key")
        val key = if (now.any { it.key == was }) placeKey(r.label, now.map { it.key }) else was
        val a = json.optJSONArray("places") ?: JSONArray()
        val all = (0 until a.length()).map { a.getJSONObject(it) }.toMutableList()
        all.add(r.index.coerceAtMost(all.size), JSONObject(r.place.toString()).put("key", key))
        json.put("places", JSONArray(all))
        if (r.usual.isEmpty()) return
        val u = json.optJSONArray("usual") ?: JSONArray()
        r.usual.forEach { u.put(JSONObject(it.toString()).put("place", key)) }
        json.put("usual", u)
    }

    val usual: List<UsualTime>
        get() {
            val a = json.optJSONArray("usual") ?: return emptyList()
            return (0 until a.length()).map {
                a.getJSONObject(it).let { u -> UsualTime(u.getString("place"), u.getInt("day"), u.getInt("atMin")) }
            }
        }

    fun removeUsual(u: UsualTime) {
        val a = json.optJSONArray("usual") ?: return
        val kept =
            (0 until a.length())
                .map { a.getJSONObject(it) }
                .filter { UsualTime(it.getString("place"), it.getInt("day"), it.getInt("atMin")) != u }
        json.put("usual", JSONArray(kept))
    }

    private fun trips(field: String): List<TimetableClass> {
        val a = json.optJSONArray(field) ?: return emptyList()
        return (0 until a.length()).map { TimetableClass.parse(a.getJSONObject(it)) }
    }
}

internal fun rowId(rows: Map<String, String>, key: String): String =
    rows[key] ?: generateSequence(key) { "$it+" }.first { it !in rows.values }

internal fun sameJson(a: Any?, b: Any?, except: Set<String> = emptySet()): Boolean =
    when {
        a is JSONObject && b is JSONObject -> {
            val keys = a.keys().asSequence().filter { it !in except }.toSet()
            keys == b.keys().asSequence().filter { it !in except }.toSet() && keys.all { sameJson(a.opt(it), b.opt(it)) }
        }
        a is JSONArray && b is JSONArray -> a.length() == b.length() && (0 until a.length()).all { sameJson(a.opt(it), b.opt(it)) }
        a is Number && b is Number -> a.toDouble() == b.toDouble()
        else -> a == b
    }

private val GAPS = Regex("[\\u0000-\\u0020\\u007F\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")

private const val VENUE_MAX = 40

private fun wholeText(text: String) = text.filterIndexed { i, c ->
    when {
        c.isHighSurrogate() -> text.getOrNull(i + 1)?.isLowSurrogate() == true
        c.isLowSurrogate() -> text.getOrNull(i - 1)?.isHighSurrogate() == true
        else -> true
    }
}

internal fun String.cut(max: Int) = wholeText(take(max))

private fun makeWhole(value: Any?) {
    fun whole(v: Any?, put: (String) -> Unit) {
        if (v is String) wholeText(v).let { if (it != v) put(it) } else makeWhole(v)
    }
    when (value) {
        is JSONObject -> value.keys().asSequence().toList().forEach { k -> whole(value.opt(k)) { value.put(k, it) } }
        is JSONArray -> for (i in 0 until value.length()) whole(value.opt(i)) { value.put(i, it) }
    }
}

private const val CONTACT_MAX = 100

internal fun contactLine(typed: String) = typed.replace(GAPS, " ").trimStart().cut(CONTACT_MAX)

private fun oneLine(text: String) = wholeText(text).replace(GAPS, " ").trim(' ')

private fun asServerKeeps(profile: JSONObject, today: String): JSONObject {
    val out = JSONObject(profile.toString())
    fun tidy(field: String, minute: String? = null, change: (JSONObject) -> Unit = {}) {
        val rows = out.optJSONArray(field) ?: return
        val all = (0 until rows.length()).map { rows.getJSONObject(it).also(change) }.filter { it.optString("date", today) >= today }
        val order = compareBy<JSONObject>({ it.optString("date") }, { it.optInt("day") }, { it.optInt(minute.orEmpty()) })
        out.put(field, JSONArray(if (minute == null) all else all.sortedWith(order)))
    }
    fun label(row: JSONObject) = row.put("label", oneLine(row.optString("label")))
    for (field in listOf("trips", "manual")) tidy(field, "arriveByMin") {
        label(it).put("venue", oneLine(it.optString("venue").take(VENUE_MAX)))
    }
    tidy("places") { label(it) }
    tidy("once", "arriveByMin") { label(it) }
    tidy("usual", "atMin")
    return out
}

private fun sameHome(sent: Any?, kept: Any?): Boolean {
    if (sent !is JSONObject || kept !is JSONObject) return sameJson(sent, kept)
    val picked = sent.optStringOrNull("residence")
    return sameJson(sent, kept, except = setOf("residence")) && (picked == null || picked == kept.optStringOrNull("residence"))
}

internal fun isSaved(sent: JSONObject, kept: JSONObject, today: String): Boolean {
    val a = asServerKeeps(sent, today)
    val b = asServerKeeps(kept, today)
    return a.keys().asSequence().all {
        it == "limits" || if (it == "home") sameHome(a.opt(it), b.opt(it)) else sameJson(a.opt(it), b.opt(it))
    }
}

class Tagged(val json: JSONObject, val version: String?)

typealias ProfileChange = (ProfileDoc) -> Unit

internal fun ProfileDoc.isLeftAsItIs(change: ProfileChange): Boolean {
    val next = copy().also(change)
    return !next.missed && !next.placesFull && sameJson(next.json, json)
}

class SavedProfile(val doc: ProfileDoc, val version: String?, val missed: Boolean, val placesFull: Boolean = false)

private suspend fun loadOrNull(load: suspend () -> Tagged): Tagged? =
    try {
        load()
    } catch (e: IOException) {
        null
    } catch (e: ParseError) {
        null
    }

private fun mayHaveSaved(failed: Exception) =
    when (failed) {
        is ParseError -> true
        is ApiError -> failed.status >= 500
        else -> !Servers.unreached(failed, "PUT")
    }

suspend fun saveChanges(
    base: ProfileDoc,
    version: String?,
    changes: List<ProfileChange>,
    load: suspend () -> Tagged,
    save: suspend (JSONObject, String?) -> Tagged,
    tries: Int = 3,
    today: String = OfflineDay.sgtDate(ServerClock.now()),
    notThere: (Tagged) -> Unit = {},
): SavedProfile {
    fun on(json: JSONObject) = ProfileDoc(json).also { d -> changes.forEach { it(d) } }
    val first = if (version != null) Tagged(base.copy().json, version) else load()
    var doc = on(first.json)
    var missed = doc.missed
    var from = first.version
    var attempt = 1
    while (true) {
        val failed =
            try {
                val saved = save(doc.json, from)
                return SavedProfile(ProfileDoc(saved.json), saved.version, missed, doc.placesFull)
            } catch (e: IOException) {
                e
            } catch (e: ParseError) {
                e
            }
        val unsure = mayHaveSaved(failed)
        if (!unsure && ((failed as? ApiError)?.status != 412 || attempt >= tries)) throw failed
        attempt++
        val fresh = if (unsure) loadOrNull(load) ?: throw failed else load()
        if (isSaved(doc.json, fresh.json, today)) return SavedProfile(ProfileDoc(fresh.json), fresh.version, missed, doc.placesFull)
        if (unsure) {
            notThere(fresh)
            throw failed
        }
        doc = on(fresh.json)
        missed = missed || doc.missed
        from = fresh.version
    }
}

data class SavedPlace(val key: String, val label: String, val to: String)

class RemovedPlace(val index: Int, val place: JSONObject, val usual: List<JSONObject>) {
    val to: String
        get() = place.getString("to")

    fun canRestore(profile: ProfileDoc?): Boolean {
        if (profile == null) return false
        val saved = profile.places
        return saved.size < profile.limits.places && saved.none { it.to == to }
    }

    val label: String
        get() = place.optString("label")
}

data class UsualTime(val place: String, val day: Int, val atMin: Int)

data class TimetableClass(val day: Int, val arriveByMin: Int, val endMin: Int?, val to: String, val label: String, val venue: String) {
    fun toJson(): JSONObject =
        JSONObject().put("day", day).put("arriveByMin", arriveByMin).put("to", to).put("label", label).put("venue", venue).apply {
            if (endMin != null) put("endMin", endMin)
        }

    companion object {
        fun endsTooSoon(startMin: Int?, endMin: Int?): Boolean = startMin != null && endMin != null && endMin <= startMin

        fun suggestedEnd(startMin: Int): Int? = if (startMin >= LAST_MINUTE) null else minOf(startMin + 60, LAST_MINUTE)

        fun parse(o: JSONObject) =
            TimetableClass(
                day = o.optInt("day"),
                arriveByMin = o.optInt("arriveByMin"),
                endMin = if (o.has("endMin")) o.optInt("endMin") else null,
                to = o.optString("to"),
                label = o.optString("label"),
                venue = o.optString("venue"),
            )
    }
}

fun placeKey(label: String, taken: List<String>): String {
    var key = label.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(24).ifEmpty { "place" }
    var n = 2
    val base = key.take(21)
    while (key in taken) key = "$base-${n++}"
    return key
}

private val DAY_NAMES =
    listOf(
        1 to R.string.monday,
        2 to R.string.tuesday,
        3 to R.string.wednesday,
        4 to R.string.thursday,
        5 to R.string.friday,
        6 to R.string.saturday,
        0 to R.string.sunday,
    )
private val DAY_SHORT =
    mapOf(
        1 to R.string.monday_short,
        2 to R.string.tuesday_short,
        3 to R.string.wednesday_short,
        4 to R.string.thursday_short,
        5 to R.string.friday_short,
        6 to R.string.saturday_short,
        0 to R.string.sunday_short,
    )

val WEEKDAYS: List<Pair<Int, String>>
    get() = DAY_NAMES.map { (d, id) -> d to L.s(id) }

fun dayName(day: Int) = DAY_NAMES.firstOrNull { it.first == day }?.second?.let { L.s(it) } ?: "?"

fun dayShort(day: Int) = DAY_SHORT[day]?.let { L.s(it) } ?: "?"

private const val LAST_MINUTE = 23 * 60 + 59

fun soonOnCampus(nowMs: Long = System.currentTimeMillis()): Int? {
    val now = java.time.Instant.ofEpochMilli(nowMs).atZone(java.time.ZoneId.of("Asia/Singapore"))
    val minute = now.hour * 60 + now.minute
    if (minute == LAST_MINUTE) return null
    return maxOf(minute + 1, minOf(23 * 60 + 55, (minute + 34) / 5 * 5))
}

fun todayOnCampus(minute: Int, nowMs: Long): Long? =
    java.time.Instant.ofEpochMilli(nowMs)
        .atZone(java.time.ZoneId.of("Asia/Singapore"))
        .toLocalDate()
        .atTime(minute / 60, minute % 60)
        .atZone(java.time.ZoneId.of("Asia/Singapore"))
        .toInstant()
        .toEpochMilli()
        .takeIf { it > nowMs }

fun hhmm(min: Int) = "%02d:%02d".format(java.util.Locale.ROOT, min / 60, min % 60)

fun hhmm12(min: Int): String {
    val h = min / 60
    val m = min % 60
    val h12 = if (h % 12 == 0) 12 else h % 12
    val time = if (m == 0) "$h12" else "$h12:%02d".format(java.util.Locale.ROOT, m)
    return L.s(if (h < 12) R.string.time_am else R.string.time_pm, time)
}

const val NUSMODS_TIMETABLE = "https://nusmods.com/timetable"

fun nusmodsLink(text: String?): String? = text?.let {
    Regex("""https?://(?:www\.)?nusmods\.com/timetable/\S+""").find(it)?.value?.trimEnd('.', ',', ')')
}
