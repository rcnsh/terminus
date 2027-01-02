package sh.rcn.terminus.widget

import android.content.Context
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import androidx.compose.runtime.Composable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.AndroidRemoteViews
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.L
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.NewToNus
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.dayName
import sh.rcn.terminus.dayShort
import sh.rcn.terminus.hour12
import sh.rcn.terminus.ui.Road
import sh.rcn.terminus.ui.eta

internal class NearbyView(
    val paired: Boolean,
    val stops: List<NearbyStop>?,
    val all: List<NearbyStop>?,
    val swap: NearbySwap.Swap?,
    val fetchedAt: Long?,
    val error: String?,
    val page: Int = 0,
    val home: NearHome? = null,
    val isPlaced: Boolean = true,
) {
    val first: NearbyStop?
        get() = stops?.firstOrNull()

    fun old(now: Long, shown: List<StopBus> = buses(now)): Boolean =
        first != null && fetchedAt != null && now - fetchedAt > WidgetModes.NEARBY_OLD_MS && (shown.isEmpty() || shown.any { !it.first })

    fun problem(now: Long, shown: List<StopBus> = buses(now), button: Boolean = true): String? =
        when {
            !paired -> L.s(DeviceKind.word(R.string.tap_to_pair))
            checking -> L.s(R.string.checking)
            stops == null -> error ?: L.s(tapToSee(button))
            first == null -> error ?: L.s(R.string.no_stops_near)
            shown.isEmpty() -> nothingDue(first!!, now, button)
            else -> null
        }

    fun nothingDue(stop: NearbyStop, now: Long, button: Boolean = true): String =
        L.s(
            when {
                old(now, emptyList()) -> tapToSee(button)
                stop.available -> R.string.no_buses_due
                else -> R.string.no_live_data
            }
        )

    private fun tapToSee(button: Boolean) = if (button) R.string.nearby_tap_refresh else R.string.nearby_tap

    val checking: Boolean
        get() = paired && error == UPDATING && stops.isNullOrEmpty()

    fun buses(now: Long): List<StopBus> = first?.let { busesAt(it, now) }.orEmpty()

    fun busesAt(stop: NearbyStop, now: Long): List<StopBus> {
        val at = fetchedAt ?: 0L
        val buses = NearbyBoard.buses(stop, at, now, ServerClock.skewMs)
        val current = (error == null || error == UPDATING) && now - at <= WidgetModes.NEARBY_OLD_MS
        return if (current) buses else buses.map { it.copy(current = false) }
    }

    companion object {
        fun of(
            paired: Boolean,
            reply: NearbyReply?,
            swap: NearbySwap.Swap?,
            fetchedAt: Long?,
            error: String?,
            page: Int,
            now: Long,
        ) =
            NearbyView(
                paired,
                reply?.stops?.let { NearbySwap.order(it, swap, now) },
                reply?.stops,
                swap,
                fetchedAt,
                error,
                page,
                reply?.home,
                reply?.isPlaced ?: true,
            )
    }
}

internal class NearbyControls(
    val refresh: Action?,
    val page: ((Int) -> Action)?,
    val chips: List<Mode> = emptyList(),
    val showing: Mode = Mode.Nearby,
    val chipAction: (Mode) -> Action = { error("no chips") },
)

private val PAD = 14.dp

private const val SKY_DP = 72f
private const val CHIPS_SKY_DP = 94f
private const val SKY_HEAD_DP = 34f
private const val SWAP_DP = 34f
private const val REFRESH_DP = 32f

@Composable
internal fun NearbyLayout(
    look: WidgetLook,
    w: Float,
    h: Float,
    v: NearbyView,
    c: NearbyControls,
    backdrop: @Composable (skyH: Float, moon: Offset?) -> Unit = { skyH, moon -> Backdrop(look, w, skyH, moon) },
) {
    val now = System.currentTimeMillis()
    val chipsOnTop = c.chips.isNotEmpty()
    val newcomer = NewToNus.on(LocalContext.current)
    val beside = v.stops?.let { NearbyBoard.beside(it) { st -> v.busesAt(st, now) } }
    val sidesSky = if (chipsOnTop) CHIPS_SKY_DP else NearbyFit.SIDES_SKY_DP
    val sides = beside?.let { NearbyFit.sides(w, h, sidesSky, newcomer) }
    val skyH = if (sides != null) sidesSky else if (chipsOnTop) CHIPS_SKY_DP else SKY_DP
    val fit = sides ?: NearbyFit.of(w, h, skyH)
    when (fit.kind) {
        NearbyFit.Kind.MINI -> NearbyMini(look, w, h, v, now)
        NearbyFit.Kind.BAR -> NearbyBar(look, w, h, v, now, c)
        else -> NearbySky(look, w, h, skyH, fit, v, c, now, beside.takeIf { sides != null }, newcomer, backdrop)
    }
}

@Composable
private fun Backdrop(look: WidgetLook, w: Float, skyH: Float, moon: Offset?) {
    val ctx = LocalContext.current
    SkyImage(skyH.dp) { skyBitmap(ctx, look, w, skyH, 15f / 92f, Road(stop = true, shuttle = false), moon) }
}

internal fun oldNotes(at: String?): List<String> = listOfNotNull(at?.let { L.s(R.string.nearby_old, it) }, L.s(R.string.nearby_old_short))

internal fun oldNotes(ctx: Context, v: NearbyView): List<String> = oldNotes(shortClock(ctx, v.fetchedAt!!))

internal fun failedNotes(error: String): List<String> =
    listOf(error, L.s(R.string.couldnt_load)).filterIndexed { i, words -> i == 0 || words.length < error.length }

internal fun noBusesNotes(ctx: Context, v: NearbyView, old: Boolean): List<String> =
    v.error?.takeIf { it != UPDATING && v.first != null }?.let(::failedNotes) ?: if (old) oldNotes(ctx, v) else emptyList()

internal fun headNotes(ctx: Context, v: NearbyView, buses: List<StopBus>, old: Boolean): List<Line> =
    when {
        v.error == UPDATING -> listOf(Line(L.s(R.string.updating), HEAD_SP))
        v.error != null && v.first != null -> failedNotes(v.error).map { Line(it, HEAD_SP, Tone.Late) }
        old -> oldNotes(ctx, v).map { Line(it, HEAD_SP, Tone.Late) }
        buses.any { it.first } -> v.first?.let(::missingNotes).orEmpty().map { Line(it, HEAD_SP) }
        else -> emptyList()
    }

private fun missingNotes(stop: NearbyStop): List<String> {
    val none = L.s(R.string.no_live_data)
    return if (!stop.available) listOf(none) else stop.starts?.note?.let { listOf(it, none) }.orEmpty()
}

private fun Tone.on(inks: Inks): ColorProvider =
    when (this) {
        Tone.Muted -> inks.muted
        Tone.Ink -> inks.ink
        Tone.Late -> inks.late
    }

@Composable
internal fun Words(line: Line, inks: Inks, modifier: GlanceModifier = GlanceModifier) {
    val weight = if (line.bold) FontWeight.Bold else FontWeight.Normal
    val style = TextStyle(color = line.tone.on(inks), fontSize = line.sp.sp, fontWeight = weight)
    Text(line.text, style = style, maxLines = line.rows, modifier = modifier)
}

@Composable
private fun SkeletonRows(rows: Int, inks: Inks) {
    Column(GlanceModifier.fillMaxWidth().semantics { contentDescription = L.s(R.string.checking) }) {
        for (i in 0 until rows) {
            Row(GlanceModifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                WidgetBar(28.dp, 20.dp, inks)
                Spacer(GlanceModifier.width(10.dp))
                WidgetBar(listOf(120.dp, 96.dp, 108.dp)[i % 3], 12.dp, inks)
                Spacer(GlanceModifier.defaultWeight())
                WidgetBar(44.dp, 14.dp, inks)
            }
        }
    }
}

internal fun title(v: NearbyView): String =
    when {
        !v.paired -> "terminus"
        else -> v.first?.let { it.longName ?: it.name } ?: L.s(R.string.chip_nearby)
    }

internal fun homeTitle(v: NearbyView): String? = v.home?.let { home -> v.first?.let { "${home.label} · ${it.name}" } }

@Composable
private fun NearbyMini(look: WidgetLook, w: Float, h: Float, v: NearbyView, now: Long) {
    val ctx = LocalContext.current
    val ink = look.ground
    val buses = v.buses(now)
    val old = v.old(now)
    val b = buses.firstOrNull()
    val room = textRoom()
    val said = if (old) null else v.problem(now, buses, button = false)
    val notes = if (b != null) emptyList() else noBusesNotes(ctx, v, old)
    val without =
        if (b != null) null
        else
            homeWithoutBuses(room, v, notes, said, w - 24f, h - 8f)
                ?: warnedWithoutBuses(room, title(v), notes, said?.let { Line(it, 12f, Tone.Late) }, old, w - 24f, h - 8f)
    if (without != null) {
        Column(GlanceModifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            without.forEach { Words(it, ink) }
        }
        return
    }
    Column(GlanceModifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        if (b == null) {
            Small(title(v), ink.muted, 11.sp)
            if (v.checking) Box(GlanceModifier.padding(top = 4.dp)) { HeadlineBar(L.s(R.string.checking), ink, 16.sp, 90.dp) }
            else Small(said.orEmpty(), ink.ink, 12.sp, lines = 2, modifier = GlanceModifier.padding(top = 2.dp))
            return@Column
        }
        val text = MiniText.of(ctx, room, w, h, v, b, now)
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Row(GlanceModifier.defaultWeight()) { text.heads[0].forEach { Words(it, ink) } }
            if (text.clock) Box(GlanceModifier.padding(start = 6.dp)) { NowClock(ink.muted, ink.muted, 11f * text.words, label = false) }
        }
        text.heads.drop(1).forEach { row -> Row { row.forEach { Words(it, ink) } } }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Badge(b.svc, b.color, b.paid, scale = text.time)
            Spacer(GlanceModifier.width(BADGE_GAP_DP.dp))
            TimeText(b, ink, old, 20.sp * text.time)
        }
        text.under?.let { Words(it, ink) }
    }
}

@Composable
private fun NearbyBar(look: WidgetLook, w: Float, h: Float, v: NearbyView, now: Long, c: NearbyControls) {
    val ctx = LocalContext.current
    val ink = look.ground
    val buses = v.buses(now)
    val old = v.old(now)
    val shown = buses.take(2)
    val room = textRoom()
    val text = if (shown.isEmpty()) null else BarText.of(ctx, room, w, h, v, shown, now)
    val start = if (v.home == null && text?.heads.isNullOrEmpty()) BarText.START_DP else BarText.HEADED_START_DP
    Row(GlanceModifier.fillMaxSize().padding(start = start.dp, end = BarText.END_DP.dp), verticalAlignment = Alignment.CenterVertically) {
        if (text == null) {
            val across = w - start - BarText.END_DP - BarText.BUTTON_DP - BarText.COLUMN_EDGES_DP
            val notes = noBusesNotes(ctx, v, old)
            val said = v.problem(now, buses)
            val without =
                homeWithoutBuses(room, v, notes, said, across, h)
                    ?: warnedWithoutBuses(room, title(v), notes, said?.let { Line(it, 13f, Tone.Ink) }, old, across, h)
            Column(GlanceModifier.defaultWeight().padding(horizontal = 8.dp)) {
                if (without != null) {
                    without.forEach { Words(it, ink) }
                    return@Column
                }
                Small(title(v), ink.muted, 11.sp)
                if (v.checking) HeadlineBar(L.s(R.string.checking), ink, 16.sp, 120.dp)
                else Small(said.orEmpty(), ink.ink, 13.sp, lines = 2)
            }
        } else {
            val columns = GlanceModifier.fillMaxWidth()
            Column(GlanceModifier.defaultWeight()) {
                text.heads.forEach { row -> Row(GlanceModifier.padding(horizontal = 8.dp)) { row.forEach { Words(it, ink) } } }
                Row(if (text.heads.isEmpty()) columns.fillMaxHeight() else columns, verticalAlignment = Alignment.CenterVertically) {
                    shown.forEachIndexed { i, b ->
                        if (i > 0) {
                            if (text.heads.isEmpty()) VRule(ink, 12.dp)
                            else Box(GlanceModifier.width(1.dp).height((text.columnsTall - 8f).dp).background(ink.line)) {}
                        }
                        BarBus(b, text.under[i], text.time, ink, old, GlanceModifier.defaultWeight().padding(horizontal = 8.dp))
                    }
                }
            }
        }
        c.refresh?.let { RefreshButton(it, ink, 28.dp) }
    }
}

@Composable
private fun BarBus(b: StopBus, under: List<Line>, scale: Float, ink: Inks, old: Boolean, modifier: GlanceModifier) {
    Column(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Badge(b.svc, b.color, b.paid, scale = scale)
            Spacer(GlanceModifier.width(BADGE_GAP_DP.dp))
            TimeText(b, ink, old, 20.sp * scale)
        }
        under.forEach {
            Words(it, ink, if (it.tone == Tone.Ink) GlanceModifier.padding(top = NEXT_GAP_DP.dp) else GlanceModifier)
        }
    }
}

@Composable
private fun NearbySky(
    look: WidgetLook,
    w: Float,
    h: Float,
    skyH: Float,
    fit: NearbyFit,
    v: NearbyView,
    c: NearbyControls,
    now: Long,
    beside: NearbyStop?,
    newcomer: Boolean,
    backdrop: @Composable (skyH: Float, moon: Offset?) -> Unit,
) {
    val ctx = LocalContext.current
    val sky = look.sky
    val ground = look.ground
    val buses = v.buses(now)
    val besideBuses = beside?.let { v.busesAt(it, now) }.orEmpty()
    val area = h - skyH
    val next = if (fit.kind == NearbyFit.Kind.TILES) nextStop(v, buses, fit, area, now) else null
    val shown = buses + besideBuses + next?.second.orEmpty()
    val old = v.old(now, shown)
    val moon = Offset(110f, 20f).takeIf { w >= 300f && beside == null }
    val other = v.first?.takeIf { beside == null }?.let { NearbySwap.offer(v.all.orEmpty(), v.swap, now, listOf(it.code)) }
    val swapW = if (other != null) SWAP_DP else 0f
    val buttons = swapW + if (c.refresh != null) REFRESH_DP else 0f
    val names = listOfNotNull(title(v), v.first?.name)
    val inRow = beside != null || c.chips.isNotEmpty()
    val rowW = w - 2 * PAD.value - if (c.chips.isEmpty()) buttons else swapW
    val room = textRoom()
    val notes = if (v.first == null) emptyList() else headNotes(ctx, v, shown, old)
    val label = v.home?.label
    val home = v.home?.takeIf { inRow && notes.isEmpty() }?.let { HomeTitle.of(room, names, it.label, shortClock(ctx, now), rowW) }
    val notedRow = if (inRow && notes.isNotEmpty()) NotedRow.of(room, names, label, notes, rowW) else null
    val notedHead =
        if (inRow || notes.isEmpty()) null else NotedHead.of(room, names, label, notes, rowW, w - 2 * PAD.value, skyH - SKY_HEAD_DP)
    val swap: (@Composable () -> Unit)? = other?.let { o -> { SwapButton(o, v.all!!.first().code, sky) } }
    Box(GlanceModifier.fillMaxSize()) {
        backdrop(skyH, moon)
        Column(GlanceModifier.fillMaxSize()) {
            Column(GlanceModifier.fillMaxWidth().height(skyH.dp).padding(horizontal = PAD).padding(top = 4.dp)) {
                if (c.chips.isNotEmpty()) {
                    Row(GlanceModifier.fillMaxWidth().height(40.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(GlanceModifier.defaultWeight()) { ModeChips(c.chips, c.showing, sky, c.chipAction) }
                        c.refresh?.let { RefreshButton(it, sky, 28.dp) }
                    }
                    Row(GlanceModifier.fillMaxWidth().height(30.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(GlanceModifier.defaultWeight()) {
                            Words(notedRow?.name ?: Line(home?.name ?: title(v), HomeTitle.NAME_SP, Tone.Ink, bold = true), sky)
                        }
                        if (notedRow != null) NotedWords(notedRow, sky) else HeadWords(v, shown, old, sky, walk = false, home?.words)
                        swap?.invoke()
                    }
                } else if (beside != null) {
                    Row(GlanceModifier.fillMaxWidth().height(30.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(GlanceModifier.defaultWeight()) {
                            Words(notedRow?.name ?: Line(home?.name ?: title(v), HomeTitle.NAME_SP, Tone.Ink, bold = true), sky)
                        }
                        Box(GlanceModifier.padding(start = 6.dp)) {
                            if (notedRow != null) NotedWords(notedRow, sky) else HeadWords(v, shown, old, sky, walk = false, home?.words)
                        }
                        c.refresh?.let { RefreshButton(it, sky, 24.dp) }
                    }
                } else {
                    val words = v.home?.let { homeWords(room, it.label, shortClock(ctx, now), rowW) }
                    Row(GlanceModifier.fillMaxWidth().height(30.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(GlanceModifier.defaultWeight()) {
                            if (notedHead == null) HeadWords(v, shown, old, sky, walk = true, words)
                            else notedHead.top?.let { Words(it, sky) }
                        }
                        swap?.invoke()
                        c.refresh?.let { RefreshButton(it, sky, 24.dp) }
                    }
                    if (notedHead != null) notedHead.under.forEach { Words(it, sky) }
                    else if (words == HomeWords.UnderTitle) TitleOverHome(v, sky, w - 2 * PAD.value, skyH - SKY_HEAD_DP)
                    else Text(title(v), style = TextStyle(color = sky.ink, fontWeight = FontWeight.Bold, fontSize = 18.sp), maxLines = 1)
                }
            }
            val message = v.problem(now, buses + besideBuses)
            if (message != null && v.checking) {
                Box(GlanceModifier.fillMaxWidth().padding(horizontal = PAD).padding(top = 4.dp)) {
                    SkeletonRows(((area - 12f) / 32f).toInt().coerceIn(1, 3), ground)
                }
            } else if (message != null) {
                Box(GlanceModifier.fillMaxWidth().height((area - 8f).dp).padding(horizontal = PAD), contentAlignment = Alignment.Center) {
                    Text(
                        message,
                        style =
                            TextStyle(color = ground.muted, fontSize = 15.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center),
                        maxLines = 3,
                    )
                }
            } else if (beside != null) {
                Sides(v, beside, buses, besideBuses, fit.rows, ground, now, newcomer, (w - 1f) / 2 - 2 * SIDE_PAD_DP)
            } else if (fit.kind == NearbyFit.Kind.ROWS) {
                BusRows(buses.take(fit.rows), ground, v.old(now), area)
            } else {
                Tiles(v, buses, next, fit, ground, area, c, now)
            }
        }
    }
}

@Composable
private fun TitleOverHome(v: NearbyView, inks: Inks, w: Float, h: Float) {
    val label = v.home?.label ?: return
    val room = textRoom()
    val scale = homeUnderTitleScale(room, label, w, h)
    val name = room.best(listOfNotNull(title(v), v.first?.name), UNDER_TITLE_SP * scale, w, bold = true)
    Text(name, style = TextStyle(color = inks.ink, fontWeight = FontWeight.Bold, fontSize = UNDER_TITLE_SP.sp * scale), maxLines = 1)
    Small(label, inks.ink, 11.sp * scale)
}

@Composable
private fun Sides(
    v: NearbyView,
    beside: NearbyStop,
    buses: List<StopBus>,
    besideBuses: List<StopBus>,
    rows: Int,
    inks: Inks,
    now: Long,
    newcomer: Boolean,
    width: Float,
) {
    val first = v.first ?: return
    val across = first.opposite == beside.code && first.oppositeAcross
    Row(GlanceModifier.fillMaxWidth().padding(top = 2.dp)) {
        Box(GlanceModifier.defaultWeight()) {
            Side(
                if (across) L.s(R.string.buses_this_side) else first.name,
                if (across) first.name else first.walkWords.orEmpty(),
                v.nothingDue(first, now),
                first,
                buses.take(rows),
                inks,
                v.old(now, buses),
                newcomer,
                width,
            )
        }
        VRule(inks, 4.dp)
        Box(GlanceModifier.defaultWeight()) {
            Side(
                if (across) L.s(R.string.buses_across) else beside.name,
                beside.walkWords.orEmpty(),
                v.nothingDue(beside, now),
                beside,
                besideBuses.take(rows),
                inks,
                v.old(now, besideBuses),
                newcomer,
                width,
            )
        }
    }
}

@Composable
private fun Side(
    head: String,
    sub: String,
    nothing: String,
    stop: NearbyStop,
    shown: List<StopBus>,
    inks: Inks,
    old: Boolean,
    newcomer: Boolean,
    width: Float,
) {
    Column(GlanceModifier.fillMaxWidth().padding(horizontal = SIDE_PAD_DP.dp)) {
        Row(GlanceModifier.fillMaxWidth().height(18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(head, style = TextStyle(color = inks.ink, fontWeight = FontWeight.Bold, fontSize = 11.sp), maxLines = 1)
            if (sub.isNotEmpty()) Text(" · $sub", style = TextStyle(color = inks.muted, fontSize = 10.sp), maxLines = 1)
        }
        if (newcomer) Small(stop.viaText.orEmpty(), inks.muted, 10.sp, modifier = GlanceModifier.height(14.dp))
        if (shown.isEmpty()) {
            Small(nothing, inks.muted, 12.sp, lines = 2, modifier = GlanceModifier.padding(top = 6.dp))
            return@Column
        }
        Column(GlanceModifier.fillMaxWidth()) {
            shown.forEachIndexed { i, b ->
                if (i > 0) Box(GlanceModifier.fillMaxWidth().height(1.dp).background(inks.line)) {}
                if (newcomer) SideRowExplained(b, shown, inks, old, width) else SideRow(b, inks, old, width)
            }
        }
    }
}

@Composable
private fun SideRow(b: StopBus, inks: Inks, old: Boolean, width: Float) {
    val ctx = LocalContext.current
    val room = textRoom()
    Row(GlanceModifier.fillMaxWidth().height(NearbyFit.SIDE_ROW_DP.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(GlanceModifier.width(BADGE_DP.dp)) { Badge(b.svc, b.color, b.paid) }
        TimeText(b, inks, old, 15.sp)
        val left = minutes(ctx, b, old)
        if (b.first || b.endsHere) {
            val free = width - BADGE_DP - room.wide(timeText(ctx, b), 15f, true) - DAY_GAP_DP
            val words = if (b.first) firstLabels(b) else listOf(L.s(R.string.buses_ends_here))
            Spacer(GlanceModifier.defaultWeight())
            Small(room.best(words, 11f, free), inks.muted, 11.sp)
        } else if (left != null) {
            Spacer(GlanceModifier.defaultWeight())
            Minutes(b, left, inks, 11f)
        } else
            b.later.firstOrNull()?.let {
                Text("  " + shortClock(ctx, it), style = TextStyle(color = inks.muted, fontSize = 11.sp), maxLines = 1)
            }
    }
}

@Composable
private fun SideRowExplained(b: StopBus, shown: List<StopBus>, inks: Inks, old: Boolean, width: Float) {
    val room = textRoom()
    val places = b.via.joinToString(" · ").ifEmpty { nextLine(b, shown) }
    val left = minutes(LocalContext.current, b, old)
    Column(GlanceModifier.fillMaxWidth().height(NearbyFit.SIDE_ROW_NEW_DP.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(GlanceModifier.width(BADGE_DP.dp)) { Badge(b.svc, b.color, b.paid) }
            TimeText(b, inks, old, 13.sp)
            if (left != null) {
                Spacer(GlanceModifier.width(6.dp))
                Minutes(b, left, inks, 10f)
            }
        }
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(GlanceModifier.defaultWeight()) {
                Small(places, inks.ink, 10.sp, bold = true)
            }
            when {
                b.first -> Small(room.best(firstLabels(b).map { " $it" }, 10f, width - room.wide(places, 10f, true)), inks.muted, 10.sp)
                b.crowd == "high" -> Small(" " + L.s(R.string.buses_packed), inks.late, 10.sp, bold = true)
                b.liveNow -> Small(" ● " + L.s(R.string.journey_live), inks.good, 10.sp)
                !b.live -> Small(" " + L.s(R.string.buses_scheduled), inks.muted, 10.sp)
            }
        }
    }
}

private fun minutes(ctx: Context, b: StopBus, old: Boolean): Int? =
    if (old || b.first || !LeaveAlerts.canBeExact(ctx)) null else NearbyBoard.minutesLeft(b.atMs, System.currentTimeMillis())

@Composable
private fun Minutes(b: StopBus, left: Int, inks: Inks, sizeSp: Float) {
    Box(GlanceModifier.cornerRadius(8.dp).background(inks.chip).padding(horizontal = 6.dp, vertical = 1.dp)) {
        val now = left == 0 && b.live
        Text(
            NearbyBoard.minutesWords(left, b.live),
            style =
                TextStyle(
                    color = if (now) inks.good else inks.ink,
                    fontSize = sizeSp.sp,
                    fontWeight = if (now) FontWeight.Bold else FontWeight.Medium,
                ),
            maxLines = 1,
        )
    }
}

private const val BADGE_DP = 36f
private const val SIDE_PAD_DP = 12f
private const val DAY_GAP_DP = 6f

private const val TILE_MAX_DP = 128f
private const val STOP_HEAD_DP = 24f

private fun tileRows(buses: List<StopBus>, fit: NearbyFit): Int = minOf(fit.rows, (buses.size + fit.cols - 1) / fit.cols)

private fun nextStop(v: NearbyView, buses: List<StopBus>, fit: NearbyFit, area: Float, now: Long): Pair<NearbyStop, List<StopBus>>? {
    val rows = tileRows(buses, fit)
    val room = area - NearbyFit.BOTTOM_DP
    val spare = minOf(fit.rows - rows, ((room - STOP_HEAD_DP) / (NearbyFit.tileDp(fit.cols) - 4f)).toInt() - rows)
    if (fit.pager || buses.isEmpty() || spare <= 0 || buses.size > rows * fit.cols) return null
    val stop = NearbyBoard.nextWithBuses(v.stops.orEmpty()) { v.busesAt(it, now) } ?: return null
    return stop to v.busesAt(stop, now).take(spare * fit.cols)
}

@Composable
private fun Tiles(
    v: NearbyView,
    buses: List<StopBus>,
    next: Pair<NearbyStop, List<StopBus>>?,
    fit: NearbyFit,
    inks: Inks,
    area: Float,
    c: NearbyControls,
    now: Long,
) {
    val cols = fit.cols
    val old = v.old(now)
    if (fit.pager) {
        val paged = NearbyBoard.page(buses, cols, v.page)
        val tileH = minOf(area - NearbyFit.PAGER_DP, TILE_MAX_DP)
        TileRow(paged.buses, paged.buses, cols, inks, old, tileH.dp, laterBeside = cols < 3)
        if (paged.pages > 1) Pager(paged.page, paged.pages, inks, c.page)
        return
    }
    val rows = tileRows(buses, fit)
    val rest = buses.drop(rows * cols)
    val foot = if (fit.footer && rest.isNotEmpty()) NearbyFit.FOOTER_DP else 0f
    val room = area - NearbyFit.BOTTOM_DP
    val nextRows = next?.let { (it.second.size + cols - 1) / cols } ?: 0
    val rules = (rows - 1) + maxOf(nextRows - 1, 0)
    val tileH = minOf((room - foot - rules - (if (next != null) STOP_HEAD_DP else 0f)) / (rows + nextRows), TILE_MAX_DP).dp
    TileGrid(buses.take(rows * cols), cols, inks, old, tileH)
    if (foot > 0f) Footer(rest, inks, old)
    next?.let { (stop, more) ->
        val walk = stop.walkWords?.let { " · $it" }.orEmpty()
        Box(GlanceModifier.fillMaxWidth().height(STOP_HEAD_DP.dp).padding(horizontal = PAD), contentAlignment = Alignment.BottomStart) {
            Small("${stop.longName ?: stop.name}$walk", inks.muted, 12.sp, bold = true)
        }
        TileGrid(more, cols, inks, v.old(now, more), tileH)
    }
}

@Composable
private fun HeadWords(v: NearbyView, buses: List<StopBus>, old: Boolean, inks: Inks, walk: Boolean, home: HomeWords? = null) {
    val ctx = LocalContext.current
    val first = v.first
    val place = v.home?.label ?: first?.takeIf { walk }?.walkWords
    val note = headNotes(ctx, v, buses, old).firstOrNull()
    when {
        note != null -> Words(note, inks)
        first == null -> Small(L.s(R.string.chip_nearby), inks.muted, 12.sp)
        home == HomeWords.UnderTitle -> {}
        home == HomeWords.Label -> Small(place.orEmpty(), inks.muted, 12.sp)
        else ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                NowClock(inks.muted, inks.ink, 12f, label = if (home == null) walk || v.home == null else home == HomeWords.NowAndClock)
                place?.let { Small(" · $it", inks.muted, 12.sp) }
            }
    }
}

@Composable
private fun NotedWords(row: NotedRow, inks: Inks) {
    if (row.isStacked) Column(horizontalAlignment = Alignment.End) { row.beside.forEach { Words(it, inks) } }
    else Row { row.beside.forEach { Words(it, inks) } }
}

@Composable
private fun TileGrid(buses: List<StopBus>, cols: Int, inks: Inks, old: Boolean, height: Dp) {
    Column(GlanceModifier.fillMaxWidth()) {
        buses.chunked(cols).forEachIndexed { r, row ->
            if (r > 0) HRule(inks)
            TileRow(row, buses, cols, inks, old, height, laterBeside = cols < 3)
        }
    }
}

@Composable
private fun TileRow(row: List<StopBus>, shown: List<StopBus>, cols: Int, inks: Inks, old: Boolean, height: Dp, laterBeside: Boolean) {
    Row(GlanceModifier.fillMaxWidth().height(height)) {
        for (i in 0 until cols) {
            if (i > 0) VRule(inks, 8.dp)
            val b = row.getOrNull(i)
            Box(GlanceModifier.defaultWeight().fillMaxHeight()) {
                if (b != null) Tile(b, shown, inks, old, laterBeside, big = cols < 3)
            }
        }
    }
}

@Composable
private fun Tile(b: StopBus, shown: List<StopBus>, inks: Inks, old: Boolean, laterBeside: Boolean, big: Boolean) {
    val ctx = LocalContext.current
    Column(GlanceModifier.fillMaxSize().padding(horizontal = 10.dp).padding(top = 6.dp, bottom = 3.dp)) {
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Badge(b.svc, b.color, b.paid, big = true)
            Spacer(GlanceModifier.width(8.dp))
            TimeText(b, inks, old, if (big) 24.sp else 21.sp)
            if (laterBeside && b.later.isNotEmpty()) {
                Spacer(GlanceModifier.defaultWeight())
                Column(horizontalAlignment = Alignment.End) {
                    Text(
                        L.s(R.string.nearby_then_label),
                        style = TextStyle(color = inks.muted, fontSize = 10.sp, textAlign = TextAlign.End),
                        maxLines = 1,
                    )
                    Text(
                        shortClock(ctx, b.later.first()),
                        style = TextStyle(color = inks.muted, fontSize = 10.sp, textAlign = TextAlign.End),
                        maxLines = 1,
                    )
                }
            }
        }
        Text(
            nextLine(b, shown),
            style = TextStyle(color = inks.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium),
            maxLines = 2,
            modifier = GlanceModifier.padding(top = 2.dp),
        )
        if (!laterBeside && b.later.isNotEmpty()) Small(laterLine(ctx, b), inks.muted, 11.sp)
        Spacer(GlanceModifier.defaultWeight())
        Pills(b, inks)
    }
}

@Composable
private fun BusRows(buses: List<StopBus>, inks: Inks, old: Boolean, area: Float) {
    val ctx = LocalContext.current
    val rowH = minOf(area / maxOf(buses.size, 1), 48f).dp
    Column(GlanceModifier.fillMaxWidth().padding(horizontal = PAD)) {
        buses.forEachIndexed { i, b ->
            if (i > 0) Box(GlanceModifier.fillMaxWidth().height(1.dp).background(inks.line)) {}
            Row(GlanceModifier.fillMaxWidth().height(rowH), verticalAlignment = Alignment.CenterVertically) {
                Box(GlanceModifier.width(44.dp)) { Badge(b.svc, b.color, b.paid, big = true) }
                Column(GlanceModifier.defaultWeight()) {
                    Small(nextLine(b, buses), inks.ink, 13.sp, bold = true)
                    if (b.later.isNotEmpty() || b.first) Small(subLine(ctx, b), inks.muted, 11.sp)
                }
                TimeText(b, inks, old, 19.sp)
            }
        }
    }
}

@Composable
private fun Pager(page: Int, pages: Int, inks: Inks, action: ((Int) -> Action)?) {
    Row(
        GlanceModifier.fillMaxWidth().height(NearbyFit.PAGER_DP.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Arrow("‹", L.s(R.string.nearby_page_prev), inks, action?.invoke(-1))
        for (i in 0 until minOf(pages, 8)) {
            Box(GlanceModifier.padding(horizontal = 2.dp)) {
                Box(GlanceModifier.size(5.dp).cornerRadius(3.dp).background(if (i == page) inks.muted else inks.line)) {}
            }
        }
        Arrow("›", L.s(R.string.nearby_page_next), inks, action?.invoke(1))
    }
}

@Composable
private fun Arrow(text: String, spoken: String, inks: Inks, action: Action?) {
    var m = GlanceModifier.width(48.dp).fillMaxHeight().semantics { contentDescription = spoken }
    if (action != null) m = m.clickable(action)
    Box(m, contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(color = inks.muted, fontSize = 15.sp, fontWeight = FontWeight.Bold), maxLines = 1)
    }
}

@Composable
private fun Footer(rest: List<StopBus>, inks: Inks, old: Boolean) {
    val ctx = LocalContext.current
    Row(
        GlanceModifier.fillMaxWidth().height(NearbyFit.FOOTER_DP.dp).padding(horizontal = PAD),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        rest.take(4).forEach { b ->
            Row(GlanceModifier.padding(end = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Badge(b.svc, b.color, b.paid)
                Text(" " + timeText(ctx, b), style = TextStyle(color = if (old) inks.muted else inks.ink, fontSize = 12.sp), maxLines = 1)
            }
        }
    }
}

@Composable
internal fun NearbyPair(v: NearbyView, w: Float, inks: Inks, now: Long, rows: Int = 1) {
    val ctx = LocalContext.current
    val first = v.first ?: return
    val buses = v.buses(now).take(2 * rows)
    if (buses.isEmpty()) return
    val old = v.old(now)
    val notes = headNotes(ctx, v, buses, old)
    if (notes.isEmpty()) {
        val head = homeTitle(v) ?: nextBuses(first)[0]
        Small(head, inks.muted, 11.sp, bold = true, modifier = GlanceModifier.padding(top = 6.dp))
    } else {
        val names = homeTitle(v)?.let(::listOf) ?: nextBuses(first)
        val row = labelledNote(textRoom(), names, v.home?.label, notes, w)
        Row(GlanceModifier.padding(top = 6.dp)) { row.forEach { Words(it, inks) } }
    }
    TileGrid(buses, 2, inks, old, NEARBY_PAIR_DP.dp)
}

private fun nextBuses(stop: NearbyStop): List<String> =
    listOf(stop.longName ?: stop.name, stop.name).map { L.s(R.string.nearby_next_buses, it) } + stop.name

internal const val NEARBY_PAIR_DP = 106f
internal const val NEARBY_PAIR_HEAD_DP = 22f

@Composable
private fun Pills(b: StopBus, inks: Inks) {
    if (b.first) return PillText(firstLabels(b)[0], inks.muted, inks)
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (b.liveNow) PillText("● " + L.s(R.string.journey_live), inks.good, inks)
        else if (!b.live) PillText(L.s(R.string.buses_scheduled), inks.muted, inks)
        val crowd =
            when (b.crowd) {
                "low" -> L.s(R.string.buses_seats) to inks.good
                "medium" -> L.s(R.string.buses_busy) to inks.muted
                "high" -> L.s(R.string.buses_packed) to inks.late
                else -> null
            }
        crowd?.let { (word, color) ->
            if (b.liveNow || !b.live) Spacer(GlanceModifier.width(4.dp))
            PillText(word, color, inks)
        }
    }
}

@Composable
private fun TimeText(b: StopBus, inks: Inks, old: Boolean, size: TextUnit) {
    Text(
        timeText(LocalContext.current, b),
        style = TextStyle(color = if (old) inks.muted else inks.ink, fontWeight = FontWeight.Bold, fontSize = size),
        maxLines = 1,
    )
}

@Composable
private fun VRule(inks: Inks, inset: Dp) {
    Box(GlanceModifier.width(1.dp).fillMaxHeight().padding(vertical = inset)) {
        Box(GlanceModifier.fillMaxSize().background(inks.line)) {}
    }
}

@Composable
private fun HRule(inks: Inks) {
    Box(GlanceModifier.fillMaxWidth().height(1.dp).padding(horizontal = 12.dp)) {
        Box(GlanceModifier.fillMaxSize().background(inks.line)) {}
    }
}

internal fun timeText(ctx: Context, b: StopBus): String = (if (b.live || b.first) "" else "~") + shortClock(ctx, b.atMs)

private fun subLine(ctx: Context, b: StopBus): String = if (b.first) firstLabels(b)[0] else laterLine(ctx, b)

internal fun subLines(ctx: Context, b: StopBus, now: Long): List<String> =
    if (b.first) firstLabels(b, now) else listOf(laterLine(ctx, b), laterLine(ctx, b, most = 1))

internal fun firstLabels(b: StopBus, now: Long = System.currentTimeMillis()): List<String> {
    val zone = java.time.ZoneId.of(CAMPUS_ZONE)
    fun day(ms: Long) = java.time.Instant.ofEpochMilli(ServerClock.fromDevice(ms)).atZone(zone).toLocalDate()
    val on = day(b.atMs)
    val days = java.time.temporal.ChronoUnit.DAYS.between(day(now), on)
    val weekday = on.dayOfWeek.value % 7
    return when {
        days <= 0L -> listOf(L.s(R.string.nearby_starts_today), L.s(R.string.today_heading))
        days == 1L -> listOf(L.s(R.string.nearby_starts_tomorrow), L.s(R.string.nearby_tomorrow), dayShort(weekday))
        else -> dayName(weekday).let { listOf(L.s(R.string.nearby_starts_on, it), it, dayShort(weekday)) }
    }
}

internal fun nextLine(b: StopBus, shown: List<StopBus>): String {
    val next = b.next ?: return if (b.endsHere) L.s(R.string.buses_ends_here) else ""
    return NearbyBoard.endIfNeeded(b, shown)?.let { L.s(R.string.nearby_next_to, next, it) } ?: L.s(R.string.nearby_next, next)
}

private fun laterLine(ctx: Context, b: StopBus, most: Int = 2): String =
    if (b.later.isEmpty()) ""
    else L.s(R.string.nearby_then, b.later.take(most).joinToString(L.s(R.string.list_sep)) { shortClock(ctx, it) })

@Composable
internal fun SwapButton(other: NearbyStop, nearest: String, inks: Inks, side: Dp = 26.dp) =
    RoundButton(
        R.drawable.ic_swap,
        L.s(R.string.nearby_swap, other.name),
        actionRunCallback<SwapAction>(actionParametersOf(SwapAction.FROM to nearest, SwapAction.TO to other.code)),
        inks,
        side,
    )

@Composable
internal fun NowClock(labelColor: ColorProvider, timeColor: ColorProvider, sizeSp: Float, label: Boolean = true) {
    val ctx = LocalContext.current
    val rv = RemoteViews(ctx.packageName, R.layout.widget_now_clock)
    rv.setViewVisibility(R.id.now_label, if (label) View.VISIBLE else View.GONE)
    rv.setTextViewText(R.id.now_label, L.s(R.string.widget_now))
    rv.setTextColor(R.id.now_label, labelColor.getColor(ctx).toArgb())
    rv.setTextColor(R.id.now_clock, timeColor.getColor(ctx).toArgb())
    rv.setTextViewTextSize(R.id.now_label, TypedValue.COMPLEX_UNIT_SP, sizeSp)
    rv.setTextViewTextSize(R.id.now_clock, TypedValue.COMPLEX_UNIT_SP, sizeSp)
    val pattern = shortPattern(ctx)
    rv.setCharSequence(R.id.now_clock, "setFormat12Hour", pattern)
    rv.setCharSequence(R.id.now_clock, "setFormat24Hour", pattern)
    rv.setString(R.id.now_clock, "setTimeZone", CAMPUS_ZONE)
    AndroidRemoteViews(rv)
}

private const val CAMPUS_ZONE = "Asia/Singapore"

internal fun shortPattern(ctx: Context): String = if (hour12(ctx)) "h:mm" else "HH:mm"

internal fun shortClock(ctx: Context, deviceMs: Long): String =
    SimpleDateFormat(shortPattern(ctx), Locale.ROOT)
        .apply { timeZone = TimeZone.getTimeZone(CAMPUS_ZONE) }
        .format(Date(ServerClock.fromDevice(deviceMs)))

internal fun nearbySpoken(ctx: Context, v: NearbyView, now: Long): String {
    val failed = if (v.error == UPDATING) L.s(R.string.updating).trimEnd('…') else v.error
    val first = v.first ?: return L.s(R.string.a11y_nearby_none, failed ?: L.s(R.string.a11y_checking))
    val buses = v.buses(now).let { all -> if (all.firstOrNull()?.first == true) all else all.take(3) }
    val old = v.old(now)
    val (at, oldAt) =
        when {
            v.home != null -> R.string.a11y_near_home to R.string.a11y_near_home_old
            v.isPlaced -> R.string.a11y_nearby to R.string.a11y_nearby_old
            else -> R.string.a11y_nearby_unplaced to R.string.a11y_nearby_unplaced_old
        }
    if (buses.isEmpty()) {
        val none =
            if (old) L.s(oldAt, first.name)
            else L.s(at, first.name, L.s(if (first.available) R.string.a11y_no_buses else R.string.no_live_data))
        return Spoken.sentences(none, failed)
    }
    val comma = L.s(R.string.clause_sep)
    val due =
        if (buses.first().first) {
            val days = buses.groupBy { firstLabels(it, now)[0] }
            val starts = days.map { (day, on) ->
                L.s(R.string.nearby_starts, day, on.joinToString(comma) { "${it.svc} ${shortClock(ctx, it.atMs)}" })
            }
            Spoken.sentences(missingNotes(first).firstOrNull() ?: L.s(R.string.nearby_none_now), *starts.toTypedArray())
        } else {
            val each = buses.map { b ->
                val ends = if (b.endsHere) L.s(R.string.buses_ends_here) else ""
                listOf("${b.svc} ${dueWords(b, now)}", ends, laterLine(ctx, b)).filter { it.isNotEmpty() }.joinToString(comma)
            }
            if (buses.all { it.later.isEmpty() && !it.endsHere }) each.joinToString(comma) else Spoken.sentences(*each.toTypedArray())
        }
    val said = L.s(at, first.name, Spoken.spell(due).trimEnd('.', '。'))
    return if (failed != null || old) Spoken.sentences(said, failed ?: L.s(R.string.a11y_old)) else said
}

private fun dueWords(b: StopBus, now: Long): String =
    eta(((b.atMs - now) / 1000).toInt().coerceAtLeast(0), if (b.live) "live" else "scheduled")

internal val NEARBY_PAGE = intPreferencesKey("nearby-page")

class PageAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val dir = parameters[DIR] ?: return
        updateAppWidgetState(context, glanceId) { it[NEARBY_PAGE] = (it[NEARBY_PAGE] ?: 0) + dir }
        redrawWidgets(context)
    }

    companion object {
        val DIR = ActionParameters.Key<Int>("dir")

        fun of(dir: Int): Action = actionRunCallback<PageAction>(actionParametersOf(DIR to dir))
    }
}
