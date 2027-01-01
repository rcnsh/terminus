package sh.rcn.terminus.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.BusTimes
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Starts
import sh.rcn.terminus.hour12
import sh.rcn.terminus.parseColor

@Composable
internal fun turned(starts: List<Starts?>, time: () -> Long = ServerClock::now): Long {
    var now by remember(starts) { mutableLongStateOf(time()) }
    LaunchedEffect(starts) {
        while (true) {
            val next = starts.mapNotNull { it?.turnAfter(now) }.minOrNull() ?: break
            delay(1_000)
            val at = time()
            if (at >= next) now = at
        }
    }
    return now
}

@Composable
internal fun StartsList(
    starts: Starts?,
    rows: List<BoardRow>,
    now: Long,
    alone: Boolean,
    colors: Map<String, Long> = emptyMap(),
    compact: Boolean = false,
    clickLabel: @Composable (String) -> String = { stringResource(R.string.a11y_open_line, it) },
    picked: Picked? = null,
    badge: @Composable (BoardRow, Long) -> Unit = { row, color -> SvcChip(row.svc, color, paid = row.paid, small = compact) },
    onRow: (BoardRow) -> Unit,
) {
    val words = starts?.at(now) ?: return
    if (rows.isEmpty()) return
    val ctx = LocalContext.current
    val h12 = remember { hour12(ctx) }
    val side = if (compact) 16.dp else 14.dp
    val line = MaterialTheme.colorScheme.outlineVariant
    var open by rememberSaveable { mutableStateOf(false) }
    val shown = alone || open
    starts.note?.let {
        HorizontalDivider(color = line)
        Text(
            it,
            style = DEST,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = side, vertical = 12.dp),
        )
    }
    if (!alone) {
        HorizontalDivider(color = line)
        val state = stringResource(if (open) R.string.a11y_expanded else R.string.a11y_collapsed)
        Row(
            Modifier.fillMaxWidth()
                .clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = state }
                .heightIn(min = 52.dp)
                .padding(horizontal = side, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(words.title, style = DEST, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            val turn by animateFloatAsState(if (open) -90f else 90f, label = "chevron")
            Chevron(Modifier.rotate(turn))
        }
    }
    AnimatedVisibility(shown, enter = unfold, exit = foldAway) {
        Column(Modifier.outOfReach(!shown)) {
            for ((i, day) in words.days.withIndex()) {
                val mine = rows.filter { words.dayOf(it) == day }
                if (mine.isEmpty()) continue
                if (i > 0) HorizontalDivider(color = line)
                StartHead(starts.heading, day.label, Modifier.padding(start = side, end = side, top = 8.dp, bottom = 2.dp))
                for ((j, row) in mine.withIndex()) {
                    if (j > 0) HorizontalDivider(color = line)
                    val at = row.resumesAtMs?.let { minuteClock(BusTimes.campusMinute(it), h12) }
                    val said = NearbyText.saidStart(row, starts.heading, day.label, at)
                    val color = row.color?.let(::parseColor) ?: colors[row.svc] ?: GREY
                    val look = RowLook(chevron = false, picked = picked?.let { it.svc == row.svc })
                    Row(
                        Modifier.fillMaxWidth()
                            .heightIn(min = 52.dp)
                            .rowGround(look, color, if (row.paid) null else ({ onRow(row) }), clickLabel(row.svc), compact, 6.dp)
                            .clearAndSetSemantics { contentDescription = said },
                        horizontalArrangement = Arrangement.spacedBy(DEST_GAP),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        badge(row, color)
                        FlowRow(
                            Modifier.weight(1f),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            itemVerticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                placeText(NearbyText.dest(row).loose(), ink = MaterialTheme.colorScheme.onSurface),
                                style = DEST,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(end = DEST_GAP),
                            )
                            at?.let {
                                Text(it, style = TIME, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StartHead(heading: String, day: String, modifier: Modifier) {
    FlowRow(modifier.fillMaxWidth().clearAndSetSemantics {}, horizontalArrangement = Arrangement.SpaceBetween) {
        for (words in listOf(heading, day)) Text(
            words.uppercase(),
            style = HEAD,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(end = 2.dp),
        )
    }
}
