package sh.rcn.terminus.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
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

internal fun linesOf(text: String, room: Int, width: (String) -> Int): Int? {
    var lines = 0
    var line = ""
    for (word in text.split(' ')) {
        if (width(word) > room) return null
        val longer = if (line.isEmpty()) word else "$line $word"
        if (lines == 0 || width(longer) > room) {
            lines++
            line = word
        } else line = longer
    }
    return lines
}

internal fun allFit(texts: List<String>, lines: Int, room: Int, width: (String) -> Int) = texts.all { text ->
    linesOf(text, room, width)?.let { it <= lines } == true
}

@Composable
private fun widthIn(style: TextStyle): (String) -> Int {
    val measurer = rememberTextMeasurer()
    return { measurer.measure(it, style, softWrap = false, maxLines = 1).size.width }
}

@Composable internal fun walkWords(minutes: Int) = stringResource(R.string.min_walk, minutes).replace(' ', '\u00a0')

@Composable
internal fun residenceColumns(campus: Campus, room: Dp): Int {
    val type = MaterialTheme.typography
    val name = widthIn(residenceName())
    val walk = widthIn(type.bodySmall)
    val density = LocalDensity.current
    val more = stringResource(R.string.all_residences, campus.residences.size)
    val off = stringResource(R.string.off_campus)
    val walks =
        campus.residences.map { r -> listOfNotNull(r.stops.firstOrNull()?.let(campus::stopName), walkWords(r.walkMin)).joinToString(" · ") }
    return remember(campus, room, density, type, more, walks) {
        val half = with(density) { ((room - TILE_GAP) / 2 - TILE_SIDES * 2 - TICK_ROOM).roundToPx() }
        val fits = allFit(campus.residences.map { it.name } + more + off, NAME_LINES, half, name) && allFit(walks, WALK_LINES, half, walk)
        if (fits) 2 else 1
    }
}

@Composable internal fun residenceName() = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold)

@Composable
internal fun signColumns(names: List<String>, room: Dp): Int {
    val width = widthIn(plateName())
    val density = LocalDensity.current
    return remember(names, room, density) {
        if (allFit(names, SIGN_LINES, with(density) { ((room - SIGN_GAP) / 2 - SIGN_TAKEN).roundToPx() }, width)) 2 else 1
    }
}
