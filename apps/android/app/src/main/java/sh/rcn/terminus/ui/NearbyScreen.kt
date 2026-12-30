package sh.rcn.terminus.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import sh.rcn.terminus.Locator
import sh.rcn.terminus.Pull
import sh.rcn.terminus.Quiet
import sh.rcn.terminus.R
import sh.rcn.terminus.Seen
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits
import sh.rcn.terminus.widget.clock

@Composable
internal fun rememberNearbyLocation(vm: MainViewModel, active: Boolean): LocationAsk? {
    val ctx = LocalContext.current
    var asked by rememberSaveable { mutableStateOf(false) }
    var waiting by rememberSaveable { mutableStateOf(false) }
    val location = rememberLocationAsk {
        if (active && !waiting) vm.loadNearby(restart = true)
        waiting = false
    }
    if (active) {
        LaunchedEffect(Unit) {
            if (!asked && !Locator.hasForeground(ctx)) {
                waiting = true
                location.ask()
            }
            asked = true
        }
    }
    return location.takeUnless { waiting || !asked }
}

@Composable
internal fun NearbyBoards(state: UiState, vm: MainViewModel, location: LocationAsk?, act: NearbyActions, chosen: String?, active: Boolean) {
    val ctx = LocalContext.current
    if (location == null) {
        NearbyList(null, true, act, chosen)
        return
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    if (active) {
        DisposableEffect(vm) {
            vm.nearbyShown(true)
            onDispose { vm.nearbyShown(false) }
        }
        LaunchedEffect(lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                location.recheck()
                val last = vm.nearbyFreshAt(Locator.hasForeground(ctx))
                val now = System.currentTimeMillis()
                if (last != null && !Pull.shouldFetch(last, now)) {
                    Waits.drop(Seen(Wait.TabFresh, Tab.Buses.name))
                    delay(last + POLL_MS - now)
                }
                var waiting = true
                while (true) {
                    vm.loadNearby(waiting = waiting)
                    waiting = false
                    delay(maxOf(POLL_MS, Quiet.waitMs()))
                }
            }
        }
        if (state.nearby != null) WhenDrawn(Seen(Wait.TabSwitch, Tab.Buses.name), Seen(Wait.TabFresh, Tab.Buses.name, state.nearbyAskedAt))
    }
    if (!location.allowed)
        LocationCard(
            stringResource(if (state.nearbyFromHome) R.string.nearby_location_home else R.string.nearby_location_ask),
            location,
            Modifier.padding(bottom = 12.dp),
        )
    if (state.nearby?.isEmpty() == true) Text(stringResource(R.string.no_stops_near), color = MaterialTheme.colorScheme.onSurfaceVariant)
    else NearbyList(state.nearby, state.nearbyLoading, act, chosen)
    val footer =
        listOfNotNull(
                state.nearbyError,
                state.nearbyFetchedAt?.let { stringResource(R.string.updated_at, clock(ctx, it)) },
                if (state.nearbyFinding) stringResource(R.string.finding_you) else null,
            )
            .joinToString(" · ")
    val refreshing = stringResource(R.string.refreshing)
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp, start = 6.dp, end = 6.dp).heightIn(min = 20.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (state.nearbyLoading) {
            CircularProgressIndicator(
                Modifier.size(12.dp).semantics { contentDescription = refreshing },
                strokeWidth = 2.dp,
            )
            Spacer(Modifier.width(8.dp))
        }
        val failed = state.nearbyError != null
        Text(
            footer,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.semantics { if (failed) liveRegion = LiveRegionMode.Polite },
        )
    }
}
