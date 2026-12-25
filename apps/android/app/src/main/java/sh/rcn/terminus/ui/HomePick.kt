package sh.rcn.terminus.ui

import android.location.Location
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import sh.rcn.terminus.Campus
import sh.rcn.terminus.L
import sh.rcn.terminus.Locator
import sh.rcn.terminus.R
import sh.rcn.terminus.Residence
import sh.rcn.terminus.RoutePath

internal class HomePick(
    private val scope: CoroutineScope,
    private val account: AccountViewModel,
    private val locate: suspend () -> Location?,
) {
    var locating by mutableStateOf<String?>(null)
        private set

    private var lookup: Job? = null

    fun residence(r: Residence) {
        lookup?.cancel()
        locating = null
        account.edit { it.setResidence(r) }
    }

    fun nearest(campus: Campus) {
        lookup?.cancel()
        locating = L.s(R.string.finding_stop)
        lookup = scope.launch {
            val near = locate()?.let { l -> campus.stops.minByOrNull { RoutePath.haversine(l.latitude, l.longitude, it.lat, it.lon) } }
            locating =
                if (near == null) L.s(R.string.no_location)
                else {
                    account.edit { it.setHomeStops(listOf(near.code) + it.homeStops.drop(1).filter { s -> s != near.code }) }
                    L.s(R.string.picked_stop, near.name)
                }
        }
    }
}

@Composable
internal fun rememberHomePick(account: AccountViewModel): HomePick {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    return remember(account) { HomePick(scope, account) { Locator.lastKnown(ctx, maxAgeMs = 120_000) ?: Locator.current(ctx) } }
}
