package androidx.glance.appwidget

import android.content.Context
import androidx.glance.GlanceId

class GlanceAppWidgetManager(@Suppress("UNUSED_PARAMETER") context: Context) {
    suspend fun <T : GlanceAppWidget> getGlanceIds(provider: Class<T>): List<GlanceId> = onHomeScreen[provider].orEmpty()

    fun getAppWidgetId(glanceId: GlanceId): Int = onHomeScreen.values.flatten().indexOf(glanceId)

    companion object {
        @Volatile var onHomeScreen: Map<Class<*>, List<GlanceId>> = emptyMap()
    }
}
