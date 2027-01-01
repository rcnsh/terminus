package sh.rcn.terminus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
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
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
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
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import sh.rcn.terminus.BusRow
import sh.rcn.terminus.Compare
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.widget.clock

internal data class Offer(val answer: NextAnswer, val compare: Compare, val leave: String?, val busy: Boolean, val atMs: Long)

private fun Compare.leaveAt(now: Long, answer: NextAnswer) =
    shown.journey.leave?.takeIf { answer.leaveAtMs == null || now < answer.leaveAtMs }

internal class ComparisonPanel(val choice: StateFlow<BusChoice?>) {
    val sheet = WarmSheetState()
    var offer by mutableStateOf<Offer?>(null)
        private set

    var over by mutableStateOf(false)
        private set

    var told: BusChoice? = null

    fun offers(next: Offer) {
        offer = next
        over = false
    }

    fun gone() {
        val last = offer ?: return
        over = sheet.modal && choice.value?.trip == last.compare.trip
        offer = last.copy(busy = true).takeIf { over }
    }

    fun under(answer: NextAnswer?): Offer? {
        val last = offer?.takeIf { over } ?: return offer
        val own = answer?.card?.compare?.takeIf { it.trip == last.compare.trip }
        return if (own == null) last else Offer(answer, own.left(last.atMs), own.leaveAt(last.atMs, answer), busy = true, last.atMs)
    }

    fun closed() {
        if (over) offer = null
        over = false
    }
}

private val LocalComparison = staticCompositionLocalOf<ComparisonPanel> { error("Missing comparison host") }

@Composable
internal fun ComparisonHost(active: Boolean, generation: Int, vm: MainViewModel, content: @Composable () -> Unit) {
    val panel = remember(generation) { ComparisonPanel(vm.choice) }
    val choice by vm.choice.collectAsStateWithLifecycle()
    val link by vm.link.collectAsStateWithLifecycle()
    val state by vm.state.collectAsStateWithLifecycle()
    CompositionLocalProvider(LocalComparison provides panel) { BehindSheet(panel.sheet, active, content) }
    LaunchedEffect(panel) { panel.choice.eachEnded { if (it.closesSheet(vm.state.value.answers[it.target])) panel.sheet.close() } }
    LaunchedEffect(panel.over, choice) { if (panel.over && choice == null) panel.sheet.close() }
    WhenClosed(panel.sheet.modal) {
        vm.forgetChoice()
        panel.closed()
    }
    if (active)
        panel.under(state.answer)?.let { offer ->
            key(generation, offer.compare.trip, offer.answer.destLabel, offer.answer.classAtMs) {
                WarmSheet(panel.sheet, offer, offer.busy) { shown, close ->
                    ComparisonContent(
                        shown,
                        choice?.takeIf { it.trip == shown.compare.trip },
                        SavedTimes.of(link, shown.answer, choice, state.target),
                        panel.told,
                        { close() },
                    ) { row ->
                        shown.compare.trip?.takeIf { panel.offer === shown }?.let { vm.choose(it, row) }
                    }
                }
            }
        }
}

internal suspend fun StateFlow<BusChoice?>.eachEnded(then: (BusChoice) -> Unit) {
    var sent: BusChoice? = null
    collect {
        if (it == null) sent?.let(then)
        sent = it?.takeIf(BusChoice::sending)
    }
}

@Composable
private fun WhenClosed(open: Boolean, then: () -> Unit) {
    var was by remember { mutableStateOf(false) }
    LaunchedEffect(open) {
        if (was && !open) then()
        was = open
    }
}

@Composable
internal fun LostChoiceNotice(vm: MainViewModel, notices: SnackbarHostState) {
    val panel = LocalComparison.current
    val choice by vm.choice.collectAsStateWithLifecycle()
    LaunchedEffect(choice) {
        val lost = choice?.takeIf { it.lost && !panel.sheet.modal } ?: return@LaunchedEffect
        panel.told = lost
        fun list(state: UiState) = state.answers[lost.target]?.card?.compare
        fun bus(state: UiState) = list(state)?.shown?.journey?.bus?.svc
        val now = vm.state.value
        val words = LostWords(lost.said(list(now)), bus(now))
        val moves = launch { vm.state.collect { words.become(lost.said(list(it)), bus(it)) } }
        notices.showSnackbar(Notice(words.shown, duration = SnackbarDuration.Long, error = true, words = words))
        moves.cancel()
    }
    LaunchedEffect(vm, notices) {
        vm.lostChoice.filterNotNull().collect { lost ->
            snapshotFlow { panel.sheet.modal }.first { !it }
            vm.lostChoiceSaid(lost)
            notices.showSnackbar(Notice(lost.said, duration = SnackbarDuration.Long, error = true))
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
    DisposableEffect(panel) { onDispose(panel::gone) }
    val choice by panel.choice.collectAsStateWithLifecycle()
    val mine = choice?.takeIf { it.trip == compare.trip }
    SideEffect { panel.offers(Offer(answer, compare, compare.leaveAt(now, answer), busy, now)) }
    val colors = MaterialTheme.colorScheme
    Column(Modifier.nowPart(turn).padding(top = 10.dp)) {
        HorizontalDivider()
        Row(
            Modifier.fillMaxWidth()
                .focusRequester(panel.sheet.opener)
                .clickable(enabled = !busy || mine?.sending == true, role = Role.Button) {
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
                (mine?.takeIf { it.sending }?.said(compare) ?: compare.choice)?.let {
                    Text(it, color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(20.dp), tint = colors.primary)
        }
        mine?.takeIf { it.lost }?.let { ChoiceNote(it.said(compare), it, null, Modifier.padding(bottom = 8.dp)) }
    }
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
private fun ComparisonContent(
    offer: Offer,
    choice: BusChoice?,
    saved: SavedTimes?,
    told: BusChoice?,
    close: () -> Unit,
    choose: (BusRow?) -> Unit,
) {
    val (answer, compare, leave, busy) = offer
    val rows = compare.rows
    val tried = choice?.rowIn(rows)
    val resets = compare.offersReset && choice != null && choice.to == null
    val pending = choice?.takeIf { it.sending }?.said(compare)
    val lost = choice?.takeIf { it.lost }?.said(compare)
    val lostOnce = remember(choice) { SaidOnce(over = choice != null && choice === told) }
    val savedOnce = remember(saved) { SaidOnce() }
    val canChoose = !busy && saved == null
    val colors = MaterialTheme.colorScheme
    val list = rememberLazyListState(initialFirstVisibleItemIndex = (rows.indexOfFirst { it.selected } - 2).coerceAtLeast(0))
    val width = Widths.sheetMax(LocalWindowDp.current)
    val columns = width >= 40f + 310f * LocalDensity.current.fontScale
    val commonStop = rows.mapNotNull { it.journey.bus?.stop }.distinct().singleOrNull()?.takeIf { columns }
    val walk = rows.map { it.journey.text.walk }.distinct().singleOrNull()?.takeIf { commonStop != null }
    val starts = answer.classAtMs?.let { stringResource(answer.startsRes, clock(LocalContext.current, it)) }
    val scrollHeader = windowShort() || LocalDensity.current.fontScale > 1.5f
    val status: @Composable () -> Unit = {
        saved?.let { SavedTimesNote(it, compare, pending = choice?.pending == true, savedOnce) }
        lost
            ?.takeIf { tried == null && !resets }
            ?.let { ChoiceNote(it, choice, lostOnce, Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) }
    }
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
                IconButton(onClick = close) {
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
            if (!scrollHeader) status()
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
    LaunchedEffect(choice) {
        val at = rows.indexOf(tried).takeIf { lost != null && it >= 0 } ?: return@LaunchedEffect
        val item = at + if (scrollHeader) 2 else 0
        if (list.layoutInfo.totalItemsCount > 0 && list.layoutInfo.visibleItemsInfo.none { it.index == item }) list.scrollToItem(item)
    }
    val row: @Composable (BusRow) -> Unit = { row ->
        val bus = row.journey.bus
        val label = pending.takeIf { row === tried } ?: row.label
        ComparisonRow(
            row,
            label,
            pending != null && row === tried,
            if (row.selected) leave else row.journey.leave,
            columns,
            listOfNotNull(
                row.journey.text.walk.takeIf { walk == null },
                bus?.stop.takeIf { columns && commonStop == null },
                row.onward,
            ),
            Modifier.selectable(
                selected = row.selected,
                enabled = row.selected || canChoose,
                role = Role.RadioButton,
                onClick = {
                    if (row.selected) close() else if (row.leaveAtMs != null && ServerClock.now() < row.leaveAtMs) choose(row)
                },
            ),
        )
        if (row === tried) lost?.let { ChoiceNote(it, choice, lostOnce, Modifier.padding(horizontal = 10.dp).padding(bottom = 12.dp)) }
    }
    val footer: @Composable () -> Unit = {
        if (compare.offersReset) {
            TextButton(onClick = { choose(null) }, enabled = canChoose, modifier = Modifier.fillMaxWidth()) {
                Text(pending.takeIf { resets } ?: compare.reset.orEmpty())
            }
            lost?.takeIf { resets }?.let { ChoiceNote(it, choice, lostOnce, Modifier.padding(horizontal = 10.dp)) }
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
                if (scrollHeader) {
                    item { header() }
                    stickyHeader { Box(Modifier.fillMaxWidth().background(colors.surface)) { Column { status() } } }
                }
                items(rows) { row(it) }
                item { footer() }
            }
        }
    }
}

@Composable
private fun SavedTimesNote(saved: SavedTimes, compare: Compare, pending: Boolean, once: SaidOnce) {
    val colors = MaterialTheme.colorScheme
    val cant = stringResource(R.string.compare_locked)
    val said = if (pending) cant else withSelected(cant, compare)
    val speaks = once.speaks(said)
    Column(
        Modifier.fillMaxWidth()
            .padding(bottom = 12.dp)
            .background(colors.primaryContainer, RoundedCornerShape(14.dp))
            .padding(horizontal = 14.dp, vertical = 12.dp)
            .semantics(mergeDescendants = true) { if (speaks) liveRegion = LiveRegionMode.Polite }
    ) {
        Text(stringResource(saved.title), color = colors.onPrimaryContainer, fontWeight = FontWeight.SemiBold)
        Text(
            said,
            color = colors.onPrimaryContainer,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
private fun ChoiceNote(text: String, choice: BusChoice?, once: SaidOnce?, modifier: Modifier) {
    val view = remember { BringIntoViewRequester() }
    val speaks = once?.speaks(text) == true
    LaunchedEffect(choice) { view.bringIntoView() }
    DisposableEffect(once) { onDispose { once?.end() } }
    Text(
        text,
        Modifier.bringIntoViewRequester(view).then(modifier).fillMaxWidth().semantics { if (speaks) liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.SemiBold,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ComparisonRow(
    row: BusRow,
    label: String,
    pending: Boolean,
    leaves: String?,
    columns: Boolean,
    details: List<String>,
    choice: Modifier,
) {
    val selected = row.selected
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
            .then(if (pending) Modifier.border(2.dp, colors.primary, RoundedCornerShape(14.dp)) else Modifier)
            .padding(horizontal = 10.dp, vertical = 16.dp)
    ) {
        if (!columns) {
            Text(label, color = colors.primary, fontWeight = FontWeight.SemiBold)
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
                        label,
                        style = caption,
                        color = if (selected || pending) colors.primary else colors.onSurfaceVariant,
                        fontWeight = if (selected || pending) FontWeight.SemiBold else FontWeight.Normal,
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
