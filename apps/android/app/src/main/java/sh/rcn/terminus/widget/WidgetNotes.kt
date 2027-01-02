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

internal fun TextRoom.fitOldTrip(face: Face, sp: Float, width: Float, height: Float = Float.MAX_VALUE): Pair<Face, Float> {
    if (!face.dim || face.leg?.svc == null) return face to sp
    fun fit(least: Float, holds: (Line) -> Boolean): Pair<Face, Float>? =
        scales(0f)
            .filter { dp(sp * it) >= least }
            .firstNotNullOfOrNull { k ->
                listOf(face.headline, face.besideBadge)
                    .firstOrNull { holds(Line(it, sp * k, bold = true, rows = 2)) }
                    ?.let { face.copy(headline = it) to sp * k }
            }
    fun onOneLine(least: Float) = fit(least) { holds(it.text, it.sp, width, bold = true) }
    return onOneLine(OLD_HEAD_DP)
        ?: fit(LEAST_HEAD_DP) { holdsWrapped(it, width) && 2 * tall(it.sp) <= height }
        ?: onOneLine(LEAST_HEAD_DP)
        ?: (face to sp)
}

internal fun TextRoom.wholeLeg(leg: Leg, sp: Float, width: Float, height: Float = Float.MAX_VALUE): Pair<Leg, Float> {
    if (leg.svc == null || leg.shorter.isEmpty()) return leg to sp
    val left = width - wide(badgeText(leg.svc, leg.paid), HEAD_SP, true) - BADGE_EDGES_DP - LEG_GAP_DP
    val most = sp * largest { tall(sp * it) <= height }
    val (text, k) = fitWhole(leg.texts) { text, k -> holds(text, most * k, left) } ?: (leg.shorter.last() to 1f)
    return leg.copy(text = text) to most * k
}

internal sealed interface SquareNote {
    data class Under(val line: Line) : SquareNote

    data class Head(val rows: List<List<Line>>) : SquareNote

    data class Foot(val line: Line) : SquareNote

    data class Beside(val bus: BusRow) : SquareNote

    companion object {
        fun of(room: TextRoom, face: Face, head: String?, width: Float, button: Float, under: Float, foot: Leg?): SquareNote {
            val line =
                room.fitWhole(face.noteLines()) { line, k -> room.holds(line.text, line.sp * k, width) && room.tall(line.sp * k) <= under }
            if (line != null) return Under(line.first.at(line.second))
            if (foot == null) return Foot(noteAlone(room, face, width, FOOT_DP))
            headWithNote(room, face, head, width - button, HEAD_ROW_DP)?.let {
                return Head(it)
            }
            return if (foot.svc != null) Beside(BusRow.of(room, face, foot, width, FOOT_DP, isNoted = true))
            else Foot(noteAlone(room, face, width, FOOT_DP))
        }
    }
}

internal fun Face.shortUpdating(): Line? = Line("…", HEAD_SP).takeIf { isUpdating }

internal data class BusRow(val leg: Leg, val words: Line?, val note: Line?, val isMarked: Boolean, val scale: Float) {
    companion object {
        private class Form(val words: Line?, val note: Line?, val isMarked: Boolean)

        fun of(room: TextRoom, face: Face, leg: Leg, width: Float, height: Float, isNoted: Boolean): BusRow {
            val badge = badgeText(leg.svc.orEmpty(), leg.paid)
            val words = leg.texts.filter { it.isNotEmpty() }.map { Line(it, HEAD_SP, if (leg.dim) Tone.Muted else Tone.Ink) }
            val isMarked = isNoted && !face.isUpdating
            val mark = face.shortUpdating().takeIf { isNoted }
            val named = words.map { it.copy(text = "${it.text} · ") }
            val notes = face.noteLines().filter { isNoted }
            val forms =
                notes.flatMap { note -> named.map { Form(it, note, isMarked = false) } } +
                    notes.map { Form(null, it, isMarked = false) } +
                    (if (mark == null) words else named).map { Form(it, mark, isMarked) } +
                    Form(null, mark, isMarked)
            val (form, scale) =
                room.fitNoted(forms) { form, k ->
                    val lines = listOfNotNull(form.words, form.note)
                    val edges = BADGE_EDGES_DP + LEG_GAP_DP * listOf(lines.isNotEmpty(), form.isMarked).count { it }
                    val mark = if (form.isMarked) room.dp(BarFit.MARK_SP * k) else 0f
                    val across = room.wide(badge, HEAD_SP * k, true) + lines.map { room.wide(it.text, it.sp * k, it.bold) }.sum() + mark
                    across + edges <= width && room.tall(HEAD_SP * k) + 2f <= height
                }
            return BusRow(leg, form.words?.at(scale), form.note?.at(scale), form.isMarked, scale)
        }
    }
}

@Composable
internal fun BusRowOf(bus: BusRow, inks: Inks, modifier: GlanceModifier = GlanceModifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        bus.leg.svc?.let { Badge(it, bus.leg.color, bus.leg.paid, scale = bus.scale) }
        if (bus.words != null || bus.note != null) Spacer(GlanceModifier.width(LEG_GAP_DP.dp))
        listOfNotNull(bus.words, bus.note).forEach { Words(it, inks) }
        if (bus.isMarked) {
            Spacer(GlanceModifier.width(LEG_GAP_DP.dp))
            WarningMark(inks, textRoom().dp(BarFit.MARK_SP * bus.scale))
        }
    }
}

internal const val HEAD_ROW_DP = 36f
internal const val FOOT_DP = 30f
private const val SUB_TOP_DP = 4f
private const val OLD_HEAD_DP = 14f
private const val LEAST_HEAD_DP = 11f
private const val BADGE_EDGES_DP = 12f
private const val LEG_GAP_DP = 7f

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
