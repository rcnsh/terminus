package sh.rcn.terminus.widget

import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.L
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.R
import sh.rcn.terminus.parseColor

internal data class StopBus(
    val svc: String,
    val color: Long,
    val paid: Boolean,
    val atMs: Long,
    val live: Boolean,
    val crowd: String?,
    val next: String?,
    val end: String?,
    val endsHere: Boolean,
    val later: List<Long>,
    val first: Boolean = false,
    val via: List<String> = emptyList(),
    val current: Boolean = true,
) {
    val liveNow: Boolean
        get() = live && current
}

internal object NearbyBoard {
    const val GONE_MS = 60_000L

    private const val GREY = 0xFF8A939CL

    fun buses(stop: NearbyStop, fetchedAt: Long, now: Long, skewMs: Long = 0L): List<StopBus> =
        stop.closed(now + skewMs).let { if (it.board.none(BoardRow::running)) firsts(it, now, skewMs) else running(it, fetchedAt, now) }

    private fun asRead(stop: NearbyStop, fetchedAt: Long, now: Long, skewMs: Long): List<StopBus> =
        running(stop, fetchedAt, now).ifEmpty { firsts(stop, now, skewMs) }

    private fun NearbyStop.closed(now: Long): NearbyStop =
        copy(
            board =
                board.map { r ->
                    r.offHours.lastOrNull { it.fromMs <= now }?.let { r.copy(running = false, resumesAtMs = it.untilMs) } ?: r
                }
        )

    private fun lastCloses(stop: NearbyStop, now: Long, skewMs: Long): Long? {
        val running = stop.closed(now + skewMs).board.filter { it.running }
        return running.maxOfOrNull { it.offHours.firstOrNull()?.fromMs ?: return null }?.minus(skewMs)
    }

    private fun firsts(stop: NearbyStop, now: Long, skewMs: Long): List<StopBus> =
        stop.board
            .mapNotNull { r ->
                val at = (r.resumesAtMs ?: return@mapNotNull null) - skewMs
                if (r.running || at <= now) return@mapNotNull null
                stopBus(r, at, live = false, crowd = null, later = emptyList(), first = true)
            }
            .sortedBy { it.atMs }

    private fun running(stop: NearbyStop, fetchedAt: Long, now: Long): List<StopBus> =
        stop.board
            .mapNotNull { r ->
                val first = r.etaS ?: return@mapNotNull null
                val times =
                    (listOf(Due(first, r.quality == "live", r.crowd)) + r.later.map { Due(it.etaS, it.quality == "live", null) })
                        .map { it to fetchedAt + it.s * 1000L }
                        .filter { (_, at) -> at > now - GONE_MS }
                val (due, at) = times.firstOrNull() ?: return@mapNotNull null
                stopBus(r, at, due.live, due.crowd, later = times.drop(1).map { it.second }, ends = r.ends && due.s == first)
            }
            .sortedBy { it.atMs }

    private fun stopBus(
        r: BoardRow,
        atMs: Long,
        live: Boolean,
        crowd: String?,
        later: List<Long>,
        first: Boolean = false,
        ends: Boolean = false,
    ) =
        StopBus(
            svc = r.svc,
            color = r.color?.let(::parseColor) ?: GREY,
            paid = r.paid,
            atMs = atMs,
            live = live,
            crowd = crowd,
            next = r.towards.firstOrNull()?.takeUnless { ends },
            end = r.towards.drop(1).lastOrNull()?.takeUnless { ends },
            via = if (ends) emptyList() else r.via,
            endsHere = ends || r.endsHere,
            later = later,
            first = first,
        )

    private data class Due(val s: Int, val live: Boolean, val crowd: String?)

    fun endIfNeeded(bus: StopBus, shown: List<StopBus>): String? {
        val end = bus.end ?: return null
        return end.takeIf { shown.any { it !== bus && it.next == bus.next && it.end != end } }
    }

    const val MINUTES_MS = 15 * 60_000L

    fun minutesLeft(atMs: Long, now: Long): Int? = (atMs - now).takeIf { it < MINUTES_MS }?.let { maxOf(0L, it / 60_000L).toInt() }

    fun minutesWords(left: Int, live: Boolean): String =
        when {
            !live -> L.s(R.string.nearby_min_approx, maxOf(1, left))
            left == 0 -> L.s(R.string.now)
            else -> L.s(R.string.n_min, left)
        }

    fun redrawAt(buses: List<StopBus>, now: Long, minutesUntil: Long? = null): Long? {
        val gone = buses.flatMap { listOf(it.atMs) + it.later }.map { it + GONE_MS }
        val ticks = minutesUntil?.let { until ->
            buses.filter { !it.first }.flatMap { b -> (1..MINUTES_MS / 60_000L).map { b.atMs - it * 60_000L } }.filter { it < until }
        }
        return (gone + ticks.orEmpty()).filter { it > now }.minOrNull()
    }

    fun boardRedrawAt(stops: List<NearbyStop>, fetchedAt: Long, now: Long, exact: Boolean, skewMs: Long = 0L): Long? {
        val old = fetchedAt + WidgetModes.NEARBY_OLD_MS
        return listOfNotNull(old, drawnRedrawAt(stops, fetchedAt, now, exact, skewMs)).filter { it > now }.minOrNull()
    }

    fun drawnRedrawAt(stops: List<NearbyStop>, fetchedAt: Long, now: Long, exact: Boolean, skewMs: Long = 0L): Long? =
        redrawAt(stops, now, fetchedAt, exact) { asRead(it, fetchedAt, now, skewMs) }

    private fun redrawAt(stops: List<NearbyStop>, now: Long, fetchedAt: Long, exact: Boolean, at: (NearbyStop) -> List<StopBus>): Long? =
        redrawAt(drawn(stops, at).flatMap(at), now, (fetchedAt + WidgetModes.NEARBY_OLD_MS).takeIf { exact })

    fun silentRedrawAt(stops: List<NearbyStop>, fetchedAt: Long, now: Long, exact: Boolean, skewMs: Long = 0L): Long? {
        val at = { stop: NearbyStop -> buses(stop, fetchedAt, now, skewMs) }
        val midnight = KeptCard.midnightAfter(now + skewMs) - skewMs
        val isStartPast = drawn(stops, at).flatMap(at).any { it.first && it.atMs >= midnight }
        val turns = stops.map { lastCloses(it, now, skewMs) } + midnight.takeIf { isStartPast } + redrawAt(stops, now, fetchedAt, exact, at)
        val next = turns.filterNotNull().filter { it > now }.minOrNull() ?: return null
        val asks = boardRedrawAt(stops, fetchedAt, now, exact, skewMs)
        return next.takeIf { asks == null || it < asks }
    }

    fun boardRefetchAt(stops: List<NearbyStop>, fetchedAt: Long, skewMs: Long = 0L): Long {
        val at = { stop: NearbyStop -> asRead(stop, fetchedAt, fetchedAt, skewMs) }
        val sides = listOfNotNull(stops.firstOrNull(), beside(stops, at))
        return listOfNotNull(fetchedAt + WidgetModes.NEARBY_OLD_MS, redrawAt(sides.flatMap(at), fetchedAt)).min()
    }

    fun page(buses: List<StopBus>, per: Int, page: Int): Paged {
        val pages = maxOf(1, (buses.size + per - 1) / per)
        val p = Math.floorMod(page, pages)
        return Paged(buses.drop(p * per).take(per), p, pages)
    }

    data class Paged(val buses: List<StopBus>, val page: Int, val pages: Int)

    fun beside(stops: List<NearbyStop>, buses: (NearbyStop) -> List<StopBus>): NearbyStop? {
        val first = stops.firstOrNull() ?: return null
        return stops.drop(1).firstOrNull { it.code == first.opposite } ?: nextWithBuses(stops, buses)
    }

    fun nextWithBuses(stops: List<NearbyStop>, buses: (NearbyStop) -> List<StopBus>): NearbyStop? =
        stops.drop(1).firstOrNull { buses(it).isNotEmpty() }

    fun drawn(stops: List<NearbyStop>, buses: (NearbyStop) -> List<StopBus>): List<NearbyStop> =
        listOf(stops, NearbySwap.oppositeFirst(stops))
            .flatMap { listOfNotNull(it.firstOrNull(), beside(it, buses), nextWithBuses(it, buses)) }
            .distinctBy { it.code }
}

internal data class NearbyFit(
    val kind: Kind,
    val cols: Int = 1,
    val rows: Int = 1,
    val pager: Boolean = false,
    val footer: Boolean = false,
) {
    enum class Kind {
        MINI,
        BAR,
        ROWS,
        TILES,
        SIDES,
    }

    val shown: Int
        get() = cols * rows

    companion object {
        fun tileDp(cols: Int): Float = if (cols >= 3) 112f else 98f

        const val ROW_DP = 36f
        const val PAGER_DP = 20f
        const val FOOTER_DP = 22f
        private const val MAX_ROWS = 5

        const val SIDE_ROW_DP = 30f
        const val SIDE_ROW_NEW_DP = 34f
        const val SIDE_HEAD_DP = 20f
        const val SIDE_HEAD_NEW_DP = 34f
        const val SIDES_SKY_DP = 42f

        fun sides(widthDp: Float, heightDp: Float, skyDp: Float, newcomer: Boolean): NearbyFit? {
            if (widthDp < 300f || heightDp < 130f) return null
            val head = if (newcomer) SIDE_HEAD_NEW_DP else SIDE_HEAD_DP
            val row = if (newcomer) SIDE_ROW_NEW_DP else SIDE_ROW_DP
            val rows = ((heightDp - skyDp + 1f - head - BOTTOM_DP) / (row + 1f)).toInt()
            return if (rows < 2) null else NearbyFit(Kind.SIDES, cols = 2, rows = rows.coerceAtMost(MAX_ROWS))
        }

        const val BOTTOM_DP = 6f

        fun of(widthDp: Float, heightDp: Float, skyDp: Float): NearbyFit {
            if (heightDp < 130f) return if (widthDp < 220f) NearbyFit(Kind.MINI) else NearbyFit(Kind.BAR, cols = 2)
            val area = heightDp - skyDp + 1f
            val cols = if (widthDp >= 380f) 3 else 2
            val tile = tileDp(cols)
            if (widthDp < 300f || area < tile) return NearbyFit(Kind.ROWS, rows = (area / ROW_DP).toInt().coerceIn(1, MAX_ROWS))
            val bare = (area / tile).toInt()
            val withFooter = ((area - FOOTER_DP) / tile).toInt()
            if (bare < 2) return NearbyFit(Kind.TILES, cols, 1, pager = area >= tile + PAGER_DP)
            return if (bare > withFooter) NearbyFit(Kind.TILES, cols, bare.coerceAtMost(4))
            else NearbyFit(Kind.TILES, cols, withFooter.coerceAtMost(4), footer = true)
        }
    }
}
