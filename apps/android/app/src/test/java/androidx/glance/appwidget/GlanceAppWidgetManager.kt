package androidx.glance.appwidget

import android.content.Context
import androidx.glance.GlanceId

class GlanceAppWidgetManager(@Suppress("UNUSED_PARAMETER") context: Context) {
    suspend fun <T : GlanceAppWidget> getGlanceIds(provider: Class<T>): List<GlanceId> {
        return emptyList<GlanceId>().also { provider.name }
    }
}
