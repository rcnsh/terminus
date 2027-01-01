package sh.rcn.terminus

import java.time.Instant
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.isOld

internal val NextAnswer.choseBus: Boolean
    get() = card?.compare?.shown?.recommended == false

internal fun NextAnswer.journeyStatus(): Int? {
    val journey = card?.journey
    return when {
        journey != null && journey.bus == null -> null
        journey == null && (!isClassPlan || (card?.estimate == null && qualityText == null)) -> null
        quality == "unknown" || quality == "ended" -> R.string.no_live_data
        quality == "stale" || leaveStale || refreshFailed -> R.string.journey_stale
        journey?.live == true -> R.string.journey_live
        else -> R.string.journey_estimated
    }
}

object KeptCard {
    const val WIDGET_REFETCH_MS = 60 * 60_000L
    private const val WIDGET_LATE_MS = 2 * 60 * 60_000L
    private const val LIST_GOOD_FOR_MS = 15 * 60_000L
    private const val CLOCK_SLACK_MS = 60_000L
    private val SINGAPORE = ZoneOffset.ofHours(8)

    data class Standing(val expired: Boolean, val earlierDay: Boolean, val refreshFailed: Boolean) {
        val old: Boolean
            get() = expired || earlierDay

        val unconfirmed: Boolean
            get() = old || refreshFailed

        fun live(journey: Journey): Boolean = journey.live && !unconfirmed

        fun checked(at: Long?, clock: (Long) -> String): String? =
            at?.takeIf { unconfirmed }?.let { L.s(R.string.unconfirmed_checked, clock(it)) }
    }

    fun standing(answer: NextAnswer, now: Long, error: String? = null): Standing =
        Standing(isOld(answer, now), fromEarlierDay(answer, now), notRefreshed(answer, error))

    fun notRefreshed(answer: NextAnswer?, error: String?): Boolean = isFailure(error) || answer?.refreshFailed == true

    fun isFailure(error: String?): Boolean = error != null && error != UPDATING

    fun tripOverAt(answer: NextAnswer): Long? {
        val ride = answer.card?.ride?.takeIf { answer.card.phase == "riding" }
        return listOfNotNull(ride?.arriveMs, answer.classAtMs).maxOrNull()?.plus(OfflineDay.CLASS_GRACE_MS)
            ?: (answer.departsAtMs ?: answer.leaveAtMs)?.plus(OfflineDay.HOME_FOR_MS)
    }

    fun hiddenFrom(answer: NextAnswer): Long? {
        val midnight = midnightAfter(parseInstant(answer.asOf) ?: return null)
        val trip = if (answer.card?.phase in LiveService.TRIP_PHASES) tripOverAt(answer) else null
        return maxOf(midnight, trip ?: midnight)
    }

    private fun fromEarlierDay(answer: NextAnswer, now: Long): Boolean = hiddenFrom(answer)?.let { now >= it } ?: false

    fun old(answer: NextAnswer, now: Long): Boolean = standing(answer, now).old

    private fun midnightAfter(ms: Long): Long =
        Instant.ofEpochMilli(ms).atOffset(SINGAPORE).truncatedTo(ChronoUnit.DAYS).plusDays(1).toInstant().toEpochMilli()

    fun oldFrom(answer: NextAnswer, now: Long): Long =
        (hiddenFrom(answer) ?: midnightAfter(now)).let { minOf(answer.card?.staleAtMs ?: it, it) }

    private fun wentOldAt(answer: NextAnswer): Long? = listOfNotNull(answer.card?.staleAtMs, hiddenFrom(answer)).minOrNull()

    fun listAt(fetchedAt: Long, clock: ClockSkew = ServerClock): Long? = fetchedAt.takeIf { it > 0 }?.let(clock::fromDevice)

    fun ahead(listAt: Long, now: Long): Boolean = listAt - now > CLOCK_SLACK_MS

    fun todayOld(listAt: Long?, now: Long, next: NextAnswer?): Boolean = todayOld(listAt, now, next, LIST_GOOD_FOR_MS)

    fun widgetTodayOld(listAt: Long?, now: Long, next: NextAnswer?): Boolean =
        todayOld(listAt, now, next, WIDGET_REFETCH_MS + WIDGET_LATE_MS)

    private fun todayOld(listAt: Long?, now: Long, next: NextAnswer?, goodForMs: Long): Boolean {
        if (listAt == null || ahead(listAt, now) || now - listAt >= goodForMs) return true
        if (next == null || !old(next, now)) return false
        val since = wentOldAt(next) ?: return true
        return listAt < since
    }

    fun todayOldFrom(listAt: Long, now: Long, next: NextAnswer?): Long =
        listOfNotNull(listAt + LIST_GOOD_FOR_MS, next?.let { oldFrom(it, now) }).filter { it > now }.minOrNull() ?: now

    fun toShow(answer: NextAnswer?, now: Long): NextAnswer? = answer?.takeIf { !fromEarlierDay(it, now) }

    fun today(day: DayPlan?, now: Long): DayPlan? = day?.takeIf { it.date == OfflineDay.sgtDate(now) }

    private fun walkIsAhead(answer: NextAnswer, now: Long): Boolean =
        answer.card?.onFoot != null &&
            !fromEarlierDay(answer, now) &&
            (answer.classAtMs == null || now < answer.classAtMs + OfflineDay.CLASS_GRACE_MS)

    fun aged(answer: NextAnswer, now: Long): NextAnswer {
        val onFoot = answer.card?.onFoot
        val to = answer.card?.heading?.takeIf { onFoot != null }
        val walks = walkIsAhead(answer, now)
        return answer.copy(
            detail = "",
            timingText = null,
            card =
                answer.card?.copy(
                    title = to ?: answer.card.title,
                    heading = answer.card.heading.takeIf { to == null },
                    onFoot = onFoot.takeIf { walks },
                    walkTo = answer.card.walkTo.takeIf { onFoot == null || walks },
                    phaseText = null,
                    notice = null,
                    warning = null,
                    crowd = null,
                    quality = null,
                    ride = null,
                    journey = null,
                    upcoming = null,
                    compare = null,
                ),
        )
    }

    fun dayExpected(kept: DayPlan?, now: Long): Boolean = kept == null || (today(kept, now) == null && kept.items.isNotEmpty())
}
