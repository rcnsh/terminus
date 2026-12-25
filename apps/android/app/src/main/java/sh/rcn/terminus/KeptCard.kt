package sh.rcn.terminus

import java.time.Instant
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import sh.rcn.terminus.widget.isOld

object KeptCard {
    const val WIDGET_REFETCH_MS = 60 * 60_000L
    private const val WIDGET_LATE_MS = 2 * 60 * 60_000L
    private const val LIST_GOOD_FOR_MS = 15 * 60_000L
    private const val CLOCK_SLACK_MS = 60_000L
    private val SINGAPORE = ZoneOffset.ofHours(8)

    fun fromEarlierDay(answer: NextAnswer, now: Long): Boolean {
        val asOf = parseInstant(answer.asOf) ?: return false
        return OfflineDay.sgtDate(asOf) < OfflineDay.sgtDate(now)
    }

    fun old(answer: NextAnswer, now: Long): Boolean = isOld(answer, now) || fromEarlierDay(answer, now)

    private fun midnightAfter(ms: Long): Long =
        Instant.ofEpochMilli(ms).atOffset(SINGAPORE).truncatedTo(ChronoUnit.DAYS).plusDays(1).toInstant().toEpochMilli()

    fun oldFrom(answer: NextAnswer, now: Long): Long = midnightAfter(now).let { minOf(answer.card?.staleAtMs ?: it, it) }

    private fun wentOldAt(answer: NextAnswer): Long? =
        listOfNotNull(answer.card?.staleAtMs, parseInstant(answer.asOf)?.let(::midnightAfter)).minOrNull()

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

    fun aged(answer: NextAnswer): NextAnswer =
        answer.copy(
            detail = "",
            timingText = null,
            card =
                answer.card?.copy(
                    phaseText = null,
                    notice = null,
                    warning = null,
                    crowd = null,
                    quality = null,
                    ride = null,
                    journey = null,
                    upcoming = null,
                    step = null,
                ),
        )

    fun dayExpected(kept: DayPlan?, now: Long): Boolean = kept == null || (today(kept, now) == null && kept.items.isNotEmpty())
}
