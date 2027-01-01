package sh.rcn.terminus.ui

import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.util.lerp
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

@Stable
internal class TabLayer(val tab: Tab, ready: Boolean, alpha: Float) {
    var alpha by mutableFloatStateOf(alpha)
        internal set

    var ready by mutableStateOf(ready)
        private set

    val visible = derivedStateOf { this.alpha > 0f }

    fun drawn() {
        ready = true
    }
}

@Stable
internal class TabLayers(first: Tab, private val waits: (Tab) -> Boolean = { it == Tab.Map }) {
    var picked by mutableStateOf(TabLayer(first, ready = true, alpha = 1f))
        private set

    var stack by mutableStateOf(listOf(picked))
        private set

    fun pick(tab: Tab) {
        if (picked.tab == tab) return
        val seen = stack.filter { it.alpha > 0f }
        val back = seen.firstOrNull { it.tab == tab }
        picked = back ?: TabLayer(tab, ready = !waits(tab), alpha = 0f)
        stack = if (back == null) seen + picked else seen
    }

    fun inUse(layer: TabLayer) = layer === picked && layer.ready

    suspend fun play(still: Boolean) {
        val to = picked
        withTimeoutOrNull(READY_WAIT_MS) { snapshotFlow { to.ready }.first { it } }
        to.drawn()
        val layers = stack
        if (!still && layers.size > 1) {
            val from = layers.map { it.alpha }
            val at = layers.indexOf(to)
            animate(0f, 1f, animationSpec = tween(FADE_MS, easing = LinearOutSlowInEasing)) { p, _ ->
                for (i in at..layers.lastIndex) layers[i].alpha = lerp(from[i], if (i == at) 1f else 0f, p)
            }
        }
        to.alpha = 1f
        stack = listOf(to)
    }

    companion object {
        const val FADE_MS = 150
        const val READY_WAIT_MS = 600L
    }
}

private const val BARELY = 0.004f

internal val LocalTabDrawn = staticCompositionLocalOf<() -> Unit> { {} }

@Composable
internal fun TabLayers.Each(content: @Composable (TabLayer) -> Unit) {
    for (layer in stack) key(layer.tab) { content(layer) }
}

@Composable
internal fun TabLayered(tab: Tab, still: Boolean, content: @Composable (Tab) -> Unit) {
    val layers = remember { TabLayers(tab) }
    layers.pick(tab)
    LaunchedEffect(layers.picked, still) { layers.play(still) }
    val page = MaterialTheme.colorScheme.background
    Box(Modifier.fillMaxSize()) {
        layers.Each { layer ->
            Box(
                Modifier.fillMaxSize()
                    .graphicsLayer { alpha = layer.alpha.coerceAtLeast(BARELY) }
                    .background(page)
                    .inert(!layers.inUse(layer))
            ) {
                CompositionLocalProvider(
                    LocalFadedIn provides layer.visible,
                    LocalTabCurrent provides (layer === layers.picked),
                    LocalTabDrawn provides layer::drawn,
                ) {
                    content(layer.tab)
                }
            }
        }
    }
}
