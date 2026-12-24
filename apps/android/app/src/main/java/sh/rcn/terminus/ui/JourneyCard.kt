package sh.rcn.terminus.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import sh.rcn.terminus.BusTimes
import sh.rcn.terminus.Journey
import sh.rcn.terminus.JourneyText
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.widget.clock

@Composable
internal fun JourneyCard(answer: NextAnswer, journey: Journey, lead: @Composable ColumnScope.() -> Unit = {}) {
    val now by
        produceState(ServerClock.now(), answer.leaveAtMs, journey.boardAtMs) {
            while (true) {
                value = ServerClock.now()
                val soonest = listOfNotNull(answer.leaveAtMs, journey.boardAtMs).filter { it > value }.minOrNull()
                delay(if (soonest != null && soonest - value < 150_000) 1_000 else 15_000)
            }
        }
    val road = roadFor(journey, now)
    val top: Top = { head ->
        SkyHead {
            lead()
            head()
        }
        SkyGround(road)
        RoadLine(journey, now)
    }
    Steps(answer, journey, now, top)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    listOfNotNull(answer.leaveNote, answer.card?.estimate)
        .takeIf { it.isNotEmpty() }
        ?.let {
            Text(it.joinToString("\n"), style = MaterialTheme.typography.bodySmall, color = muted, modifier = Modifier.padding(top = 8.dp))
        }
    if (journey.bus != null && !journey.live)
        answer.qualityText?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = muted, modifier = Modifier.padding(top = 4.dp))
        }
}

@Composable
private fun Steps(answer: NextAnswer, journey: Journey, now: Long, top: Top) {
    val late = answer.leaveLate
    top {
        val muted = MaterialTheme.colorScheme.onSurfaceVariant
        Text(JourneyText.to(answer, journey, clockOf()), color = muted, maxLines = 2, overflow = TextOverflow.Ellipsis)
        LeaveHead(answer, journey, now)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOfNotNull(JourneyText.by(answer, journey, now), journey.slack)
                .joinToString(" · ")
                .takeIf { it.isNotEmpty() }
                ?.let {
                    Text(it, color = if (late) MaterialTheme.colorScheme.error else muted, modifier = Modifier.weight(1f, fill = false))
                }
            if (journey.live) Pill(stringResource(R.string.journey_live), goodColor())
            if (!answer.isClassPlan) answer.card?.crowd?.let { Pill(it, muted) }
        }
    }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val bus = journey.bus
    Column(Modifier.padding(top = 18.dp)) {
        val walk = journey.walk
        if (walk != null) {
            LinePoint(journey.leave ?: stringResource(R.string.journey_now), Dot.START, Line.Walk, JourneyText.walk(journey).orEmpty()) {
                Text(stringResource(R.string.journey_leave), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            }
        }
        if (bus != null)
            LinePoint(
                bus.board,
                if (walk == null) Dot.START else Dot.STOP,
                Line.Ride(Color(bus.color)),
                journey.change?.firstRideText ?: JourneyText.ride(journey).orEmpty(),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        bus.stop,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    BusBadge(bus.svc, bus.color, 13.sp, paid = bus.paid)
                    JourneyText.busIn(journey, now)?.let {
                        Text(it, style = MaterialTheme.typography.bodySmall, color = muted, maxLines = 1)
                    }
                }
            }
        journey.change?.let { c ->
            LinePoint(
                c.bus.board,
                Dot.STOP,
                Line.Ride(Color(c.bus.color)),
                listOf(c.changeText, c.rideText).filter { it.isNotEmpty() }.joinToString(" · "),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        c.stop,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    BusBadge(c.bus.svc, c.bus.color, 13.sp, paid = c.bus.paid)
                }
            }
        }
        journey.walkEnd?.let { w ->
            LinePoint(journey.arriveStop ?: "", Dot.STOP, Line.Walk, journey.text.walkEnd ?: stringResource(R.string.journey_walk, w)) {
                Text(journey.toStop, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            }
        }
        LinePoint(journey.arrive ?: "", Dot.END, null, null) {
            Text(
                if (bus == null || journey.walkEnd != null) journey.place else journey.toStop,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
        }
    }
    JourneyText.backup(answer, journey)?.let {
        Row(Modifier.padding(top = 14.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(R.drawable.ic_bus), contentDescription = null, tint = muted, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text(it, style = MaterialTheme.typography.bodyMedium, color = muted)
        }
    }
}

private enum class Dot {
    START,
    STOP,
    END,
}

private sealed interface Line {
    data object Walk : Line

    data class Ride(val color: Color) : Line
}

@Composable
private fun LinePoint(time: String, dot: Dot, line: Line?, below: String?, title: @Composable () -> Unit) {
    val c = MaterialTheme.colorScheme
    Row(Modifier.height(IntrinsicSize.Min)) {
        val wide = LocalDensity.current.fontScale.coerceIn(1f, 1.8f)
        Text(
            time,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.width(72.dp * wide).padding(top = 3.dp),
        )
        Column(Modifier.width(26.dp).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally) {
            val ring = c.onSurface
            val bg = c.background
            val accent = c.primary
            Canvas(Modifier.padding(top = 4.dp).size(20.dp)) {
                val mid = center
                when (dot) {
                    Dot.START -> drawCircle(accent, 7.dp.toPx(), mid)
                    Dot.STOP -> {
                        drawCircle(bg, 7.dp.toPx(), mid)
                        drawCircle(ring, 5.5.dp.toPx(), mid, style = Stroke(3.dp.toPx()))
                    }
                    Dot.END -> {
                        drawCircle(bg, 10.dp.toPx(), mid)
                        drawCircle(accent, 7.dp.toPx(), mid, style = Stroke(5.5.dp.toPx()))
                    }
                }
            }
            if (line != null) {
                val walkInk = c.onSurfaceVariant
                Canvas(Modifier.weight(1f).fillMaxWidth().padding(vertical = 3.dp)) {
                    val x = size.width / 2
                    when (line) {
                        Line.Walk ->
                            drawLine(
                                walkInk,
                                Offset(x, 0f),
                                Offset(x, size.height),
                                3.dp.toPx(),
                                StrokeCap.Round,
                                PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 6.dp.toPx())),
                            )
                        is Line.Ride -> drawLine(line.color, Offset(x, 0f), Offset(x, size.height), 7.dp.toPx(), StrokeCap.Round)
                    }
                }
            }
        }
        Column(Modifier.padding(start = 10.dp, top = 1.dp, bottom = if (line == null) 0.dp else 14.dp)) {
            title()
            below?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.bodySmall,
                    color = c.onSurfaceVariant,
                    modifier =
                        Modifier.padding(top = if (line is Line.Ride) 14.dp else 6.dp, bottom = if (line is Line.Ride) 14.dp else 0.dp),
                )
            }
        }
    }
}

private typealias Top = @Composable (@Composable ColumnScope.() -> Unit) -> Unit

private fun dueIn(journey: Journey, now: Long): Int = journey.boardAtMs?.let { ((it - now) / 1000).toInt() } ?: 0

internal fun roadFor(journey: Journey, now: Long): Road {
    val bus = journey.bus ?: return Road(shuttle = false)
    return Road(true, RoadBus(bus.color, dueIn(journey, now).coerceAtLeast(0) / 900f, journey.live), shuttle = false)
}

internal fun roadWords(stop: String, left: Int, live: Boolean): String {
    val n = (left / 60f).roundToInt()
    return when {
        left <= 0 -> L.s(R.string.journey_from, stop)
        live && BusTimes.arriving(left, "live") -> L.s(R.string.road_arriving, stop)
        live -> L.s(R.string.road_reaches, stop, n)
        else -> L.s(R.string.road_reaches_about, stop, maxOf(1, n))
    }
}

@Composable
private fun RoadLine(journey: Journey, now: Long) {
    if (LocalSky.current == null) return
    val bus = journey.bus ?: return
    val text = roadWords(bus.stop, dueIn(journey, now), journey.live)
    Row(
        Modifier.layout { m, c ->
            val p = m.measure(c)
            val up = 12.dp.roundToPx()
            layout(p.width, p.height - up) { p.place(0, -up) }
        },
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        BusBadge(bus.svc, bus.color, 14.sp, paid = bus.paid)
        Text(
            buildAnnotatedString {
                append(text)
                val at = text.indexOf(bus.stop)
                if (at >= 0) addStyle(SpanStyle(fontWeight = FontWeight.Bold), at, at + bus.stop.length)
            }
        )
    }
}

@Composable
private fun clockOf(): (Long) -> String {
    val ctx = LocalContext.current
    return { clock(ctx, it) }
}

@Composable
private fun LeaveHead(answer: NextAnswer, journey: Journey, now: Long) {
    val text = JourneyText.leaveIn(answer, journey, now)
    val time = JourneyText.leaveTime(answer, journey, now)
    val c = MaterialTheme.colorScheme
    val accent = c.primary
    val head = buildAnnotatedString {
        append(text)
        val at = time?.let { text.indexOf(it) } ?: -1
        when {
            answer.leaveLate -> {}
            at >= 0 -> addStyle(SpanStyle(color = accent), at, at + time!!.length)
            time == null -> addStyle(SpanStyle(color = accent), 0, text.length)
        }
    }
    Text(
        head,
        fontSize = 34.sp,
        lineHeight = 38.sp,
        fontWeight = FontWeight.ExtraBold,
        letterSpacing = (-0.5).sp,
        color = if (answer.leaveLate) c.error else c.onSurface,
        modifier = Modifier.padding(top = 2.dp, bottom = 2.dp),
    )
}

internal fun badgeText(svc: String, paid: Boolean): String = if (paid) "$svc \$" else svc

@Composable
internal fun BusBadge(svc: String, color: Long, size: TextUnit, pad: Dp = 6.dp, paid: Boolean = false, even: Boolean = false) {
    val said = stringResource(if (paid) R.string.a11y_bus_paid else R.string.a11y_bus, svc)
    val least = if (even) with(LocalDensity.current) { (size * 2.4f).toDp() } else 0.dp
    Text(
        badgeText(svc, paid),
        color = inkOn(Color(color)),
        fontWeight = FontWeight.ExtraBold,
        fontSize = size,
        maxLines = 1,
        textAlign = TextAlign.Center,
        modifier =
            Modifier.widthIn(min = least)
                .background(Color(color), RoundedCornerShape(6.dp))
                .padding(horizontal = pad, vertical = 1.dp)
                .semantics { contentDescription = said },
    )
}
