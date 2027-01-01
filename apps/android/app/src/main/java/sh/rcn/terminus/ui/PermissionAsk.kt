package sh.rcn.terminus.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.edit
import androidx.lifecycle.compose.LifecycleResumeEffect
import sh.rcn.terminus.terminusPrefs

internal class PermissionAsk(private val isBlocked: () -> Boolean, val ask: () -> Unit, val recheck: () -> Unit) {
    val blocked: Boolean
        get() = isBlocked()
}

internal data class PermissionDialog(
    val asking: Boolean = false,
    val rationaleBefore: Boolean = false,
    val shown: Boolean = false,
    val unanswered: Boolean = false,
    val blocked: Boolean = false,
) {
    val confirmedBlocked: Boolean
        get() = blocked && (!shown || rationaleBefore)

    fun rechecked(allowed: Boolean, rationale: Boolean, known: Boolean): PermissionDialog =
        if (asking) this else copy(blocked = !allowed && !rationale && (known || (blocked && !confirmedBlocked)))

    fun asked(rationale: Boolean) = copy(asking = true, rationaleBefore = rationale, shown = false)

    fun paused() = if (asking) copy(shown = true) else this

    fun answered(allowed: Boolean, rationale: Boolean): PermissionDialog {
        val silent = !allowed && !rationale
        return copy(asking = false, unanswered = silent, blocked = silent && (!shown || rationaleBefore || unanswered))
    }

    companion object {
        val Saver: Saver<PermissionDialog, Any> =
            Saver(
                save = { d -> listOf(d.asking, d.rationaleBefore, d.shown, d.unanswered, d.blocked) },
                restore = { saved ->
                    val (asking, rationaleBefore, shown, unanswered, blocked) = (saved as List<*>).map { it as Boolean }
                    PermissionDialog(asking, rationaleBefore, shown, unanswered, blocked)
                },
            )
    }
}

@Composable
internal fun rememberPermissionAsk(
    permissions: List<String>,
    blockedKey: String,
    isAllowed: () -> Boolean,
    onAnswered: () -> Unit,
): PermissionAsk {
    val ctx = LocalContext.current
    val prefs = remember(ctx) { terminusPrefs(ctx) }
    val allowed by rememberUpdatedState(isAllowed)
    val answered by rememberUpdatedState(onAnswered)
    var dialog by rememberSaveable(stateSaver = PermissionDialog.Saver) { mutableStateOf(PermissionDialog()) }
    val activity = ctx as? android.app.Activity
    val rationale = { activity?.shouldShowRequestPermissionRationale(permissions.first()) == true }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            dialog = dialog.answered(allowed(), rationale())
            prefs.edit { putBoolean(blockedKey, dialog.confirmedBlocked) }
            answered()
        }
    LifecycleResumeEffect(Unit) { onPauseOrDispose { dialog = dialog.paused() } }
    return PermissionAsk(
        isBlocked = { dialog.blocked },
        ask = {
            dialog = dialog.asked(rationale())
            launcher.launch(permissions.toTypedArray())
        },
        recheck = {
            val known = prefs.getBoolean(blockedKey, false)
            val explain = rationale()
            if (known && (allowed() || explain)) prefs.edit { remove(blockedKey) }
            dialog = dialog.rechecked(allowed(), explain, known)
        },
    )
}
