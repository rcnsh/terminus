package sh.rcn.terminus.ui

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import kotlin.math.abs
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import sh.rcn.terminus.BusRow
import sh.rcn.terminus.Compare
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.StepTarget
import sh.rcn.terminus.Target

data class BusChoice(val target: Target, val trip: String, val to: StepTarget?, val state: State = State.Saving) {
    sealed interface State {
        data object Saving : State

        data object Checking : State

        data class Failed(val why: String? = null) : State

        data class Unsure(val since: Int) : State
    }

    val sending: Boolean
        get() = state == State.Saving || state == State.Checking

    val lost: Boolean
        get() = !sending

    fun judged(answer: NextAnswer): BusChoice? {
        val list = answer.card?.compare
        val settled = if (list == null) to == null else list.trip != trip || StepTarget.same(list.chosen, to)
        return if (settled) null else copy(state = State.Failed())
    }

    fun heard(on: Target, asked: Int, answer: NextAnswer): BusChoice? {
        val since = (state as? State.Unsure)?.since ?: return this
        if (on != target || asked <= since) return this
        return if (answer.card?.compare == null) null else judged(answer)
    }

    fun rowIn(rows: List<BusRow>): BusRow? {
        val others = rows.filter { !it.selected }
        if (to == null) return others.firstOrNull { it.recommended }
        return others
            .filter { it.to?.svc == to.svc && it.to.stop == to.stop && it.to.off(to) <= SAME_BUS_MS }
            .minByOrNull { it.to!!.off(to) }
    }

    fun said(list: Compare?): String =
        when (state) {
            State.Saving -> L.s(R.string.saving)
            State.Checking -> L.s(R.string.checking)
            is State.Unsure -> L.s(R.string.compare_unsure)
            is State.Failed -> withSelected(state.why ?: L.s(R.string.compare_failed), list)
        }

    private fun StepTarget.off(other: StepTarget) = abs(boardMs - other.boardMs)

    private companion object {
        const val SAME_BUS_MS = 3 * 60_000L
    }
}

internal fun withSelected(said: String, list: Compare?): String {
    val bus = list?.shown?.journey?.bus ?: return said
    return L.s(R.string.compare_selected, said, badgeText(bus.svc, bus.paid), bus.board)
}

enum class Link {
    Up,
    Down,
    Back;

    fun fresh() = if (this == Down) Down else Up
}

internal enum class SavedTimes(val title: Int) {
    Offline(R.string.compare_offline),
    Old(R.string.compare_saved);

    companion object {
        fun of(link: Link, answer: NextAnswer?, error: String?): SavedTimes? =
            when {
                link == Link.Down || answer?.refreshFailed == true && error == L.s(R.string.offline) -> Offline
                link == Link.Back || answer?.refreshFailed == true -> Old
                else -> null
            }
    }
}

internal class LinkWatch(ctx: Context) {
    private val manager: ConnectivityManager? = ctx.getSystemService(ConnectivityManager::class.java)
    private val _link = MutableStateFlow(if (manager != null && manager.activeNetwork == null) Link.Down else Link.Up)
    val link: StateFlow<Link> = _link

    private val hears =
        object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = _link.update { if (it == Link.Down) Link.Back else it }

            override fun onLost(network: Network) {
                _link.value = Link.Down
            }
        }

    init {
        manager?.registerDefaultNetworkCallback(hears)
    }

    fun fresh() = _link.update { it.fresh() }

    fun stop() {
        manager?.unregisterNetworkCallback(hears)
    }
}
