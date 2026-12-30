package sh.rcn.terminus.ui

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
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
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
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
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import sh.rcn.terminus.BusAlternative
import sh.rcn.terminus.JourneyBus
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Step
import sh.rcn.terminus.StepTarget
import sh.rcn.terminus.widget.clock

internal typealias ChooseBus = (Step, StepTarget?, Job) -> Unit

@Composable
internal fun BusComparison(answer: NextAnswer, onStep: ChooseBus, busy: Boolean, turn: Int = 0) {
    val step = answer.card?.step
    val backup = KeptCard.comparisonBackup(answer)
    if (answer.card?.alternatives.isNullOrEmpty() && step?.moved != true && backup == null) return
    var now by remember(answer) { mutableLongStateOf(ServerClock.now()) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(answer, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                now = ServerClock.now()
                val next = KeptCard.alternatives(answer, now).firstOrNull() ?: break
                val leave = answer.leaveAtMs?.takeIf { it > now } ?: Long.MAX_VALUE
                delay(minOf(leave, next.leaveAtMs) - now)
            }
        }
    }
    val rows = KeptCard.alternatives(answer, now)
    if (rows.isEmpty() && step?.moved != true && backup == null) return
    var open by remember(answer.destLabel, answer.classAtMs) { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    Column(Modifier.nowPart(turn).padding(top = 10.dp)) {
        HorizontalDivider()
        Row(
            Modifier.fillMaxWidth()
                .clickable(enabled = !busy, role = Role.Button) {
                    now = ServerClock.now()
                    open = true
                }
                .heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(painterResource(R.drawable.ic_swap), null, Modifier.size(20.dp), tint = colors.primary)
            Text(stringResource(R.string.compare_buses), Modifier.weight(1f), color = colors.primary, fontWeight = FontWeight.SemiBold)
            Icon(painterResource(R.drawable.ic_chevron), null, Modifier.size(20.dp), tint = colors.primary)
        }
    }
    val list =
        key(step?.trip, answer.destLabel, answer.classAtMs) {
            rememberLazyListState(initialFirstVisibleItemIndex = (rows.count { it.times?.earlier == true } - 2).coerceAtLeast(0))
        }
    if (open) ComparisonSheet(answer, rows, list, now, busy, onStep) { open = false }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ComparisonSheet(
    answer: NextAnswer,
    rows: List<BusAlternative>,
    list: LazyListState,
    now: Long,
    busy: Boolean,
    onStep: ChooseBus,
    dismiss: () -> Unit,
) {
    val sheet = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val colors = MaterialTheme.colorScheme
    val journey = answer.card?.journey
    val main = journey?.bus
    val width = Widths.sheetMax(LocalWindowDp.current)
    val columns = width >= 40f + 310f * LocalDensity.current.fontScale && rows.all { it.times != null }
    val commonStop = main?.stop?.takeIf { columns }?.takeIf { stop -> rows.all { it.times?.bus?.stop == stop } }
    val walk = journey?.text?.walk?.takeIf { text -> commonStop != null && rows.all { it.times?.walk == text } }
    val starts = answer.classAtMs?.let { stringResource(answer.startsRes, clock(LocalContext.current, it)) }
    val step = answer.card?.step
    var closing by remember { mutableStateOf(false) }
    fun close(): Job? {
        if (closing) return null
        closing = true
        val hiding = scope.launch { sheet.hide() }
        hiding.invokeOnCompletion { if (!sheet.isVisible) dismiss() else closing = false }
        return hiding
    }
    val choose: (StepTarget?) -> Unit = { target ->
        if (!busy && step != null) close()?.let { onStep(step, target, it) }
    }
    val pull = rememberComparisonPull()
    ModalBottomSheet(
        modifier =
            Modifier.graphicsLayer { translationY = -pull.lift }
                .drawBehind {
                    val lift = pull.lift
                    if (lift > 0f) {
                        val bottom = sheet.requireOffset() + size.height
                        drawRect(colors.surface, Offset(0f, bottom - 1f), Size(size.width, lift + 1f))
                    }
                },
        dragHandle = null,
        onDismissRequest = dismiss,
        sheetState = sheet,
        sheetMaxWidth = width.dp,
        containerColor = colors.surface,
    ) {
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
                if (columns && (main != null || rows.isNotEmpty()))
                    Row(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
                        val label = MaterialTheme.typography.labelLarge
                        Text(stringResource(R.string.journey_leave), Modifier.weight(.30f), style = label, color = colors.onSurfaceVariant)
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
        Column(Modifier.fillMaxWidth().padding(horizontal = 10.dp).nestedScroll(pull)) {
            if (!scrollHeader) header()
            LazyColumn(
                state = list,
                overscrollEffect = null,
                contentPadding = PaddingValues(bottom = 20.dp),
            ) {
                if (scrollHeader) item { header() }
                items(rows.filter { it.times?.earlier == true }) { row ->
                    Alternative(row, commonStop, walk, columns, step, !busy && !closing, choose)
                }
                if (journey != null && main != null && journey.arrive != null)
                    item {
                        val change =
                            journey.change?.let {
                                val transfer =
                                    stringResource(
                                        R.string.compare_transfer,
                                        badgeText(it.bus.svc, it.bus.paid) + " " + it.bus.board,
                                        it.bus.stop,
                                    )
                                it.changeText + " · " + transfer
                            }
                        ComparisonRow(
                            stringResource(if (step?.moved == true) R.string.compare_selected else R.string.compare_recommended),
                            journey.leave?.takeIf { answer.leaveAtMs == null || now < answer.leaveAtMs }
                                ?: stringResource(R.string.compare_now),
                            main,
                            journey.arrive,
                            journey.slack,
                            answer.leaveLate,
                            listOfNotNull(
                                journey.text.walk.takeIf { walk == null },
                                main.stop.takeIf { columns && commonStop == null },
                                change,
                                journey.text.arriveWhere.takeIf { journey.walkEnd != null || journey.off != null },
                            ),
                            columns = columns,
                            selected = true,
                            modifier =
                                Modifier.semantics(mergeDescendants = true) {
                                    role = Role.RadioButton
                                    selected = true
                                },
                        )
                    }
                items(rows.filter { it.times?.earlier != true }) { row ->
                    Alternative(row, commonStop, walk, columns, step, !busy && !closing, choose)
                }
                if (step?.moved == true && rows.none { it.times?.recommended == true })
                    item {
                        TextButton(onClick = { choose(null) }, enabled = !busy && !closing, modifier = Modifier.fillMaxWidth()) {
                            Text(stringResource(R.string.compare_reset))
                        }
                    }
                KeptCard.comparisonBackup(answer)?.let { text ->
                    item {
                        HorizontalDivider()
                        Row(
                            Modifier.padding(start = 10.dp, top = 16.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(painterResource(R.drawable.ic_bus), null, Modifier.size(18.dp), tint = colors.onSurfaceVariant)
                            Text(text, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Alternative(
    row: BusAlternative,
    commonStop: String?,
    walk: String?,
    columns: Boolean,
    step: Step?,
    enabled: Boolean,
    choose: (StepTarget?) -> Unit,
) {
    val times = row.times
    if (times == null) {
        Column(Modifier.semantics(mergeDescendants = true) {}.padding(10.dp)) {
            Text(row.leave, fontWeight = FontWeight.SemiBold)
            Text(row.route, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(row.arrive, color = if (row.late) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
        }
        return
    }
    val target = step?.targetFor(row)
    val recommended = step?.moved == true && times.recommended
    val action =
        if (target == null) Modifier
        else
            Modifier.selectable(
                selected = false,
                enabled = enabled,
                role = Role.RadioButton,
                onClick = { if (ServerClock.now() < row.leaveAtMs) choose(if (recommended) null else target) },
            )
    ComparisonRow(
        stringResource(
            if (recommended) R.string.compare_recommended else if (times.earlier) R.string.compare_earlier else R.string.compare_later
        ),
        times.leave,
        times.bus,
        times.arrive,
        times.slack,
        row.late,
        listOfNotNull(times.walk.takeIf { walk == null }, times.bus.stop.takeIf { columns && commonStop == null }, times.onward),
        columns = columns,
        modifier = action,
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ComparisonRow(
    label: String,
    leave: String,
    bus: JourneyBus,
    arrive: String,
    slack: String?,
    late: Boolean,
    details: List<String>,
    columns: Boolean,
    selected: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val colors = MaterialTheme.colorScheme
    val caption = MaterialTheme.typography.bodySmall
    val time = MaterialTheme.typography.titleMedium.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
    Column(
        modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {}
            .background(if (selected) colors.primaryContainer else Color.Transparent, RoundedCornerShape(14.dp))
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

@Composable
private fun rememberComparisonPull(): ComparisonPull {
    val limit = with(LocalDensity.current) { 44.dp.toPx() }
    val scope = rememberCoroutineScope()
    return remember(limit, scope) { ComparisonPull(limit, scope) }
}

private class ComparisonPull(private val limit: Float, private val scope: kotlinx.coroutines.CoroutineScope) : NestedScrollConnection {
    private var distance by mutableFloatStateOf(0f)
    private var returning: Job? = null
    val lift: Float
        get() = limit * distance / (distance + 2 * limit)

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source != NestedScrollSource.UserInput || available.y <= 0f || distance <= 0f) return Offset.Zero
        returning?.cancel()
        val used = minOf(distance, available.y)
        distance -= used
        return Offset(0f, used)
    }

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        if (source != NestedScrollSource.UserInput || available.y >= 0f) return Offset.Zero
        returning?.cancel()
        distance -= available.y
        return Offset(0f, available.y)
    }

    override suspend fun onPreFling(available: Velocity): Velocity {
        if (distance <= 0f) return Velocity.Zero
        returning?.cancel()
        returning = scope.launch {
            animate(distance, 0f, animationSpec = spring(dampingRatio = 1f, stiffness = 420f)) { value, _ ->
                distance = value.coerceAtLeast(0f)
            }
        }
        return available
    }
}
