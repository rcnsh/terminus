package sh.rcn.terminus.ui

import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.Cover
import sh.rcn.terminus.Keep
import sh.rcn.terminus.MapCamera
import sh.rcn.terminus.MapRoute
import sh.rcn.terminus.MapStop
import sh.rcn.terminus.Marked

class MapCoverTest {
    private val cover =
        MapCover().apply {
            height = 860
            top = 90
            inset = 80
            credit = 56
            creditRoom = 56
            sheetShown = 320
            sheetMost = 480
        }

    private fun area() = cover.area(Density(1f), DpSize(411.dp, 860.dp))

    private val camera = MapCamera(1.3, 103.77, 14.0)

    private fun seen(x: Double, y: Double) =
        VisibleSpot(camera.lon + (x - 411.0 / 2) * 360 / (512 * 16384.0), camera.lat - (y - 860.0 / 2) * 360 / (512 * 16384.0))

    private data class VisibleSpot(val lon: Double, val lat: Double)

    @Test
    fun anOpenCreditCoversItsWholeWidthAndAFoldedOneItsButton() {
        cover.creditMeasured(width = 157, edge = 8)
        assertEquals(Cover(246.0, 484.0, 411.0, 540.0), area().covers.last())
        cover.creditMeasured(width = 48, edge = 8)
        assertEquals(Cover(355.0, 484.0, 411.0, 540.0), area().covers.last())
    }

    @Test
    fun theBusCountCoversItselfAndNotTheMapBesideIt() {
        cover.notes = IntSize(111, 41)
        assertEquals(Cover(150.0, 49.0, 261.0, 90.0), cover.count(Density(1f), DpSize(411.dp, 860.dp)))
        assertEquals(Cover(0.0, 0.0, 411.0, 49.0), area().covers.first())
        cover.notes = IntSize.Zero
        assertNull(cover.count(Density(1f), DpSize(411.dp, 860.dp)))
        assertEquals(Cover(0.0, 0.0, 411.0, 90.0), area().covers.first())
    }

    @Test
    fun aLineChosenWithAStopOpenLeavesRoomForTheNameOfThatStop() {
        val utown = MapStop("UTOWN", "UTown", 1.3042, 103.7745, listOf("D2"))
        val route = MapRoute("D2", 0xFF000000, listOf(doubleArrayOf(103.7702, 1.2911), doubleArrayOf(103.7853, 1.3042)))
        val ui = MapUi(campus = CampusMap(listOf(utown), mapOf("D2" to route)), sheet = MapSheet.Stop("UTOWN", line = true))
        val to = area().cameraFor(MapAim.Line("D2", 1), ui, camera, 13.0, 14.0, 0)
        val name = Marked(utown.lat, utown.lon, Keep.named(utown.name, 14.0))
        assertEquals(area().fit(route.bounds(), 13.0, mark = name), to)
        assertNotEquals(area().fit(route.bounds(), 13.0), to)
    }

    @Test
    fun aStopUnderTheOpenCreditMovesAndOneBesideTheFoldedCreditStays() {
        val (lon, lat) = seen(300.0, 510.0)
        cover.creditMeasured(width = 48, edge = 8)
        assertNull(area().show(lat, lon, camera))
        cover.creditMeasured(width = 157, edge = 8)
        assertNotNull(area().show(lat, lon, camera))
    }
}
