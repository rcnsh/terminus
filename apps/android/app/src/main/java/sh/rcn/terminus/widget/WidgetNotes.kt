package sh.rcn.terminus.widget

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceModifier
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.padding
import androidx.glance.layout.width

internal const val PILL_SP = 11f
private const val PILL_EDGES_DP = 16f
private const val PILL_GAP_DP = 6f

internal fun Face.noteLines(sp: Float = HEAD_SP): List<Line> = notes.map { Line(it, sp, if (isUpdating) Tone.Muted else Tone.Late) }

internal val Face.stopAndTime: String?
    get() = journey?.bus?.let { "${it.stop} ${it.board}" }

internal fun journeyLeads(face: Face): Boolean = face.journey?.bus != null || face.sub == null

internal fun headWithNote(room: TextRoom, face: Face, head: String?, width: Float, height: Float): List<List<Line>>? {
    val notes = face.noteLines()
    val beside = head?.takeIf { it.isNotEmpty() }
    val forms =
        notes.flatMap { note ->
            if (beside == null) listOf(listOf(listOf(note)))
            else
                listOf(
                    listOf(listOf(Line("$beside · ", HEAD_SP), note)),
                    listOf(listOf(Line(beside, HEAD_SP, canCut = true)), listOf(note)),
                )
        } + notes.map { listOf(listOf(it)) }
    val (rows, scale) =
        room.fitWhole(forms) { rows, k ->
            rows.all { room.holdsRow(it, k, width) } && rows.map { room.tall(it[0].sp * k) }.sum() <= height
        } ?: return null
    return rows.map { row -> row.map { it.at(scale) } }
}

internal fun noteAlone(room: TextRoom, face: Face, width: Float, height: Float = Float.MAX_VALUE): Line =
    room
        .fit(face.noteLines()) { line, k -> room.holds(line.text, line.sp * k, width) && room.tall(line.sp * k) <= height }
        .let { (line, k) -> line.at(k) }

internal fun TextRoom.headlineAndNoteTall(face: Face, sp: Float, width: Float, most: Int): Float {
    val lines = if (face.placeholder || face.big != null || holds(face.headline, sp, width, bold = true)) 1 else most
    return lines * tall(sp) + SUB_TOP_DP + tall(HEAD_SP)
}

internal sealed interface SquareNote {
    data class Under(val line: Line) : SquareNote

    data class Head(val rows: List<List<Line>>) : SquareNote

    data class Foot(val line: Line, val isBesideBus: Boolean) : SquareNote

    companion object {
        fun of(room: TextRoom, face: Face, head: String?, width: Float, button: Float, under: Float, foot: Leg?): SquareNote {
            val line =
                room.fitWhole(face.noteLines()) { line, k -> room.holds(line.text, line.sp * k, width) && room.tall(line.sp * k) <= under }
            if (line != null) return Under(line.first.at(line.second))
            if (foot == null) return Foot(noteAlone(room, face, width, FOOT_DP), isBesideBus = false)
            headWithNote(room, face, head, width - button, HEAD_ROW_DP)?.let {
                return Head(it)
            }
            val badge = foot.svc?.let { room.wide(badgeText(it, foot.paid), HEAD_SP, true) + LEG_EDGES_DP } ?: width
            val beside =
                room.fitWhole(face.noteLines()) { note, k ->
                    room.holds(note.text, note.sp * k, width - badge) && room.tall(note.sp * k) <= FOOT_DP
                }
            return if (beside != null) Foot(beside.first.at(beside.second), isBesideBus = true)
            else Foot(noteAlone(room, face, width, FOOT_DP), isBesideBus = false)
        }
    }
}

internal const val HEAD_ROW_DP = 36f
internal const val FOOT_DP = 30f
private const val SUB_TOP_DP = 4f
private const val LEG_EDGES_DP = 19f

@Composable
internal fun NoteRows(rows: List<List<Line>>, inks: Inks, modifier: GlanceModifier = GlanceModifier) {
    Column(modifier) { rows.forEach { row -> Row { row.forEach { Words(it, inks) } } } }
}

@Composable
internal fun SubLine(face: Face, inks: Inks, width: Float) {
    val room = textRoom()
    Row(GlanceModifier.fillMaxWidth().padding(top = SUB_TOP_DP.dp), verticalAlignment = Alignment.CenterVertically) {
        val pill = face.pill?.let { room.wide(pillWords(it), PILL_SP, false) + PILL_EDGES_DP + PILL_GAP_DP } ?: 0f
        if (face.isNoted) Words(noteAlone(room, face, width - pill), inks, GlanceModifier.defaultWeight())
        else face.sub?.let { Small(it, inks.muted, modifier = GlanceModifier.defaultWeight()) }
        face.pill?.let {
            if (face.isNoted || face.sub != null) Spacer(GlanceModifier.width(PILL_GAP_DP.dp))
            PillOf(it, inks)
        }
    }
}
