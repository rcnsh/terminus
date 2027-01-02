package sh.rcn.terminus.widget

import android.graphics.Bitmap
import androidx.compose.runtime.Composable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.toCome

internal enum class WidgetShape {
    BAR,
    SQUARE,
    TRIP,
    DAY;

    val roomy: Boolean
        get() = this == TRIP || this == DAY

    companion object {
        fun of(widthDp: Float, heightDp: Float): WidgetShape =
            when {
                heightDp < 130f -> BAR
                widthDp < 220f -> SQUARE
                heightDp >= 290f && widthDp >= 250f -> DAY
                else -> TRIP
            }
    }
}

internal class Scene(
    val look: WidgetLook,
    val face: Face,
    val answer: NextAnswer?,
    val refresh: Action?,
    val chips: List<Mode>,
    val showing: Mode,
    val chipAction: (Mode) -> Action,
    val day: () -> DayPlan?,
    val dayOld: (Long) -> Boolean,
    val nearby: () -> NearbyView? = { null },
    val backdrop: @Composable (height: Float, draw: () -> Bitmap) -> Unit = { height, draw -> SkyImage(height.dp, draw) },
)

private val PAD = 14.dp

private fun strip(skyH: Float, textH: Float, min: Float, max: Float): Float = (skyH - textH + 10f).coerceIn(min, max)

@Composable
private fun HeadRow(text: String?, s: Scene, inks: Inks, noted: List<List<Line>>?, bus: BusRow? = null) {
    Row(GlanceModifier.fillMaxWidth().height(HEAD_ROW_DP.dp), verticalAlignment = Alignment.CenterVertically) {
        if (bus != null) BusRowOf(bus, inks, GlanceModifier.defaultWeight())
        else if (noted != null) NoteRows(noted, inks, GlanceModifier.defaultWeight())
        else Small(text.orEmpty(), inks.muted, 12.sp, modifier = GlanceModifier.defaultWeight())
        s.refresh?.let { RefreshButton(it, inks, HEAD_BUTTON_DP.dp) }
    }
}

private const val HEAD_BUTTON_DP = 28f
private const val TRIP_TOP_DP = 6f
private const val TRIP_SP = 26f
private const val DAY_SP = 28f
private const val LEG_SP = 13f
private const val LEG_ROW_DP = 28f

private fun Scene.buttonDp(side: Float): Float = if (refresh == null) 0f else side + 8f

@Composable
internal fun TripLayout(s: Scene, w: Float, h: Float) {
    val ctx = LocalContext.current
    val across = w - 2 * PAD.value
    val chipsH = if (s.chips.isNotEmpty()) 44f else 0f
    val (face, headSp) = textRoom().fitOldTrip(s.face, TRIP_SP, across, h - chipsH - 8f - TRIP_TOP_DP - HEAD_ROW_DP)
    val sky = s.look.sky
    val textFull = 6f + 36f + 32f
    var leg = face.leg != null
    var sub = face.isNoted || face.sub != null || face.pill != null
    val tileH = if (face.tile != null) 54f else 0f
    fun need() = textFull + (if (sub) 22f else 0f) + tileH + 28f + (if (leg) LEG_ROW_DP else 0f) + chipsH + 8f
    val textTall = TRIP_TOP_DP + HEAD_ROW_DP + textRoom().headlineAndNoteTall(face, headSp, across, headLines()) + tileH
    if (need() > h) leg = false
    if (need() > h) sub = false
    if (face.isNoted && textTall > h - chipsH - 8f - (if (leg) LEG_ROW_DP else 0f)) sub = false
    val beside = across - s.buttonDp(HEAD_BUTTON_DP)
    val bus = face.leg?.takeIf { face.dim && !leg && it.svc != null }?.let { BusRow.of(textRoom(), face, it, beside, HEAD_ROW_DP, !sub) }
    val noted =
        if (sub || !face.isNoted || bus != null) null
        else {
            val room = textRoom()
            headWithNote(room, face, face.heading, beside, HEAD_ROW_DP) ?: listOf(listOf(noteAlone(room, face, beside)))
        }
    val groundH = (if (leg) LEG_ROW_DP else 0f) + chipsH + 8f
    val skyH = h - groundH
    val textH = textFull + (if (sub) 22f else 0f) + tileH
    val stripDp = strip(skyH, textH, 26f, 52f)
    Box(GlanceModifier.fillMaxSize()) {
        s.backdrop(skyH) { skyBitmap(ctx, s.look, w, skyH, stripDp / 92f, face.road, moon = Offset(34f, 58f)) }
        Column(GlanceModifier.fillMaxSize().padding(horizontal = PAD)) {
            Column(GlanceModifier.fillMaxWidth().height(skyH.dp).padding(top = TRIP_TOP_DP.dp)) {
                HeadRow(face.heading, s, sky, noted, bus)
                Headline(face, sky, headSp.sp)
                if (sub) SubLine(face, sky, across)
                face.tile?.let {
                    Spacer(GlanceModifier.height(8.dp))
                    TileBox(it, sky)
                }
            }
            if (leg)
                Box(GlanceModifier.fillMaxWidth().height(LEG_ROW_DP.dp), contentAlignment = Alignment.CenterStart) {
                    face.leg?.let {
                        val (whole, sp) = textRoom().wholeLeg(it, LEG_SP, across, LEG_ROW_DP)
                        LegRow(whole, s.look.ground, sp.sp)
                    }
                }
            if (s.chips.isNotEmpty()) ModeChips(s.chips, s.showing, s.look.ground, s.chipAction)
        }
    }
}

@Composable
internal fun DayLayout(s: Scene, w: Float, h: Float) {
    val ctx = LocalContext.current
    val room = textRoom()
    val (face, headSp) = room.fitOldTrip(s.face, DAY_SP, w - 2 * PAD.value)
    val sky = s.look.sky
    val ground = s.look.ground
    val sub = face.isNoted || face.sub != null || face.pill != null
    val textH = 10f + 40f + (if (face.heading != null) 18f else 0f) + 36f + (if (sub) 24f else 0f) + (if (face.tile != null) 58f else 0f)
    val headingH = if (face.heading != null) room.tall(HEAD_SP) + 2f else 0f
    val textTall = 10f + 40f + headingH + room.headlineAndNoteTall(face, headSp, w - 2 * PAD.value, headLines())
    val skyH = maxOf(textH + 40f, if (face.isNoted) textTall + 8f else 0f)
    val journey = face.journey?.takeIf { s.answer?.card?.phase != "riding" }
    val bodyH = journey?.let { journeyHeight(it).value } ?: if (face.leg != null) 30f else 0f
    var left = h - skyH - bodyH - 12f
    val wall = System.currentTimeMillis()
    val nearby = if (left >= NEARBY_PAIR_HEAD_DP + NEARBY_PAIR_DP) s.nearby()?.takeIf { it.buses(wall).isNotEmpty() } else null
    if (nearby != null) left -= NEARBY_PAIR_HEAD_DP + NEARBY_PAIR_DP
    val now = ServerClock.now()
    val upcoming = s.day()?.takeIf { it.date == null || it.date == OfflineDay.sgtDate(now) }?.items?.filter { it.toCome }.orEmpty()
    val rows = ((left - 30f) / 30f).toInt().coerceIn(0, 6)
    val today = upcoming.take(rows)
    val nearbyRows = if (nearby != null && today.isEmpty() && left >= NEARBY_PAIR_DP && nearby.buses(wall).size > 2) 2 else 1
    Box(GlanceModifier.fillMaxSize()) {
        s.backdrop(skyH) { skyBitmap(ctx, s.look, w, skyH, 50f / 92f, face.road, moon = Offset(34f, 80f)) }
        Column(GlanceModifier.fillMaxSize().padding(horizontal = PAD)) {
            Column(GlanceModifier.fillMaxWidth().height(skyH.dp).padding(top = 10.dp)) {
                Row(GlanceModifier.fillMaxWidth().height(40.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(GlanceModifier.defaultWeight()) {
                        if (s.chips.isNotEmpty()) ModeChips(s.chips, s.showing, sky, s.chipAction)
                        else Small("terminus", sky.ink, 15.sp, bold = true)
                    }
                    s.refresh?.let { RefreshButton(it, sky) }
                }
                face.heading?.let { Small(it, sky.muted, 12.sp, modifier = GlanceModifier.padding(top = 2.dp)) }
                Headline(face, sky, headSp.sp)
                if (sub) SubLine(face, sky, w - 2 * PAD.value)
                face.tile?.let {
                    Spacer(GlanceModifier.height(8.dp))
                    TileBox(it, sky)
                }
            }
            Spacer(GlanceModifier.height(6.dp))
            when {
                journey != null -> WidgetJourney(journey, ground, s.look.pageColor)
                face.leg != null -> {
                    val (whole, sp) = room.wholeLeg(face.leg, LEG_SP, w - 2 * PAD.value)
                    LegRow(whole, ground, sp.sp)
                }
            }
            nearby?.let { NearbyPair(it, w - 2 * PAD.value, ground, wall, nearbyRows) }
            if (today.isNotEmpty()) Today(today, s.dayOld(now), ground)
        }
    }
}

@Composable
private fun Today(items: List<DayItem>, old: Boolean, inks: Inks) {
    val ctx = LocalContext.current
    val ink = if (old) inks.muted else inks.ink
    Column(GlanceModifier.fillMaxWidth().padding(top = 8.dp)) {
        Text(
            L.s(R.string.today_heading).uppercase(),
            style = TextStyle(color = inks.muted, fontSize = 11.sp, fontWeight = FontWeight.Medium),
            maxLines = 1,
        )
        items.forEach { item ->
            Column(GlanceModifier.fillMaxWidth()) {
                Box(GlanceModifier.fillMaxWidth().height(1.dp).background(inks.line)) {}
                Row(GlanceModifier.fillMaxWidth().height(29.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        clock(ctx, item.startsAtMs),
                        style = TextStyle(color = ink, fontSize = 13.sp, fontWeight = FontWeight.Bold),
                        maxLines = 1,
                        modifier = GlanceModifier.width(58.dp),
                    )
                    Text(item.title, style = TextStyle(color = ink, fontSize = 13.sp), maxLines = 1)
                    item.line?.let { Text("  $it", style = TextStyle(color = inks.muted, fontSize = 12.sp), maxLines = 1) }
                }
            }
        }
    }
}

@Composable
internal fun SquareLayout(s: Scene, w: Float, h: Float) {
    val ctx = LocalContext.current
    val room = textRoom()
    val across = w - 2 * SQUARE_PAD_DP
    val footH = FOOT_DP
    val skyH = h - footH - 4f
    val (face, headSp) = room.fitOldTrip(s.face, if (s.face.headline.length <= 12) 28f else 20f, across, skyH - TOP_DP - HEAD_ROW_DP)
    val sky = s.look.sky
    val big = face.big
    val stripDp = (skyH * 0.32f).coerceIn(24f, 44f)
    val color =
        when {
            face.dim -> sky.muted
            face.late -> sky.late
            else -> sky.ink
        }
    val foot =
        face.journey?.bus?.let { Leg(it.svc, it.color, it.paid, "${it.stop} ${it.board}") }
            ?: face.leg?.withoutFrom()
            ?: face.tile?.let { Leg(null, 0, false, it.title) }
    val head = if (big != null && !face.bigFirst) face.bigLabel else face.tile?.label ?: face.journey?.text?.place ?: face.heading
    val bigSp = if (big == null) headSp else if (big.length > 6) 30f else 38f
    val note =
        if (!face.isNoted) null
        else {
            val bigH =
                if (big != null) room.digitsTall(bigSp) else room.tall(bigSp) * if (room.holds(face.headline, bigSp, across, true)) 1 else 2
            val under = skyH - TOP_DP - HEAD_ROW_DP - bigH - stripDp * HILLS
            SquareNote.of(room, face, head, across, s.buttonDp(HEAD_BUTTON_DP), under, foot)
        }
    Box(GlanceModifier.fillMaxSize()) {
        s.backdrop(skyH) { skyBitmap(ctx, s.look, w, skyH, stripDp / 92f, face.road, moon = Offset(30f, 100f)) }
        Column(GlanceModifier.fillMaxSize().padding(horizontal = SQUARE_PAD_DP.dp)) {
            Column(GlanceModifier.fillMaxWidth().height(skyH.dp).padding(top = TOP_DP.dp)) {
                HeadRow(head, s, sky, (note as? SquareNote.Head)?.rows)
                if (big != null) {
                    Row(verticalAlignment = Alignment.Bottom) {
                        Text(
                            big,
                            style = TextStyle(color = color, fontWeight = FontWeight.Bold, fontSize = bigSp.sp),
                            maxLines = 1,
                        )
                        if (face.bigFirst)
                            face.bigLabel?.let {
                                Small(it, sky.muted, 13.sp, modifier = GlanceModifier.padding(start = 4.dp, bottom = 7.dp))
                            }
                    }
                } else if (face.placeholder) {
                    HeadlineBar(face.headline, sky, 28.sp, width = (w - 48f).coerceIn(60f, 150f).dp)
                } else {
                    Text(
                        face.headline,
                        style = TextStyle(color = color, fontWeight = FontWeight.Bold, fontSize = bigSp.sp),
                        maxLines = 2,
                    )
                }
                if (note is SquareNote.Under) Words(note.line, sky)
                else if (foot == null && note == null)
                    face.sub?.let { Small(it, sky.muted, 12.sp, lines = 2, modifier = GlanceModifier.padding(top = 4.dp)) }
            }
            Box(GlanceModifier.fillMaxWidth().height(footH.dp), contentAlignment = Alignment.CenterStart) {
                if (note is SquareNote.Foot) Words(note.line, s.look.ground)
                else if (note is SquareNote.Beside) BusRowOf(note.bus, s.look.ground)
                else
                    foot?.let {
                        val (whole, sp) = room.wholeLeg(it, HEAD_SP, across, footH)
                        LegRow(whole, s.look.ground, sp.sp)
                    }
            }
        }
    }
}

private const val SQUARE_PAD_DP = 12f
private const val TOP_DP = 6f
private const val HILLS = 0.6f

@Composable
internal fun BarLayout(s: Scene, w: Float, h: Float) {
    val ctx = LocalContext.current
    val face = s.face
    val sky = s.look.sky
    val leg = face.leg
    val fit = BarFit.of(textRoom(), face, w, h, s.buttonDp(BarFit.BUTTON_DP))
    Box(GlanceModifier.fillMaxSize()) {
        s.backdrop(h) { barBitmap(ctx, s.look, w, h, minOf(110f, w * 0.3f)) }
        Row(
            GlanceModifier.fillMaxSize().padding(start = BarFit.START_DP.dp, end = BarFit.END_DP.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            leg?.svc
                ?.takeIf { !fit.isBadgeUnder }
                ?.let {
                    Badge(it, leg.color, leg.paid, big = true)
                    Spacer(GlanceModifier.width(BarFit.BADGE_GAP_DP.dp))
                }
            Column(GlanceModifier.defaultWeight()) {
                Headline(face.copy(headline = fit.headline), sky, fit.headSp.sp, lines = fit.headRows)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    leg?.svc
                        ?.takeIf { fit.isBadgeUnder }
                        ?.let {
                            Badge(it, leg.color, leg.paid, scale = fit.smallScale)
                            Spacer(GlanceModifier.width(BarFit.SMALL_GAP_DP.dp))
                        }
                    fit.small.forEach { Words(it, sky) }
                    if (fit.isMarked && fit.small.isNotEmpty()) Spacer(GlanceModifier.width(BarFit.SMALL_GAP_DP.dp))
                    if (fit.isMarked) WarningMark(sky, textRoom().dp(BarFit.MARK_SP * fit.smallScale))
                }
            }
            s.refresh?.takeIf { fit.hasButton }?.let { RefreshButton(it, sky, BarFit.BUTTON_DP.dp) }
        }
    }
}
