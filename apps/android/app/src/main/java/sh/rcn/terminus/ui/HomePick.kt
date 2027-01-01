package sh.rcn.terminus.ui

import android.location.Location
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import sh.rcn.terminus.Campus
import sh.rcn.terminus.L
import sh.rcn.terminus.Locator
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.Residence
import sh.rcn.terminus.RoutePath

internal class HomePick(
    private val scope: CoroutineScope,
    private val account: AccountViewModel,
    search: MutableState<Boolean> = mutableStateOf(false),
    private val locate: suspend () -> Location?,
) {
    var locating by mutableStateOf<String?>(null)
        private set

    var stuck by mutableStateOf(false)
        private set

    var searching by search

    private var lookup: Job? = null

    fun residence(r: Residence) {
        forgetLookup()
        account.edit { it.setResidence(r) }
    }

    fun stop(campus: Campus, code: String?) {
        forgetLookup()
        account.edit { it.setFirstHomeStop(campus, code) }
    }

    private fun forgetLookup() {
        lookup?.cancel()
        locating = null
        stuck = false
    }

    fun nearest(campus: Campus) {
        forgetLookup()
        locating = L.s(R.string.finding_stop)
        lookup = scope.launch {
            val at = locate()
            val near =
                at?.takeIf(::tellsStopsApart)?.let { l ->
                    campus.stops.minByOrNull { RoutePath.haversine(l.latitude, l.longitude, it.lat, it.lon) }
                }
            stuck = near == null
            locating =
                if (near == null) L.s(if (at == null) R.string.no_location else R.string.rough_location)
                else {
                    account.edit { it.setFirstHomeStop(campus, near.code) }
                    L.s(R.string.picked_stop, near.name)
                }
        }
    }
}

internal fun tellsStopsApart(at: Location) = Locator.fixOf(at).usable

internal fun ProfileDoc.setFirstHomeStop(campus: Campus, code: String?) {
    val others = if (campus.residenceOf(this) == null) homeStops.drop(1) else emptyList()
    setHomeStops(listOfNotNull(code) + others)
}

@Composable
internal fun rememberHomePick(account: AccountViewModel): HomePick {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val search = rememberSaveable { mutableStateOf(false) }
    return remember(account) {
        HomePick(scope, account, search) {
            Locator.lastKnown(ctx, maxAgeMs = 120_000)?.takeIf(::tellsStopsApart) ?: Locator.current(ctx)
        }
    }
}
