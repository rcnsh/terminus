package sh.rcn.terminus

import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sinh
import kotlin.math.tan

data class MapCamera(val lat: Double, val lon: Double, val zoom: Double)

data class Cover(val left: Double, val top: Double, val right: Double, val bottom: Double) {
    val width
        get() = right - left

    val height
        get() = bottom - top

    fun holds(o: Cover) = left <= o.left && top <= o.top && right >= o.right && bottom >= o.bottom

    fun misses(o: Cover) = o.left >= right || o.right <= left || o.top >= bottom || o.bottom <= top

    fun meet(o: Cover) = Cover(max(left, o.left), max(top, o.top), min(right, o.right), min(bottom, o.bottom))

    fun nearest(p: Pair<Double, Double>) = p.first.coerceIn(left, right) to p.second.coerceIn(top, bottom)

    fun inside(k: Keep, by: Double = 0.0): Cover? =
        Cover(left + k.left + by, top + k.top + by, right - k.right - by, bottom - k.bottom - by).takeIf { it.width >= 0 && it.height >= 0 }
}

data class Keep(val left: Double, val top: Double, val right: Double, val bottom: Double) {
    companion object {
        const val NAME_LIFT = 19.0
        private const val SPARE = 4.0
        private const val LETTER = 0.66
        private const val WIDE_FROM = 0x2E80

        val MARK = Keep(16.0, 16.0, 16.0, 16.0)

        fun named(name: String, text: Double): Keep {
            val wide = name.codePoints().toArray().sumOf { if (it >= WIDE_FROM) 1.0 else LETTER } * text
            val side = max(MARK.left, wide / 2 + SPARE)
            return Keep(side, NAME_LIFT + 1.3 * text, side, MARK.bottom)
        }
    }
}

data class Marked(val lat: Double, val lon: Double, val keep: Keep)

data class Framed(val to: MapCamera?, val countYields: Boolean)

data class VisibleArea(val width: Double, val height: Double, val covers: List<Cover>) {
    fun show(lat: Double, lon: Double, camera: MapCamera, keep: Keep = Keep.MARK): MapCamera? {
        val (x, y) = px(lat, lon, camera)
        val rooms = rooms()
        val kept = listOf(keep, Keep.MARK).firstOrNull { k -> rooms.any { it.inside(k, AIR) != null } }
        fun nearest(by: Double): Pair<Double, Double> =
            if (kept == null) rooms.largest().middle()
            else rooms.mapNotNull { it.inside(kept, by) }.map { it.nearest(x to y) }.minBy { (toX, toY) -> hypot(toX - x, toY - y) }
        val (nearX, nearY) = nearest(0.0)
        if (hypot(nearX - x, nearY - y) < 0.5) return null
        val (toX, toY) = nearest(AIR)
        return cameraWith(x(lon), y(lat), toX, toY, camera.zoom)
    }

    fun centre(lat: Double, lon: Double, zoom: Double, keep: Keep = Keep.MARK): MapCamera {
        val room = rooms().largest()
        val (px, py) = (room.inside(keep) ?: room.inside(Keep.MARK) ?: room).middle()
        return cameraWith(x(lon), y(lat), px, py, zoom)
    }

    private class Edge(val at: Double, val by: Double)

    private class Fit(val room: Cover, val west: List<Edge>, val east: List<Edge>, val north: List<Edge>, val south: List<Edge>) {
        val zoom =
            min(world(west, east, room.width), world(north, south, room.height)).let {
                if (it > 0) log2(it / TILE) else Double.NEGATIVE_INFINITY
            }

        private fun world(from: List<Edge>, to: List<Edge>, room: Double) =
            from.flatMap { a -> to.filter { it.at > a.at }.map { b -> (room - a.by - b.by) / (b.at - a.at) } }.minOrNull()
                ?: Double.POSITIVE_INFINITY

        fun middle(from: List<Edge>, to: List<Edge>, world: Double) =
            (from.minOf { it.at * world - it.by } + to.maxOf { it.at * world + it.by }) / 2 / world

        fun spare(from: List<Edge>, to: List<Edge>, room: Double, world: Double) =
            (room - to.maxOf { it.at * world + it.by } + from.minOf { it.at * world - it.by }) / 2
    }

    private fun showsName(mark: Marked, camera: MapCamera): Boolean {
        val (x, y) = px(mark.lat, mark.lon, camera)
        val name = Cover(x - mark.keep.left, y - mark.keep.top, x + mark.keep.right, y + mark.keep.bottom)
        return name.left >= -TOUCH &&
            name.top >= -TOUCH &&
            name.right <= width + TOUCH &&
            name.bottom <= height + TOUCH &&
            covers.none { c -> name.meet(c).let { it.width > TOUCH && it.height > TOUCH } }
    }

    fun beside(count: Cover?, from: MapCamera, mark: Marked?, camera: VisibleArea.() -> MapCamera?): Framed {
        if (count == null) return Framed(camera(), false)
        val with = copy(covers = covers + count)
        val to = with.camera()
        if (mark == null || with.showsName(mark, to ?: from)) return Framed(to, false)
        val without = camera()
        val best = if (showsName(mark, without ?: from)) without else to
        return Framed(best, !copy(covers = listOf(count)).showsName(mark, best ?: from))
    }

    fun fit(bounds: DoubleArray, minZoom: Double, maxZoom: Double = LINE_MAX_ZOOM, mark: Marked? = null): MapCamera {
        val rooms = rooms()
        fun best(margin: Double, keep: Keep?, holding: Keep? = keep): Fit? =
            rooms
                .filter { holding == null || it.inside(holding) != null }
                .map { r ->
                    val across = min(margin, r.width / 4)
                    val down = min(margin, r.height / 4)
                    fun edges(end: Double, by: Double, at: Double?, kept: Double?) =
                        listOfNotNull(Edge(end, by), if (at != null && kept != null) Edge(at, kept) else null)
                    val x = mark?.let { x(it.lon) }
                    val y = mark?.let { y(it.lat) }
                    Fit(
                        r,
                        west = edges(x(bounds[0]), across, x, keep?.left),
                        east = edges(x(bounds[2]), across, x, keep?.right),
                        north = edges(y(bounds[3]), down, y, keep?.top),
                        south = edges(y(bounds[1]), down, y, keep?.bottom),
                    )
                }
                .maxByOrNull { it.zoom }
        fun centred(fit: Fit): MapCamera {
            val zoom = fit.zoom.coerceAtLeast(minZoom).coerceAtMost(maxZoom)
            val world = world(zoom)
            val (px, py) = fit.room.middle()
            return cameraWith(fit.middle(fit.west, fit.east, world), fit.middle(fit.north, fit.south, world), px, py, zoom)
        }
        fun Fit?.whole() = this?.takeIf { it.zoom >= minZoom }
        val alone = checkNotNull(best(TIGHT, null))
        if (mark == null) return centred(best(MARGIN, null).whole() ?: alone)
        (best(MARGIN, mark.keep).whole() ?: best(TIGHT, mark.keep).whole())?.let {
            return centred(it)
        }
        if (alone.whole() == null) {
            for (keep in listOf(mark.keep, Keep.MARK)) {
                val fit = best(TIGHT, null, keep) ?: continue
                val to = centred(fit)
                return aimed(mark, checkNotNull(fit.room.inside(keep)).nearest(px(mark.lat, mark.lon, to)), to.zoom)
            }
            return centred(alone)
        }
        val bare = best(TIGHT, Keep.MARK).whole()
        val fit = bare ?: alone
        val to = centred(fit)
        val p = px(mark.lat, mark.lon, to)
        val near = fit.room.inside(Keep.MARK)?.nearest(p) ?: p
        val across = fit.spare(fit.west, fit.east, fit.room.width, world(to.zoom))
        val down = fit.spare(fit.north, fit.south, fit.room.height, world(to.zoom))
        val reach =
            if (bare != null) Cover(p.first - across, p.second - down, p.first + across, p.second + down)
            else Cover(p.first - across, near.second, p.first + across, near.second)
        val spots = free().mapNotNull { r -> r.inside(mark.keep)?.meet(reach)?.takeIf { it.width >= 0 && it.height >= 0 } }
        val spot = spots.map { it.nearest(near) }.minByOrNull { (x, y) -> hypot(x - near.first, y - near.second) }
        return aimed(mark, spot ?: near, to.zoom)
    }

    private fun aimed(mark: Marked, at: Pair<Double, Double>, zoom: Double) =
        cameraWith(x(mark.lon), y(mark.lat), at.first, at.second, zoom)

    private fun px(lat: Double, lon: Double, camera: MapCamera): Pair<Double, Double> {
        val world = world(camera.zoom)
        return width / 2 + (x(lon) - x(camera.lon)) * world to height / 2 + (y(lat) - y(camera.lat)) * world
    }

    private fun List<Cover>.largest() = maxBy { it.width * it.height }

    private fun Cover.middle() = (left + right) / 2 to (top + bottom) / 2

    internal fun free(): List<Cover> {
        val whole = Cover(0.0, 0.0, width, height)
        val free =
            covers.fold(listOf(whole)) { free, c ->
                val cut = free.flatMap { r ->
                    if (r.misses(c)) listOf(r)
                    else listOf(r.copy(bottom = c.top), r.copy(top = c.bottom), r.copy(right = c.left), r.copy(left = c.right))
                }
                val real = cut.filter { it.width >= 1 && it.height >= 1 }
                real.filterIndexed { i, r -> real.withIndex().none { (j, o) -> j != i && o.holds(r) && (j < i || !r.holds(o)) } }
            }
        return free.ifEmpty { listOf(whole) }
    }

    private fun rooms(): List<Cover> {
        val free = free()
        return free.filter { min(it.width, it.height) >= 2 * MARGIN }.ifEmpty { listOf(free.largest()) }
    }

    private fun cameraWith(worldX: Double, worldY: Double, px: Double, py: Double, zoom: Double): MapCamera {
        val world = world(zoom)
        return MapCamera(lat = lat(worldY + (height / 2 - py) / world), lon = (worldX + (width / 2 - px) / world) * 360 - 180, zoom = zoom)
    }

    companion object {
        const val MARGIN = 24.0
        private const val AIR = 8.0
        private const val TIGHT = 4.0
        private const val TOUCH = 0.5
        private const val TILE = 512.0
        private const val LINE_MAX_ZOOM = 16.5

        private fun world(zoom: Double) = TILE * 2.0.pow(zoom)

        private fun x(lon: Double) = (lon + 180) / 360

        private fun y(lat: Double) = (1 - ln(tan(PI / 4 + lat * PI / 360)) / PI) / 2

        private fun lat(y: Double) = atan(sinh(PI * (1 - 2 * y))) * 180 / PI
    }
}
