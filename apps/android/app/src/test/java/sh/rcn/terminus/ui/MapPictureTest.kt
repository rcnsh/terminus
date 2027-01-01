package sh.rcn.terminus.ui

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.lang.ref.WeakReference
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MapPictureTest {
    private val window = IntSize(1080, 2424)
    private val ui = MapUi(style = "light-en", selected = "D2", aim = MapAim.Line("D2", 1))
    private val look = ui.look(window)
    private val picture = MapPicture<String>().apply { keep(look, "D2 in view") }

    @Test
    fun theSameMapComesBackAsItWasLeft() {
        assertEquals("D2 in view", picture.of(ui.copy().look(window)))
    }

    @Test
    fun aPictureOfAnythingElseIsNotShown() {
        val others =
            listOf(
                ui.copy(selected = "A1"),
                ui.copy(selected = null),
                ui.copy(sheet = MapSheet.Stop("UTOWN")),
                ui.copy(aim = MapAim.Campus(2)),
                ui.copy(style = "dark-en"),
                ui.copy(style = "light-zh"),
                ui.copy(me = 1.29 to 103.77),
                ui.copy(style = null),
            )
        for (other in others) assertNull(other.toString(), picture.of(other.look(window)))
        assertNull("after a rotation", picture.of(ui.look(IntSize(2424, 1080))))
    }

    @Test
    fun onceShownThePictureStaysUntilTheMapDrawsUnlessTheThemeLanguageOrWindowChanges() {
        for (next in
            listOf(ui.copy(selected = null, aim = MapAim.Campus(2)), ui.copy(selected = "A1"), ui.copy(me = 1.29 to 103.77))) assertTrue(
            next.toString(),
            next.look(window)!!.fits(look),
        )
        for (next in listOf("dark-en", "light-zh")) assertFalse(next, ui.copy(style = next).look(window)!!.fits(look))
        assertFalse(ui.look(IntSize(2424, 1080))!!.fits(look))
    }

    @Test
    fun aPictureThatCouldNotBeTakenLeavesNoOldOne() {
        picture.keep(ui.copy(selected = "A1").look(window), null)
        assertFalse(picture.held)
        assertNull(picture.of(look))
    }

    private class NoApplier : AbstractApplier<Any>(Any()) {
        override fun insertTopDown(index: Int, instance: Any) {}

        override fun insertBottomUp(index: Int, instance: Any) {}

        override fun remove(index: Int, count: Int) {}

        override fun move(from: Int, to: Int, count: Int) {}

        override fun onClear() {}
    }

    private fun afterLeavingTheMap(then: (MutableState<Triple<Int, Boolean, String>>, LifecycleRegistry) -> Unit): String? = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        lateinit var life: LifecycleRegistry
        val phone =
            object : LifecycleOwner {
                override val lifecycle
                    get() = life
            }
        life = LifecycleRegistry.createUnsafe(phone).apply { currentState = Lifecycle.State.RESUMED }
        val at = mutableStateOf(Triple(1, false, "en"))
        lateinit var kept: MapPicture<String>
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides phone) {
                kept = keptMapPicture(at.value.first, at.value.second, at.value.third)
            }
        }
        suspend fun turn() =
            repeat(3) {
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }
        turn()
        kept.keep(look, "D2 in view")
        turn()
        then(at, life)
        turn()
        val left = kept.of(look)
        composition.dispose()
        recomposer.cancel()
        running.cancelAndJoin()
        left
    }

    @Test
    fun thePictureGoesWithTheAccountTheThemeTheLanguageOrTheApp() {
        assertEquals("nothing changed", "D2 in view", afterLeavingTheMap { _, _ -> })
        assertNull("another account", afterLeavingTheMap { at, _ -> at.value = Triple(2, false, "en") })
        assertNull("dark", afterLeavingTheMap { at, _ -> at.value = Triple(1, true, "en") })
        assertNull("Chinese", afterLeavingTheMap { at, _ -> at.value = Triple(1, false, "zh") })
        assertNull("the app left", afterLeavingTheMap { _, life -> life.currentState = Lifecycle.State.CREATED })
    }

    private fun inMemory(held: WeakReference<*>): Boolean {
        repeat(20) {
            if (held.get() == null) return false
            System.gc()
            Thread.sleep(10)
        }
        return held.get() != null
    }

    @Test
    fun thePictureShownLeavesMemoryOnceTheLiveMapHasDrawn() = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        val pictures = MapPicture<ByteArray>().apply { keep(look, ByteArray(1 shl 20)) }
        val held = WeakReference(pictures.of(look))
        val live = mutableStateOf(false)
        var isShown = false
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent { isShown = pictures.until(live.value, "the map", look) != null }
        suspend fun turn() =
            repeat(3) {
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }
        turn()
        assertTrue("shown while the map draws", isShown && inMemory(held))
        live.value = true
        turn()
        assertFalse(isShown)
        pictures.drop()
        turn()
        assertFalse("let go", inMemory(held))
        composition.dispose()
        recomposer.cancel()
        running.cancelAndJoin()
    }

    @Test
    fun aPictureGivesWayToTheMapAsItIsWhenTheLimitPassesBeforeTheMapDraws() = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        lateinit var life: LifecycleRegistry
        val phone =
            object : LifecycleOwner {
                override val lifecycle
                    get() = life
            }
        life = LifecycleRegistry.createUnsafe(phone).apply { currentState = Lifecycle.State.RESUMED }
        lateinit var kept: MapPicture<String>
        val back = mutableStateOf(false)
        var seen: String? = null
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides phone) {
                kept = keptMapPicture(1, false, "en", keptMs = 300)
                seen = if (back.value) kept.until(false, "the map", look) else null
            }
        }
        suspend fun turn() =
            repeat(3) {
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }
        turn()
        kept.keep(look, "D2 in view")
        turn()
        back.value = true
        turn()
        assertEquals("D2 in view", seen)
        delay(400)
        turn()
        assertNull("the limit has passed", seen)
        assertFalse(kept.held)
        composition.dispose()
        recomposer.cancel()
        running.cancelAndJoin()
    }

    private val streets = """{"sources": {"protomaps": {"url": "pmtiles://file:///campus.pmtiles"}}}"""
    private val plain = """{"sources": {}}"""

    private class OpenMap(val frames: MutableSharedFlow<MapFrame>, val style: MutableState<String>, val inUse: MutableState<Boolean>) {
        val pictures = MapPicture<String>()
        var ready = 0
        var seen: String? = null
        var hasDrawn = false
        lateinit var turn: suspend () -> Unit

        suspend fun draws(style: String, whole: Boolean = true, draws: Long = 9) {
            frames.emit(MapFrame(style, draws, whole))
            turn()
        }

        suspend fun leaves() {
            inUse.value = false
            turn()
        }
    }

    private fun onMap(style: String, kept: String? = null, then: suspend OpenMap.() -> Unit): Unit = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        val map = OpenMap(MutableSharedFlow(), mutableStateOf(style), mutableStateOf(true))
        val look = { ui.copy(style = map.style.value).look(window) }
        kept?.let { map.pictures.keep(look(), it) }
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent {
            CompositionLocalProvider(LocalTabInUse provides map.inUse.value, LocalTabDrawn provides { map.ready++ }) {
                map.seen = map.pictures.whileDrawing("the map", look(), map.frames, still = { true }, take = { "as left" })
                map.hasDrawn = map.frames.hasDrawn("the map", map.style.value)
            }
        }
        map.turn = {
            repeat(5) {
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }
        }
        map.turn()
        map.then()
        composition.dispose()
        recomposer.cancel()
        running.cancelAndJoin()
    }

    @Test
    fun aMapWithoutStreetsIsNotReadyAndLeavesNoPicture() =
        onMap(plain) {
            draws(plain)
            assertEquals("the last tab stays until the limit", 0, ready)
            leaves()
            assertFalse(pictures.held)
        }

    @Test
    fun aMapSaysItIsLoadingUntilItsLinesAreDrawn() =
        onMap(plain) {
            draws(plain, whole = false, draws = 1)
            assertFalse("only its background", hasDrawn)
            draws(plain, whole = false)
            assertTrue(hasDrawn)
        }

    @Test
    fun aMapWithNoLineOrStopInViewStopsSayingItIsLoadingOnceItIsWhole() {
        for (background in 0L..1L) onMap(plain) {
            draws(plain, whole = false, draws = background)
            assertFalse("more is coming", hasDrawn)
            draws(plain, draws = background)
            assertTrue(hasDrawn)
            assertEquals("the last tab stays until the limit", 0, ready)
            leaves()
            assertFalse(pictures.held)
        }
    }

    @Test
    fun aMapWithStreetsToComeSaysItIsLoadingWhileOnlyItsBackgroundIsDrawn() =
        onMap(plain) {
            style.value = streets
            turn()
            draws(plain, draws = 1)
            assertFalse("a frame of the map before them", hasDrawn)
            draws(streets, draws = 1)
            assertFalse(hasDrawn)
            draws(streets, whole = false)
            assertTrue(hasDrawn)
        }

    @Test
    fun aMapIsReadyOnceItsStreetsAreDrawnAndLeavesAPicture() =
        onMap(streets) {
            draws(streets, whole = false)
            assertEquals(0, ready)
            draws(streets)
            assertEquals(1, ready)
            assertFalse(pictures.held)
            leaves()
            assertEquals("as left", pictures.latest)
        }

    @Test
    fun streetsThatArriveLaterMakeTheMapReady() =
        onMap(plain) {
            draws(plain)
            style.value = streets
            turn()
            draws(plain)
            assertEquals("a frame of the map before them", 0, ready)
            draws(streets)
            assertEquals(1, ready)
            leaves()
            assertTrue(pictures.held)
        }

    @Test
    fun aChangeOfThemeOrLanguageLeavesNoPictureUntilTheMapHasDrawnInIt() {
        val dark = "$streets "
        onMap(streets) {
            draws(streets)
            style.value = dark
            turn()
            leaves()
            assertFalse(pictures.held)
        }
        onMap(streets) {
            draws(streets)
            style.value = dark
            turn()
            draws(dark)
            leaves()
            assertTrue(pictures.held)
        }
    }

    @Test
    fun aKeptPictureIsShownAtOnceAndGoesWhenTheStreetsAreDrawn() =
        onMap(streets, kept = "D2 in view") {
            assertEquals(1 to "D2 in view", ready to seen)
            draws(streets, whole = false)
            assertEquals("D2 in view", seen)
            draws(streets)
            assertNull(seen)
            assertFalse(pictures.held)
        }

    private fun touch(type: PointerEventType, pressed: Boolean, was: Boolean) =
        PointerEvent(
                listOf(
                    PointerInputChange(
                        id = PointerId(1),
                        uptimeMillis = 16,
                        position = Offset(40f, 40f),
                        pressed = pressed,
                        previousUptimeMillis = 0,
                        previousPosition = Offset(20f, 20f),
                        previousPressed = was,
                        isInitiallyConsumed = false,
                    )
                )
            )
            .also { assertEquals(type, it.type) }

    @Test
    fun thePictureTakesEveryTouchOnTheMapUnderIt() {
        val node = TouchesTaken()
        for (event in
            listOf(
                touch(PointerEventType.Press, pressed = true, was = false),
                touch(PointerEventType.Move, pressed = true, was = true),
                touch(PointerEventType.Release, pressed = false, was = true),
            )) {
            node.onPointerEvent(event, PointerEventPass.Initial, window)
            assertFalse("the controls over it have it first", event.changes.any { it.isConsumed })
            node.onPointerEvent(event, PointerEventPass.Main, window)
            assertTrue("${event.type}", event.changes.all { it.isConsumed })
        }
    }

    @Test
    fun aDroppedPictureIsGone() {
        picture.drop()
        assertFalse(picture.held)
        assertNull(picture.of(look))
    }
}
