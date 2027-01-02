package sh.rcn.terminus.ui

import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import java.lang.reflect.Proxy
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.Cover
import sh.rcn.terminus.Keep
import sh.rcn.terminus.L
import sh.rcn.terminus.MapCamera
import sh.rcn.terminus.MapRoute
import sh.rcn.terminus.MapStop
import sh.rcn.terminus.Marked
import sh.rcn.terminus.PanLimit
import sh.rcn.terminus.R
import sh.rcn.terminus.TestStrings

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
    fun aChangeInTheBusCountNeverMovesTheMap() {
        cover.countLine = 41
        val said =
            listOf("values", "values-zh").flatMap { language ->
                TestStrings.install(language)
                listOf(L.s(R.string.map_no_buses, "D2"), L.s(R.string.map_one_bus, "D2")) +
                    listOf(3, 12).map { L.s(R.string.map_buses, it, "D2") }
            }
        TestStrings.install()
        assertEquals(8, said.toSet().size)
        val rooms =
            (said.map { it.length * 5 to 90 } + (200 to 110)).map { (half, bottom) ->
                cover.top = bottom
                cover.words = IntRect(205 - half, 49, 205 + half, bottom)
                cover.countShown = bottom - 49
                area() to cover.lift
            }
        assertEquals(1, rooms.toSet().size)
        assertEquals(Cover(0.0, 0.0, 411.0, 90.0), area().covers.first())
        cover.top = 49
        cover.words = IntRect(205, 49, 205, 49)
        cover.countShown = 0
        assertEquals("no line, so no count", Cover(0.0, 0.0, 411.0, 49.0), area().covers.first())
    }

    @Test
    fun theBusCountHidesWhileTheNameOfTheOpenStopIsUnderIt() {
        val size = DpSize(411.dp, 860.dp)
        cover.words = IntRect(150, 49, 261, 90)
        fun hides(x: Double, y: Double): Boolean {
            val (lon, lat) = seen(x, y)
            return cover.wordsAside(Density(1f), size, Marked(lat, lon, Keep.named("UTown", 14.0)), camera) != null
        }
        assertTrue(hides(140.0, 111.0))
        assertFalse("beside it", hides(110.0, 111.0))
        assertFalse("below it", hides(205.0, 140.0))
        assertFalse("no stop open", cover.wordsAside(Density(1f), size, null, camera) != null)
        cover.words = IntRect.Zero
        assertFalse("no count", hides(140.0, 111.0))
    }

    @Test
    fun theBusCountOnlyHidesOrComesBackOnceTheMapIsStill() = runBlocking {
        val here = 72.0 to 0.0
        val said = mutableListOf<Pair<Double, Double>?>()
        flow {
            for (step in 0 until 20) {
                emit(CountLook(camera.copy(zoom = 14 + step / 100.0), moving = false, aside = here.takeIf { step % 2 == 0 }))
                delay(16)
            }
            emit(CountLook(camera, moving = true, aside = here))
            delay(300)
            emit(CountLook(camera, moving = false, aside = here))
            delay(300)
            emit(CountLook(camera, moving = false, aside = null))
        }
            .onceStill { said += it }
        assertEquals(listOf(here, null), said)
    }

    private fun isDrawn(ui: MapUi): Boolean {
        var drawn = false
        val scope =
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(ContentDrawScope::class.java)) { _, method, _ ->
                check(method.name == "drawContent") { method.name }
                drawn = true
                null
            }
        (scope as ContentDrawScope).drawWords(cover, ui)
        return drawn
    }

    @Test
    fun aHiddenCountIsNotDrawnAndAMessageStepsAsideInstead() {
        val count = MapUi(busStatus = BusStatus.Running(3))
        val messages =
            listOf(
                count.copy(busStatus = BusStatus.NoneRunning),
                count.copy(busStatus = BusStatus.Old),
                count.copy(busStatus = BusStatus.Unavailable),
                count.copy(busesStale = true),
                count.copy(downloadFailed = true),
            )
        for (ui in messages + count) {
            assertTrue(isDrawn(ui))
            assertEquals(IntOffset.Zero, cover.shift(ui, Density(2f)))
        }
        cover.aside = 72.0 to 5.0
        assertFalse(isDrawn(count))
        assertEquals(IntOffset.Zero, cover.shift(count, Density(2f)))
        for (ui in messages) {
            assertTrue("$ui", isDrawn(ui))
            assertEquals(IntOffset(144, 10), cover.shift(ui, Density(2f)))
        }
    }

    @Test
    fun aMirroredScreenMirrorsWhatCoversTheMap() {
        val size = DpSize(840.dp, 700.dp)
        cover.apply {
            height = 700
            sheetShown = 0
            beside = 376
            floatShown = 432
            logo = 90
            button = IntSize(60, 48)
            creditMeasured(width = 157, edge = 8)
            words = IntRect(300, 49, 540, 90)
        }
        val usual = cover.area(Density(1f), size)
        fun limit() = cover.panLimit(Density(1f), 840.0, 700.0, camera.zoom)
        assertArrayEquals(PanLimit.centre(840.0, 700.0, camera.zoom, west = 376.0, south = 432.0), limit(), 0.0)
        cover.rtl = true
        assertArrayEquals(PanLimit.centre(840.0, 700.0, camera.zoom, south = 432.0, east = 376.0), limit(), 0.0)
        val mirrored = cover.area(Density(1f), size)
        val sheet = Cover(0.0, 188.0, 376.0, 700.0)
        assertTrue("$usual", sheet in usual.covers)
        assertTrue("$mirrored", sheet.copy(left = 464.0, right = 840.0) in mirrored.covers)
        assertEquals(usual.covers.map { Cover(840 - it.right, it.top, 840 - it.left, it.bottom) }, mirrored.covers)

        val world = 512 * 16384.0
        fun stop(x: Double, y: Double) = VisibleSpot(camera.lon + (x - 420) * 360 / world, camera.lat - (y - 350) * 360 / world)
        val behind = stop(700.0, 500.0)
        val clear = stop(200.0, 400.0)
        assertNotNull("a stop behind the sheet moves", mirrored.show(behind.lat, behind.lon, camera))
        assertNull("and one beside it stays", mirrored.show(clear.lat, clear.lon, camera))
        val name = stop(420.0, 111.0)
        val aside = cover.wordsAside(Density(1f), size, Marked(name.lat, name.lon, Keep.named("UTown", 14.0)), camera)
        assertEquals("on the side without the sheet", 8.0 - 300, aside!!.first, 1e-9)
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
