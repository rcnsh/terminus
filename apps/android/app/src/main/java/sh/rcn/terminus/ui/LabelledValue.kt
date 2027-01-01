package sh.rcn.terminus.ui

import android.content.Context
import android.content.SharedPreferences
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
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.core.content.edit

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

internal data class RowShape(val look: String, val room: Int, val under: Boolean, val height: Int) {
    fun kept() = "$room,$height,$under,$look"

    companion object {
        fun of(kept: String?, look: String): RowShape? {
            val parts = kept?.split(',', limit = 4)?.takeIf { it.size == 4 && it[3] == look } ?: return null
            return RowShape(look, parts[0].toIntOrNull() ?: return null, parts[2].toBoolean(), parts[1].toIntOrNull() ?: return null)
        }
    }
}

internal class RowShapes(private val prefs: SharedPreferences) {
    fun last(row: String, look: String) = RowShape.of(prefs.getString(row, null), look)

    fun keep(row: String, shape: RowShape) {
        if (prefs.getString(row, null) != shape.kept()) prefs.edit { putString(row, shape.kept()) }
    }
}

internal class RowMemory(val look: String, val last: RowShape?, val settled: Boolean, val keep: (RowShape) -> Unit)

@Composable
internal fun rememberRowMemory(row: String, settled: Boolean): RowMemory {
    val shapes =
        LocalContext.current.let { ctx -> remember(ctx) { RowShapes(ctx.getSharedPreferences("row-shapes", Context.MODE_PRIVATE)) } }
    val density = LocalDensity.current
    val look = "${density.density}/${density.fontScale}/${LocalConfiguration.current.locales.toLanguageTags()}"
    return remember(shapes, row, settled, look) { RowMemory(look, shapes.last(row, look), settled) { shapes.keep(row, it) } }
}

internal fun spokenRow(label: String, value: String?, sub: String? = null) =
    listOfNotNull(label, value, sub).filter { it.isNotEmpty() }.joinToString(", ")

@Composable
internal fun LabelledValue(
    label: String,
    value: String?,
    modifier: Modifier = Modifier,
    sub: String? = null,
    memory: RowMemory? = null,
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
        memory = memory,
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
    memory: RowMemory? = null,
    stacked: Boolean = false,
    of: Any? = null,
) {
    val fit = remember(of, LocalDensity.current) { ValueFit() }
    Layout(
        contents = listOf(label, value, sub),
        modifier = modifier,
        measurePolicy = remember(fit, stacked, memory) { ValuePolicy(fit, stacked, memory) },
    )
}

private class ValuePolicy(private val fit: ValueFit, private val stacked: Boolean, private val memory: RowMemory?) :
    MultiContentMeasurePolicy {
    override fun MeasureScope.measure(measurables: List<List<Measurable>>, constraints: Constraints): MeasureResult {
        val (label, value, sub) = measurables.map { it.firstOrNull() }
        val room = constraints.maxWidth
        val gap = 12.dp.roundToPx()
        fun width(m: Measurable?) = m?.maxIntrinsicWidth(Constraints.Infinity) ?: 0
        val awaited = memory?.last?.takeIf { !memory.settled && it.room == room }
        val needs = if (memory?.settled == false) ValueFit() else fit
        val under = needs.under(room, gap, width(label), width(value)) || stacked || awaited?.under == true
        val line = Constraints(maxWidth = room)
        val worth = value?.measure(line)
        val beside = if (under || worth == null) line else Constraints(maxWidth = (room - gap - worth.width).coerceAtLeast(0))
        val name = label?.measure(beside)
        val about = sub?.measure(beside)
        val nameHeight = name?.height ?: 0
        val worthHeight = worth?.height ?: 0
        val words = nameHeight + (about?.height ?: 0)
        val drawn = if (under) words + worthHeight else maxOf(words, worthHeight)
        val height = maxOf(drawn, awaited?.height ?: 0, constraints.minHeight)
        if (memory?.settled == true) memory.keep(RowShape(memory.look, room, under, height))
        return layout(room, height) {
            if (under) {
                val top = if (awaited != null) 0 else (height - drawn) / 2
                name?.placeRelative(0, top)
                worth?.placeRelative(0, top + nameHeight)
                about?.placeRelative(0, top + nameHeight + worthHeight)
            } else {
                val top = (height - words) / 2
                name?.placeRelative(0, top)
                worth?.placeRelative(room - worth.width, (height - worth.height) / 2)
                about?.placeRelative(0, top + nameHeight)
            }
        }
    }
}

internal fun sharesRow(room: Int, widths: List<Int>) = widths.all { it <= room / widths.size }

@Composable
internal fun SharedOrStacked(modifier: Modifier, content: @Composable () -> Unit) =
    Layout(content, modifier) { options, constraints ->
        val room = constraints.maxWidth
        val beside = sharesRow(room, options.map { it.maxIntrinsicWidth(Constraints.Infinity) })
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
