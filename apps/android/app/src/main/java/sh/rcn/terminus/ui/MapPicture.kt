package sh.rcn.terminus.ui

import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.compose.LifecycleStartEffect
import kotlinx.coroutines.delay
import sh.rcn.terminus.LiveBus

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
