package sh.rcn.terminus.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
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
import sh.rcn.terminus.BusAlternative
import sh.rcn.terminus.JourneyBus
import sh.rcn.terminus.KeptCard
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.widget.clock

@Composable
internal fun BusComparison(answer: NextAnswer, turn: Int = 0) {
    if (answer.card?.alternatives.isNullOrEmpty()) return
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
    if (rows.isEmpty()) return
    var open by remember(answer.destLabel, answer.classAtMs) { mutableStateOf(false) }
    val colors = MaterialTheme.colorScheme
    Column(Modifier.nowPart(turn).padding(top = 10.dp)) {
        HorizontalDivider()
        Row(
            Modifier.fillMaxWidth()
                .clickable(role = Role.Button) {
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
    if (open) ComparisonSheet(answer, rows, now) { open = false }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ComparisonSheet(answer: NextAnswer, rows: List<BusAlternative>, now: Long, dismiss: () -> Unit) {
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
    ModalBottomSheet(
        onDismissRequest = dismiss,
        sheetState = sheet,
        sheetMaxWidth = width.dp,
        containerColor = colors.surface,
    ) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 10.dp, end = 10.dp, bottom = 20.dp)) {
            Row(Modifier.padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    answer.destLabel?.let { stringResource(R.string.compare_to, it) } ?: stringResource(R.string.compare_buses),
                    Modifier.weight(1f).semantics { heading() },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                IconButton(onClick = { scope.launch { sheet.hide() }.invokeOnCompletion { if (!sheet.isVisible) dismiss() } }) {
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
            for (row in rows.filter { it.times?.earlier == true }) Alternative(row, commonStop, walk, columns)
            if (journey != null && main != null && journey.arrive != null) {
                val change =
                    journey.change?.let {
                        val transfer =
                            stringResource(R.string.compare_transfer, badgeText(it.bus.svc, it.bus.paid) + " " + it.bus.board, it.bus.stop)
                        it.changeText + " · " + transfer
                    }
                ComparisonRow(
                    stringResource(R.string.compare_recommended),
                    journey.leave?.takeIf { answer.leaveAtMs == null || now < answer.leaveAtMs } ?: stringResource(R.string.compare_now),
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
                    recommended = true,
                )
            }
            for (row in rows.filter { it.times?.earlier != true }) Alternative(row, commonStop, walk, columns)
            KeptCard.comparisonBackup(answer)?.let {
                HorizontalDivider()
                Row(
                    Modifier.padding(start = 10.dp, top = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(painterResource(R.drawable.ic_bus), null, Modifier.size(18.dp), tint = colors.onSurfaceVariant)
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
private fun Alternative(row: BusAlternative, commonStop: String?, walk: String?, columns: Boolean) {
    val times = row.times
    if (!columns || times == null) {
        Column(Modifier.semantics(mergeDescendants = true) {}.padding(10.dp)) {
            Text(row.leave, fontWeight = FontWeight.SemiBold)
            Text(row.route, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(row.arrive, color = if (row.late) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
        }
        return
    }
    ComparisonRow(
        stringResource(if (times.earlier) R.string.compare_earlier else R.string.compare_later),
        times.leave,
        times.bus,
        times.arrive,
        times.slack,
        row.late,
        listOfNotNull(times.walk.takeIf { walk == null }, times.bus.stop.takeIf { commonStop == null }, times.onward),
        columns = columns,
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
    recommended: Boolean = false,
) {
    val colors = MaterialTheme.colorScheme
    val caption = MaterialTheme.typography.bodySmall
    val time = MaterialTheme.typography.titleMedium.copy(fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
    Column(
        Modifier.fillMaxWidth()
            .semantics(mergeDescendants = true) {}
            .background(if (recommended) colors.primaryContainer else Color.Transparent, RoundedCornerShape(14.dp))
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
                        color = if (recommended) colors.primary else colors.onSurfaceVariant,
                        fontWeight = if (recommended) FontWeight.SemiBold else FontWeight.Normal,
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
