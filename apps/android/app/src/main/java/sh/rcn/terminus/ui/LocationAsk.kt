package sh.rcn.terminus.ui

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.content.edit
import androidx.lifecycle.compose.LifecycleResumeEffect
import sh.rcn.terminus.Locator
import sh.rcn.terminus.R
import sh.rcn.terminus.terminusPrefs

private const val LOCATION_BLOCKED = "location_blocked"

internal class LocationAsk(
    val allowed: Boolean,
    val precise: Boolean,
    val blocked: Boolean,
    val ask: () -> Unit,
    val openSettings: () -> Unit,
    val recheck: () -> Unit,
)

internal data class LocationDialog(
    val asking: Boolean = false,
    val rationaleBefore: Boolean = false,
    val shown: Boolean = false,
    val unanswered: Boolean = false,
    val blocked: Boolean = false,
) {
    val confirmedBlocked: Boolean
        get() = blocked && (!shown || rationaleBefore)

    fun rechecked(allowed: Boolean, rationale: Boolean, known: Boolean): LocationDialog =
        if (asking) this else copy(blocked = !allowed && !rationale && (known || (blocked && !confirmedBlocked)))

    fun asked(rationale: Boolean) = copy(asking = true, rationaleBefore = rationale, shown = false)

    fun paused() = if (asking) copy(shown = true) else this

    fun answered(allowed: Boolean, rationale: Boolean): LocationDialog {
        val silent = !allowed && !rationale
        return copy(asking = false, unanswered = silent, blocked = silent && (!shown || rationaleBefore || unanswered))
    }

    companion object {
        val Saver: Saver<LocationDialog, Any> =
            Saver(
                save = { d -> listOf(d.asking, d.rationaleBefore, d.shown, d.unanswered, d.blocked) },
                restore = { saved ->
                    val (asking, rationaleBefore, shown, unanswered, blocked) = (saved as List<*>).map { it as Boolean }
                    LocationDialog(asking, rationaleBefore, shown, unanswered, blocked)
                },
            )
    }
}

@Composable
internal fun rememberLocationAsk(onAnswered: (allowed: Boolean) -> Unit): LocationAsk {
    val ctx = LocalContext.current
    val prefs = remember(ctx) { terminusPrefs(ctx) }
    val answered by rememberUpdatedState(onAnswered)
    var allowed by remember { mutableStateOf(Locator.hasForeground(ctx)) }
    var precise by remember { mutableStateOf(Locator.hasPrecise(ctx)) }
    var dialog by rememberSaveable(stateSaver = LocationDialog.Saver) { mutableStateOf(LocationDialog()) }
    val activity = ctx as? android.app.Activity
    val rationale = { activity?.shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION) == true }
    val recheck = {
        allowed = Locator.hasForeground(ctx)
        precise = Locator.hasPrecise(ctx)
        val known = prefs.getBoolean(LOCATION_BLOCKED, false)
        val explain = rationale()
        if (known && (allowed || explain)) prefs.edit { remove(LOCATION_BLOCKED) }
        dialog = dialog.rechecked(allowed, explain, known)
    }
    val launcher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
            allowed = Locator.hasForeground(ctx)
            precise = Locator.hasPrecise(ctx)
            dialog = dialog.answered(allowed, rationale())
            prefs.edit { putBoolean(LOCATION_BLOCKED, dialog.confirmedBlocked) }
            answered(allowed)
        }
    LifecycleResumeEffect(Unit) { onPauseOrDispose { dialog = dialog.paused() } }
    return LocationAsk(
        allowed,
        precise,
        dialog.blocked,
        ask = {
            dialog = dialog.asked(rationale())
            launcher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        },
        openSettings = { ctx.openAppSettings() },
        recheck = recheck,
    )
}

@Composable
internal fun LocationCard(why: String, location: LocationAsk, modifier: Modifier = Modifier) {
    Card(Modifier.fillMaxWidth().then(modifier)) {
        Column(Modifier.padding(12.dp)) {
            Text(why)
            if (location.blocked) {
                TextButton(onClick = location.openSettings) { Text(stringResource(R.string.open_settings)) }
            } else {
                TextButton(onClick = location.ask) { Text(stringResource(R.string.continue_)) }
            }
        }
    }
}
