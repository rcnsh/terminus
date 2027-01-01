package sh.rcn.terminus

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

data class Fix(val lat: Double, val lon: Double, val accM: Double?, val ageMs: Long = 0) {
    val usable: Boolean
        get() = (accM ?: 0.0) <= FirstFix.MAX_ACC_M

    val wornOut: Boolean
        get() = !usable && Math.round((accM ?: 0.0) - ageMs / 1000.0 * Locator.DRIFT_M_PER_S) <= FirstFix.MAX_ACC_M
}

internal class SharedFix(private val scope: CoroutineScope, private val locate: suspend (Boolean) -> Fix?) {
    private val precise = MutableStateFlow(false)
    private var running: Deferred<Fix?>? = null

    @OptIn(ExperimentalCoroutinesApi::class)
    fun request(highAccuracy: Boolean): Deferred<Fix?> {
        running
            ?.takeIf { it.isActive }
            ?.let {
                if (highAccuracy) precise.value = true
                return it
            }
        precise.value = highAccuracy
        return scope.async { precise.mapLatest(locate).first() }.also { running = it }
    }
}

internal interface Fixes {
    fun known(): Fix?

    fun recent(): Fix?

    fun fresh(): Deferred<Fix?>?
}

internal enum class WaitForFix {
    NotNeeded,
    Never,
    WithNoPlace,
    Always,
}

internal class PlacedAsk(
    private val scope: CoroutineScope,
    private val fixes: Fixes,
    private val finding: (Boolean) -> Unit,
    private val settled: () -> Unit,
    private val graceMs: Long = FirstFix.FIX_GRACE_MS,
    private val requireUsable: () -> Boolean = { false },
) {
    private var first: Job? = null
    private var second: Job? = null

    val asking: Boolean
        get() = first?.isActive == true

    var holding = false
        private set

    var followUpDropped = false
        private set

    val settling: Boolean
        get() = second?.isActive == true

    fun takes(restart: Boolean, waiting: Boolean): Boolean = !asking || restart || (waiting && holding)

    fun start(wait: WaitForFix, ask: suspend (Fix?, Boolean) -> Boolean) {
        drop()
        followUpDropped = false
        first = scope.launch {
            if (wait == WaitForFix.NotNeeded) {
                ask(null, false)
                return@launch
            }
            val last = (if (wait == WaitForFix.Always) fixes.recent() else null) ?: fixes.known()
            val known = last?.takeIf { it.usable || !requireUsable() }
            val fresh = if (known != null && known.ageMs < FirstFix.RECENT_MS) null else fixes.fresh()
            if (fresh == null) {
                ask(known, false)
                return@launch
            }
            val waits = wait == WaitForFix.Always || (wait == WaitForFix.WithNoPlace && known == null)
            if (!waits) {
                askAgainFrom(fresh, known, ask)
                ask(known, false)
                return@launch
            }
            if (wait == WaitForFix.WithNoPlace) finding(true)
            holding = true
            val got = withTimeoutOrNull(graceMs) { fresh.await() }
            holding = false
            finding(false)
            val sent = got ?: fixes.known()
            if (got == null && wait == WaitForFix.WithNoPlace && fresh.isActive) askAgainFrom(fresh, sent, ask, quietly = true)
            ask(sent, false)
        }
    }

    private fun askAgainFrom(fresh: Deferred<Fix?>, sent: Fix?, ask: suspend (Fix?, Boolean) -> Boolean, quietly: Boolean = false) {
        second = scope.launch {
            if (!quietly && sent?.usable != true) finding(true)
            val got = fresh.await()
            if (FirstFix.reload(sent?.lat, sent?.lon, got?.lat, got?.lon, sent?.accM, got?.accM) && ask(got, true)) first?.cancel()
            finding(false)
            settled()
        }
    }

    fun dropSecond() {
        if (settling) followUpDropped = true
        second?.cancel()
        second = null
        finding(false)
    }

    fun drop() {
        first?.cancel()
        holding = false
        dropSecond()
    }

    suspend fun settledAtPlace() {
        second?.join()
    }

    suspend fun answered() {
        while (true) {
            val job = first ?: return
            job.join()
            if (first === job) return
        }
    }
}
