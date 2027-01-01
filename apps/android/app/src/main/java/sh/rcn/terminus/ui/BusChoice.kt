package sh.rcn.terminus.ui

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlin.math.abs
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import sh.rcn.terminus.BusRow
import sh.rcn.terminus.Card
import sh.rcn.terminus.Compare
import sh.rcn.terminus.JourneyBus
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
    val keptUntilMs: Long? = null,
    val bus: StepTarget? = to ?: was,
    val before: List<StepTarget> = emptyList(),
) {
    class Ending(val choice: BusChoice?, val notice: String? = null)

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

    val pending: Boolean
        get() = state !is State.Failed

    private fun listIn(answer: NextAnswer?) = answer?.card?.compare?.takeIf { it.trip == trip }

    fun isShown(on: NextAnswer?): Boolean {
        val list = listIn(on) ?: return false
        return StepTarget.same(list.chosen, to) || to != null && isMine(on?.busToCatch, list.busesBut(list.shown))
    }

    fun isStillSent(now: BusChoice?) = now?.press == press && now.sending

    fun closesSheet(over: NextAnswer?) = listIn(over) == null || isShown(over)

    private fun hasEnded(at: NextAnswer): Boolean {
        val endsMs = keptUntilMs ?: return false
        return at.asOfMs?.let { endsMs <= it } == true
    }

    private fun isSameTrip(card: Card?): Boolean {
        card?.compare?.let {
            return it.trip == trip
        }
        return trip.startsWith("place:") || trip.startsWith("to:") || card?.tripId?.endsWith("/$trip") == true
    }

    private fun canTell(from: NextAnswer) = !hasEnded(from) && isSameTrip(from.card) && (to != null || isMine(from.busToCatch))

    fun judged(answer: NextAnswer?, why: String? = null): Ending {
        if (isShown(answer)) return Ending(null)
        val list = listIn(answer)
        if (list != null) {
            val over = state != State.Saving && why == null && list.chosen == null && hasEnded(answer!!)
            return Ending(copy(state = State.Failed(why)).takeUnless { over })
        }
        if (to != null && isMine(answer?.busToCatch)) return Ending(null)
        return Ending(null, why ?: L.s(R.string.compare_failed).takeIf { answer != null && canTell(answer) })
    }

    fun heard(on: Target, asked: Int, answer: NextAnswer): Ending {
        if (state == State.Saving || on != target) return Ending(this)
        if (isShown(answer)) return Ending(null)
        return when (state) {
            State.Saving -> Ending(this)
            is State.Checking -> if (asked > state.since) judged(answer) else Ending(this)
            is State.Unsure -> if (asked > state.since) judged(answer) else Ending(this)
            is State.Failed -> {
                val chosen = listIn(answer)?.chosen
                Ending(takeIf { listIn(answer) != null && (state.why == null || StepTarget.same(chosen, was)) })
            }
        }
    }

    fun rowIn(list: Compare): BusRow? {
        if (to == null) return list.rows.firstOrNull { it.recommended && !it.selected }
        return list.rows.zip(list.buses).firstOrNull { (row, now) -> !row.selected && isMine(now, list.busesBut(row)) }?.first
    }

    fun said(list: Compare?): String =
        when (state) {
            State.Saving -> L.s(R.string.saving)
            is State.Checking -> L.s(R.string.checking)
            is State.Unsure -> L.s(R.string.compare_unsure)
            is State.Failed -> withSelected(state.why ?: L.s(R.string.compare_failed), list)
        }

    private fun isMine(now: StepTarget?, othersNow: List<StepTarget> = emptyList()): Boolean {
        val off = bus?.off(now)?.takeIf { it <= SAME_BUS_MS } ?: return false
        fun StepTarget.isFurther(from: StepTarget?) = off(from)?.let { it > off } != false
        return before.all { StepTarget.same(it, bus) || it.isFurther(now) } && othersNow.all { it.isFurther(bus) }
    }

    private fun Compare.busesBut(row: BusRow) = rows.zip(buses).mapNotNull { (other, bus) -> bus.takeIf { other !== row } }

    private fun StepTarget.off(other: StepTarget?) = other?.takeIf { svc == it.svc && stop == it.stop }?.let { abs(boardMs - it.boardMs) }

    companion object {
        private const val SAME_BUS_MS = 3 * 60_000L

        fun tapped(target: Target, trip: String, row: BusRow?, list: Compare?, press: Int): BusChoice {
            val from = list?.run { buses[rows.indexOf(shown)] }
            return BusChoice(
                target,
                trip,
                row?.to,
                was = list?.chosen,
                press = press,
                keptUntilMs = row?.keptUntilMs,
                bus = row?.to ?: from ?: list?.chosen,
                before = list?.buses.orEmpty().filterNotNull(),
            )
        }
    }
}

class LostChoice(val said: String)

internal class LostWords(said: String, private var bus: JourneyBus?) {
    var shown by mutableStateOf(said)
        private set

    var spoken by mutableStateOf(said)
        private set

    fun become(said: String, bus: JourneyBus?) {
        shown = said
        if (bus?.svc != this.bus?.svc || bus?.time != this.bus?.time) spoken = said
        this.bus = bus
    }

    private val JourneyBus.time
        get() = board.removePrefix("~")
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
