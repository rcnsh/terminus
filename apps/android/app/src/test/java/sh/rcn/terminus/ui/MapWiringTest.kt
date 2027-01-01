package sh.rcn.terminus.ui

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.currentComposer
import androidx.compose.runtime.tooling.CompositionData
import androidx.compose.runtime.tooling.CompositionGroup
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import java.lang.reflect.Proxy
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Board
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.ServerClock

class MapWiringTest {
    private class NoApplier : AbstractApplier<Any>(Any()) {
        override fun insertTopDown(index: Int, instance: Any) {}

        override fun insertBottomUp(index: Int, instance: Any) {}

        override fun remove(index: Int, count: Int) {}

        override fun move(from: Int, to: Int, count: Int) {}

        override fun onClear() {}
    }

    private val touch =
        object : ViewConfiguration {
            override val longPressTimeoutMillis = 500L
            override val doubleTapTimeoutMillis = 300L
            override val doubleTapMinTimeMillis = 40L
            override val touchSlop = 8f
        }

    private fun composed(content: @Composable () -> Unit): List<Any?> = runBlocking {
        lateinit var data: CompositionData
        val recomposer = Recomposer(coroutineContext + BroadcastFrameClock())
        val composition = Composition(NoApplier(), recomposer)
        composition.setContent {
            data = currentComposer.compositionData
            CompositionLocalProvider(
                LocalDensity provides Density(1f),
                LocalLayoutDirection provides LayoutDirection.Ltr,
                LocalViewConfiguration provides touch,
                content = content,
            )
        }
        val held = data.compositionGroups.flatMap { it.all() }
        composition.dispose()
        recomposer.cancel()
        held
    }

    private fun CompositionGroup.all(): List<Any?> = data.toList() + compositionGroups.flatMap { it.all() }

    @Test
    fun theTimesInAStopsSheetAgeWithTheAnswer() {
        val got = ServerClock.now() - 60_000
        val ui = MapUi(board = Board("COM3", "COM 3", null, true, listOf(BoardRow("D2", 180, "live")), null, gotMs = got))
        var row: BoardRow? = null
        composed { Aged(ui) { row = it.board?.rows?.single() } }
        assertEquals("stale", row?.quality)
        assertEquals(120, row?.etaS)
    }

    @Test
    fun theCountOverAStopsNameIsNotDrawnOnTheMap() {
        val cover = MapCover()
        val held = composed { GivingWay(cover, MapUi(busStatus = BusStatus.Running(3)), { null }) {} }
        val modifiers = held.filterIsInstance<Modifier>().flatMap { it.foldIn(emptyList<Modifier.Element>()) { all, one -> all + one } }
        val drawing = modifiers.filterIsInstance<ModifierNodeElement<*>>().map { it.create() }.filterIsInstance<DrawModifierNode>()
        fun drawn(): Boolean {
            var times = 0
            val scope =
                Proxy.newProxyInstance(javaClass.classLoader, arrayOf(ContentDrawScope::class.java)) { _, method, _ ->
                    if (method.name == "drawContent") times++
                    null
                } as ContentDrawScope
            for (node in drawing) with(node) { scope.draw() }
            return times == 1
        }
        assertEquals(true, drawn())
        cover.aside = 72.0 to 5.0
        assertEquals(false, drawn())
    }

    @Test
    fun theMapUnderAKeptPictureGetsNoTouches() {
        val picture =
            Proxy.newProxyInstance(javaClass.classLoader, arrayOf(ImageBitmap::class.java)) { _, method, _ ->
                if (method.returnType == Int::class.java) 1 else null
            } as ImageBitmap
        val held = composed { PictureOverMap(picture) }
        val modifiers = held.filterIsInstance<Modifier>().flatMap { it.foldIn(emptyList<Modifier.Element>()) { all, one -> all + one } }
        assertTrue(modifiers.filterIsInstance<ModifierNodeElement<*>>().any { it.create() is TouchesTaken })
    }
}
