package sh.rcn.terminus.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.layout.MultiContentMeasurePolicy
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp

internal class ValueFit {
    private var room = -1
    private var under = false

    fun under(room: Int, gap: Int, label: Int, value: Int): Boolean {
        if (room != this.room) under = false
        this.room = room
        if (value > 0 && label + gap + value > room) under = true
        return under
    }
}

internal data class RowWidths(val label: Int, val value: Int)

internal data class SharedFit(val fit: ValueFit, val rows: List<RowWidths>) {
    fun under(room: Int, gap: Int): Boolean = rows.map { fit.under(room, gap, it.label, it.value) }.any { it }
}

internal fun spokenRow(label: String, value: String?, sub: String? = null) =
    listOfNotNull(label, value, sub).filter { it.isNotEmpty() }.joinToString(", ")

@Composable
internal fun LabelledValue(
    label: String,
    value: String?,
    modifier: Modifier = Modifier,
    sub: String? = null,
    stacked: Boolean = false,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    weight: FontWeight? = null,
    maxLines: Int = Int.MAX_VALUE,
) {
    val said = spokenRow(label, value, sub)
    BesideOrUnder(
        label = { Text(label, style = MaterialTheme.typography.bodyLarge) },
        value = {
            if (!value.isNullOrEmpty())
                Text(value, style = style, color = color, fontWeight = weight, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
        },
        modifier = modifier.clearAndSetSemantics { text = AnnotatedString(said) },
        sub = { sub?.let { Hint(it) } },
        stacked = stacked,
        of = label,
    )
}

@Composable
internal fun BesideOrUnder(
    label: @Composable () -> Unit,
    value: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    sub: @Composable () -> Unit = {},
    stacked: Boolean = false,
    valueLast: Boolean = false,
    of: Any? = null,
    shared: SharedFit? = null,
) {
    val fit = remember(of, LocalDensity.current) { ValueFit() }
    Layout(
        contents = listOf(label, value, sub),
        modifier = modifier,
        measurePolicy = remember(fit, stacked, valueLast, shared) { ValuePolicy(fit, stacked, valueLast, shared) },
    )
}

private class ValuePolicy(
    private val fit: ValueFit,
    private val stacked: Boolean,
    private val valueLast: Boolean,
    private val shared: SharedFit?,
) : MultiContentMeasurePolicy {
    override fun MeasureScope.measure(measurables: List<List<Measurable>>, constraints: Constraints): MeasureResult {
        val (label, value, sub) = measurables.map { it.firstOrNull() }
        val room = constraints.maxWidth
        val gap = 12.dp.roundToPx()
        fun width(m: Measurable?) = m?.maxIntrinsicWidth(Constraints.Infinity) ?: 0
        val under = stacked || shared?.under(room, gap) ?: fit.under(room, gap, width(label), width(value))
        val line = Constraints(maxWidth = room)
        val worth = value?.measure(line)
        val beside = if (under || worth == null) line else Constraints(maxWidth = (room - gap - worth.width).coerceAtLeast(0))
        val name = label?.measure(beside)
        val about = sub?.measure(beside)
        val nameHeight = name?.height ?: 0
        val worthHeight = worth?.height ?: 0
        val words = nameHeight + (about?.height ?: 0)
        val space = if (valueLast) 8.dp.roundToPx() else 0
        val drawn = if (under) words + space + worthHeight else maxOf(words, worthHeight)
        val height = maxOf(drawn, constraints.minHeight)
        return layout(room, height) {
            if (under) {
                val top = (height - drawn) / 2
                name?.placeRelative(0, top)
                worth?.placeRelative(0, top + if (valueLast) words + space else nameHeight)
                about?.placeRelative(0, top + nameHeight + if (valueLast) 0 else worthHeight)
            } else {
                val top = (height - words) / 2
                name?.placeRelative(0, top)
                worth?.placeRelative(room - worth.width, (height - worth.height) / 2)
                about?.placeRelative(0, top + nameHeight)
            }
        }
    }
}

internal val CHOSEN_WEIGHT = FontWeight.SemiBold

internal fun choiceWidths(choices: List<String>, width: (String, FontWeight) -> Int) = choices.map { width(it, CHOSEN_WEIGHT) }

internal fun sharesRow(room: Int, widths: List<Int>) = widths.all { it <= room / widths.size }

@Composable
internal fun SharedOrStacked(widest: List<Int>, modifier: Modifier, content: @Composable () -> Unit) =
    Layout(content, modifier) { options, constraints ->
        val room = constraints.maxWidth
        val beside = sharesRow(room, widest)
        val widths = options.indices.map { if (beside) room * (it + 1) / options.size - room * it / options.size else room }
        val tallest = if (beside) options.indices.maxOfOrNull { options[it].maxIntrinsicHeight(widths[it]) } ?: 0 else 0
        val placed = options.mapIndexed { i, o -> o.measure(Constraints(widths[i], widths[i], minHeight = tallest)) }
        layout(room, if (beside) tallest else placed.sumOf { it.height }) {
            var at = 0
            for (p in placed) {
                if (beside) p.placeRelative(at, 0) else p.placeRelative(0, at)
                at += if (beside) p.width else p.height
            }
        }
    }
