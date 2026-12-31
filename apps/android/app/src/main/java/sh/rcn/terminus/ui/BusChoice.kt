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

data class BusChoice(
    val target: Target,
    val trip: String,
    val to: StepTarget?,
    val was: StepTarget? = null,
    val state: State = State.Saving,
    val press: Int = 0,
) {
    sealed interface State {
        data object Saving : State

        data class Checking(val since: Int) : State

        data class Failed(val why: String? = null) : State

        data class Unsure(val since: Int) : State
    }

    val sending: Boolean
        get() = state == State.Saving || state is State.Checking

    val lost: Boolean
        get() = !sending

    fun isShown(on: NextAnswer?): Boolean {
        val list = on?.card?.compare ?: return false
        return list.trip == trip && StepTarget.same(list.chosen, to)
    }

    fun isStillSent(now: BusChoice?) = now?.press == press && now.sending

    fun judged(answer: NextAnswer): BusChoice? {
        val list = answer.card?.compare
        val settled = if (list == null) to == null else list.trip != trip || StepTarget.same(list.chosen, to)
        return if (settled) null else copy(state = State.Failed())
    }

    fun heard(on: Target, asked: Int, answer: NextAnswer): BusChoice? {
        if (state == State.Saving || on != target) return this
        val list = answer.card?.compare
        if (list == null || list.trip != trip) return if (state is State.Unsure && asked > state.since) null else this
        if (StepTarget.same(list.chosen, to)) return null
        return when (state) {
            State.Saving -> this
            is State.Checking -> if (asked > state.since) copy(state = State.Failed()) else this
            is State.Unsure -> if (asked > state.since) copy(state = State.Failed()) else this
            is State.Failed -> if (state.why == null || StepTarget.same(list.chosen, was)) this else null
        }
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
            is State.Checking -> L.s(R.string.checking)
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
        fun of(link: Link, answer: NextAnswer?, choice: BusChoice?, target: Target): SavedTimes? {
            val unsure = choice?.state is BusChoice.State.Unsure && choice.target == target && choice.trip == answer?.card?.compare?.trip
            return when {
                link == Link.Down -> Offline
                link == Link.Back || answer?.refreshFailed == true || unsure -> Old
                else -> null
            }
        }
    }
}

internal class SaidOnce(private var over: Boolean = false) {
    private var first: String? = null

    fun speaks(text: String): Boolean {
        if (first == null) first = text
        if (text != first) over = true
        return !over
    }

    fun end() {
        over = true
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
