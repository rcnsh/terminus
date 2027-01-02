package android.appwidget

import android.content.ComponentName
import android.content.Context
import android.os.Bundle

class AppWidgetManager private constructor() {
    fun getAppWidgetOptions(@Suppress("UNUSED_PARAMETER") id: Int): Bundle = Bundle()

    fun getAppWidgetIds(@Suppress("UNUSED_PARAMETER") provider: ComponentName): IntArray = IntArray(0)

    companion object {
        private val only = AppWidgetManager()

        @JvmStatic fun getInstance(@Suppress("UNUSED_PARAMETER") context: Context): AppWidgetManager = only
    }
}
