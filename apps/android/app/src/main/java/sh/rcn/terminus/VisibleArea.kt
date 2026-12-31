package sh.rcn.terminus

import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.log2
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

    fun inside(margin: Double): Cover {
        val across = min(margin, width / 4)
        val down = min(margin, height / 4)
        return Cover(left + across, top + down, right - across, bottom - down)
    }
}

data class VisibleArea(val width: Double, val height: Double, val covers: List<Cover>) {
    fun show(lat: Double, lon: Double, camera: MapCamera): MapCamera? {
        val world = world(camera.zoom)
        val x = width / 2 + (x(lon) - x(camera.lon)) * world
        val y = height / 2 + (y(lat) - y(camera.lat)) * world
        fun nearest(margin: Double) =
            rooms()
                .map { free -> free.inside(margin).let { x.coerceIn(it.left, it.right) to y.coerceIn(it.top, it.bottom) } }
                .minBy { (toX, toY) -> hypot(toX - x, toY - y) }
        val (nearX, nearY) = nearest(MARKER)
        if (hypot(nearX - x, nearY - y) < 0.5) return null
        val (toX, toY) = nearest(MARGIN)
        return cameraWith(x(lon), y(lat), toX, toY, camera.zoom)
    }

    fun centre(lat: Double, lon: Double, zoom: Double): MapCamera =
        rooms().maxBy { it.width * it.height }.let { cameraWith(x(lon), y(lat), (it.left + it.right) / 2, (it.top + it.bottom) / 2, zoom) }

    fun fit(bounds: DoubleArray, minZoom: Double, maxZoom: Double = LINE_MAX_ZOOM): MapCamera {
        val (west, east) = x(bounds[0]) to x(bounds[2])
        val (south, north) = y(bounds[1]) to y(bounds[3])
        val rooms = rooms()
        fun best(margin: Double) =
            rooms
                .map { it.inside(margin) }
                .map { it to log2(min(it.width / (east - west), it.height / (south - north)) / TILE) }
                .maxBy { it.second }
        val (room, zoom) = best(MARGIN).let { if (it.second < minZoom) best(TIGHT) else it }
        val at = zoom.coerceAtLeast(minZoom).coerceAtMost(maxZoom)
        return cameraWith((west + east) / 2, (south + north) / 2, (room.left + room.right) / 2, (room.top + room.bottom) / 2, at)
    }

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
        return free.filter { min(it.width, it.height) >= 2 * MARGIN }.ifEmpty { listOf(free.maxBy { it.width * it.height }) }
    }

    private fun cameraWith(worldX: Double, worldY: Double, px: Double, py: Double, zoom: Double): MapCamera {
        val world = world(zoom)
        return MapCamera(lat = lat(worldY + (height / 2 - py) / world), lon = (worldX + (width / 2 - px) / world) * 360 - 180, zoom = zoom)
    }

    companion object {
        const val MARGIN = 24.0
        private const val MARKER = 12.0
        private const val TIGHT = 4.0
        private const val TILE = 512.0
        private const val LINE_MAX_ZOOM = 16.5

        private fun world(zoom: Double) = TILE * 2.0.pow(zoom)

        private fun x(lon: Double) = (lon + 180) / 360

        private fun y(lat: Double) = (1 - ln(tan(PI / 4 + lat * PI / 360)) / PI) / 2

        private fun lat(y: Double) = atan(sinh(PI * (1 - 2 * y))) * 180 / PI
    }
}
