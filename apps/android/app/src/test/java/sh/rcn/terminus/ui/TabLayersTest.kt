package sh.rcn.terminus.ui

import androidx.activity.OnBackPressedDispatcher
import androidx.activity.OnBackPressedDispatcherOwner
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.HostDefaultKey
import androidx.compose.runtime.HostDefaultProvider
import androidx.compose.runtime.LocalHostDefaultProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlin.random.Random
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class TabLayersTest {
    private class Screen(first: Tab = Tab.Now, private val still: Boolean = false) {
        val layers = TabLayers(first)
        private val clock = BroadcastFrameClock()
        private var now = 0L
        private var playing: Job? = null

        fun run(steps: suspend Screen.() -> Unit): Unit = runBlocking {
            scope = this
            steps()
            playing?.cancelAndJoin()
            Unit
        }

        private lateinit var scope: kotlinx.coroutines.CoroutineScope

        suspend fun tap(tab: Tab) {
            playing?.cancelAndJoin()
            layers.pick(tab)
            playing = scope.launch(clock, CoroutineStart.UNDISPATCHED) { layers.play(still) }
            settle()
        }

        suspend fun frames(ms: Int) {
            repeat(ms / 16) {
                now += 16_000_000
                clock.sendFrame(now)
                settle()
                check()
            }
        }

        private suspend fun settle() {
            Snapshot.sendApplyNotifications()
            repeat(5) { yield() }
        }

        suspend fun mapDraws() {
            layers.stack.single { it.tab == Tab.Map }.drawn()
            settle()
        }

        val look
            get() = layers.stack.map { it.tab to it.alpha }

        fun check() {
            assertEquals("the lowest screen covers the page: $look", 1f, layers.stack.first().alpha)
            val built = layers.unseen + layers.stack
            assertEquals("each tab is there once: $look", built.size, built.distinctBy { it.tab }.size)
            assertTrue("one screen in use at most", layers.stack.count(layers::inUse) <= 1)
            assertTrue("two screens seen at most: $look", look.size <= 2)
            assertTrue("no map before it has drawn: $look", layers.stack.all { it.ready || it.alpha == 0f })
        }
    }

    @Test
    fun theScreenLeftStaysWholeWhileTheNextFadesInOverIt() =
        Screen().run {
            tap(Tab.Buses)
            frames(100)
            assertEquals(listOf(Tab.Now, Tab.Buses), layers.stack.map { it.tab })
            assertTrue(look.toString(), layers.stack.last().alpha in 0.3f..0.99f)
            frames(200)
            assertEquals(listOf(Tab.Buses to 1f), look)
        }

    @Test
    fun onlyTheSelectedTabIsInUse() =
        Screen().run {
            val now = layers.picked
            tap(Tab.Settings)
            frames(48)
            assertFalse(layers.inUse(now))
            assertTrue(layers.inUse(layers.stack.single { it.tab == Tab.Settings }))
        }

    @Test
    fun aQuickSecondTapCarriesOnFromWhatIsSeen() =
        Screen().run {
            tap(Tab.Buses)
            frames(64)
            tap(Tab.Settings)
            assertEquals("the screen that was coming is whole at once", listOf(Tab.Buses to 1f, Tab.Settings to 0f), look)
            frames(48)
            assertEquals(1f, layers.stack.first().alpha)
            frames(200)
            assertEquals(listOf(Tab.Settings to 1f), look)
        }

    @Test
    fun aScreenOnItsWayOutComesBackFromWhereItWas() =
        Screen().run {
            tap(Tab.Buses)
            frames(96)
            val buses = layers.picked
            tap(Tab.Now)
            frames(32)
            val left = buses.alpha
            tap(Tab.Buses)
            assertSame(buses, layers.picked)
            assertEquals(listOf(Tab.Now to 1f, Tab.Buses to left), look)
            frames(200)
            assertEquals(listOf(Tab.Buses to 1f), look)
        }

    @Test
    fun aScreenNoLongerSeenIsTakenApartOnlyOnceTheChangeIsOver() =
        Screen(Tab.Map).run {
            val map = layers.picked
            tap(Tab.Buses)
            frames(64)
            tap(Tab.Settings)
            assertEquals(listOf(map), layers.unseen)
            while (layers.stack.size > 1) {
                assertTrue(map in layers.unseen)
                frames(16)
            }
            assertTrue("a frame without it is drawn first", map in layers.unseen)
            frames(32)
            assertEquals(emptyList<TabLayer>(), layers.unseen)
        }

    @Test
    fun aScreenTappedAgainBeforeTheChangeIsOverIsReused() =
        Screen().run {
            val now = layers.picked
            tap(Tab.Buses)
            frames(64)
            tap(Tab.Settings)
            tap(Tab.Now)
            assertSame(now, layers.picked)
            assertEquals(listOf(Tab.Settings to 1f, Tab.Now to 0f), look)
        }

    @Test
    fun goingBackFromAMapThatHasNotDrawnLeavesNoMapBehind() =
        Screen().run {
            val now = layers.picked
            tap(Tab.Map)
            frames(64)
            tap(Tab.Now)
            assertSame(now, layers.picked)
            assertEquals(listOf(Tab.Now to 1f), look)
        }

    @Test
    fun goingBackMidwayUncoversTheSameScreen() =
        Screen().run {
            val now = layers.picked
            tap(Tab.Buses)
            frames(64)
            val half = layers.stack.last().alpha
            tap(Tab.Now)
            assertSame(now, layers.picked)
            frames(32)
            assertTrue(look.toString(), layers.stack.last().alpha < half)
            frames(200)
            assertEquals(listOf(Tab.Now to 1f), look)
        }

    @Test
    fun theLastScreenStaysUntilTheMapHasDrawn() =
        Screen().run {
            tap(Tab.Map)
            frames(160)
            assertEquals(listOf(Tab.Now to 1f, Tab.Map to 0f), look)
            assertEquals("neither takes taps", 0, layers.stack.count(layers::inUse))
            mapDraws()
            frames(64)
            assertTrue(look.toString(), layers.stack.last().alpha > 0f)
            frames(200)
            assertEquals(listOf(Tab.Map to 1f), look)
        }

    @Test
    fun aMapPassedThroughBeforeItDrewIsLetGo() =
        Screen().run {
            tap(Tab.Map)
            frames(64)
            tap(Tab.Settings)
            assertEquals(listOf(Tab.Now, Tab.Settings), layers.stack.map { it.tab })
        }

    @Test
    fun withReducedMotionTheNextScreenReplacesTheLastAtOnce() =
        Screen(still = true).run {
            tap(Tab.Buses)
            assertEquals(listOf(Tab.Buses to 1f), look)
            tap(Tab.Map)
            assertEquals(listOf(Tab.Buses to 1f, Tab.Map to 0f), look)
            mapDraws()
            assertEquals(listOf(Tab.Map to 1f), look)
        }

    @Test
    fun theTabTappedAgainChangesNothing() =
        Screen(Tab.Map).run {
            val map = layers.picked
            layers.pick(Tab.Map)
            assertSame(map, layers.picked)
            assertTrue("a tab the app opens on is ready", layers.inUse(map))
        }

    @Test
    fun whileTheMapGetsReadyTheScreenStillSeenIsInFrontAndNoneIsInUse() =
        Screen(Tab.Buses).run {
            val buses = layers.picked
            tap(Tab.Map)
            frames(160)
            assertSame(buses, layers.front)
            assertEquals(listOf(false, false), layers.stack.map(layers::inUse))
            mapDraws()
            assertSame(layers.picked, layers.front)
            assertTrue(layers.inUse(layers.picked))
        }

    @Test
    fun aMapThatNeverDrawsTakesOverAtTheLimit() =
        Screen().run {
            tap(Tab.Map)
            delay(TabLayers.READY_WAIT_MS - 200)
            frames(32)
            assertEquals(listOf(Tab.Now to 1f, Tab.Map to 0f), look)
            delay(400)
            frames(200)
            assertEquals(listOf(Tab.Map to 1f), look)
            assertTrue(layers.inUse(layers.picked))
        }

    @Test
    fun backWhileTheMapGetsReadyLeavesItsSheetAloneAndReturnsToTheScreenStillSeen() = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        var trail by mutableStateOf(TabTrail().to(Tab.Buses))
        val layers = TabLayers(Tab.Buses)
        val closed = mutableListOf<Tab>()
        var sheet by mutableStateOf<MapSheet?>(MapSheet.Stop("UTOWN"))
        val nothingElse =
            object : HostDefaultProvider {
                @Suppress("UNCHECKED_CAST") override fun <T> getHostDefault(key: HostDefaultKey<T>): T = null as T
            }
        val phone =
            object : OnBackPressedDispatcherOwner {
                override val lifecycle = LifecycleRegistry.createUnsafe(this).apply { currentState = Lifecycle.State.RESUMED }
                override val onBackPressedDispatcher = OnBackPressedDispatcher {}
            }
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent {
            CompositionLocalProvider(
                LocalHostDefaultProvider provides nothingElse,
                LocalOnBackPressedDispatcherOwner provides phone,
                LocalLifecycleOwner provides phone,
            ) {
                BackHandler { trail = trail.back() }
                layers.Each { layer ->
                    if (layer.tab == Tab.Map)
                        SheetBack(sheet) {
                            closed += layer.tab
                            sheet = null
                        }
                }
            }
        }
        suspend fun settle() =
            repeat(3) {
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
            }
        suspend fun goTo(tab: Tab) {
            trail = trail.to(tab)
            layers.pick(tab)
            settle()
        }
        suspend fun back() {
            phone.onBackPressedDispatcher.onBackPressed()
            settle()
        }
        settle()
        goTo(Tab.Map)
        back()
        assertEquals("nothing unseen is closed", emptyList<Tab>(), closed)
        assertEquals("the tab still seen", Tab.Buses, trail.tab)
        goTo(Tab.Buses)
        goTo(Tab.Map)
        layers.picked.drawn()
        settle()
        back()
        assertEquals("the map has the screen", listOf(Tab.Map), closed)
        assertEquals(Tab.Map, trail.tab)
        back()
        assertEquals("its sheet is closed", listOf(Tab.Map), closed)
        assertEquals(Tab.Buses, trail.tab)
        composition.dispose()
        recomposer.cancel()
        running.cancelAndJoin()
    }

    private class NoApplier : AbstractApplier<Any>(Any()) {
        override fun insertTopDown(index: Int, instance: Any) {}

        override fun insertBottomUp(index: Int, instance: Any) {}

        override fun remove(index: Int, count: Int) {}

        override fun move(from: Int, to: Int, count: Int) {}

        override fun onClear() {}
    }

    @Test
    fun aPageOpenedInATabIsStillOpenOnComingBack() = runBlocking {
        val clock = BroadcastFrameClock()
        val recomposer = Recomposer(coroutineContext + clock)
        val running = launch(clock, CoroutineStart.UNDISPATCHED) { recomposer.runRecomposeAndApplyChanges() }
        val layers = TabLayers(Tab.Settings)
        val pages = mutableMapOf<Tab, MutableState<String>>()
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent {
            val saved = rememberSaveableStateHolder()
            layers.Each { layer ->
                saved.SaveableStateProvider(layer.tab.name) { pages[layer.tab] = rememberSaveable { mutableStateOf("list") } }
            }
        }
        suspend fun goTo(tab: Tab) {
            layers.pick(tab)
            launch(clock, CoroutineStart.UNDISPATCHED) { layers.play(still = true) }
            Snapshot.sendApplyNotifications()
            repeat(5) { yield() }
            repeat(3) {
                clock.sendFrame(it * 16_000_000L)
                repeat(5) { yield() }
                Snapshot.sendApplyNotifications()
                repeat(5) { yield() }
            }
        }
        pages.getValue(Tab.Settings).value = "Devices"
        goTo(Tab.Now)
        pages.remove(Tab.Settings)
        goTo(Tab.Settings)
        val open = pages.getValue(Tab.Settings).value
        composition.dispose()
        recomposer.cancel()
        running.cancelAndJoin()
        assertEquals("Devices", open)
    }

    @Test
    fun noRunOfTapsAtAnyGapLeavesThePageEmptyOrShowsThreeScreens() {
        for (seed in 0 until 400) {
            val random = Random(seed)
            val longest = listOf(17, 33, 65, 129, 241, 801)[seed % 6]
            Screen(Tab.entries.random(random), still = seed % 5 == 0).run {
                repeat(15) {
                    tap(Tab.entries.random(random))
                    check()
                    frames(random.nextInt(0, longest))
                    if (random.nextBoolean()) layers.stack.find { it.tab == Tab.Map }?.drawn()
                }
                layers.picked.drawn()
                frames(400)
                assertEquals(listOf(layers.picked), layers.stack)
                assertEquals(emptyList<TabLayer>(), layers.unseen)
            }
        }
    }
}
