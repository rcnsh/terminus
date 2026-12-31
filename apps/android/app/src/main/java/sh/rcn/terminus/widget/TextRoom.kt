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

    fun <T> fit(
        forms: List<T>,
        across: (Float) -> Boolean,
        down: (T, Float) -> Boolean,
        smallest: Float = KEEP_WORDS,
    ): Pair<T, Float> {
        val widest = SCALES.firstOrNull(across) ?: SCALES.last()
        val scales = SCALES.filter { it <= widest }
        val readable = scales.filter { it >= widest * smallest && dp(SMALL_SP * it) >= SMALLEST_DP }
        for (form in forms) readable
            .firstOrNull { down(form, it) }
            ?.let {
                return form to it
            }
        return forms.last() to (scales.firstOrNull { down(forms.last(), it) } ?: SCALES.last())
    }

    companion object {
        private const val LINE = 1.43f
        private const val DIGITS_LINE = 1.36f
        private const val SPARE_DP = 1f
        private const val KEEP_WORDS = 0.8f
        private const val SMALLEST_DP = 9.5f
        private val SCALES = (20 downTo 6).map { it / 20f }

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

internal data class Line(val text: String, val sp: Float, val strong: Boolean = false)

private const val TIME_SP = 20f
private const val NEXT_SP = 12f
private const val SMALL_SP = 11f
private const val BADGE_SP = 12f
private const val BADGE_EDGES_DP = 12f

internal const val BADGE_GAP_DP = 7f
internal const val NEXT_GAP_DP = 2f

private fun TextRoom.timeRowHolds(ctx: Context, b: StopBus, k: Float, width: Float): Boolean {
    val badge = wide(badgeText(b.svc, b.paid), BADGE_SP * k, true) + BADGE_EDGES_DP
    return holds(timeText(ctx, b), TIME_SP * k, width - badge - BADGE_GAP_DP, bold = true)
}

private fun homeHeads(v: NearbyView): List<String> = listOfNotNull(homeTitle(v), v.home?.label)

internal data class BarText(val scale: Float, val head: String?, val under: List<List<Line>>, val columnsTall: Float) {
    companion object {
        const val HOME_START_DP = 8f
        const val START_DP = 4f
        const val END_DP = 2f
        private const val BUTTON_DP = 36f
        private const val COLUMN_EDGES_DP = 16f

        fun of(ctx: Context, room: TextRoom, w: Float, h: Float, v: NearbyView, shown: List<StopBus>, now: Long): BarText {
            val across = w - (if (v.home == null) START_DP else HOME_START_DP) - END_DP - BUTTON_DP
            val column = across / shown.size - COLUMN_EDGES_DP - (shown.size - 1)
            val heads = homeHeads(v)
            val lines = { b: StopBus, all: Boolean, k: Float ->
                val next = Line(nextLine(b, shown), NEXT_SP * k, strong = true)
                val sub = Line(room.best(subLines(ctx, b, now), SMALL_SP * k, column), SMALL_SP * k)
                when {
                    all -> listOf(next, sub)
                    b.first || next.text.isEmpty() -> listOf(sub)
                    else -> listOf(next)
                }
            }
            val tall = { all: Boolean, k: Float ->
                room.digitsTall(TIME_SP * k) +
                    shown.maxOf { b ->
                        lines(b, all, k).map { room.tall(it.sp) + if (it.strong) NEXT_GAP_DP else 0f }.sum()
                    }
            }
            val (all, scale) =
                room.fit(
                    forms = listOf(true, false),
                    across = { k -> shown.all { room.timeRowHolds(ctx, it, k, column) } },
                    down = { all, k -> (if (heads.isEmpty()) 0f else room.tall(SMALL_SP * k)) + tall(all, k) <= h },
                )
            val head = heads.takeIf { it.isNotEmpty() }?.let { room.best(it, SMALL_SP * scale, across - COLUMN_EDGES_DP) }
            return BarText(scale, head, shown.map { lines(it, all, scale) }, tall(all, scale))
        }
    }
}

internal data class MiniText(val scale: Float, val head: String, val clock: Boolean, val name: String?, val under: Line?) {
    companion object {
        private const val EDGES_DP = 24f
        private const val TOP_AND_BOTTOM_DP = 8f
        private const val CLOCK_GAP_DP = 6f
        private const val KEEP_STOP = 0.6f

        private data class Form(val head: String, val name: String?, val next: Boolean)

        fun of(ctx: Context, room: TextRoom, w: Float, h: Float, v: NearbyView, b: StopBus, now: Long, ticks: Boolean): MiniText {
            val across = w - EDGES_DP
            val clock = { k: Float -> room.wide(shortClock(ctx, now), SMALL_SP * k, true) + CLOCK_GAP_DP }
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
                words?.takeIf { it.isNotEmpty() }?.let { Line(it, SMALL_SP * k, strong = !b.first) }
            }
            val (form, scale) =
                room.fit(
                    forms,
                    across = { k -> room.timeRowHolds(ctx, b, k, across) && (label == null || room.holds(label, SMALL_SP * k, across)) },
                    down = { form, k ->
                        val small = listOfNotNull(form.head, form.name, under(form.next, k)).size
                        val tall = TOP_AND_BOTTOM_DP + room.digitsTall(TIME_SP * k) + small * room.tall(SMALL_SP * k)
                        tall <= h && (label == null || room.holds(form.head, SMALL_SP * k, across))
                    },
                    smallest = KEEP_STOP,
                )
            val clockHolds = label == null || room.holds(form.head, SMALL_SP * scale, across - clock(scale))
            return MiniText(scale, form.head, ticks && clockHolds, form.name, under(form.next, scale))
        }
    }
}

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

private const val HEAD_SP = 12f
private const val NOW_GAP_DP = 4f
internal const val UNDER_TITLE_SP = 14f

internal fun homeUnderTitleScale(room: TextRoom, label: String, w: Float, h: Float): Float =
    room
        .fit(
            forms = listOf(label),
            across = { k -> room.holds(label, SMALL_SP * k, w) },
            down = { _, k -> room.tall(UNDER_TITLE_SP * k) + room.tall(SMALL_SP * k) <= h },
        )
        .second
