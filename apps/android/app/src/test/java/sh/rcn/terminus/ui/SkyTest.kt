package sh.rcn.terminus.ui

import androidx.compose.runtime.BroadcastFrameClock
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SkyTest {
    private fun at(hhmm: String) = hhmm.split(":").let { (h, m) -> phaseAt(h.toInt() * 60 + m.toInt()) }

    @Test
    fun theSkyFollowsTheDayDawnToNight() {
        val day =
            listOf("00:00", "06:29", "06:30", "08:29", "08:30", "12:00", "16:29", "16:30", "18:44", "18:45", "19:39", "19:40", "23:59")
                .map(::at)
        assertEquals(
            listOf(
                Phase.NIGHT,
                Phase.NIGHT,
                Phase.DAWN,
                Phase.DAWN,
                Phase.DAY,
                Phase.DAY,
                Phase.DAY,
                Phase.GOLDEN,
                Phase.GOLDEN,
                Phase.DUSK,
                Phase.DUSK,
                Phase.NIGHT,
                Phase.NIGHT,
            ),
            day,
        )
    }

    @Test
    fun aDarkPhoneAlwaysHasLightWordsOverTheSky() {
        for (p in Phase.entries) assertEquals(p.name, true, palette(p, dark = true).lightInk)
    }

    @Test
    fun aLightPhoneHasDarkWordsOnlyByDay() {
        val dark = Phase.entries.filter { !palette(it, dark = false).lightInk }
        assertEquals(listOf(Phase.DAWN, Phase.DAY, Phase.GOLDEN), dark)
    }

    @Test
    fun theSunIsOnlyLowBehindTheHillsNeverOverTheWords() {
        for (dark in listOf(false, true)) {
            val low = Phase.entries.filter { palette(it, dark).sun != null }
            assertEquals(listOf(Phase.DAWN, Phase.GOLDEN, Phase.DUSK), low)
        }
    }

    private fun road(s: Int, color: Long = 0xFF104080, at: Int = 0) =
        Road.approaching(color, live = true, boardAtMs = (at + s) * 1000L, now = at * 1000L)

    @Test
    fun theBusDrivesOnlyWhenAnotherReplacesIt() {
        assertEquals("a second passes", false, RoadDrive.moves(road(300), road(299)))
        assertEquals("a minute away", true, RoadDrive.moves(road(300), road(360)))
        assertEquals("both due after a gap", false, RoadDrive.moves(road(60, at = 240), road(0, at = 400)))
        assertEquals("another service", true, RoadDrive.moves(road(300), road(300, 0xFFFF8000)))
        assertEquals("both over fifteen minutes away", true, RoadDrive.moves(road(1200), road(3000)))
        assertEquals("the first bus", false, RoadDrive.moves(Road(), road(300)))
        assertEquals("no bus now", false, RoadDrive.moves(road(300), Road()))
    }

    @Test
    fun earlierBusesAlwaysMoveCloserEvenBeyondFifteenMinutes() {
        val buses = listOf(35, 24, 19, 15, 12, 6, 0).map { road(it * 60) }
        fun x(road: Road) = roadScene(360f, road).from
        for ((later, earlier) in buses.zipWithNext()) {
            assertTrue(x(later) < x(earlier))
            assertTrue(RoadDrive.moves(later, earlier))
            assertTrue(RoadDrive.moves(earlier, later))
            assertEquals(x(later), x(RoadDrive.between(later, earlier, 0f)))
            assertEquals(x(earlier), x(RoadDrive.between(later, earlier, 1f)))
        }
    }

    @Test
    fun theBusIsDrawnBetweenItsPlaces() {
        val from = road(900, 0xFF000000)
        val to = road(0, 0xFFFF8040)
        assertEquals(from.bus!!.far, RoadDrive.between(from, to, 0f).bus!!.far)
        for (progress in listOf(0f, 0.25f, 0.5f)) assertEquals(to.bus!!.color, RoadDrive.between(from, to, progress).bus!!.color)
        assertEquals(to.bus, RoadDrive.between(from, to, 1f).bus)
        assertEquals(0.25f, RoadDrive.between(from, to, 0.5f).bus!!.far)
    }

    @Test
    fun theFirstCardsBusSetsOffFromTheParkedShuttle() {
        val sky = SkyState()
        sky.put(Road())
        sky.put(road(300), joins = true)
        assertEquals("from the shuttle", 1 to 0f, sky.drives to sky.drawnRoad.joined)
        sky.put(road(299))
        assertEquals("the card's own road", 1, sky.drives)
        assertEquals(0.5f, RoadDrive.between(Road(), road(300), 0.5f).joined)

        val opened = SkyState()
        opened.put(Road())
        opened.put(road(300))
        assertEquals("a card with no skeleton before it", 0 to 1f, opened.drives to opened.drawnRoad.joined)
        val walk = SkyState()
        walk.put(Road())
        walk.put(Road(shuttle = false), joins = true)
        assertEquals("a walk", 0, walk.drives)
    }

    @Test
    fun theFirstCardsSkySetsOffFromTheSkeletons() {
        val bars = HeadSize(400f, 34f)
        val card = HeadSize(500f, 72f)
        val sky = SkyState()
        sky.drew(bars, skeleton = true)
        assertEquals("before the bars showed", null, sky.headBefore(entering = false))
        assertEquals("while Now moves in", bars, sky.headBefore(entering = true))
        sky.skeletonShows()
        assertEquals("bars on screen", bars, sky.headBefore(entering = false))
        sky.still = true
        assertEquals("animations off", null, sky.headBefore(entering = true))
        sky.still = false
        sky.drew(card, skeleton = false)
        assertEquals("one card after another", null, sky.headBefore(entering = true))
        sky.drew(bars, skeleton = true)
        assertEquals("the next skeleton waits again", null, sky.headBefore(entering = false))
        assertEquals(listOf(bars, HeadSize(450f, 53f), card), listOf(0f, 0.5f, 1f).map { bars.toward(card, it) })
    }

    @Test
    fun theCountdownAloneNeverDrivesTheBus() {
        val sky = SkyState()
        sky.put(road(300))
        sky.put(road(60, at = 240))
        assertEquals("back after four minutes", 0, sky.drives)
        assertEquals(road(60, at = 240), sky.drawnRoad)
        sky.put(road(-100, at = 400))
        assertEquals("after it was due", 0, sky.drives)
        sky.put(road(0, at = 400))
        assertEquals("both already at the stop", 0, sky.drives)
        sky.put(road(600, at = 500))
        assertEquals("another bus", 1, sky.drives)
        assertEquals("from where the last one is now", 0f, sky.drawnRoad.bus!!.far)
    }

    @Test
    fun aDriveThatIsReplacedMovesTheBusNoMore() = runBlocking {
        val clock = BroadcastFrameClock()
        val sky = SkyState()
        sky.put(road(900))
        sky.put(road(0))
        val first = launch(clock) { sky.drive() }
        for (ms in listOf(0, 130)) {
            yield()
            clock.sendFrame(ms * 1_000_000L)
        }
        yield()
        val reached = sky.drawnRoad.bus!!.far
        assertTrue("$reached", reached > 0f && reached < 1f)
        sky.put(road(450))
        for (ms in listOf(146, 400)) {
            clock.sendFrame(ms * 1_000_000L)
            yield()
            assertEquals("at $ms", reached, sky.drawnRoad.bus!!.far)
        }
        first.join()
        assertEquals(reached, sky.drawnRoad.bus!!.far)
    }

    @Test
    fun theSkyHasDepthAsNowScrolls() {
        fun at(s: Float) = parallax(s).let { listOf(it.sky, it.far, it.fade).map { n -> Math.round(n * 100) / 100f } }
        assertEquals(listOf(0f, 0f, 1f), at(0f))
        assertEquals(listOf(25f, 6f, 0.69f), at(50f))
        assertEquals(listOf(75f, 18f, 0.06f), at(150f))
        assertEquals(listOf(200f, 18f, 0f), at(400f))
        assertEquals(at(0f), at(-20f))
    }
}
