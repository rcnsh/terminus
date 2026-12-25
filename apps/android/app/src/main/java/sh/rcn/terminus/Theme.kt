package sh.rcn.terminus

import android.app.UiModeManager
import android.content.Context
import androidx.core.content.edit

object Theme {
    const val AUTO = "auto"
    const val LIGHT = "light"
    const val DARK = "dark"

    internal const val KEY = "theme"

    fun pref(ctx: Context): String = terminusPrefs(ctx).getString(KEY, AUTO) ?: AUTO

    fun set(ctx: Context, pref: String) {
        terminusPrefs(ctx).edit { putString(KEY, pref) }
        ctx.getSystemService(UiModeManager::class.java)
            ?.setApplicationNightMode(
                when (pref) {
                    LIGHT -> UiModeManager.MODE_NIGHT_NO
                    DARK -> UiModeManager.MODE_NIGHT_YES
                    else -> UiModeManager.MODE_NIGHT_AUTO
                }
            )
    }
}
