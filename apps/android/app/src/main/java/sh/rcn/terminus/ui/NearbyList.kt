package sh.rcn.terminus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.L
import sh.rcn.terminus.NearHome
import sh.rcn.terminus.NearbyStop
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.SplitBoard
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.aged
import sh.rcn.terminus.parseColor
import sh.rcn.terminus.splitBoard

internal class NearbyActions(
    val pins: List<String>,
    val pinsKnown: Boolean,
    val pinLimit: Int,
    val onPin: (String) -> Unit,
    val openStop: (String) -> Unit,
    val openLine: (svc: String, stop: String) -> Unit,
)

@Composable
internal fun NearbyList(
    answered: List<NearbyStop>?,
    home: NearHome?,
    loading: Boolean,
    act: NearbyActions,
    chosen: String?,
    answeredAt: Long? = null,
) {
    if (answered == null) {
        if (loading) NearbySkeleton() else Text(stringResource(R.string.nothing_yet))
        return
    }
    val stops = counted(answered, answeredAt)
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        home?.let { NearHomeLabel(it) }
        BoxWithConstraints {
            val signs = nearbySigns(stops, turned(stops.map { it.starts }), maxWidth)
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                for ((i, stop) in stops.withIndex()) key(stop.code) {
                    NearbySign(signs, i, act, Modifier.chosenCard(stop.code == chosen, 14.dp))
                }
            }
        }
        EstimateFoot(stops.flatMap { s -> s.board.filter { it.running }.flatMap(NearbyText::cells) })
    }
}

@Composable
private fun counted(stops: List<NearbyStop>, answeredAt: Long?): List<NearbyStop> {
    if (answeredAt == null) return stops
    val age by
        produceState(System.currentTimeMillis() - answeredAt, answeredAt) {
            while (true) {
                value = System.currentTimeMillis() - answeredAt
                delay(5_000)
            }
        }
    return remember(stops, age) { ServerClock.now().let { now -> stops.map { it.aged(now - age, now, NEARBY_OLD_MS) } } }
}

internal const val NEARBY_OLD_MS = 2 * POLL_MS

@Composable
private fun NearHomeLabel(home: NearHome) {
    val c = MaterialTheme.colorScheme
    val said = Spoken.sentences(home.text, home.why)
    Row(
        Modifier.fillMaxWidth()
            .background(c.primaryContainer, RoundedCornerShape(14.dp))
            .clearAndSetSemantics {
                contentDescription = said
                heading()
            }
            .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(home.text, color = c.onPrimaryContainer, style = MaterialTheme.typography.titleSmall)
            Text(home.why, color = c.onPrimaryContainer, style = MaterialTheme.typography.bodySmall)
        }
        Icon(painterResource(R.drawable.ic_pin), contentDescription = null, tint = c.onPrimaryContainer, modifier = Modifier.size(20.dp))
    }
}

@Composable
internal fun EstimateFoot(cells: List<NearbyText.Cell>) {
    NearbyText.foot(cells)?.let {
        Text(
            it,
            Modifier.padding(horizontal = 6.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            fontSize = 13.sp,
            lineHeight = 18.sp,
        )
    }
}

internal class NearbySigns(
    val stops: List<NearbyStop>,
    val now: Long,
    val boards: List<SplitBoard>,
    val cells: List<List<List<NearbyText.Cell>>>,
    val grid: NearbyGrid,
)

internal fun nearbyNote(stop: NearbyStop, board: SplitBoard): Int? =
    when {
        !stop.available -> R.string.no_live_data
        board.running.isEmpty() && (board.stopped.isEmpty() || stop.starts == null) -> R.string.buses_none_here
        else -> null
    }

@Composable
internal fun NearbySign(signs: NearbySigns, i: Int, act: NearbyActions, modifier: Modifier = Modifier) {
    val s = signs.stops[i]
    val (running, stopped) = signs.boards[i]
    val grid = signs.grid
    StopSign(
        s.name,
        modifier,
        plate = Modifier.clickable(role = Role.Button, onClickLabel = stringResource(R.string.a11y_open_stop)) { act.openStop(s.code) },
        opens = true,
        trailing = {
            s.walkWords?.let { Text(it, style = MaterialTheme.typography.labelLarge) }
            if (act.pinsKnown) PinButton(s.code, act.pins, act.pinLimit, act.onPin, name = s.longName ?: s.name)
        },
    ) {
        nearbyNote(s, signs.boards[i])?.let {
            Text(stringResource(it), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(14.dp))
        }
        if (running.isNotEmpty()) Heads(grid.gap, grid.cols)
        for ((j, row) in running.withIndex()) {
            if (j > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            key(row.svc, row.dest) {
                BoardLine(row, signs.cells[i][j], grid, grid.wholePlace[i][j]) { act.openLine(row.svc, s.code) }
            }
        }
        StartsList(
            s.starts,
            stopped,
            signs.now,
            alone = running.isEmpty(),
            badge = { row, color -> ServiceBadge(badgeText(row.svc, row.paid), Color(color), grid.badge) },
        ) {
            act.openLine(it.svc, s.code)
        }
    }
}

@Composable
internal fun nearbySigns(stops: List<NearbyStop>, now: Long, width: Dp): NearbySigns {
    val boards = remember(stops, now) { stops.map { splitBoard(it.board, now) } }
    val cells = remember(boards) { boards.map { b -> b.running.map(NearbyText::cells) } }
    return NearbySigns(stops, now, boards, cells, nearbyGrid(boards, cells, width))
}

internal class NearbyGrid(
    val badge: Dp,
    val cols: List<Dp>,
    val gap: Dp,
    val scale: Float,
    val stacked: Boolean,
    val wholePlace: List<List<Boolean>>,
)

private val BADGE = TextStyle(fontSize = 14.5.sp, lineHeight = 18.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
internal val HEAD = TextStyle(fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.06.em, textAlign = TextAlign.End)
internal val TIME = TextStyle(fontFeatureSettings = "tnum", textAlign = TextAlign.End)
internal val DEST = TextStyle(fontSize = 14.5.sp, lineHeight = 18.sp)
private val PLACE = SpanStyle(fontWeight = FontWeight.SemiBold)
private val BADGE_PAD = 12.dp
internal val DEST_GAP = 8.dp
private val COL_GAP = 14.dp
private val COL_GAP_TIGHT = 8.dp

@Composable
private fun nearbyGrid(split: List<SplitBoard>, cells: List<List<List<NearbyText.Cell>>>, width: Dp): NearbyGrid {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val heads = heads()
    return remember(split, cells, width, density, heads) {
        fun px(text: AnnotatedString, style: TextStyle) = measurer.measure(text, style, softWrap = false, maxLines = 1).size.width
        val all = cells.flatten()
        fun widths(scale: Float) =
            (0..2).map { k ->
                maxOf(all.maxOfOrNull { px(timeText(it[k], scale), TIME) } ?: 0, px(AnnotatedString(heads[k]), HEAD))
            }
        with(density) {
            val boards = split.map { it.running }
            val badge =
                widestBadge(split.flatMap { it.running + it.stopped }.map { badgeText(it.svc, it.paid) }) { px(AnnotatedString(it), BADGE) }
                    .toDp() + BADGE_PAD
            val inside = (width - 2.dp - 28.dp).toPx()
            val line = inside - (badge + DEST_GAP).toPx()
            val dests = boards.map { b -> b.map { NearbyText.dest(it) } }
            fun lines(text: AnnotatedString, room: Float) =
                measurer.measure(text, DEST, maxLines = 2, constraints = Constraints(maxWidth = room.toInt())).hasVisualOverflow.not()
            fun place(d: NearbyText.Dest) = d.place?.let { px(AnnotatedString(d.text.substring(it), PLACE), DEST) } ?: 0
            val words = HashMap<String, Int>()
            fun word(w: String) = words.getOrPut(w) { px(AnnotatedString(w, PLACE), DEST) }
            fun fits(room: Float) = NearbyTight.fits(dests.flatten(), room, ::word) { d, r -> lines(placeText(d), r) }
            val plan = NearbyTight.plan(line, inside, COL_GAP.toPx(), COL_GAP_TIGHT.toPx(), slack = 3.dp.toPx(), ::fits, ::widths)
            NearbyGrid(
                badge,
                plan.cols.map { it.toDp() + 1.dp },
                plan.gap.toDp(),
                plan.scale,
                plan.stacked,
                dests.map { b -> b.map { d -> place(d) <= plan.room && lines(placeText(d.whole()), plan.room) } },
            )
        }
    }
}

@Composable
private fun heads() = listOf(R.string.chip_next, R.string.nearby_then_bus, R.string.nearby_after_bus).map { stringResource(it).uppercase() }

@Composable
private fun Heads(gap: Dp, cols: List<Dp>) {
    Row(Modifier.fillMaxWidth().clearAndSetSemantics {}.padding(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 2.dp)) {
        Spacer(Modifier.weight(1f))
        for ((k, head) in heads().withIndex()) {
            Spacer(Modifier.width(gap))
            Text(
                head,
                style = HEAD,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.width(cols[k]),
            )
        }
    }
}

@Composable
private fun BoardLine(
    row: BoardRow,
    cells: List<NearbyText.Cell>,
    grid: NearbyGrid,
    wholePlace: Boolean,
    onOpen: () -> Unit,
) {
    val c = MaterialTheme.colorScheme
    val color = Color(row.color?.let(::parseColor) ?: 0xFF8A939C)
    val said = NearbyText.said(row, cells)
    val open =
        if (row.paid) Modifier
        else Modifier.clickable(role = Role.Button, onClickLabel = stringResource(R.string.a11y_open_line, row.svc), onClick = onOpen)
    val badge: @Composable () -> Unit = {
        ServiceBadge(badgeText(row.svc, row.paid), color, grid.badge)
        Spacer(Modifier.width(DEST_GAP))
    }
    val dest: @Composable RowScope.() -> Unit = {
        Text(
            placeText(NearbyText.dest(row).let { if (wholePlace) it.whole() else it.loose() }, ink = c.onSurface),
            style = DEST,
            color = c.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
    val times: @Composable RowScope.() -> Unit = {
        for ((k, cell) in cells.withIndex()) {
            Spacer(Modifier.width(grid.gap))
            Text(
                timeText(cell, grid.scale, ink = c.onSurface, muted = c.onSurfaceVariant),
                style = TIME,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.width(grid.cols[k]),
            )
        }
    }
    val whole = Modifier.fillMaxWidth().then(open).clearAndSetSemantics { contentDescription = said }
    if (grid.stacked)
        Column(whole.padding(horizontal = 14.dp, vertical = 6.dp)) {
            Row(Modifier.heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
                badge()
                dest()
            }
            Row(Modifier.fillMaxWidth().padding(top = 2.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.weight(1f))
                times()
            }
        }
    else
        Row(whole.heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            badge()
            dest()
            times()
        }
}

@Composable
internal fun ServiceBadge(label: String, color: Color, width: Dp) {
    Box(Modifier.width(width).heightIn(min = 28.dp).background(color, RoundedCornerShape(8.dp)), contentAlignment = Alignment.Center) {
        Text(label, style = BADGE, color = inkOn(color), maxLines = 1, softWrap = false)
    }
}

@Composable
internal fun badgeWidth(labels: List<String>): Dp {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(labels, density) {
        with(density) {
            widestBadge(labels) { measurer.measure(AnnotatedString(it), BADGE, softWrap = false, maxLines = 1).size.width }.toDp() +
                BADGE_PAD
        }
    }
}

private fun widestBadge(labels: List<String>, px: (String) -> Int): Int = (labels + "D2").maxOf(px)

internal fun placeText(d: NearbyText.Dest, ink: Color = Color.Unspecified): AnnotatedString = buildAnnotatedString {
    append(d.text)
    d.place?.let { addStyle(PLACE.copy(color = ink), it.first, it.last + 1) }
}

private fun timeText(
    cell: NearbyText.Cell,
    scale: Float,
    ink: Color = Color.Unspecified,
    muted: Color = Color.Unspecified,
): AnnotatedString {
    fun size(sp: Float) = (sp * scale).sp
    val big = size(if (cell.next) 21.5f else 16f)
    val small = SpanStyle(fontSize = size(11f), fontWeight = FontWeight.Medium, letterSpacing = 0.sp)
    return buildAnnotatedString {
        val figures =
            SpanStyle(
                color = if (cell.next) ink else muted,
                fontSize = big,
                fontWeight = if (cell.next) FontWeight.Bold else FontWeight.SemiBold,
                letterSpacing = if (cell.next) (-0.02).em else (-0.01).em,
            )
        withStyle(figures) {
            append(cell.mark)
            append(cell.figure)
            if (cell.after.isNotEmpty()) withStyle(small) { append(cell.after) }
        }
    }
}

internal fun eta(s: Int, quality: String) =
    when {
        quality != "live" -> L.s(R.string.approx, L.s(R.string.n_min, maxOf(1, (s + 30) / 60)))
        s < 45 -> L.s(R.string.now)
        else -> L.s(R.string.n_min, (s + 30) / 60)
    }

@Composable
private fun NearbySkeleton() {
    Skeleton(stringResource(R.string.checking), Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        for (sign in 0 until 2) {
            Column(Modifier.fillMaxWidth().outlined(14.dp)) {
                PlateSkeleton(barFraction(sign + 2))
                SkeletonBoardLines(List(3) { null }, first = sign * 3)
            }
        }
    }
}

@Composable
internal fun PlateSkeleton(name: Float) {
    val c = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 48.dp)
            .background(c.secondaryContainer)
            .drawBehind {
                drawLine(c.outlineVariant, Offset(0f, size.height - 0.5f), Offset(size.width, size.height - 0.5f), 1.dp.toPx())
            }
            .padding(start = 14.dp, end = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(R.drawable.ic_bus), contentDescription = null, tint = c.primary, modifier = Modifier.size(16.dp))
        TextBar(TextStyle(fontSize = 15.sp), Modifier.weight(1f), fraction = name)
    }
}

@Composable
internal fun SkeletonBoardLines(services: List<Pair<String, Color>?>, first: Int = 0) {
    val labels = services.mapNotNull { it?.first }
    val badge = if (labels.isEmpty()) 32.dp else badgeWidth(labels)
    Heads(SKELETON_GAP, List(3) { SKELETON_COL })
    for ((j, svc) in services.withIndex()) {
        if (j > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(
            Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (svc != null) ServiceBadge(svc.first, svc.second, badge) else Bar(Modifier.size(badge, 28.dp), RoundedCornerShape(8.dp))
            Spacer(Modifier.width(DEST_GAP))
            TextBar(DEST, Modifier.weight(1f), fraction = barFraction(first + j, 1) + 0.2f)
            for (w in listOf(34.dp, 26.dp, 26.dp)) {
                Spacer(Modifier.width(SKELETON_GAP))
                Box(Modifier.width(SKELETON_COL), contentAlignment = Alignment.CenterEnd) {
                    TextBar(TextStyle(fontSize = 16.sp, lineHeight = 20.sp), width = w)
                }
            }
        }
    }
}

private val SKELETON_COL = 48.dp
private val SKELETON_GAP = 8.dp
