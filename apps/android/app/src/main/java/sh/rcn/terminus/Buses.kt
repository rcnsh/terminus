package sh.rcn.terminus

import java.time.Instant
import java.time.ZoneId
import org.json.JSONArray
import org.json.JSONObject

data class Board(
    val code: String,
    val name: String,
    val opposite: String?,
    val available: Boolean,
    val rows: List<BoardRow>,
    val asOfMs: Long?,
    val oppositeAcross: Boolean = true,
    val oppositeName: String? = null,
    val gotMs: Long? = null,
    val starts: Starts? = null,
) {
    fun aged(nowMs: Long): Board = if (gotMs == null) this else copy(rows = rows.map { BusTimes.aged(it, gotMs, nowMs) })

    fun endingSoon(nowMs: Long): List<Pair<String, Long>> = BusTimes.endingSoon(aged(nowMs).rows.filter { it.running }, nowMs)

    fun live(nowMs: Long): Boolean = available && aged(nowMs).rows.any { it.running && it.etaS != null && it.quality == "live" }

    companion object {
        fun parse(o: JSONObject): Board {
            val stop = o.optJSONObject("stop") ?: JSONObject()
            val code = stop.optString("code")
            val b = o.optJSONArray("board") ?: JSONArray()
            return Board(
                code = code,
                name = stop.optStringOrNull("longName")?.ifEmpty { null } ?: stop.optStringOrNull("name")?.ifEmpty { null } ?: code,
                opposite = stop.optStringOrNull("opposite")?.ifEmpty { null },
                oppositeAcross = stop.optBoolean("oppositeAcross", true),
                oppositeName = stop.optStringOrNull("oppositeName")?.ifEmpty { null },
                available = o.optBoolean("available", true),
                rows = (0 until b.length()).mapNotNull { i -> b.optJSONObject(i)?.let(::parseBoardRow) },
                asOfMs = o.optStringOrNull("asOf")?.let(::parseInstant),
                starts = Starts.parse(o.optJSONObject("starts")),
            )
        }

        fun of(s: NearbyStop, asOfMs: Long?) =
            Board(
                s.code,
                s.longName ?: s.name,
                s.opposite,
                s.available,
                s.board,
                asOfMs,
                s.oppositeAcross,
                s.oppositeName,
                starts = s.starts,
            )
    }
}

data class LineStop(val code: String, val name: String, val services: List<String>)

data class LineBus(val plate: String?, val crowd: String?, val at: Int?, val after: Int?)

data class LineHere(val code: String, val index: Int, val row: BoardRow?)

data class Line(
    val svc: String,
    val color: Long,
    val endsAtMs: Long?,
    val stops: List<LineStop>,
    val buses: List<LineBus>,
    val here: LineHere?,
    val available: Boolean,
    val asOfMs: Long?,
    val running: Boolean = true,
    val stopped: String? = null,
    val resumesAtMs: Long? = null,
    val quality: String? = null,
    val gotMs: Long? = null,
    val out: LineOut? = null,
    val offHours: List<OffHours> = emptyList(),
) {
    private val isDueHere: Boolean
        get() = quality == "live" || quality == "stale"

    val placesBuses: Boolean
        get() = available && !isDueHere && (quality != "unknown" || out != null)

    val hasStopped: Boolean
        get() = !running && !isDueHere

    fun whyStopped(nowMs: Long): Stopped? = Stopped.of(!hasStopped, stopped, resumesAtMs, nowMs, quality)

    fun aged(nowMs: Long): Line {
        if (gotMs == null) return this
        val row = here?.row?.let { BusTimes.aged(it, gotMs, nowMs) }
        val lost = quality != "ended" && nowMs - minOf(gotMs, asOfMs ?: gotMs) > PLACES_LOST_MS
        val line = copy(here = here?.copy(row = row), buses = if (lost) emptyList() else buses, available = available && !lost)
        val hours = offHours.ifEmpty { listOfNotNull(endsAtMs?.let { OffHours(it, null) }) }
        val i = if (line.buses.isEmpty()) hours.indexOfLast { it.fromMs <= nowMs } else -1
        val closed = i > if (running) -1 else 0
        val resumes = if (closed) hours[i].untilMs else resumesAtMs
        if (resumes != null && resumes <= nowMs)
            return line.copy(
                running = true,
                stopped = null,
                resumesAtMs = null,
                quality = null,
                available = false,
                endsAtMs = hours.getOrNull(i + 1)?.fromMs,
            )
        if (!closed && !isDueHere) return line.copy(stopped = BusTimes.whyStopped(stopped, resumesAtMs, gotMs, nowMs))
        if (row?.etaS != null && (row.quality == "live" || row.quality == "stale")) return line.copy(running = false, quality = row.quality)
        val why = BusTimes.whyStopped(if (closed) "ended" else stopped ?: "ended", resumes, gotMs, nowMs)
        val none =
            if (row?.running == true) row.copy(etaS = null, eta = null, quality = "unknown", later = emptyList(), laterText = null) else row
        return line.copy(
            here = here?.copy(row = none),
            running = false,
            stopped = why,
            resumesAtMs = resumes,
            quality = "unknown",
            out = null,
        )
    }

    fun items(): List<LineItem> {
        val out = mutableListOf<LineItem>()
        for ((i, s) in stops.withIndex()) {
            out += LineItem.Stop(i, s, buses.filter { it.at == i }, here?.index == i)
            val between = buses.filter { it.at == null && it.after == i }
            if (between.isNotEmpty()) out += LineItem.Between(i, between)
        }
        return out
    }

    companion object {
        private const val PLACES_LOST_MS = 5 * 60_000L

        fun fromCampus(campus: CampusMap, svc: String, from: String?): Line? {
            val route = campus.lines.firstOrNull { it.svc == svc }?.takeIf { it.seq.isNotEmpty() } ?: return null
            val seq = if (route.loop && route.seq.size > 1) route.seq + route.seq.first() else route.seq
            val stops = seq.map { code ->
                val stop = campus.stop(code)
                LineStop(code, stop?.fullName ?: code, stop?.services.orEmpty().filter { it != svc })
            }
            val here = from?.let { seq.indexOf(it) }?.takeIf { it >= 0 }?.let { LineHere(from, it, null) }
            return Line(svc, campus.routes[svc]?.color ?: 0xFF8A939C, null, stops, emptyList(), here, available = true, asOfMs = null)
        }

        fun parse(o: JSONObject): Line {
            val s = o.optJSONArray("stops") ?: JSONArray()
            val b = o.optJSONArray("buses") ?: JSONArray()
            val stops =
                (0 until s.length()).mapNotNull { i ->
                    val x = s.optJSONObject(i) ?: return@mapNotNull null
                    val code = x.optString("code")
                    LineStop(
                        code,
                        x.optStringOrNull("longName")?.ifEmpty { null } ?: x.optStringOrNull("name")?.ifEmpty { null } ?: code,
                        x.optJSONArray("services").strings(),
                    )
                }
            val here =
                o.optJSONObject("stop")?.let { h ->
                    LineHere(h.optString("code"), h.optInt("index", -1), h.optJSONObject("row")?.let(::parseBoardRow))
                }
            return Line(
                svc = o.optString("svc"),
                color = parseColor(o.optStringOrNull("color")),
                endsAtMs = o.optStringOrNull("endsAt")?.let(::parseInstant),
                stops = stops,
                buses =
                    (0 until b.length()).mapNotNull { i ->
                        val x = b.optJSONObject(i) ?: return@mapNotNull null
                        LineBus(
                            plate = x.optStringOrNull("plate")?.ifEmpty { null },
                            crowd = x.optStringOrNull("crowd")?.takeIf { it == "low" || it == "medium" || it == "high" },
                            at = x.index("at")?.takeIf { it in stops.indices },
                            after = x.index("after")?.takeIf { it in stops.indices },
                        )
                    },
                here = here?.takeIf { it.index in stops.indices },
                available = o.optBoolean("available", true),
                asOfMs = o.optStringOrNull("asOf")?.let(::parseInstant),
                running = o.optBoolean("running", true),
                stopped = o.optStringOrNull("stopped")?.takeIf { it in STOPPED },
                resumesAtMs = o.optStringOrNull("resumesAt")?.let(::parseInstant),
                quality = o.optStringOrNull("quality"),
                out = LineOut.of(o.optJSONObject("out")),
                offHours = OffHours.parse(o.optJSONArray("offHours")),
            )
        }
    }
}

sealed interface LineItem {
    data class Stop(val index: Int, val stop: LineStop, val buses: List<LineBus>, val here: Boolean) : LineItem

    data class Between(val after: Int, val buses: List<LineBus>) : LineItem
}

fun NearbyStop.aged(gotMs: Long, nowMs: Long, oldMs: Long = BusTimes.OLD_MS): NearbyStop =
    copy(board = board.map { BusTimes.aged(it, gotMs, nowMs, oldMs) })

object BusTimes {
    const val ARRIVING_S = 45

    const val REFRESH_MS = 15_000L

    private const val COUNTED_FROM_MS = 2 * REFRESH_MS

    const val OLD_MS = COUNTED_FROM_MS

    fun whyStopped(why: String?, resumesAtMs: Long?, gotMs: Long, nowMs: Long): String? {
        val today = campusDay(nowMs)
        if (why == null || campusDay(gotMs) >= today) return why
        return if (resumesAtMs != null && campusDay(resumesAtMs) == today) "notYet" else "noService"
    }

    fun aged(raw: BoardRow, gotMs: Long, nowMs: Long, oldMs: Long = OLD_MS): BoardRow {
        val r = raw.byHours(nowMs)
        val ms = nowMs - gotMs
        val old = ms > oldMs
        if (!r.running) {
            if (r.resumesAtMs == null || r.resumesAtMs > nowMs) return r.copy(stopped = whyStopped(r.stopped, r.resumesAtMs, gotMs, nowMs))
            return r.copy(running = true, quality = if (old) "unknown" else "scheduled")
        }
        if (!old && (ms <= COUNTED_FROM_MS || r.etaS == null)) return r
        val s = (ms / 1000).toInt()
        fun aged(quality: String) = if (old && quality == "live") "stale" else quality
        val later =
            r.later.map { it.copy(etaS = it.etaS - s, eta = null, quality = aged(it.quality)) }.filter { it.etaS > 0 }.sortedBy { it.etaS }
        val row = r.copy(eta = null, laterText = null, later = later)
        val left = r.etaS?.minus(s)
        val goesWhileLive = r.quality == "live" && oldMs > COUNTED_FROM_MS && r.etaS != null && r.etaS * 1000L <= oldMs
        if (left != null && left > (if (goesWhileLive) 0 else -60)) return row.copy(etaS = maxOf(0, left), quality = aged(r.quality))
        val next = later.firstOrNull()
        return row.copy(
            etaS = next?.etaS,
            quality = next?.quality ?: if (old) "unknown" else "scheduled",
            later = later.drop(1),
            crowd = null,
            ends = false,
        )
    }

    fun minutes(etaS: Int): Int = maxOf(1, (etaS + 30) / 60)

    fun arriving(etaS: Int?, quality: String): Boolean = etaS != null && etaS < ARRIVING_S && quality == "live"

    private const val THEN_MAX = 2

    fun thenText(row: BoardRow): String? {
        row.laterText?.let {
            return it
        }
        val later = row.later.sortedBy { it.etaS }.take(THEN_MAX)
        if (later.isEmpty()) return null
        val times =
            later.joinToString(L.s(R.string.list_sep)) { bus ->
                "${minutes(bus.etaS)}".let { if (bus.guess) L.s(R.string.approx, it) else it }
            }
        return L.s(if (later.first().guess) R.string.buses_then_approx else R.string.buses_then, times)
    }

    fun endingSoon(rows: List<BoardRow>, nowMs: Long, withinMs: Long = 2 * 3_600_000L): List<Pair<String, Long>> =
        rows
            .mapNotNull { r -> r.endsAtMs?.takeIf { it > nowMs && it - nowMs <= withinMs }?.let { r.svc to it } }
            .sortedBy { it.second }
            .distinctBy { it.first }

    private fun campusDay(ms: Long) = Instant.ofEpochMilli(ms).atZone(ZoneId.of("Asia/Singapore")).toLocalDate()

    fun campusMinute(ms: Long): Int = Instant.ofEpochMilli(ms).atZone(ZoneId.of("Asia/Singapore")).let { it.hour * 60 + it.minute }

    fun ageS(asOfMs: Long, nowMs: Long): Long = ((nowMs - asOfMs) / 1000).coerceAtLeast(0)
}

data class Stopped(val why: String, val back: Back?) {
    data class Back(val minute: Int, val today: Boolean, val tomorrow: Boolean, val weekday: Int)

    fun lines(h12: Boolean): Pair<String, String?> {
        val first =
            L.s(
                when (why) {
                    "notYet" -> R.string.buses_not_yet
                    "noService" -> R.string.buses_no_service
                    "unknown" -> R.string.buses_no_live_times
                    else -> R.string.buses_stopped_today
                }
            )
        val b = back ?: return first to null
        val time = if (h12) hhmm12(b.minute) else hhmm(b.minute)
        val second =
            when {
                b.today -> L.s(R.string.buses_starts_at, time)
                b.tomorrow -> L.s(R.string.buses_back_tomorrow, time)
                else -> L.s(R.string.buses_back_on, dayName(b.weekday), time)
            }
        return first to second
    }

    companion object {
        private val SG = ZoneId.of("Asia/Singapore")

        fun of(running: Boolean, why: String?, resumesAtMs: Long?, nowMs: Long, quality: String? = null): Stopped? {
            if (running) return null
            val back =
                resumesAtMs
                    ?.takeIf { it > nowMs }
                    ?.let { at ->
                        val then = Instant.ofEpochMilli(at).atZone(SG)
                        val days =
                            java.time.temporal.ChronoUnit.DAYS.between(
                                Instant.ofEpochMilli(nowMs).atZone(SG).toLocalDate(),
                                then.toLocalDate(),
                            )
                        Back(then.hour * 60 + then.minute, today = days <= 0L, tomorrow = days == 1L, weekday = then.dayOfWeek.value % 7)
                    }
            return Stopped(if (quality == "unknown") quality else why ?: "ended", back)
        }
    }
}

object Pins {
    fun set(pins: List<String>, code: String, on: Boolean, max: Int = Limits.DEFAULT.pinnedStops): List<String> =
        when {
            !on -> pins - code
            code in pins || pins.size >= max -> pins
            else -> pins + code
        }

    fun shown(pins: List<String>, max: Int = Limits.DEFAULT.pinnedStops): List<String> = pins.distinct().take(max)
}

object PinPages {
    const val ADD = ""

    fun index(pins: List<String>, selected: String?): Int = if (selected == ADD) pins.size else pins.indexOf(selected).coerceAtLeast(0)

    fun at(pins: List<String>, page: Int): String = pins.getOrNull(page) ?: ADD

    fun kept(before: List<String>, after: List<String>, selected: String?): String? {
        if (selected == null || selected == ADD || selected in after) return selected
        val i = before.indexOf(selected)
        if (i < 0) return after.firstOrNull()
        return (before.drop(i + 1) + before.take(i).reversed()).firstOrNull { it in after } ?: after.firstOrNull()
    }

    fun around(pins: List<String>, page: Int): List<String> = (page - 1..page + 1).mapNotNull { pins.getOrNull(it) }

    fun due(codes: List<String>, askedAt: (String) -> Long?, nowMs: Long, gapMs: Long, open: String? = null): List<String> =
        codes.distinct().filter { code -> code != open && askedAt(code)?.let { nowMs - it < gapMs } != true }
}

data class PinnedStop(val stop: NearbyStop, val gotMs: Long?, val answeredMs: Long? = gotMs, val own: NearbyStop = stop) {
    fun aged(nowMs: Long): NearbyStop = if (gotMs == null) stop else stop.aged(gotMs, nowMs)

    fun answerFresh(nowMs: Long): Boolean = answeredMs != null && nowMs - answeredMs < ANSWER_MS

    fun withBoard(board: Board): PinnedStop {
        val now = board.gotMs ?: gotMs
        val since = if (now != null && answeredMs != null) ((now - answeredMs) / 1000).toInt() else 0
        val left = board.rows.toMutableList()
        val exact = own.board.map { row -> left.firstOrNull { it.svc == row.svc && it.towards == row.towards }?.also { left.remove(it) } }
        val taken = own.board.mapIndexed { i, row -> exact[i] ?: left.firstOrNull { it.svc == row.svc }?.also { left.remove(it) } }
        val rows =
            own.board.mapIndexed { i, row ->
                val b = taken[i]
                if (b == null) {
                    if (row.etaS == null || since <= 0) row
                    else
                        (row.etaS - since).let { s ->
                            row.copy(
                                etaS = if (s > -60) maxOf(0, s) else null,
                                eta = null,
                                quality = if (row.quality == "live") "stale" else row.quality,
                                later = guessesAfter(row.later, since, 0),
                                laterText = null,
                            )
                        }
                } else {
                    row.copy(
                        etaS = b.etaS,
                        quality = b.quality,
                        eta = b.eta,
                        crowd = b.crowd,
                        running = b.running,
                        stopped = b.stopped,
                        resumesAtMs = b.resumesAtMs,
                        offHours = b.offHours,
                        ends = b.ends,
                        later =
                            b.later +
                                guessesAfter(
                                    listOfNotNull(row.etaS?.let { LaterBus(it, row.quality) }) + row.later,
                                    since,
                                    (if (b.etaS != null) 1 else 0) + b.later.size,
                                ),
                        laterText = null,
                    )
                }
            }
        return PinnedStop(stop.copy(board = rows, available = board.available, starts = board.starts), now, answeredMs, own)
    }

    companion object {
        const val ANSWER_MS = 120_000L

        internal fun guessesAfter(buses: List<LaterBus>, since: Int, shown: Int): List<LaterBus> =
            buses
                .map { it.copy(etaS = it.etaS - since, eta = null) }
                .filter { it.etaS > 0 }
                .drop(shown)
                .filter { it.quality == "scheduled" }
    }
}

data class LineOut(val out: Int, val outText: String, val stale: Boolean) {
    companion object {
        fun parse(o: JSONObject): Map<String, LineOut?> {
            val lines = o.optJSONObject("lines") ?: return emptyMap()
            return lines.keys().asSequence().associateWith { svc -> of(lines.optJSONObject(svc)) }
        }

        fun of(x: JSONObject?): LineOut? =
            x?.optStringOrNull("outText")?.ifEmpty { null }?.let { LineOut(x.optInt("out"), it, x.optBoolean("stale")) }
    }
}

data class Outs(
    val list: Map<String, LineOut?> = emptyMap(),
    val listAsOfMs: Long = 0,
    val pages: Map<String, Pair<Long, LineOut>> = emptyMap(),
) {
    val shown: Map<String, LineOut?>
        get() = if (list.isEmpty()) list else list + pages.filterValues { it.first > listAsOfMs }.mapValues { it.value.second }

    fun listed(lines: Map<String, LineOut?>, asOfMs: Long) = copy(list = lines, listAsOfMs = asOfMs)

    fun paged(svc: String, out: LineOut?, asOfMs: Long): Outs =
        if (out == null || (pages[svc]?.first ?: Long.MIN_VALUE) > asOfMs) this else copy(pages = pages + (svc to (asOfMs to out)))
}

object LinesPoll {
    const val EVERY_MS = 60_000L

    fun waitMs(lastMs: Long?, nowMs: Long): Long = if (lastMs == null) 0 else (lastMs + EVERY_MS - nowMs).coerceIn(0, EVERY_MS)

    fun nextMs(lastMs: Long?, nowMs: Long): Long = waitMs(lastMs, nowMs).takeIf { it > 0 } ?: EVERY_MS
}

data class LineRow(val svc: String, val name: String?, val via: String?, val out: LineOut?) {
    val live: Boolean
        get() = out != null && out.out > 0 && !out.stale

    fun said(): String = listOfNotNull(L.s(R.string.a11y_bus, svc), name, via, out?.outText).joinToString(L.s(R.string.clause_sep))

    companion object {
        fun of(route: ServiceRoute, out: LineOut?) = LineRow(route.svc, route.name, route.via, out)
    }
}

fun runningFirst(rows: List<BoardRow>): List<BoardRow> = rows.filter { it.running } + rows.filter { !it.running }

sealed interface BusHit {
    val key: SearchRank.Key

    data class Service(val svc: String) : BusHit {
        override val key
            get() = SearchRank.Key("service", svc, svc)
    }

    data class Stop(val code: String, val name: String, val services: List<String>, val aliases: List<String> = emptyList()) : BusHit {
        override val key
            get() = SearchRank.Key("stop", code, name, aliases)
    }
}

fun busesTabIndex(stops: List<MapStop>, services: List<String>, stopAliases: Map<String, List<String>>): List<BusHit> =
    services.sorted().map { BusHit.Service(it) } +
        stops.map { s -> BusHit.Stop(s.code, s.fullName, s.services, listOf(s.name.lowercase()) + stopAliases[s.code].orEmpty()) }

fun busesTabIndex(campus: CampusMap): List<BusHit> = busesTabIndex(campus.stops, campus.serviceCodes, campus.stopAliases)

fun searchBuses(query: String, index: List<BusHit>, max: Int = SearchRank.MAX): List<BusHit> {
    if (query.trim { it.isWhitespace() || it == '\uFEFF' }.isEmpty()) return index.filterIsInstance<BusHit.Service>()
    return SearchRank.rank(index, query, max) { it.key }
}

private fun JSONArray?.strings(): List<String> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { i -> optString(i).takeIf { it.isNotEmpty() && !isNull(i) } }

private fun JSONObject.index(key: String): Int? = if (!has(key) || isNull(key)) null else optInt(key, -1).takeIf { it >= 0 }
