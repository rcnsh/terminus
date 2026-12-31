package sh.rcn.terminus

import java.time.Instant
import java.time.ZoneOffset

internal val DayItem.toCome: Boolean
    get() = status == "now" || status == "next" || status == "later"

object OfflineDay {
    const val CLASS_GRACE_MS = 15 * 60_000L
    const val HOME_FOR_MS = 60 * 60_000L

    enum class Step {
        LeaveBy,
        LeaveNow,
        OnBus,
        NoLeave,
        Home,
        Lesson,
    }

    data class Pick(val item: DayItem, val step: Step)

    fun sgtDate(now: Long): String = Instant.ofEpochMilli(now).atOffset(ZoneOffset.ofHours(8)).toLocalDate().toString()

    fun next(day: DayPlan?, now: Long): Pick? {
        if (day == null || day.date != sgtDate(now)) return null
        var lesson: Pick? = null
        for (item in day.items) {
            if (item.status == "done") continue
            if (item.kind == "class") {
                if (now >= item.startsAtMs + CLASS_GRACE_MS) continue
                return Pick(item, classStep(item, now))
            }
            val end = item.endsAtMs ?: (item.startsAtMs + HOME_FOR_MS)
            if (now >= end) continue
            if (item.kind != "lesson") return Pick(item, Step.Home)
            if (lesson == null) lesson = Pick(item, Step.Lesson)
        }
        return lesson
    }

    private fun classStep(item: DayItem, now: Long): Step {
        val leave = item.leaveAtMs
        val bus = item.onBus
        return when {
            bus != null -> if (item.line != null && now < (bus.arriveMs ?: item.startsAtMs)) Step.OnBus else Step.NoLeave
            leave == null -> Step.NoLeave
            now < leave -> Step.LeaveBy
            else -> Step.LeaveNow
        }
    }

    fun nextChangeAt(day: DayPlan?, now: Long): Long? {
        if (day == null || day.date != sgtDate(now)) return null
        val marks =
            day.items
                .filter { it.status != "done" }
                .flatMap { item ->
                    if (item.kind == "class")
                        listOfNotNull(item.leaveAtMs, item.onBus?.let { it.arriveMs ?: item.startsAtMs }, item.startsAtMs + CLASS_GRACE_MS)
                    else listOf(item.endsAtMs ?: (item.startsAtMs + HOME_FOR_MS))
                }
        return marks.filter { it > now }.minOrNull()
    }

    data class Lines(val head: String, val big: String, val how: String?)

    fun lines(p: Pick, clock: (Long) -> String): Lines {
        val item = p.item
        if (p.step == Step.Home)
            return Lines(
                clock(item.startsAtMs),
                item.title,
                null,
            )
        val starts = L.s(R.string.starts_at, clock(item.startsAtMs))
        if (p.step == Step.OnBus || p.step == Step.NoLeave || p.step == Step.Lesson)
            return Lines(starts, item.title, item.line?.takeIf { p.step != Step.NoLeave })
        val at = item.leaveAtMs
        val big =
            if (p.step == Step.LeaveBy && at != null) L.s(R.string.leave_by, L.s(R.string.approx, clock(at))) else L.s(R.string.leave_now)
        val how =
            item.svc?.let { L.s(R.string.svc_from, JourneyText.service(it, item.paid), item.leaveStop ?: item.fromName.orEmpty()) }
                ?: at?.let { L.s(R.string.walk) }
        return Lines(
            "${item.title} · $starts",
            big,
            how?.replaceFirstChar { it.titlecase() },
        )
    }
}
