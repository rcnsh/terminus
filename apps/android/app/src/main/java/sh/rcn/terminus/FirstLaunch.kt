package sh.rcn.terminus

import android.content.SharedPreferences
import androidx.core.content.edit

internal object FirstLaunch {
    private const val KEY = "first_launch_over"

    fun opens(prefs: SharedPreferences, onWelcome: Boolean): Boolean {
        val over = prefs.getBoolean(KEY, false)
        if (!over) prefs.edit { putBoolean(KEY, true) }
        return onWelcome && !over
    }
}
