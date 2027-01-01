package sh.rcn.terminus.ui

import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.node.ModifierNodeElement
import androidx.compose.ui.node.PointerInputModifierNode
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.compose.LifecycleStartEffect
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import sh.rcn.terminus.LiveBus
import sh.rcn.terminus.MapFiles

internal data class MapLook(
    val style: String,
    val window: IntSize,
    val selected: String?,
    val sheet: MapSheet?,
    val aim: MapAim?,
    val buses: List<LiveBus>,
    val me: Pair<Double, Double>?,
) {
    fun fits(other: MapLook?) = other != null && style == other.style && window == other.window
}

internal fun MapUi.look(window: IntSize) = style?.let { MapLook(it, window, selected, sheet, aim, buses, me) }

@Stable
internal class MapPicture<T : Any> {
    private var kept by mutableStateOf<Pair<MapLook, T>?>(null)

    val held: Boolean
        get() = kept != null

    val latest: T?
        get() = kept?.second

    fun of(look: MapLook?): T? = kept?.takeIf { it.first == look }?.second

    fun keep(look: MapLook?, image: T?) {
        kept = if (look != null && image != null) look to image else null
    }

    fun drop() {
        kept = null
    }

    companion object {
        const val KEPT_MS = 60_000L
    }
}

@Composable
internal fun <T : Any> MapPicture<T>.until(live: Boolean, map: Any, look: MapLook?): T? {
    val pictured = remember(map) { look }
    val shown = remember(map, this) { of(look) != null }
    return latest.takeIf { shown && !live && look?.fits(pictured) == true }
}

internal data class MapFrame(val style: String?, val draws: Long, val whole: Boolean) {
    val shows
        get() = style != null && draws > BACKGROUND_DRAWS

    val showsStreets
        get() = shows && whole && MapFiles.hasStreets(style.orEmpty())

    val isWholeWithoutStreets
        get() = style != null && whole && !MapFiles.hasStreets(style)

    private companion object {
        const val BACKGROUND_DRAWS = 1L
    }
}

@Composable
internal fun <T : Any> MapPicture<T>.whileDrawing(
    map: Any,
    look: MapLook?,
    frames: Flow<MapFrame>,
    still: () -> Boolean,
    take: () -> T?,
): T? {
    val inUse = LocalTabInUse.current
    val drawn = LocalTabDrawn.current
    val latest by rememberUpdatedState(look)
    val style = look?.style
    var drawnIn by remember(map) { mutableStateOf<String?>(null) }
    val live = style != null && drawnIn == style
    val picture = until(live, map, look)
    LaunchedEffect(map, style) {
        if (of(look) != null) drawn()
        combine(frames, snapshotFlow(still)) { frame, isStill -> isStill && frame.showsStreets && frame.style == style }.first { it }
        repeat(2) { withFrameNanos {} }
        drawnIn = style
        drawn()
    }
    LaunchedEffect(live, inUse) {
        if (!live) return@LaunchedEffect
        if (inUse) drop() else keep(latest, take())
    }
    return picture
}

@Composable
internal fun Flow<MapFrame>.hasDrawn(map: Any, style: String?): Boolean {
    val current by rememberUpdatedState(style)
    var drawn by remember(map) { mutableStateOf(false) }
    LaunchedEffect(map) {
        first { it.shows || it.isWholeWithoutStreets && it.style == current }
        drawn = true
    }
    return drawn
}

internal class TouchesTaken : Modifier.Node(), PointerInputModifierNode {
    override fun onPointerEvent(pointerEvent: PointerEvent, pass: PointerEventPass, bounds: IntSize) {
        if (pass == PointerEventPass.Main) pointerEvent.changes.forEach { it.consume() }
    }

    override fun onCancelPointerInput() {}
}

private object TakesTouches : ModifierNodeElement<TouchesTaken>() {
    override fun create() = TouchesTaken()

    override fun update(node: TouchesTaken) {}

    override fun hashCode() = 1

    override fun equals(other: Any?) = other === this
}

@Composable
internal fun PictureOverMap(picture: ImageBitmap) =
    Image(picture, contentDescription = null, Modifier.fillMaxSize().then(TakesTouches), contentScale = ContentScale.FillBounds)

@Composable
internal fun <T : Any> keptMapPicture(account: Int, dark: Boolean, locales: Any, keptMs: Long = MapPicture.KEPT_MS): MapPicture<T> {
    val picture = remember(account, dark, locales) { MapPicture<T>() }
    LaunchedEffect(picture, picture.held) {
        if (!picture.held) return@LaunchedEffect
        delay(keptMs)
        picture.drop()
    }
    LifecycleStartEffect(picture) { onStopOrDispose { picture.drop() } }
    return picture
}

internal val LocalMapPicture = staticCompositionLocalOf { MapPicture<ImageBitmap>() }

internal fun View.mapSurface(): ImageBitmap? = surface()?.bitmap?.asImageBitmap()

private fun View.surface(): TextureView? =
    when (this) {
        is TextureView -> takeIf { it.isAvailable }
        is ViewGroup -> (0 until childCount).firstNotNullOfOrNull { getChildAt(it).surface() }
        else -> null
    }
