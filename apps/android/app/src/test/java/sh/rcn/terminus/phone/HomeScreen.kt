@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")

package sh.rcn.terminus.phone

import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.AndroidResourceImageProvider
import androidx.glance.Applier
import androidx.glance.Emittable
import androidx.glance.EmittableImage
import androidx.glance.EmittableWithChildren
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.LocalState
import androidx.glance.TintColorFilterParams
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.RemoteViewsRoot
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.semantics.SemanticsModifier
import androidx.glance.semantics.SemanticsProperties
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.EmittableText
import androidx.glance.unit.ColorProvider
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.coroutines.EmptyCoroutineContext
import sh.rcn.terminus.Store
import sh.rcn.terminus.widget.BaseWidget
import sh.rcn.terminus.widget.LocalClock
import sh.rcn.terminus.widget.LocalHasSky
import sh.rcn.terminus.widget.LocalTextRoom
import sh.rcn.terminus.widget.NearbyWidget
import sh.rcn.terminus.widget.updateWidget

internal class Drawn(private val all: List<Emittable>) {
    val texts = all.filterIsInstance<EmittableText>()
    val words = texts.map { it.text }
    val spoken = all.firstNotNullOfOrNull { said(it.modifier) }
    val said = all.mapNotNull { said(it.modifier) }

    fun icon(id: Int): ColorProvider? =
        all.filterIsInstance<EmittableImage>()
            .firstOrNull { (it.provider as? AndroidResourceImageProvider)?.resId == id }
            ?.let { (it.colorFilterParams as TintColorFilterParams).colorProvider }

    private fun said(modifier: GlanceModifier): String? =
        modifier
            .foldIn<SemanticsModifier?>(null) { found, m -> m as? SemanticsModifier ?: found }
            ?.configuration
            ?.getOrNull(SemanticsProperties.ContentDescription)
            ?.joinToString(" ")
}

internal fun drawnBy(phone: Context, font: Float, widget: @Composable () -> Unit): Drawn {
    val root = RemoteViewsRoot(50)
    val drawn = Composition(Applier(root), Recomposer(EmptyCoroutineContext))
    drawn.setContent {
        CompositionLocalProvider(
            LocalContext provides phone,
            LocalTextRoom provides estimatedRoom(font),
            LocalHasSky provides false,
            LocalClock provides { _, ms -> "%tR".format(Instant.ofEpochMilli(ms).atZone(ZoneId.of("Asia/Singapore"))) },
            content = widget,
        )
    }
    fun read(e: Emittable): List<Emittable> = listOf(e) + (e as? EmittableWithChildren)?.children.orEmpty().flatMap(::read)
    return Drawn(read(root)).also { drawn.dispose() }
}

private class Shown(private val app: App) : ContextWrapper(app) {
    override fun getApplicationContext(): Context = app

    @Suppress("DEPRECATION")
    override fun getResources() =
        object : Resources(null, null, null) {
            override fun getConfiguration() = Configuration()
        }
}

internal class HomeScreen(private val app: App, private vararg val widgets: Pair<GlanceAppWidget, GlanceId>) {
    class Redraw(val id: GlanceId, val drawn: Drawn, val asking: Int)

    val redraws = CopyOnWriteArrayList<Redraw>()

    fun last(id: GlanceId) = redraws.last { it.id == id }.drawn

    suspend fun draw(id: GlanceId, w: Float = 373f, h: Float = 220f): Drawn {
        val state = getAppWidgetState(app, PreferencesGlanceStateDefinition, id)
        val widget = widgets.first { it.second == id }.first
        val content = if (widget is BaseWidget) widget.drawing(Store(app), 1) else (widget as NearbyWidget).drawing(Store(app), 1)
        return drawnBy(Shown(app), 1f) {
            CompositionLocalProvider(LocalSize provides DpSize(w.dp, h.dp), LocalState provides state, content = content)
        }
    }

    fun use(test: HomeScreen.() -> Unit) {
        val real = updateWidget
        GlanceAppWidgetManager.onHomeScreen = widgets.groupBy({ it.first.javaClass }, { it.second })
        var failure: Throwable? = null
        updateWidget = { _, _, id ->
            runCatching { Redraw(id, draw(id), Net.open().size) }.onSuccess { redraws += it }.onFailure { failure = failure ?: it }
        }
        try {
            runCatching { test() }.onFailure { failure = failure ?: it }
            failure?.let { throw it }
        } finally {
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            updateWidget = real
            GlanceAppWidgetManager.onHomeScreen = emptyMap()
        }
    }
}
