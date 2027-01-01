package sh.rcn.terminus.ui

import android.Manifest
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import sh.rcn.terminus.Locator
import sh.rcn.terminus.R

private const val LOCATION_BLOCKED = "location_blocked"

internal class LocationAsk(
    val allowed: Boolean,
    val precise: Boolean,
    val blocked: Boolean,
    val offersSettings: Boolean,
    val refused: Boolean,
    val ask: () -> Unit,
    val openSettings: () -> Unit,
    val recheck: () -> Unit,
    val left: () -> Unit,
)

@Composable
internal fun rememberLocationAsk(onAnswered: (allowed: Boolean) -> Unit): LocationAsk {
    val ctx = LocalContext.current
    var allowed by remember { mutableStateOf(Locator.hasForeground(ctx)) }
    var precise by remember { mutableStateOf(Locator.hasPrecise(ctx)) }
    val look = {
        allowed = Locator.hasForeground(ctx)
        precise = Locator.hasPrecise(ctx)
    }
    val permission =
        rememberPermissionAsk(
            listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
            LOCATION_BLOCKED,
            isAllowed = { Locator.hasForeground(ctx) },
        ) {
            look()
            onAnswered(allowed)
        }
    return LocationAsk(
        allowed,
        precise,
        permission.blocked,
        permission.offersSettings,
        refused = !allowed && permission.refused,
        ask = permission::ask,
        openSettings = { ctx.openAppSettings() },
        recheck = {
            look()
            permission.recheck()
        },
        left = permission::left,
    )
}

@Composable
internal fun LocationCard(why: String, location: LocationAsk, modifier: Modifier = Modifier) {
    Card(Modifier.fillMaxWidth().then(modifier)) {
        Column(Modifier.padding(12.dp)) {
            Text(why)
            FlowRow {
                if (!location.blocked) TextButton(onClick = location.ask) { Text(stringResource(R.string.continue_)) }
                if (location.blocked || location.offersSettings) {
                    TextButton(onClick = location.openSettings) { Text(stringResource(R.string.open_settings)) }
                }
            }
        }
    }
}
