package sh.rcn.terminus.widget

import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.Journey
import sh.rcn.terminus.JourneyText
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.R
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.ui.Road
import sh.rcn.terminus.ui.RoadBus
import sh.rcn.terminus.ui.roadFor

internal data class Leg(
    val svc: String?,
    val color: Long,
    val paid: Boolean,
    val text: String,
    val dim: Boolean = false,
    val shorter: List<String> = emptyList(),
) {
    val texts: List<String>
        get() = listOf(text) + shorter

    fun withoutFrom(): Leg = if (shorter.isEmpty()) this else copy(text = shorter.first(), shorter = shorter.drop(1))
}

internal data class Pill(val text: String, val good: Boolean)

internal data class Tile(val label: String, val title: String, val where: String?)

internal data class Face(
    val heading: String?,
    val headline: String,
    val accent: String? = null,
    val late: Boolean = false,
    val dim: Boolean = false,
    val sub: String? = null,
    val pill: Pill? = null,
    val leg: Leg? = null,
    val road: Road = Road(),
    val tile: Tile? = null,
    val journey: Journey? = null,
    val placeholder: Boolean = false,
    val notes: List<String> = emptyList(),
    val isUpdating: Boolean = false,
    val headSaysIt: Boolean = false,
    val short: String? = null,
    val isOldTrip: Boolean = false,
) {
    val isNoted: Boolean
        get() = notes.isNotEmpty() && !headSaysIt

    val big: String?
        get() = accent?.takeIf { it.isNotEmpty() && headline.contains(it) }

    val bigLabel: String?
        get() = big?.let { headline.replace(it, "").trim(' ', ',', '·').ifEmpty { null } }

    val besideBadge: String
        get() = leg?.svc?.let { headline.removePrefix("$it · ") } ?: headline

    fun spoken(): String {
        val comma = L.s(R.string.clause_sep)
        val bus = leg?.svc?.let { L.s(if (leg.paid) R.string.a11y_bus_paid else R.string.a11y_bus, it) }
        return Spoken.sentences(
            heading,
            headline,
            leg?.let { listOfNotNull(bus, it.text).joinToString(comma).replace(" → ", comma) },
            notes.firstOrNull()?.takeIf { isNoted }?.trimEnd('…'),
        )
    }

    val bigFirst: Boolean
        get() = big?.let { headline.trimStart().startsWith(it) } ?: false

    companion object {
        fun of(
            paired: Boolean,
            mode: Mode,
            answer: NextAnswer?,
            error: String?,
            offline: OfflineDay.Pick?,
            now: Long,
            clock: (Long) -> String,
        ): Face {
            if (!paired) return Face(null, "terminus", sub = error ?: L.s(DeviceKind.word(R.string.tap_to_pair)))
            val problem = error?.let { if (it == UPDATING) L.s(R.string.updating) else it }
            if (offline != null) {
                val lines = OfflineDay.lines(offline, clock)
                val said = L.s(R.string.offline)
                val time = offline.item.leaveAtMs?.let(clock)
                return Face(
                    "$said · ${lines.head}",
                    lines.big,
                    sub = lines.how,
                    notes = listOf(said),
                    headSaysIt = true,
                    short = lines.big.saying(time?.let { L.s(R.string.approx, it) }, time),
                )
            }
            val onTimetable = mode == Mode.Timetable
            if (answer == null) {
                val waiting = error == null || error == UPDATING
                val headline = if (waiting) L.s(R.string.loading) else problem.orEmpty()
                return Face(
                    mode.label.takeIf { !onTimetable },
                    headline,
                    sub = L.s(R.string.tap_to_refresh).takeIf { it != headline },
                    placeholder = waiting,
                    short = L.s(R.string.couldnt_load).takeIf { !waiting && it.length < headline.length },
                )
            }
            val standing = KeptCard.standing(answer, now, error)
            val old = standing.old
            val card = answer.card
            val riding = card?.phase == "riding"
            val ride = card?.ride?.takeIf { riding && !old }
            val journey = card?.journey
            val notes =
                when {
                    error == UPDATING -> listOfNotNull(problem)
                    standing.refreshFailed -> failedNotes(problem ?: L.s(R.string.couldnt_load))
                    old -> oldNotes(answer.asOfMs?.let(clock))
                    else -> emptyList()
                }
            val face =
                when {
                    answer.arrived || answer.mode == "rest" || answer.isFree -> {
                        val next = card?.upcoming
                        Face(
                            heading = answer.phaseText ?: card?.heading.takeIf { card?.choose != null },
                            headline = answer.label,
                            dim = old,
                            sub = answer.detail.takeIf { next == null && it.isNotEmpty() },
                            tile = next?.let { Tile(it.whenText, it.title, it.where.ifEmpty { null }) },
                        )
                    }
                    ride != null -> {
                        val arrive = clock(ride.arriveMs).let { if (ride.estimated) L.s(R.string.approx, it) else it }
                        val color = ride.color
                        Face(
                            heading = listOfNotNull(answer.phaseText, answer.destLabel).joinToString(" · ").ifEmpty { null },
                            headline = L.s(R.string.off_at_time, ride.stops.last(), arrive),
                            accent = arrive,
                            sub = answer.timingText,
                            leg = Leg(ride.svc, color, false, ride.nextText(now)),
                            road =
                                Road(
                                    stop = true,
                                    bus = RoadBus(color, 1f - ride.progress(now), live = !standing.unconfirmed),
                                    shuttle = false,
                                ),
                        )
                    }
                    old -> oldTrip(answer, now, clock)
                    journey != null -> trip(answer, journey, standing.live(journey), now)
                    answer.isClassPlan ->
                        Face(
                            heading = classHeading(answer, clock),
                            headline = answer.leaveHeadline(now) ?: answer.title,
                            late = answer.leaveLate,
                            sub = answer.catchLine,
                        )
                    else ->
                        Face(
                            heading = listOfNotNull(answer.phaseText, card?.heading).joinToString(" · ").ifEmpty { null },
                            headline = answer.title,
                            sub = answer.detail,
                            leg = answer.leaveText(now)?.let { Leg(null, 0, false, it) },
                        )
                }
            val short = face.short ?: face.big ?: face.headline.saying(journey?.leave, answer.leaveAtMs?.let(clock), journey?.bus?.board)
            return face.copy(notes = notes, isUpdating = error == UPDATING, short = short)
        }

        private fun classHeading(answer: NextAnswer, clock: (Long) -> String, phase: String? = answer.phaseText): String =
            listOfNotNull(phase, answer.destLabel, answer.classAtMs?.let { L.s(answer.startsRes, clock(it)) }).joinToString(" · ")

        private fun oldTrip(answer: NextAnswer, now: Long, clock: (Long) -> String): Face {
            val card = answer.card
            val journey = card?.journey
            val bus = journey?.bus?.takeIf { it.board.isNotEmpty() }
            val leaveBy = card?.leaveBy?.takeIf { card.phase != "waiting" && answer.leaveAtMs?.let { at -> now < at } == true }
            val due = bus?.board?.let { if (now >= (journey.boardAtMs ?: 0)) L.s(R.string.time_was, it) else it }
            return Face(
                heading = if (answer.isClassPlan) classHeading(answer, clock, phase = null) else card?.heading,
                headline = leaveBy ?: bus?.let { "${it.svc} · $due" } ?: answer.title,
                dim = true,
                leg =
                    bus?.let {
                        val from = L.s(R.string.journey_from, it.stop)
                        if (leaveBy == null) Leg(it.svc, it.color, it.paid, from, dim = true, shorter = listOf(it.stop))
                        else Leg(it.svc, it.color, it.paid, "$from $due", dim = true, shorter = listOf("${it.stop} $due", "$due", ""))
                    },
                short = due.takeIf { leaveBy == null },
                isOldTrip = true,
            )
        }

        private fun String.saying(vararg times: String?): String? = times.firstOrNull { !it.isNullOrEmpty() && it in this }

        private fun trip(answer: NextAnswer, journey: Journey, live: Boolean, now: Long): Face {
            val bus = journey.bus
            val headline = answer.leaveHeadline(now) ?: JourneyText.leaveNow(answer)
            val leg =
                if (bus != null) {
                    val there = listOfNotNull(journey.toStop.ifEmpty { null }, journey.arriveStop).joinToString(" ")
                    Leg(
                        bus.svc,
                        bus.color,
                        bus.paid,
                        listOfNotNull("${L.s(R.string.journey_from, bus.stop)} ${bus.board}", there.ifEmpty { null }).joinToString(" → "),
                    )
                } else {
                    journey.text.backup?.let { Leg(null, 0, false, it) }
                }
            return Face(
                heading = journey.text.title,
                headline = headline,
                accent = journey.leave?.takeIf { headline.contains(it) },
                late = answer.leaveLate,
                sub = journey.text.arrive,
                pill =
                    when {
                        bus == null -> null
                        !journey.live -> Pill(L.s(R.string.buses_scheduled), false)
                        !live -> null
                        else -> Pill(L.s(R.string.journey_live), true)
                    },
                leg = leg,
                road = roadFor(journey, now, live),
                journey = journey,
            )
        }
    }
}
