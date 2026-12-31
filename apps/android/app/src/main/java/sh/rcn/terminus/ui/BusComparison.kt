package sh.rcn.terminus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import sh.rcn.terminus.BusRow
import sh.rcn.terminus.Compare
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.widget.clock

internal const val PICK_SHOWN_MS = 220L

private val BusRow.boarding
    get() = Triple(journey.bus?.svc, journey.bus?.stop, journey.boardAtMs)

internal fun BusRow.marked(picked: BusRow?): Boolean = if (picked == null) selected else boarding == picked.boarding

private data class Offer(val answer: NextAnswer, val compare: Compare, val leave: String?, val busy: Boolean)

private class ComparisonPanel {
    val sheet = WarmSheetState()
    var offer by mutableStateOf<Offer?>(null)
}

private val LocalComparison = staticCompositionLocalOf<ComparisonPanel> { error("Missing comparison host") }

@Composable
internal fun ComparisonHost(active: Boolean, generation: Int, vm: MainViewModel, content: @Composable () -> Unit) {
    val panel = remember(generation) { ComparisonPanel() }
    CompositionLocalProvider(LocalComparison provides panel) { BehindSheet(panel.sheet, active, content) }
    if (active)
        panel.offer?.let { offer ->
            key(generation, offer.compare.trip, offer.answer.destLabel, offer.answer.classAtMs) {
                WarmSheet(panel.sheet, offer, offer.busy) { shown, close ->
                    ComparisonContent(shown, panel.sheet.modal, close) { row ->
                        val trip = shown.compare.trip?.takeIf { !shown.busy && panel.offer === shown && close() }
                        if (trip != null) vm.choose(trip, row)
                        trip != null
                    }
                }
            }
        }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BusComparison(answer: NextAnswer, busy: Boolean, turn: Int = 0) {
    val given = answer.card?.compare ?: return
    var now by remember(answer) { mutableLongStateOf(ServerClock.now()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(answer, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                now = ServerClock.now()
                val next = given.rows.mapNotNull { it.leaveAtMs }.filter { it > now }.minOrNull() ?: break
                delay(next - now)
            }
        }
    }
    val compare = given.open(now) ?: return
    val panel = LocalComparison.current
    DisposableEffect(panel) { onDispose { panel.offer = null } }
    val leave = compare.shown.journey.leave?.takeIf { answer.leaveAtMs == null || now < answer.leaveAtMs }
    SideEffect { panel.offer = Offer(answer, compare, leave, busy) }
    val colors = MaterialTheme.colorScheme
    Column(Modifier.nowPart(turn).padding(top = 10.dp)) {
        HorizontalDivider()
        Row(
            Modifier.fillMaxWidth()
                .focusRequester(panel.sheet.opener)
                .clickable(enabled = !busy, role = Role.Button) {
                    val at = ServerClock.now()
                    if (given.rows.any { it.leaveAtMs != null && it.leaveAtMs in (now + 1)..at }) now = at
                    panel.sheet.open()
                }
                .heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(painterResource(R.drawable.ic_swap), null, Modifier.size(20.dp), tint = colors.primary)
            FlowRow(
                Modifier.weight(1f),
                horizontalArrangement = Arrangement.SpaceBetween,
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Text(stringResource(R.string.compare_buses), color = colors.primary, fontWeight = FontWeight.SemiBold)
                compare.choice?.let { Text(it, color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium) }
            }
            Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(20.dp), tint = colors.primary)
        }
    }
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
private fun ComparisonContent(offer: Offer, open: Boolean, close: () -> Boolean, choose: (BusRow?) -> Boolean) {
    val (answer, compare, leave, busy) = offer
    val scope = rememberCoroutineScope()
    val send by rememberUpdatedState(choose)
    var picked by remember { mutableStateOf<BusRow?>(null) }
    LaunchedEffect(open) { if (!open) picked = null }
    val pick = { row: BusRow ->
        picked = row
        scope.launch {
            delay(PICK_SHOWN_MS)
            if (!send(row)) picked = null
        }
    }
    val rows = compare.rows
    val colors = MaterialTheme.colorScheme
    val list = rememberLazyListState(initialFirstVisibleItemIndex = (rows.indexOfFirst { it.selected } - 2).coerceAtLeast(0))
    val width = Widths.sheetMax(LocalWindowDp.current)
    val columns = width >= 40f + 310f * LocalDensity.current.fontScale
    val commonStop = rows.mapNotNull { it.journey.bus?.stop }.distinct().singleOrNull()?.takeIf { columns }
    val walk = rows.map { it.journey.text.walk }.distinct().singleOrNull()?.takeIf { commonStop != null }
    val starts = answer.classAtMs?.let { stringResource(answer.startsRes, clock(LocalContext.current, it)) }
    val header: @Composable () -> Unit = {
        Column(Modifier.fillMaxWidth()) {
            BottomSheetDefaults.DragHandle(Modifier.align(Alignment.CenterHorizontally))
            Row(Modifier.padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    answer.destLabel?.let { stringResource(R.string.compare_to, it) } ?: stringResource(R.string.compare_buses),
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                IconButton(onClick = { close() }) {
                    Icon(painterResource(R.drawable.ic_close), stringResource(R.string.close))
                }
            }
            val info = listOfNotNull(walk, starts).joinToString(" · ")
            if (info.isNotEmpty())
                Text(
                    info,
                    Modifier.padding(horizontal = 10.dp),
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            Spacer(Modifier.size(16.dp))
            val board = commonStop?.let { stringResource(R.string.compare_board_at, it) } ?: stringResource(R.string.compare_board)
            if (columns)
                Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
                    val label = MaterialTheme.typography.labelLarge
                    Text(
                        stringResource(R.string.journey_leave),
                        Modifier.weight(.30f),
                        style = label,
                        color = colors.onSurfaceVariant,
                    )
                    Text(board, Modifier.weight(.38f), style = label, color = colors.onSurfaceVariant)
                    Text(
                        stringResource(R.string.compare_arrive),
                        Modifier.weight(.32f),
                        style = label,
                        color = colors.onSurfaceVariant,
                        textAlign = TextAlign.End,
                    )
                }
            HorizontalDivider()
        }
    }
    val scrollHeader = windowShort() || LocalDensity.current.fontScale > 1.5f
    val row: @Composable (BusRow) -> Unit = { row ->
        val bus = row.journey.bus
        ComparisonRow(
            row,
            row.marked(picked),
            if (row.selected) leave else row.journey.leave,
            columns,
            listOfNotNull(
                row.journey.text.walk.takeIf { walk == null },
                bus?.stop.takeIf { columns && commonStop == null },
                row.onward,
            ),
            Modifier.selectable(
                selected = row.marked(picked),
                enabled = picked == null && (row.selected || !busy),
                role = Role.RadioButton,
                onClick = {
                    if (row.selected) close() else if (row.leaveAtMs != null && ServerClock.now() < row.leaveAtMs) pick(row)
                },
            ),
        )
    }
    val footer: @Composable () -> Unit = {
        if (compare.offersReset)
            TextButton(onClick = { choose(null) }, enabled = !busy && picked == null, modifier = Modifier.fillMaxWidth()) {
                Text(compare.reset.orEmpty())
            }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp)) {
        if (!scrollHeader) header()
        if (rows.size <= 5 && !scrollHeader && columns && LocalWindowHeightDp.current >= 720f) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState(), overscrollEffect = null).padding(bottom = 20.dp)) {
                for (it in rows) row(it)
                footer()
            }
        } else {
            LazyColumn(state = list, overscrollEffect = null, contentPadding = PaddingValues(bottom = 20.dp)) {
                if (scrollHeader) item { header() }
                items(rows) { row(it) }
                item { footer() }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ComparisonRow(row: BusRow, selected: Boolean, leaves: String?, columns: Boolean, details: List<String>, choice: Modifier) {
    val bus = row.journey.bus ?: return
    val late = row.late
    val arrive = row.journey.arrive.orEmpty()
    val slack = row.journey.slack
    val leave = leaves ?: stringResource(R.string.compare_now)
    val colors = MaterialTheme.colorScheme
    val caption = MaterialTheme.typography.bodySmall
    val time = MaterialTheme.typography.titleMedium.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
    Column(
        choice
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {}
            .background(if (selected) colors.primaryContainer else Color.Transparent, RoundedCornerShape(14.dp))
            .padding(horizontal = 10.dp, vertical = 16.dp)
    ) {
        if (!columns) {
            Text(row.label, color = colors.primary, fontWeight = FontWeight.SemiBold)
            Text(stringResource(R.string.journey_leave) + " · " + leave, style = time)
            Text(stringResource(R.string.compare_transfer, badgeText(bus.svc, bus.paid) + " " + bus.board, bus.stop))
            Text(
                listOfNotNull(stringResource(R.string.compare_arrive) + " " + arrive, slack).joinToString(" · "),
                color = if (late) colors.error else colors.onSurface,
            )
        } else
            Row(Modifier.fillMaxWidth()) {
                Column(Modifier.weight(.30f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(leave, style = time)
                    Text(
                        row.label,
                        style = caption,
                        color = if (selected) colors.primary else colors.onSurfaceVariant,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    )
                }
                FlowRow(Modifier.weight(.38f), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    BusBadge(bus.svc, bus.color, 12.sp, paid = bus.paid, even = true)
                    Text(bus.board, style = time)
                }
                Column(Modifier.weight(.32f), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(arrive, style = time, textAlign = TextAlign.End)
                    slack?.let {
                        Text(
                            it,
                            style = caption,
                            color = if (late) colors.error else colors.onSurfaceVariant,
                            fontWeight = if (late) FontWeight.Bold else FontWeight.Normal,
                            textAlign = TextAlign.End,
                        )
                    }
                }
            }
        if (details.isNotEmpty())
            Text(
                details.joinToString(" · "),
                Modifier.padding(top = 6.dp),
                style = MaterialTheme.typography.bodyMedium,
                color = colors.onSurfaceVariant,
            )
    }
}
