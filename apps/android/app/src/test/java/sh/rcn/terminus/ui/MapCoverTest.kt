package sh.rcn.terminus.ui

import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.Cover
import sh.rcn.terminus.MapCamera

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
    fun aStopUnderTheOpenCreditMovesAndOneBesideTheFoldedCreditStays() {
        val (lon, lat) = seen(300.0, 510.0)
        cover.creditMeasured(width = 48, edge = 8)
        assertNull(area().show(lat, lon, camera))
        cover.creditMeasured(width = 157, edge = 8)
        assertNotNull(area().show(lat, lon, camera))
    }
}
