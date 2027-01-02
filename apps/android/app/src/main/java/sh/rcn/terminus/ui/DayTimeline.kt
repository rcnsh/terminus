package sh.rcn.terminus.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxDefaults
import androidx.compose.material3.SwipeToDismissBoxState
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import sh.rcn.terminus.ChooseStop
import sh.rcn.terminus.DayItem
import sh.rcn.terminus.DayPlan
import sh.rcn.terminus.L
import sh.rcn.terminus.Lesson
import sh.rcn.terminus.R
import sh.rcn.terminus.widget.clock

@Composable
internal fun DayTimeline(
    day: DayPlan,
    old: Boolean,
    removed: TodayNote?,
    onRemove: (DayItem) -> Unit,
    onUndo: () -> Unit,
    onDismiss: (String) -> Unit,
    onChooseStop: (Lesson) -> Unit,
) {
    val ctx = LocalContext.current
    val fmt = { ms: Long -> clock(ctx, ms) }
    val empty = day.items.isEmpty() && removed == null
    AnimatedVisibility(!empty, enter = EnterTransition.None, exit = foldAway) {
        val slots = remember(day.date) { TodaySlots() }
        var lastNote by remember { mutableStateOf(removed) }
        if (removed != null && removed != lastNote) lastNote = removed
        Column(Modifier.fillMaxWidth().padding(top = 16.dp)) {
            TodayHeading()
            for (slot in slots.of(day.items, removed)) key(slot.key) {
                Slot(slot, empty && slot.note == lastNote, old, fmt, onRemove, onUndo, onDismiss, onChooseStop)
            }
        }
    }
}

private const val SWAP_OUT_MS = 90
private const val SWAP_IN_MS = 210

@Composable
private fun Slot(
    slot: TodaySlot,
    last: Boolean,
    old: Boolean,
    fmt: (Long) -> String,
    onRemove: (DayItem) -> Unit,
    onUndo: () -> Unit,
    onDismiss: (String) -> Unit,
    onChooseStop: (Lesson) -> Unit,
) {
    var note by remember { mutableStateOf(slot.note) }
    if (slot.note != null && slot.note != note) note = slot.note
    FoldRow(shown = !slot.folding || last, arriving = false) {
        AnimatedContent(
            targetState = slot.note != null,
            transitionSpec = {
                fadeIn(tween(SWAP_IN_MS, SWAP_OUT_MS, SetupMotion.Out)) togetherWith
                    fadeOut(tween(SWAP_OUT_MS, easing = SetupMotion.Out)) using
                    SizeTransform(clip = false) { _, _ -> tween(SWAP_IN_MS, SWAP_OUT_MS, SetupMotion.Out) }
            },
            label = "removed",
        ) { isNote ->
            val item = slot.item
            val live = isNote == (slot.note != null) && !slot.folding
            Box(if (live) Modifier else Modifier.clearAndSetSemantics {}) {
                when {
                    isNote -> note?.let { RemovedRow(it, live, fmt, onUndo, onDismiss) }
                    item.removable ->
                        Swipeable(item, live, onRemove) { DayRow(item, old, fmt) { RemoveButton(item) { if (live) onRemove(it) } } }
                    item.choose != null -> {
                        val under = LocalDensity.current.fontScale >= CHOOSE_UNDER_SCALE
                        DayRow(item, old, fmt, under) {
                            ChooseButton(item, item.choose, under) { if (live) onChooseStop(item.choose.lesson) }
                        }
                    }
                    else -> DayRow(item, old, fmt)
                }
            }
        }
    }
}

@Composable
private fun TodayHeading() {
    Text(
        stringResource(R.string.today_heading).uppercase(),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(bottom = 6.dp),
    )
}

private const val ROWS_TO_COME = 3

@Composable
internal fun TodayToCome() {
    Column(Modifier.fillMaxWidth().padding(top = 16.dp)) {
        TodayHeading()
        Skeleton(stringResource(R.string.checking), Modifier.fillMaxWidth()) { repeat(ROWS_TO_COME) { DayRowToCome(it) } }
    }
}

@Composable
private fun DayRowToCome(row: Int) {
    val type = MaterialTheme.typography
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(vertical = 5.dp), verticalAlignment = Alignment.Top) {
        TextBar(type.bodyMedium, Modifier.widthIn(min = 72.dp), width = 48.dp)
        Column(Modifier.weight(1f)) {
            TextBar(fraction = barFraction(row))
            TextBar(type.bodySmall, fraction = barFraction(row, 1))
        }
    }
}

private const val UNDO_MS = 20_000L

internal fun DayItem.shortName(): String = if (kind == "home") L.s(R.string.trip_home) else label.substringBefore(" @ ")

@Composable
private fun RemoveButton(item: DayItem, onRemove: (DayItem) -> Unit) {
    IconButton(onClick = { onRemove(item) }) {
        Icon(
            painterResource(R.drawable.ic_close),
            contentDescription = stringResource(R.string.remove_from_today, item.shortName()),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
    }
}

private const val CHOOSE_UNDER_SCALE = 1.5f

@Composable
private fun ChooseButton(item: DayItem, choose: ChooseStop, under: Boolean, onClick: () -> Unit) {
    val said = "${choose.label}, ${item.title}"
    TextButton(onClick, Modifier.offset(x = if (under) (-12).dp else 12.dp)) {
        Text(choose.label, modifier = Modifier.clearAndSetSemantics { contentDescription = said }, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun RemovedRow(note: TodayNote, live: Boolean, fmt: (Long) -> String, onUndo: () -> Unit, onDismiss: (String) -> Unit) {
    LaunchedEffect(note, live) {
        if (!live) return@LaunchedEffect
        delay(UNDO_MS)
        onDismiss(note.item.key)
    }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.weight(1f).padding(vertical = 5.dp), verticalAlignment = Alignment.Top) {
            Text(
                fmt(note.item.startsAtMs),
                style = MaterialTheme.typography.bodyMedium,
                color = muted,
                modifier = Modifier.widthIn(min = 72.dp).padding(end = 8.dp),
            )
            Text(
                if (note.failed) stringResource(R.string.cant_remove) else stringResource(R.string.taken_off_today, note.item.shortName()),
                color = if (note.failed) MaterialTheme.colorScheme.error else muted,
            )
        }
        if (!note.failed)
            TextButton(onClick = { if (live) onUndo() }, modifier = Modifier.offset(x = 6.dp)) {
                Text(stringResource(R.string.undo), fontWeight = FontWeight.SemiBold)
            }
    }
}

@Composable
private fun Swipeable(item: DayItem, live: Boolean, onRemove: (DayItem) -> Unit, content: @Composable () -> Unit) {
    val threshold = SwipeToDismissBoxDefaults.positionalThreshold
    val state = remember { SwipeToDismissBoxState(SwipeToDismissBoxValue.Settled, threshold) }
    LaunchedEffect(state.currentValue) {
        if (live && state.currentValue != SwipeToDismissBoxValue.Settled) onRemove(item)
    }
    LaunchedEffect(live) { if (live && state.currentValue != SwipeToDismissBoxValue.Settled) state.snapTo(SwipeToDismissBoxValue.Settled) }
    val moving = state.dismissDirection != SwipeToDismissBoxValue.Settled
    val armed = state.targetValue != SwipeToDismissBoxValue.Settled
    val c = MaterialTheme.colorScheme
    val behind by animateColorAsState(if (armed) c.errorContainer else c.surfaceContainerHighest, label = "behind")
    val bin by animateFloatAsState(if (armed) 1.15f else 1f, label = "bin")
    val shape = RoundedCornerShape(12.dp)
    SwipeToDismissBox(
        state = state,
        modifier =
            Modifier.layout { m, k ->
                val out = 8.dp.roundToPx()
                val p = m.measure(k.copy(minWidth = k.minWidth + 2 * out, maxWidth = k.maxWidth + 2 * out))
                layout(p.width - 2 * out, p.height) { p.place(-out, 0) }
            },
        backgroundContent = {
            if (!moving) return@SwipeToDismissBox
            Box(
                Modifier.fillMaxSize().background(behind, shape).padding(horizontal = 20.dp),
                contentAlignment =
                    if (state.dismissDirection == SwipeToDismissBoxValue.StartToEnd) Alignment.CenterStart else Alignment.CenterEnd,
            ) {
                Icon(
                    painterResource(R.drawable.ic_delete),
                    contentDescription = null,
                    tint = if (armed) c.onErrorContainer else c.onSurfaceVariant,
                    modifier = Modifier.size(22.dp).scale(bin),
                )
            }
        },
    ) {
        Box(
            (if (moving) Modifier.shadow(2.dp, shape).background(c.surfaceContainerHigh, shape) else Modifier.background(c.background))
                .padding(start = 8.dp)
        ) {
            content()
        }
    }
}

@Composable
private fun ArrivedLine(text: String) {
    val style = MaterialTheme.typography.bodySmall
    val good = goodColor()
    val tick = with(LocalDensity.current) { style.lineHeight.toDp() }
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Icon(painterResource(R.drawable.ic_check), contentDescription = null, tint = good, modifier = Modifier.size(tick))
        Text(text, style = style, color = good, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun DayRow(
    item: DayItem,
    old: Boolean,
    fmt: (Long) -> String,
    under: Boolean = false,
    end: (@Composable () -> Unit)? = null,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val past = item.status == "done"
    val ink = if (past || old) muted else MaterialTheme.colorScheme.onSurface
    val current = item.status == "next" || item.status == "now"
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).padding(vertical = 5.dp), verticalAlignment = Alignment.Top) {
            Text(
                fmt(item.startsAtMs),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = if (current) FontWeight.SemiBold else FontWeight.Normal,
                color = ink,
                modifier = Modifier.widthIn(min = 72.dp).padding(end = 8.dp),
            )
            Column(Modifier.weight(1f)) {
                Text(
                    item.title,
                    fontWeight = if (current) FontWeight.SemiBold else FontWeight.Normal,
                    color = ink,
                )
                item.line?.let {
                    if (item.arrived) ArrivedLine(it) else Text(it, style = MaterialTheme.typography.bodySmall, color = muted)
                }
                if (under) end?.invoke()
            }
        }
        if (!under) end?.invoke()
    }
}
