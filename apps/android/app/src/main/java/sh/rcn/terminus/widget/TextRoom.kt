package sh.rcn.terminus.widget

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.util.TypedValue
import sh.rcn.terminus.L
import sh.rcn.terminus.R

internal class TextRoom(val dp: (sp: Float) -> Float, val wide: (text: String, sp: Float, bold: Boolean) -> Float) {
    fun tall(sp: Float): Float = dp(sp) * LINE

    fun digitsTall(sp: Float): Float = dp(sp) * DIGITS_LINE

    fun holds(text: String, sp: Float, width: Float, bold: Boolean = false): Boolean = wide(text, sp, bold) + SPARE_DP <= width

    fun best(texts: List<String>, sp: Float, width: Float, bold: Boolean = false): String =
        texts.firstOrNull { holds(it, sp, width, bold) } ?: texts.last()

    fun largest(holds: (Float) -> Boolean): Float = SCALES.firstOrNull(holds) ?: SCALES.last()

    fun <T> fit(forms: List<T>, smallest: Float = KEEP_WORDS, holds: (T, Float) -> Boolean): Pair<T, Float> {
        val floor = minOf(SMALLEST_DP, dp(SMALL_SP) * KEEP_SMALL)
        val readable = SCALES.filter { it >= smallest && dp(SMALL_SP * it) >= floor }
        for (form in forms) readable
            .firstOrNull { holds(form, it) }
            ?.let {
                return form to it
            }
        return forms.last() to largest { holds(forms.last(), it) }
    }

    companion object {
        private const val LINE = 1.43f
        private const val DIGITS_LINE = 1.36f
        private const val SPARE_DP = 1f
        private const val KEEP_WORDS = 0.8f
        private const val KEEP_SMALL = 0.9f
        private const val SMALLEST_DP = 9.5f
        private val SCALES = (20 downTo 4).map { it / 20f }

        fun of(ctx: Context): TextRoom {
            val metrics = ctx.resources.displayMetrics
            val paint = Paint()
            fun px(sp: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sp, metrics)
            return TextRoom({ px(it) / metrics.density }) { text, sp, bold ->
                paint.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
                paint.textSize = px(sp)
                paint.measureText(text) / metrics.density
            }
        }
    }
}

internal enum class Tone {
    Muted,
    Ink,
    Late,
}

internal data class Line(
    val text: String,
    val sp: Float,
    val tone: Tone = Tone.Muted,
    val bold: Boolean = false,
    val rows: Int = 1,
    val canCut: Boolean = false,
) {
    fun at(scale: Float) = copy(sp = sp * scale)
}

private fun TextRoom.tall(lines: List<Line>): Float = lines.map { tall(it.sp) * it.rows }.sum()

private fun TextRoom.holds(line: Line, width: Float): Boolean =
    line.canCut || holds(line.text, line.sp, width * if (line.rows > 1) line.rows * WRAPPED else 1f, line.bold)

private const val WRAPPED = 0.85f

private const val TIME_SP = 20f
private const val NEXT_SP = 12f
private const val SMALL_SP = 11f
private const val BADGE_SP = 12f
private const val BADGE_EDGES_DP = 12f

internal const val BADGE_GAP_DP = 7f
internal const val NEXT_GAP_DP = 2f

internal fun TextRoom.timeRowHolds(ctx: Context, b: StopBus, k: Float, width: Float): Boolean {
    val badge = wide(badgeText(b.svc, b.paid), BADGE_SP * k, true) + BADGE_EDGES_DP
    return holds(timeText(ctx, b), TIME_SP * k, width - badge - BADGE_GAP_DP, bold = true)
}

private fun homeHeads(v: NearbyView): List<String> = listOfNotNull(homeTitle(v), v.home?.label)

internal data class BarText(
    val time: Float,
    val words: Float,
    val head: String?,
    val under: List<List<Line>>,
    val columnsTall: Float,
) {
    companion object {
        const val HOME_START_DP = 8f
        const val START_DP = 4f
        const val END_DP = 2f
        const val BUTTON_DP = 36f
        const val COLUMN_EDGES_DP = 16f

        fun of(ctx: Context, room: TextRoom, w: Float, h: Float, v: NearbyView, shown: List<StopBus>, now: Long): BarText {
            val across = w - (if (v.home == null) START_DP else HOME_START_DP) - END_DP - BUTTON_DP
            val column = across / shown.size - COLUMN_EDGES_DP - (shown.size - 1)
            val heads = homeHeads(v)
            val widest = room.largest { k -> shown.all { room.timeRowHolds(ctx, it, k, column) } }
            val lines = { b: StopBus, all: Boolean, k: Float ->
                val next = Line(nextLine(b, shown), NEXT_SP * k, Tone.Ink)
                val sub = Line(room.best(subLines(ctx, b, now), SMALL_SP * k, column), SMALL_SP * k)
                when {
                    all -> listOf(next, sub)
                    b.first || next.text.isEmpty() -> listOf(sub)
                    else -> listOf(next)
                }
            }
            val tall = { all: Boolean, k: Float ->
                val under = shown.maxOf { b -> lines(b, all, k).let { l -> room.tall(l) + if (l[0].tone == Tone.Ink) NEXT_GAP_DP else 0f } }
                room.digitsTall(TIME_SP * minOf(k, widest)) + under
            }
            val (all, words) =
                room.fit(listOf(true, false)) { all, k ->
                    (if (heads.isEmpty()) 0f else room.tall(SMALL_SP * k)) + tall(all, k) <= h
                }
            val head = heads.takeIf { it.isNotEmpty() }?.let { room.best(it, SMALL_SP * words, across - COLUMN_EDGES_DP) }
            return BarText(minOf(words, widest), words, head, shown.map { lines(it, all, words) }, tall(all, words))
        }
    }
}

internal data class MiniText(
    val time: Float,
    val words: Float,
    val head: String,
    val clock: Boolean,
    val name: String?,
    val under: Line?,
) {
    companion object {
        const val EDGES_DP = 24f
        const val TOP_AND_BOTTOM_DP = 8f
        private const val CLOCK_GAP_DP = 6f
        private const val KEEP_STOP = 0.6f

        private data class Form(val head: String, val name: String?, val next: Boolean)

        fun of(ctx: Context, room: TextRoom, w: Float, h: Float, v: NearbyView, b: StopBus, now: Long, ticks: Boolean): MiniText {
            val across = w - EDGES_DP
            val title = homeTitle(v)
            val label = v.home?.label
            val forms =
                if (title == null || label == null) listOf(true, false).map { Form(title(v), null, it) }
                else
                    listOf(
                        Form(title, null, next = true),
                        Form(label, v.first?.name, next = true),
                        Form(title, null, next = false),
                        Form(label, v.first?.name, next = false),
                        Form(label, null, next = false),
                    )
            val under = { next: Boolean, k: Float ->
                val words = if (b.first) room.best(subLines(ctx, b, now), SMALL_SP * k, across) else nextLine(b, listOf(b)).takeIf { next }
                words?.takeIf { it.isNotEmpty() }?.let { Line(it, SMALL_SP * k, if (b.first) Tone.Muted else Tone.Ink) }
            }
            val widest = room.largest { k -> room.timeRowHolds(ctx, b, k, across) }
            val (form, words) =
                room.fit(forms, KEEP_STOP) { form, k ->
                    val small = listOfNotNull(form.head, form.name, under(form.next, k)).size
                    val tall = TOP_AND_BOTTOM_DP + room.digitsTall(TIME_SP * minOf(k, widest)) + small * room.tall(SMALL_SP * k)
                    tall <= h && (label == null || room.holds(form.head, SMALL_SP * k, across))
                }
            val clock = room.wide(shortClock(ctx, now), SMALL_SP * words, true) + CLOCK_GAP_DP
            val clockHolds = label == null || room.holds(form.head, SMALL_SP * words, across - clock)
            return MiniText(minOf(words, widest), words, form.head, ticks && clockHolds, form.name, under(form.next, words))
        }
    }
}

internal fun homeWithoutBuses(room: TextRoom, v: NearbyView, note: List<String>, message: String?, w: Float, h: Float): List<Line>? {
    val label = v.home?.label ?: return null
    val title = homeTitle(v) ?: return null
    val heads = listOf(listOf(title), listOf(label, v.first!!.name), listOf(label))
    val notes = note.map { listOf(Line(it, SMALL_SP, Tone.Late)) }.ifEmpty { listOf(emptyList()) }
    val messages = listOfNotNull(message?.let { Line(it, NEXT_SP, Tone.Ink) }).flatMap { listOf(listOf(it), listOf(it.copy(rows = 2))) }
    val forms =
        messages
            .ifEmpty { listOf(emptyList()) }
            .let { all -> if (note.isEmpty()) all else all + listOf(emptyList()) }
            .flatMap { m -> notes.flatMap { n -> heads.map { head -> head.map { Line(it, SMALL_SP) } + n + m } } }
    val (lines, scale) =
        room.fit(forms, SMALLEST_HEAD) { form, k ->
            form.map { it.at(k) }.let { l -> l.all { room.holds(it, w) } && room.tall(l) <= h }
        }
    return lines.map { it.at(scale) }
}

internal data class NotedHead(val top: Line?, val under: List<Line>) {
    companion object {
        const val TOP_DP = 30f

        fun of(room: TextRoom, names: List<String>, label: String, notes: List<Line>, top: Float, width: Float, height: Float): NotedHead {
            val name = { text: String -> Line(text, UNDER_TITLE_SP, Tone.Ink, bold = true) }
            val title = Line("$label · ${names.last()}", TITLE_SP, Tone.Ink, bold = true)
            val tag = Line(label, SMALL_SP, Tone.Ink)
            val small = notes.map { it.copy(sp = SMALL_SP) }
            val forms =
                notes.flatMap { note -> listOf(NotedHead(note, listOf(title))) + names.map { NotedHead(note, listOf(name(it), tag)) } } +
                    small.map { NotedHead(tag.copy(sp = HEAD_SP), listOf(name(names.last()), it)) } +
                    small.map { NotedHead(null, listOf(name(names.last()), tag, it)) } +
                    NotedHead(null, listOf(name(names.last()).copy(canCut = true), tag, small.last().copy(canCut = true)))
            val (form, scale) =
                room.fit(forms, SMALLEST_HEAD) { form, k ->
                    val scaled = form.at(k)
                    val topHolds = scaled.top == null || room.holds(scaled.top, top) && room.tall(scaled.top.sp) <= TOP_DP
                    topHolds && scaled.under.all { room.holds(it, width) } && room.tall(scaled.under) <= height
                }
            return form.at(scale)
        }
    }

    private fun at(scale: Float) = NotedHead(top?.at(scale), under.map { it.at(scale) })
}

internal fun labelledNote(room: TextRoom, label: String, notes: List<Line>, width: Float): List<Line> {
    val (note, scale) = room.fit(notes, SMALLEST_HEAD) { note, k -> room.holds("$label · ${note.text}", note.sp * k, width) }
    return listOf(Line("$label · ", note.sp), note).map { it.at(scale) }
}

internal data class NotedRow(val name: Line, val beside: List<Line>, val isStacked: Boolean) {
    companion object {
        private const val STACKED_SP = 10f
        private const val GAP_DP = 6f

        fun of(room: TextRoom, names: List<String>, label: String, notes: List<Line>, width: Float): NotedRow {
            val name = { text: String -> Line(text, HomeTitle.NAME_SP, Tone.Ink, bold = true) }
            val stacked = { text: String, note: Line ->
                NotedRow(name(text), listOf(Line(label, STACKED_SP), note.copy(sp = STACKED_SP)), true)
            }
            val forms =
                names.map { NotedRow(name(it), listOf(Line("$label · ", HEAD_SP), notes[0]), false) } +
                    names.map { stacked(it, notes[0]) } +
                    stacked(names.last(), notes.last()) +
                    stacked(names.last(), notes.last()).let { it.copy(name = it.name.copy(canCut = true)) }
            val (form, scale) =
                room.fit(forms, SMALLEST_HEAD) { form, k ->
                    val row = form.at(k)
                    val wide = row.beside.map { room.wide(it.text, it.sp, it.bold) }
                    val left = width - GAP_DP - if (row.isStacked) wide.max() else wide.sum()
                    val tall = if (row.isStacked) room.tall(row.beside) else room.tall(HEAD_SP * k)
                    left >= 0f && room.holds(row.name, left) && maxOf(tall, room.tall(row.name.sp)) <= NotedHead.TOP_DP
                }
            return form.at(scale)
        }
    }

    private fun at(scale: Float) = NotedRow(name.at(scale), beside.map { it.at(scale) }, isStacked)
}

private const val TITLE_SP = 18f
private const val SMALLEST_HEAD = 0.3f

internal data class HomeTitle(val name: String, val words: HomeWords) {
    companion object {
        const val NAME_SP = 17f
        private const val GAP_DP = 6f

        fun of(room: TextRoom, names: List<String>, label: String, clock: String, width: Float): HomeTitle {
            for (name in names) {
                val words = homeWords(room, label, clock, width - room.wide(name, NAME_SP, true) - GAP_DP)
                if (words <= HomeWords.Clock) return HomeTitle(name, words)
            }
            return HomeTitle(names.last(), HomeWords.Label)
        }
    }
}

internal enum class HomeWords {
    NowAndClock,
    Clock,
    Label,
    UnderTitle,
}

internal fun homeWords(room: TextRoom, label: String, clock: String, width: Float): HomeWords {
    val named = room.wide(" · $label", HEAD_SP, false)
    val time = room.wide(clock, HEAD_SP, true)
    return when {
        room.holds(L.s(R.string.widget_now), HEAD_SP, width - NOW_GAP_DP - time - named) -> HomeWords.NowAndClock
        room.holds(clock, HEAD_SP, width - named, bold = true) -> HomeWords.Clock
        room.holds(label, HEAD_SP, width) -> HomeWords.Label
        else -> HomeWords.UnderTitle
    }
}

internal const val HEAD_SP = 12f
private const val NOW_GAP_DP = 4f
internal const val UNDER_TITLE_SP = 14f

internal fun homeUnderTitleScale(room: TextRoom, label: String, w: Float, h: Float): Float = room.largest { k ->
    room.holds(label, SMALL_SP * k, w) && room.tall(UNDER_TITLE_SP * k) + room.tall(SMALL_SP * k) <= h
}
