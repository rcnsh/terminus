package sh.rcn.terminus

import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.util.EnumMap

internal enum class Wait(val label: String, val metric: Metric? = null) {
    FirstFrame("launch_first_frame", Metric.LaunchFirstFrame),
    FirstCard("launch_first_card", Metric.LaunchFirstCard),
    FreshCard("launch_fresh_card", Metric.LaunchFreshCard),
    CardSettled("card_settled"),
    OldCard("launch_old_card"),
    StartTapFrame("start_tap_first_frame"),
    StartTap("start_tap_next_screen", Metric.StartTapNextScreen),
    AccountReady("start_account_ready"),
    OnboardingStep("onboarding_step"),
    OnboardingCard("onboarding_first_card", Metric.OnboardingFirstCard),
    TabSwitch("tab_switch", Metric.TabSwitch),
    TabFresh("tab_fresh_answer"),
    MapFrame("map_first_frame", Metric.MapFirstFrame),
    MapStreets("map_streets"),
    MapBus("map_first_bus", Metric.MapFirstBus),
    PlaceCard("place_card"),
    ProfileSave("profile_save", Metric.ProfileSave),
    WidgetRefresh("widget_refresh"),
}

internal data class Took(val wait: Wait, val ms: Long, val warm: Boolean, val detail: String?)

internal data class Seen(val wait: Wait, val detail: String? = null, val askedAt: Long? = ANY_ANSWER) {
    companion object {
        const val ANY_ANSWER = Long.MAX_VALUE
    }
}

internal class Begun(val wait: Wait, val at: Long, val warm: Boolean, val detail: String?)

internal open class WaitRecorder(private val now: () -> Long, private val took: (Took) -> Unit) {
    private val begun = EnumMap<Wait, Begun>(Wait::class.java)
    private val before = mutableSetOf<Pair<Wait, String?>>()
    private var process: Pair<Long, Long>? = null

    @Synchronized
    fun begin(wait: Wait, detail: String? = null): Begun =
        Begun(wait, now(), warm = wait to detail in before, detail).also { begun[wait] = it }

    @Synchronized
    fun due(seen: List<Seen>): List<Begun> {
        for (s in seen) if (s.askedAt != null) before += s.wait to s.detail
        return seen.mapNotNull { s -> begun[s.wait]?.takeIf { it.detail == s.detail && s.askedAt != null && s.askedAt >= it.at } }
    }

    fun drawn(due: List<Begun>) {
        val at = now()
        val ended = synchronized(this) { due.filter { begun.remove(it.wait, it) }.onEach { before += it.wait to it.detail } }
        for (b in ended) took(Took(b.wait, at - b.at, b.warm, b.detail))
    }

    fun ended(woken: Begun) = took(Took(woken.wait, now() - woken.at, woken.warm, woken.detail))

    @Synchronized
    fun woken(wait: Wait): Begun {
        val at = now()
        val started = startedFor(at)
        return Begun(wait, started ?: at, warm = started == null, detail = null)
    }

    @Synchronized fun waiting(vararg waits: Wait): Boolean = waits.any { it in begun }

    @Synchronized fun begun(wait: Wait): Begun? = begun[wait]

    fun drop(vararg seen: Seen) = drop(seen) { true }

    fun answered(askedAt: Long, vararg seen: Seen) = drop(seen) { askedAt < it.at }

    @Synchronized
    private fun drop(seen: Array<out Seen>, which: (Begun) -> Boolean) {
        for (s in seen) begun[s.wait]?.takeIf { it.detail == s.detail && which(it) }?.let { begun.remove(s.wait) }
    }

    @Synchronized
    fun left() {
        begun.keys.retainAll(OUTLIVE_THE_SCREEN)
    }

    @Synchronized fun leftApp() = begun.clear()

    @Synchronized
    fun processReady(startedAt: Long) {
        process = startedAt to now()
    }

    @Synchronized
    fun launched(createdAt: Long?, recreated: Boolean, hasCard: Boolean) {
        val started = createdAt?.let(::startedFor)
        process = null
        if (started == null && recreated) return
        val at = started ?: createdAt ?: now()
        val waits =
            if (hasCard) listOf(Wait.FirstFrame, Wait.FirstCard, Wait.FreshCard, Wait.CardSettled, Wait.OldCard)
            else listOf(Wait.FirstFrame)
        for (wait in waits) begun[wait] = Begun(wait, at, warm = started == null, detail = null)
    }

    private fun startedFor(at: Long): Long? = process?.takeIf { (_, readyAt) -> at - readyAt < LAUNCH_GAP_MS }?.first

    private companion object {
        val OUTLIVE_THE_SCREEN = setOf(Wait.FirstFrame, Wait.ProfileSave, Wait.AccountReady)
        const val LAUNCH_GAP_MS = 500L
    }
}

internal object Waits : WaitRecorder({ SystemClock.uptimeMillis() }, ::keep) {
    fun processReady() {
        if (BuildConfig.LOG_WAITS && BuildConfig.BENCHMARK_OF.isNotEmpty()) Log.i("perf", "perf build ${BuildConfig.BENCHMARK_OF}")
        processReady(Process.getStartUptimeMillis())
    }
}

internal fun waitLine(t: Took): String =
    listOfNotNull("perf", t.wait.label, t.ms, if (t.warm) "warm" else "cold", t.detail).joinToString(" ")

private fun keep(t: Took) {
    if (BuildConfig.LOG_WAITS) Log.i("perf", waitLine(t))
    t.wait.metric?.let { Timings.add(it, t.ms, t.warm) }
}
