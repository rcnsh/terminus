package sh.rcn.terminus.widget

import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.util.TypedValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.glance.LocalContext
import sh.rcn.terminus.L
import sh.rcn.terminus.R

internal class TextRoom(val dp: (sp: Float) -> Float, val wide: (text: String, sp: Float, bold: Boolean) -> Float) {
    fun tall(sp: Float): Float = dp(sp) * LINE

    fun digitsTall(sp: Float): Float = dp(sp) * DIGITS_LINE

    fun holds(text: String, sp: Float, width: Float, bold: Boolean = false): Boolean = wide(text, sp, bold) + SPARE_DP <= width

    fun best(texts: List<String>, sp: Float, width: Float, bold: Boolean = false): String =
        texts.firstOrNull { holds(it, sp, width, bold) } ?: texts.last()

    fun largest(holds: (Float) -> Boolean): Float = SCALES.firstOrNull(holds) ?: SCALES.last()

    fun <T> fit(forms: List<T>, smallest: Float = KEEP_WORDS, holds: (T, Float) -> Boolean): Pair<T, Float> =
        firstThatHolds(forms, readable(smallest), holds) ?: (forms.last() to largest { holds(forms.last(), it) })

    fun <T> fitWhole(forms: List<T>, holds: (T, Float) -> Boolean): Pair<T, Float>? = firstThatHolds(forms, readable(KEEP_WORDS), holds)

    fun <T> fitNoted(forms: List<T>, smallest: Float = KEEP_WORDS, holds: (T, Float) -> Boolean): Pair<T, Float> {
        val barest = forms.takeLast(2).maxOf { form -> largest { holds(form, it) } }
        return firstThatHolds(forms, minOf(readable(smallest), barest), holds) ?: (forms.last() to barest)
    }

    fun scales(least: Float): List<Float> = SCALES.filter { it >= least }

    fun readable(smallest: Float): Float {
        val floor = minOf(SMALLEST_DP, dp(SMALL_SP) * KEEP_SMALL)
        return SCALES.last { it >= smallest && dp(SMALL_SP * it) >= floor }
    }

    private fun <T> firstThatHolds(forms: List<T>, least: Float, holds: (T, Float) -> Boolean): Pair<T, Float>? =
        forms.firstNotNullOfOrNull { form ->
            SCALES.firstOrNull { it >= least && holds(form, it) }?.let { form to it }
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

internal val LocalTextRoom = staticCompositionLocalOf<TextRoom?> { null }

@Composable internal fun textRoom(): TextRoom = LocalTextRoom.current ?: TextRoom.of(LocalContext.current)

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

internal fun TextRoom.holdsWrapped(line: Line, width: Float): Boolean {
    val words = line.text.split(' ')
    if (words.size == 1) return line.text.first().code >= FIRST_WIDE && holds(line, width)
    var rows = 1
    var row = ""
    for (word in words) {
        val longer = if (row.isEmpty()) word else "$row $word"
        if (holds(longer, line.sp, width, line.bold)) {
            row = longer
            continue
        }
        if (row.isEmpty() || !holds(word, line.sp, width, line.bold)) return false
        rows++
        row = word
    }
    return rows <= line.rows
}

private fun TextRoom.holds(line: Line, width: Float): Boolean =
    line.canCut || holds(line.text, line.sp, width * if (line.rows > 1) line.rows * WRAPPED else 1f, line.bold)

private const val WRAPPED = 0.85f
private const val FIRST_WIDE = 0x2E80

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

internal fun TextRoom.holdsRow(row: List<Line>, k: Float, width: Float): Boolean =
    row.any { it.canCut } || row.map { wide(it.text, it.sp * k, it.bold) }.sum() + 1f <= width

private fun noted(words: String?, note: Line): List<Line> = listOfNotNull(words?.let { Line("$it · ", SMALL_SP) }, note.copy(sp = SMALL_SP))

private fun small(words: String): List<Line> = listOf(Line(words, SMALL_SP))

internal data class BarText(
    val time: Float,
    val words: Float,
    val heads: List<List<Line>>,
    val under: List<List<Line>>,
    val columnsTall: Float,
) {
    private enum class Under {
        All,
        One,
        Day,
    }

    companion object {
        const val HEADED_START_DP = 8f
        const val START_DP = 4f
        const val END_DP = 2f
        const val BUTTON_DP = 36f
        const val COLUMN_EDGES_DP = 16f

        fun of(ctx: Context, room: TextRoom, w: Float, h: Float, v: NearbyView, shown: List<StopBus>, now: Long): BarText {
            val notes = headNotes(ctx, v, shown, v.old(now, shown))
            val label = v.home?.label
            val across = w - (if (label == null && notes.isEmpty()) START_DP else HEADED_START_DP) - END_DP - BUTTON_DP
            val column = across / shown.size - COLUMN_EDGES_DP - (shown.size - 1)
            val widest = room.largest { k -> shown.all { room.timeRowHolds(ctx, it, k, column) } }
            val lines = { b: StopBus, keep: Under, k: Float ->
                val next = Line(nextLine(b, shown), NEXT_SP * k, Tone.Ink)
                val sub = Line(room.best(subLines(ctx, b, now), SMALL_SP * k, column), SMALL_SP * k)
                when {
                    keep == Under.All -> listOf(next, sub)
                    b.first -> listOf(sub)
                    keep == Under.Day -> emptyList()
                    next.text.isEmpty() -> listOf(sub)
                    else -> listOf(next)
                }
            }
            val tall = { keep: Under, k: Float ->
                val under = shown.maxOf { b ->
                    lines(b, keep, k).let { l -> room.tall(l) + if (l.firstOrNull()?.tone == Tone.Ink) NEXT_GAP_DP else 0f }
                }
                room.digitsTall(TIME_SP * minOf(k, widest)) + under
            }
            val title = homeTitle(v)
            val names = listOfNotNull(title, label)
            val oneOrTwoRows = { name: String -> notes.flatMap { listOf(listOf(noted(name, it)), listOf(small(name), noted(null, it))) } }
            val heads =
                if (title == null || label == null) notes.map { listOf(noted(null, it)) }
                else oneOrTwoRows(title) + notes.map { listOf(small(label), noted(v.first?.name, it)) } + oneOrTwoRows(label)
            val forms =
                if (notes.isEmpty()) listOf(Under.All, Under.One).map { names.map { name -> listOf(small(name)) } to it }
                else Under.entries.flatMap { keep -> heads.map { listOf(it) to keep } }
            val holds = { head: List<List<Line>>, k: Float -> head.all { room.holdsRow(it, k, across - COLUMN_EDGES_DP) } }
            val pick = { all: List<List<List<Line>>>, k: Float -> all.firstOrNull { holds(it, k) } ?: all.lastOrNull().orEmpty() }
            val fits = { (all, keep): Pair<List<List<List<Line>>>, Under>, k: Float ->
                val head = pick(all, k)
                head.size * room.tall(SMALL_SP * k) + tall(keep, k) <= h && (notes.isEmpty() || holds(head, k))
            }
            val (form, words) = if (notes.isEmpty()) room.fit(forms, holds = fits) else room.fitNoted(forms, holds = fits)
            val (all, keep) = form
            val head = pick(all, words).map { row -> row.map { it.at(words) } }
            return BarText(minOf(words, widest), words, head, shown.map { lines(it, keep, words) }, tall(keep, words))
        }
    }
}

internal data class MiniText(val time: Float, val words: Float, val heads: List<List<Line>>, val clock: Boolean, val under: Line?) {
    companion object {
        const val EDGES_DP = 24f
        const val TOP_AND_BOTTOM_DP = 8f
        private const val CLOCK_GAP_DP = 6f
        private const val KEEP_STOP = 0.6f

        private fun heads(v: NearbyView, notes: List<Line>): List<List<List<Line>>> {
            val title = homeTitle(v)
            val label = v.home?.label
            val name = v.first?.name
            if (title == null || label == null || name == null) {
                val stop = listOf(Line(title(v), SMALL_SP, canCut = true))
                return if (notes.isEmpty()) listOf(listOf(stop))
                else
                    notes.map { listOf(stop, noted(null, it)) } +
                        notes.map { listOf(noted(name, it)) } +
                        notes.map { listOf(noted(null, it)) }
            }
            val stop = listOf(Line(name, SMALL_SP, canCut = true))
            if (notes.isEmpty()) return listOf(listOf(small(title)), listOf(small(label), stop))
            return notes.flatMap { listOf(listOf(small(title), noted(null, it)), listOf(small(label), stop, noted(null, it))) } +
                notes.map { listOf(noted(title, it)) } +
                notes.map { listOf(small(label), noted(name, it)) } +
                notes.flatMap { listOf(listOf(noted(label, it)), listOf(small(label), noted(null, it))) }
        }

        fun of(ctx: Context, room: TextRoom, w: Float, h: Float, v: NearbyView, b: StopBus, now: Long): MiniText {
            val across = w - EDGES_DP
            val notes = headNotes(ctx, v, v.buses(now), v.old(now))
            val heads = heads(v, notes)
            val bare = listOfNotNull(v.home?.label?.takeIf { notes.isEmpty() }?.let { listOf(small(it)) })
            val forms = heads.map { it to true } + (heads + bare).map { it to false }
            val under = { next: Boolean, k: Float ->
                val words = if (b.first) room.best(subLines(ctx, b, now), SMALL_SP * k, across) else nextLine(b, listOf(b)).takeIf { next }
                words?.takeIf { it.isNotEmpty() }?.let { Line(it, SMALL_SP * k, if (b.first) Tone.Muted else Tone.Ink) }
            }
            val widest = room.largest { k -> room.timeRowHolds(ctx, b, k, across) }
            val fits = { (head, next): Pair<List<List<Line>>, Boolean>, k: Float ->
                val small = head.size + if (under(next, k) == null) 0 else 1
                val tall = TOP_AND_BOTTOM_DP + room.digitsTall(TIME_SP * minOf(k, widest)) + small * room.tall(SMALL_SP * k)
                tall <= h && head.all { room.holdsRow(it, k, across) }
            }
            val (form, words) = if (notes.isEmpty()) room.fit(forms, KEEP_STOP, fits) else room.fitNoted(forms, KEEP_STOP, fits)
            val (head, next) = form
            val clock = room.wide(shortClock(ctx, now), SMALL_SP * words, true) + CLOCK_GAP_DP
            val clockHolds = !v.old(now) && room.holdsRow(head[0], words, across - clock)
            return MiniText(minOf(words, widest), words, head.map { row -> row.map { it.at(words) } }, clockHolds, under(next, words))
        }
    }
}

internal fun homeWithoutBuses(room: TextRoom, v: NearbyView, note: List<String>, message: String?, w: Float, h: Float): List<Line>? {
    val label = v.home?.label ?: return null
    val title = homeTitle(v) ?: return null
    val named = listOf(listOf(title), listOf(label, v.first!!.name))
    val bare = listOf(listOf(label))
    val notes = note.map { listOf(Line(it, SMALL_SP, Tone.Late)) }.ifEmpty { listOf(emptyList()) }
    val messages = listOfNotNull(message?.let { Line(it, NEXT_SP, Tone.Ink) }).flatMap { listOf(listOf(it), listOf(it.copy(rows = 2))) }
    val forms =
        messages
            .ifEmpty { listOf(emptyList()) }
            .let { all -> if (note.isEmpty()) all else all + listOf(emptyList()) }
            .flatMap { m ->
                listOf(named, bare).flatMap { heads ->
                    notes.flatMap { n -> heads.map { head -> head.map { Line(it, SMALL_SP) } + n + m } }
                }
            }
    val fits = room.within(w, h)
    val (lines, scale) = if (note.isEmpty()) room.fit(forms, SMALLEST_HEAD, fits) else room.fitNoted(forms, SMALLEST_HEAD, fits)
    return lines.map { it.at(scale) }
}

private fun TextRoom.within(w: Float, h: Float) = { form: List<Line>, k: Float ->
    form.map { it.at(k) }.let { lines -> lines.all { holds(it, w) } && tall(lines) <= h }
}

internal fun warnedWithoutBuses(
    room: TextRoom,
    title: String,
    notes: List<String>,
    message: Line?,
    old: Boolean,
    w: Float,
    h: Float,
): List<Line>? {
    if (notes.isEmpty()) return null
    val oneOrTwo = { line: Line -> listOf(line, line.copy(rows = 2)) }
    val sp = message?.sp ?: NEXT_SP
    val alone = notes.flatMap { oneOrTwo(Line(it, sp, Tone.Late)) }
    val head = Line(title, SMALL_SP, canCut = true)
    val forms =
        when {
            message == null -> alone.map { listOf(head, it) }
            old -> notes.flatMap { note -> oneOrTwo(message).map { listOf(Line(note, SMALL_SP, Tone.Late), it) } } + alone.map(::listOf)
            else -> (notes.flatMap { oneOrTwo(message.copy(text = "${message.text} · $it")) } + alone).map { listOf(head, it) }
        }
    val (lines, scale) = room.fitNoted(forms, SMALLEST_HEAD, room.within(w, h))
    return lines.map { it.at(scale) }
}

internal data class NotedHead(val top: Line?, val under: List<Line>) {
    companion object {
        const val TOP_DP = 30f

        fun of(room: TextRoom, names: List<String>, label: String?, notes: List<Line>, top: Float, width: Float, height: Float): NotedHead {
            val name = { text: String -> Line(text, UNDER_TITLE_SP, Tone.Ink, bold = true) }
            val title = Line(label?.let { "$it · ${names.last()}" } ?: names[0], TITLE_SP, Tone.Ink, bold = true, canCut = label == null)
            val tag = listOfNotNull(label?.let { Line(it, SMALL_SP, Tone.Ink) })
            val small = notes.map { it.copy(sp = SMALL_SP) }
            val forms =
                notes.flatMap { note -> listOf(NotedHead(note, listOf(title))) + names.map { NotedHead(note, listOf(name(it)) + tag) } } +
                    tag.flatMap { t -> small.map { NotedHead(t.copy(sp = HEAD_SP), listOf(name(names.last()), it)) } } +
                    small.map { NotedHead(null, listOf(name(names.last())) + tag + it) } +
                    NotedHead(null, listOf(name(names.last()).copy(canCut = true)) + tag + small.last().copy(canCut = true))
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

internal fun labelledNote(room: TextRoom, names: List<String>, label: String?, notes: List<Line>, width: Float): List<Line> {
    val forms = notes.flatMap { note -> names.map { noted(it, note) } } + notes.map { noted(label, it) }
    val (row, scale) = room.fit(forms) { row, k -> room.holdsRow(row, k, width) }
    return row.map { it.at(scale) }
}

internal data class NotedRow(val name: Line, val beside: List<Line>, val isStacked: Boolean) {
    companion object {
        private const val STACKED_SP = 10f
        private const val GAP_DP = 6f

        fun of(room: TextRoom, names: List<String>, label: String?, notes: List<Line>, width: Float): NotedRow {
            val name = { text: String -> Line(text, HomeTitle.NAME_SP, Tone.Ink, bold = true) }
            val stacked = { text: String, note: Line ->
                if (label == null) NotedRow(name(text), listOf(note), false)
                else NotedRow(name(text), listOf(Line(label, STACKED_SP), note.copy(sp = STACKED_SP)), true)
            }
            val forms =
                names.map { NotedRow(name(it), listOfNotNull(label?.let { l -> Line("$l · ", HEAD_SP) }, notes[0]), false) } +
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
