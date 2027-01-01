package sh.rcn.terminus.ui

import android.app.Activity
import android.content.Context
import android.os.Build
import androidx.activity.compose.ManagedActivityResultLauncher
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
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

private const val UNANSWERED_BEFORE_SETTINGS = 2

internal interface PromptHost {
    val sdk: Int
    var knownBlocked: Boolean

    fun allowed(): Boolean

    fun explains(): Boolean

    fun launch()
}

internal class PermissionAsk(private val host: PromptHost, dialog: MutableState<PermissionDialog> = mutableStateOf(PermissionDialog())) {
    private var dialog by dialog
    private var explained by mutableStateOf(host.explains())

    val asking: Boolean
        get() = dialog.asking

    val blocked: Boolean
        get() = dialog.blocked

    val refused: Boolean
        get() = dialog.blocked || explained

    val offersSettings: Boolean
        get() = host.sdk < Build.VERSION_CODES.BAKLAVA && !dialog.blocked && dialog.unanswered >= UNANSWERED_BEFORE_SETTINGS

    fun ask() {
        if (dialog.asking) return
        dialog = dialog.asked(host.explains())
        host.launch()
    }

    fun paused() {
        dialog = dialog.paused()
    }

    fun resumed() {
        if (dialog.asking) dialog = dialog.ended()
    }

    fun answered(result: Map<String, Boolean>): Boolean {
        if (result.isEmpty()) {
            dialog = dialog.ended()
            return false
        }
        explained = host.explains()
        dialog = dialog.answered(host.allowed(), explained)
        host.knownBlocked = dialog.blocked
        return true
    }

    fun recheck() {
        val known = host.knownBlocked
        val allowed = host.allowed()
        explained = host.explains()
        if (known && (allowed || explained)) host.knownBlocked = false
        dialog = dialog.rechecked(allowed, explained, known)
    }

    fun left() {
        dialog = dialog.copy(unanswered = 0)
    }
}

internal data class PermissionDialog(
    val asking: Boolean = false,
    val rationaleBefore: Boolean = false,
    val shown: Boolean = false,
    val blocked: Boolean = false,
    val unanswered: Int = 0,
) {
    fun rechecked(allowed: Boolean, rationale: Boolean, known: Boolean): PermissionDialog =
        if (asking) this else copy(blocked = !allowed && !rationale && known, unanswered = if (allowed || rationale) 0 else unanswered)

    fun asked(rationale: Boolean) = copy(asking = true, rationaleBefore = rationale, shown = false)

    fun paused() = if (asking) copy(shown = true) else this

    fun ended() = copy(asking = false)

    fun answered(allowed: Boolean, rationale: Boolean): PermissionDialog {
        val silent = !allowed && !rationale
        return copy(
            asking = false,
            blocked = silent && (!shown || rationaleBefore),
            unanswered = if (silent && shown && !rationaleBefore) unanswered + 1 else 0,
        )
    }

    companion object {
        val Saver: Saver<PermissionDialog, Any> =
            Saver(
                save = { d -> listOf(d.asking, d.rationaleBefore, d.shown, d.blocked) },
                restore = { saved ->
                    val (asking, rationaleBefore, shown, blocked) = (saved as List<*>).map { it as Boolean }
                    PermissionDialog(asking, rationaleBefore, shown, blocked)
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
    val allowed by rememberUpdatedState(isAllowed)
    lateinit var prompt: PermissionAsk
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            if (prompt.answered(it)) onAnswered()
        }
    prompt = rememberPermissionAsk(remember(ctx) { AndroidPrompt(ctx, permissions, blockedKey, { allowed() }, launcher) })
    return prompt
}

@Composable
internal fun rememberPermissionAsk(host: PromptHost): PermissionAsk {
    val dialog =
        rememberSaveable(stateSaver = PermissionDialog.Saver) {
            mutableStateOf(PermissionDialog().rechecked(host.allowed(), host.explains(), host.knownBlocked))
        }
    val prompt = remember(host, dialog) { PermissionAsk(host, dialog) }
    LifecycleResumeEffect(prompt) {
        prompt.resumed()
        onPauseOrDispose { prompt.paused() }
    }
    return prompt
}

private class AndroidPrompt(
    private val ctx: Context,
    private val permissions: List<String>,
    private val blockedKey: String,
    private val isAllowed: () -> Boolean,
    private val launcher: ManagedActivityResultLauncher<Array<String>, Map<String, Boolean>>,
) : PromptHost {
    private val prefs = terminusPrefs(ctx)
    override val sdk = Build.VERSION.SDK_INT
    override var knownBlocked: Boolean
        get() = prefs.getBoolean(blockedKey, false)
        set(value) = prefs.edit { if (value) putBoolean(blockedKey, true) else remove(blockedKey) }

    override fun allowed() = isAllowed()

    override fun explains() = (ctx as? Activity)?.shouldShowRequestPermissionRationale(permissions.first()) == true

    override fun launch() = launcher.launch(permissions.toTypedArray())
}
