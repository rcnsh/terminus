package sh.rcn.terminus

import java.time.Instant
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import sh.rcn.terminus.widget.isOld

object KeptCard {
    private val SINGAPORE = ZoneOffset.ofHours(8)

    fun fromEarlierDay(answer: NextAnswer, now: Long): Boolean {
        val asOf = parseInstant(answer.asOf) ?: return false
        return OfflineDay.sgtDate(asOf) < OfflineDay.sgtDate(now)
    }

    fun old(answer: NextAnswer, now: Long): Boolean = isOld(answer, now) || fromEarlierDay(answer, now)

    fun oldFrom(answer: NextAnswer, now: Long): Long {
        val midnight = Instant.ofEpochMilli(now).atOffset(SINGAPORE).truncatedTo(ChronoUnit.DAYS).plusDays(1).toInstant().toEpochMilli()
        return minOf(answer.card?.staleAtMs ?: midnight, midnight)
    }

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
