package sh.rcn.terminus.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.text.BreakIterator
import sh.rcn.terminus.Campus
import sh.rcn.terminus.R

private const val NAME_LINES = 3
private const val WALK_LINES = 2
private const val SIGN_LINES = 2

internal val TILE_GAP = 8.dp
internal val SIGN_GAP = 10.dp
internal val TICK_ROOM = 22.dp
internal val TILE_SIDES = 13.dp
private val SIGN_TAKEN = 54.dp

internal fun keepsWords(text: String, lineEnds: List<Int>): Boolean {
    val words = BreakIterator.getLineInstance().apply { setText(text) }
    return lineEnds.all { it >= text.length || words.isBoundary(it) }
}

internal fun allFit(texts: List<String>, lines: Int, room: Int, lineEnds: (String, Int) -> List<Int>) = texts.all { text ->
    lineEnds(text, room).let { it.size <= lines && keepsWords(text, it) }
}

@Composable
private fun linesIn(style: TextStyle): (String, Int) -> List<Int> {
    val measurer = rememberTextMeasurer()
    return { text, room ->
        val laid = measurer.measure(text, style, constraints = Constraints(maxWidth = room.coerceAtLeast(0)))
        List(laid.lineCount) { laid.getLineEnd(it) }
    }
}

private val BETWEEN_CHINESE = Regex("(?<=[\\u4E00-\\u9FFF])(?=[\\u4E00-\\u9FFF])")

internal fun unbroken(text: String) = text.replace(' ', '\u00a0').replace(BETWEEN_CHINESE, "\u2060")

internal fun walkLine(stop: String?, walk: String) = listOfNotNull(stop, walk).joinToString(" · ")

@Composable
internal fun residenceColumns(campus: Campus, room: Dp): Int {
    val type = MaterialTheme.typography
    val name = linesIn(residenceName())
    val walk = linesIn(type.bodySmall)
    val density = LocalDensity.current
    val more = stringResource(R.string.all_residences, campus.residences.size)
    val off = stringResource(R.string.off_campus)
    val walks =
        campus.residences.map { r ->
            walkLine(r.stops.firstOrNull()?.let(campus::stopName), unbroken(stringResource(R.string.min_walk, r.walkMin)))
        }
    return remember(campus, room, density, type, more, walks) {
        val half = with(density) { ((room - TILE_GAP) / 2 - TILE_SIDES * 2 - TICK_ROOM).roundToPx() }
        val fits = allFit(campus.residences.map { it.name } + more + off, NAME_LINES, half, name) && allFit(walks, WALK_LINES, half, walk)
        if (fits) 2 else 1
    }
}

@Composable internal fun residenceName() = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold)

@Composable
internal fun signColumns(names: List<String>, room: Dp): Int {
    val lines = linesIn(plateName())
    val density = LocalDensity.current
    return remember(names, room, density) {
        if (allFit(names, SIGN_LINES, with(density) { ((room - SIGN_GAP) / 2 - SIGN_TAKEN).roundToPx() }, lines)) 2 else 1
    }
}
