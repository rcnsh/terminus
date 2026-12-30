package sh.rcn.terminus.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing

internal enum class Screen {
    Main,
    Pair,
}

internal enum class Showing {
    Tabs,
    Welcome,
    Restoring,
    Pair,
    Setup;

    companion object {
        fun of(
            paired: Boolean,
            setup: Boolean,
            starting: Boolean,
            screen: Screen,
            paused: Boolean = false,
            restoring: Boolean = false,
        ): Showing =
            when {
                restoring && !paired -> Restoring
                paused && screen == Screen.Main -> Welcome
                paired && !setup && screen == Screen.Main -> Tabs
                !paired && !starting && screen == Screen.Main -> Welcome
                screen == Screen.Pair -> Pair
                else -> Setup
            }
    }
}

internal class Piece(val lasts: Int, val starts: Int = 0, val gap: Int = 0, val curve: Easing = SetupMotion.Out) {
    fun at(ms: Float, turn: Int = 0): Float = curve.transform(((ms - starts - gap * turn) / lasts).coerceIn(0f, 1f))

    fun ends(turns: Int = 1): Int = starts + gap * (turns - 1) + lasts
}

internal sealed class Move {
    abstract val lasts: Int

    open val leaving: Showing?
        get() = null

    open val leaves: Int
        get() = 0

    open val leavingOnTop: Boolean
        get() = false

    class Open : Move() {
        override val lasts = SetupMotion.Open.links.ends()
    }

    class Enter(val from: Showing) : Move() {
        override val lasts = SetupMotion.Enter.blocks.ends(SetupMotion.BLOCKS)
        override val leaving = from
        override val leaves =
            if (from == Showing.Welcome) SetupMotion.Enter.stripes.ends(SetupMotion.STRIPES) else SetupMotion.Enter.words.ends()
    }

    class Step(val from: Int, val to: Int) : Move() {
        val d = if (to > from) 1 else -1
        override val lasts = SetupMotion.Step.blocks.ends(SetupMotion.BLOCKS)
        override val leaves = SetupMotion.Step.old.ends()
    }

    class ToNow(val from: Showing) : Move() {
        override val lasts = SetupMotion.ToNow.bus.ends()
        override val leaving = from
        override val leaves = SetupMotion.ToNow.old.ends()
    }

    class Push(val from: Showing, val to: Showing) : Move() {
        val back = to == Showing.Welcome
        override val lasts = SetupMotion.Push.page.ends()
        override val leaving = from
        override val leaves = lasts
        override val leavingOnTop = back
    }
}

internal enum class NextLabel(val filled: Boolean) {
    Later(false),
    Import(true),
    Importing(true),
    Continue(true),
    Start(true);

    companion object {
        fun timetable(importing: Boolean, pending: Boolean, chosen: Boolean): NextLabel =
            when {
                importing -> Importing
                pending -> Import
                chosen -> Continue
                else -> Later
            }

        fun of(step: Int, steps: Int, chosen: Boolean): NextLabel =
            when {
                step >= steps - 1 -> Start
                chosen -> Continue
                else -> Later
            }
    }
}

internal class StepTaps(private val holdMs: Int = SetupMotion.Step.HOLD_MS) {
    private var changedAt: Long? = null

    fun stepChanged(nowMs: Long) {
        changedAt = nowMs
    }

    fun taken(nowMs: Long): Boolean = changedAt?.let { nowMs - it >= holdMs } ?: true
}

internal object SetupMotion {
    val Out: Easing = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)
    val InOut: Easing = CubicBezierEasing(0.77f, 0f, 0.175f, 1f)
    val Drawer: Easing = CubicBezierEasing(0.32f, 0.72f, 0f, 1f)
    val Ease: Easing = CubicBezierEasing(0.25f, 0.1f, 0.25f, 1f)

    const val STRIPES = 8
    const val BLOCKS = 7
    const val LAST_BLOCK = BLOCKS - 1

    object Open {
        val tile = Piece(220)
        val pole = Piece(320, starts = 140)
        val flag = Piece(320, starts = 360)
        val dot = Piece(220, starts = 600)
        const val DOT_FROM = 0.5f
        val climb = Piece(520, starts = 800, curve = InOut)
        const val MARK_FROM = 0.95f
        const val MARK_GROWS = 1.25f
        val livery = Piece(560, starts = 900, curve = InOut)
        val wordmark = Piece(400, starts = 1_240)
        val tagline = Piece(400, starts = 1_300)
        val badges = Piece(400, starts = 1_360)
        val start = Piece(400, starts = 1_410)
        val language = Piece(300, starts = 1_410)
        val pair = Piece(400, starts = 1_450)
        val links = Piece(400, starts = 1_490)
        const val RISE = 12f
        const val BUTTONS_WORK_MS = 1_500f

        fun markScale(ms: Float): Float {
            val climbed = climb.at(ms)
            val settled = MARK_FROM + (1f - MARK_FROM) * tile.at(ms)
            return (settled + (1f - settled) * climbed) * (MARK_GROWS + (1f - MARK_GROWS) * climbed)
        }
    }

    object Enter {
        val stripes = Piece(360, gap = 12, curve = InOut)
        const val STRIPE_PULL = 1.05f
        val mark = Piece(180)
        const val MARK_SLIDE = 40f
        const val MARK_SHRINK = 0.95f
        val language = Piece(140)
        val words = Piece(200)
        const val WORDS_SLIDE = 48f
        val track = Piece(460, starts = 180)
        val marker = Piece(260, starts = 180)
        val stops = Piece(260, starts = 300, gap = 80)
        const val STOP_FROM = 0.6f
        val names = Piece(220, starts = 220, gap = 80)
        val skip = Piece(220, starts = 320)
        val blocks = Piece(420, starts = 270, gap = 45)
        const val BLOCK_SLIDE = 56f
        val buttons = Piece(380, starts = 320)
        const val BUTTONS_RISE = 24f
    }

    object Step {
        val old = Piece(170)
        const val OLD_SLIDE = 48f
        val blocks = Piece(400, starts = 50, gap = 45)
        const val BLOCK_SLIDE = 72f
        val line = Piece(380, curve = InOut)
        val passed = Piece(160, starts = 140, curve = Ease)
        val names = Piece(200, curve = Ease)
        const val LOOK_MS = 200
        const val BACK_MS = 260
        const val HOLD_MS = 300
    }

    object ToNow {
        val old = Piece(200)
        const val OLD_DROP = 16f
        val sky = Piece(560, curve = Drawer)
        val words = Piece(320, starts = 260, gap = 40)
        const val WORDS_RISE = 12f
        val parts = Piece(380, starts = 320, gap = 55)
        const val PARTS_RISE = 24f
        val bar = Piece(420, starts = 320, curve = Drawer)
        val bus = Piece(800, starts = 420)
        const val WHEEL_TURNS = 2f
    }

    object Push {
        val page = Piece(420, curve = Drawer)
        const val UNDER = 0.3f
    }

    object Inside {
        const val PRESSED = 0.97f
        const val PRESS_MS = 140
        const val TILE_MS = 180
        const val TICK_MS = 220
        const val TICK_FADE_MS = 140
        const val TICK_FROM = 0.7f
        val added = Piece(260, gap = 45)
        const val ADDED_RISE = 10f
        val tiles = Piece(220, gap = 30)
        const val TILES_RISE = 8f
        val on = Piece(220)
        const val ON_FROM = 0.9f
        const val ERROR_MS = 200
        const val ERROR_DROP = 4f
    }

    fun between(from: Showing, to: Showing, onNow: Boolean): Move? =
        when {
            from == to -> null
            to == Showing.Setup && from != Showing.Tabs -> Move.Enter(from)
            to == Showing.Tabs && onNow -> Move.ToNow(from)
            from == Showing.Welcome && to == Showing.Pair -> Move.Push(from, to)
            to == Showing.Welcome && from == Showing.Pair -> Move.Push(from, to)
            else -> null
        }

    fun stripeTurn(drawn: Int, stripes: Int = STRIPES): Int = if (drawn == 0) stripes - 1 else drawn - 1

    fun lineAt(move: Move.Step, ms: Float): Float = move.from + (move.to - move.from) * Step.line.at(ms)

    fun passed(stop: Int, step: Int, move: Move?, ms: Float): Float {
        val now = if (stop < step) 1f else 0f
        if (move !is Move.Step) return now
        val before = if (stop < move.from) 1f else 0f
        return before + (now - before) * Step.passed.at(ms)
    }

    fun named(stop: Int, step: Int, move: Move?, ms: Float): Float {
        val now = if (stop == step) 1f else 0f
        if (move !is Move.Step) return now
        val before = if (stop == move.from) 1f else 0f
        return before + (now - before) * Step.names.at(ms)
    }

    fun stopTurn(stop: Int, step: Int): Int = if (stop < step) stop else stop - 1

    fun busX(place: Float, ms: Float): Float = BUS_OFF + (place - BUS_OFF) * ToNow.bus.at(ms)

    fun wheel(ms: Float): Float = -(1f - ToNow.bus.at(ms)) * ToNow.WHEEL_TURNS * 2f * Math.PI.toFloat()

    const val BUS_OFF = -42f
}
