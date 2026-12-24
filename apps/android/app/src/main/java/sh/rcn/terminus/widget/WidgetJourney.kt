package sh.rcn.terminus.widget

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import sh.rcn.terminus.Journey
import sh.rcn.terminus.JourneyBus
import sh.rcn.terminus.JourneyText
import sh.rcn.terminus.L
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock

internal fun journeyHeight(journey: Journey): Dp = STEP * stepRows(journey) - (if (lastUnder(journey) == null) 12.dp else 0.dp)

internal fun stepRows(journey: Journey): Int =
    (if (journey.walk != null) 1 else 0) + (if (journey.bus != null) 1 else 0) + (if (journey.change != null) 1 else 0) + 1

private fun lastUnder(journey: Journey): String? = journey.walkEnd?.let { JourneyText.arriveWhere(journey) } ?: journey.slack

private fun solid(argb: Long) = ColorProvider(Color(argb))

@Composable internal fun headLines(): Int = if (LocalContext.current.resources.configuration.fontScale > 1.15f) 2 else 1

@Composable private fun widen(): Float = LocalContext.current.resources.configuration.fontScale.coerceIn(1f, 1.8f)

private val STEP = 38.dp

@Composable
internal fun WidgetJourney(journey: Journey, inks: Inks, page: ColorProvider) {
    val bus = journey.bus
    val now = ServerClock.now()
    Column(GlanceModifier.fillMaxWidth()) {
        journey.walk?.let {
            Step(
                journey.leave ?: L.s(R.string.journey_now),
                Dot.YOU,
                Rail.WALK,
                L.s(R.string.journey_leave),
                JourneyText.walk(journey),
                null,
                inks,
                page,
            )
        }
        if (bus != null) {
            Step(
                bus.board,
                Dot.STOP,
                Rail.Ride(bus.color),
                bus.stop,
                journey.change?.firstRideText ?: JourneyText.ride(journey),
                bus to JourneyText.busIn(journey, now),
                inks,
                page,
            )
        }
        journey.change?.let { c ->
            Step(c.bus.board, Dot.STOP, Rail.Ride(c.bus.color), c.stop, c.changeText, c.bus to null, inks, page)
        }
        val there = if (bus != null) journey.toStop.ifEmpty { journey.place } else journey.place
        Step(journey.arriveStop ?: journey.arrive.orEmpty(), Dot.THERE, null, there, lastUnder(journey), null, inks, page, last = true)
    }
}

private enum class Dot {
    YOU,
    STOP,
    THERE,
}

private sealed interface Rail {
    data object WALK : Rail

    data class Ride(val color: Long) : Rail
}

@Composable
private fun Step(
    time: String,
    dot: Dot,
    rail: Rail?,
    name: String,
    under: String?,
    bus: Pair<JourneyBus, String?>?,
    inks: Inks,
    page: ColorProvider,
    last: Boolean = false,
) {
    Row(GlanceModifier.fillMaxWidth().height(if (last && under == null) STEP - 12.dp else STEP), verticalAlignment = Alignment.Top) {
        Text(
            time,
            style = TextStyle(color = inks.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium),
            maxLines = 1,
            modifier = GlanceModifier.width(52.dp * widen()),
        )
        Column(GlanceModifier.width(16.dp).padding(top = 3.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            when (dot) {
                Dot.YOU -> Box(GlanceModifier.size(12.dp).cornerRadius(6.dp).background(inks.accent)) {}
                else ->
                    Box(
                        GlanceModifier.size(12.dp).cornerRadius(6.dp).background(if (dot == Dot.THERE) inks.accent else inks.ink),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(GlanceModifier.size(6.dp).cornerRadius(3.dp).background(page)) {}
                    }
            }
            when (rail) {
                Rail.WALK ->
                    Column(GlanceModifier.padding(top = 3.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        repeat(4) {
                            Box(GlanceModifier.size(2.5.dp).cornerRadius(1.dp).background(inks.muted)) {}
                            Spacer(GlanceModifier.height(2.5.dp))
                        }
                    }
                is Rail.Ride ->
                    Box(
                        GlanceModifier.padding(top = 2.dp)
                            .width(3.dp)
                            .height(STEP - 17.dp)
                            .cornerRadius(1.5.dp)
                            .background(solid(rail.color))
                    ) {}
                null -> {}
            }
        }
        Spacer(GlanceModifier.width(6.dp))
        Column(GlanceModifier.defaultWeight()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(name, style = TextStyle(color = inks.ink, fontSize = 13.sp, fontWeight = FontWeight.Bold), maxLines = 1)
                bus?.let { (b, inAt) ->
                    Spacer(GlanceModifier.width(6.dp))
                    Badge(b.svc, b.color, b.paid)
                    inAt?.let {
                        Spacer(GlanceModifier.width(6.dp))
                        Small(it, inks.muted, 11.sp)
                    }
                }
            }
            under?.let { Small(it, inks.muted, 11.5.sp) }
        }
    }
}
