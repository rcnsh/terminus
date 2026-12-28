package sh.rcn.terminus.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.GraphicsLayerScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.LayoutDirection
import kotlin.coroutines.coroutineContext

@Stable
internal class MotionClock {
    var ms by mutableFloatStateOf(REST)
        private set

    var run by mutableIntStateOf(0)
        private set

    fun restart() {
        ms = 0f
        run++
    }

    fun rest() {
        ms = REST
    }

    suspend fun play(lasts: Int) {
        val mine = run
        val slow = coroutineContext[MotionDurationScale]?.scaleFactor ?: 1f
        if (slow <= 0f) return rest()
        val from = withFrameNanos { it }
        while (run == mine && ms < lasts) {
            val now = withFrameNanos { it }
            if (run == mine) ms = (now - from) / 1_000_000f / slow
        }
        if (run == mine) rest()
    }

    companion object {
        const val REST = Float.MAX_VALUE
    }
}

@Stable
internal class Moves {
    private val clock = MotionClock()

    var move by mutableStateOf<Move?>(null)
        private set

    val ms: Float
        get() = clock.ms

    val run: Int
        get() = clock.run

    val leaving: Showing? by derivedStateOf { move?.takeIf { clock.ms < it.leaves }?.leaving }

    val opening: Boolean by derivedStateOf { move is Move.Open && clock.ms < SetupMotion.Open.BUTTONS_WORK_MS }

    val leavingStep: Int? by derivedStateOf { (move as? Move.Step)?.takeIf { clock.ms < it.leaves }?.from }

    fun start(next: Move?) {
        move = next
        if (next == null) clock.rest() else clock.restart()
    }

    fun end() = start(null)

    fun endOpening() {
        if (move is Move.Open) end()
    }

    suspend fun play() {
        val playing = move ?: return
        clock.play(playing.lasts)
        if (move === playing) move = null
    }
}

internal val LocalMoves = staticCompositionLocalOf { Moves() }

internal val LocalLeaves = compositionLocalOf { false }

internal val LocalStill = staticCompositionLocalOf { false }

internal val LocalCardFade = compositionLocalOf<State<Float>> { mutableFloatStateOf(1f) }

internal class Kept<T>(var value: T)

@Composable
internal fun <T> lastWhile(on: Boolean, value: T): T {
    val kept = remember { Kept(value) }
    if (on) kept.value = value
    return kept.value
}

internal fun GraphicsLayerScope.arrive(p: Float, dx: Float = 0f, dy: Float = 0f, from: Float = 1f) {
    alpha = p
    translationX = (1f - p) * dx * density
    translationY = (1f - p) * dy * density
    val grown = from + (1f - from) * p
    scaleX = grown
    scaleY = grown
}

internal fun GraphicsLayerScope.leave(p: Float, dx: Float = 0f, dy: Float = 0f, to: Float = 1f) = arrive(1f - p, dx, dy, to)

@Composable internal fun trailing(): Int = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1 else 1

@Composable
internal fun Modifier.moved(by: GraphicsLayerScope.(Move, Float) -> Unit): Modifier {
    val moves = LocalMoves.current
    return graphicsLayer { moves.move?.let { by(it, moves.ms) } }
}

@Composable
internal fun Modifier.screenMoved(leaves: Boolean): Modifier {
    val side = trailing()
    return moved { move, ms ->
        when (move) {
            is Move.Push -> {
                val p = SetupMotion.Push.page.at(ms)
                val across = side * size.width
                translationX =
                    when {
                        leaves && move.back -> p * across
                        leaves -> -p * SetupMotion.Push.UNDER * across
                        move.back -> -(1f - p) * SetupMotion.Push.UNDER * across
                        else -> (1f - p) * across
                    }
            }
            is Move.ToNow -> if (leaves) leave(SetupMotion.ToNow.old.at(ms), dy = SetupMotion.ToNow.OLD_DROP)
            is Move.Enter ->
                if (leaves && move.from != Showing.Welcome)
                    leave(SetupMotion.Enter.words.at(ms), dx = -side * SetupMotion.Enter.WORDS_SLIDE)
            is Move.Step,
            is Move.Open -> {}
        }
    }
}

@Composable
internal fun Modifier.opens(piece: Piece, rise: Float = SetupMotion.Open.RISE): Modifier = moved { move, ms ->
    if (move is Move.Open) arrive(piece.at(ms), dy = rise)
}

@Composable
internal fun Modifier.stepBlock(turn: Int): Modifier {
    if (LocalLeaves.current) return this
    val side = trailing()
    return moved { move, ms ->
        when (move) {
            is Move.Enter -> arrive(SetupMotion.Enter.blocks.at(ms, turn), dx = side * SetupMotion.Enter.BLOCK_SLIDE)
            is Move.Step -> arrive(SetupMotion.Step.blocks.at(ms, turn), dx = side * move.d * SetupMotion.Step.BLOCK_SLIDE)
            else -> {}
        }
    }
}

@Composable
internal fun Modifier.stepLeaves(leaves: Boolean): Modifier {
    if (!leaves) return this
    val side = trailing()
    return moved { move, ms ->
        if (move is Move.Step) leave(SetupMotion.Step.old.at(ms), dx = -side * move.d * SetupMotion.Step.OLD_SLIDE) else alpha = 0f
    }
}

@Composable
internal fun Modifier.skyWords(turn: Int): Modifier = moved { move, ms ->
    if (move is Move.ToNow) arrive(SetupMotion.ToNow.words.at(ms, turn), dy = SetupMotion.ToNow.WORDS_RISE)
}

@Composable
internal fun Modifier.skyDrop(sky: SkyState): Modifier = moved { move, ms ->
    if (move is Move.ToNow) translationY = -(1f - SetupMotion.ToNow.sky.at(ms)) * (sky.end ?: 0f)
}

@Composable
internal fun Modifier.nowPart(turn: Int): Modifier {
    val moves = LocalMoves.current
    val fade = LocalCardFade.current
    return graphicsLayer {
        if (moves.move is Move.ToNow) arrive(SetupMotion.ToNow.parts.at(moves.ms, turn), dy = SetupMotion.ToNow.PARTS_RISE)
        alpha *= fade.value
    }
}

@Composable
internal fun risesOn(key: Any?, lasts: Int, rises: Boolean = true): MotionClock {
    val still = LocalStill.current
    val clock = remember { MotionClock() }
    val last = remember { Kept(key) }
    if (last.value != key) {
        last.value = key
        if (rises && !still) clock.restart()
    }
    LaunchedEffect(clock.run) { if (clock.run > 0) clock.play(lasts) }
    return clock
}

internal fun Modifier.rises(clock: MotionClock, piece: Piece, turn: Int = 0, dy: Float = 0f, from: Float = 1f): Modifier = graphicsLayer {
    arrive(piece.at(clock.ms, turn), dy = dy, from = from)
}

@Composable
internal fun Modifier.pressed(source: InteractionSource): Modifier {
    if (LocalStill.current) return this
    val down by source.collectIsPressedAsState()
    val scale =
        animateFloatAsState(
            if (down) SetupMotion.Inside.PRESSED else 1f,
            tween(SetupMotion.Inside.PRESS_MS, easing = SetupMotion.Out),
            label = "press",
        )
    return graphicsLayer {
        scaleX = scale.value
        scaleY = scale.value
    }
}

@Composable
internal fun Modifier.inert(on: Boolean, onTouch: () -> Unit = {}): Modifier {
    val focus = LocalFocusManager.current
    val touched by rememberUpdatedState(onTouch)
    val focused = remember { Kept(false) }
    LaunchedEffect(on) { if (on && focused.value) focus.clearFocus(force = true) }
    return onFocusChanged { focused.value = it.hasFocus }
        .pointerInput(on) {
            if (on)
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        if (event.changes.any { it.pressed && !it.previousPressed }) touched()
                        event.changes.forEach { it.consume() }
                    }
                }
        }
        .onPreviewKeyEvent { on && it.key != Key.Back }
        .then(if (on) Modifier.clearAndSetSemantics {} else Modifier)
}

@Composable
internal fun Modifier.outOfUse(on: Boolean, dimmed: Boolean = on): Modifier = inert(on).then(if (dimmed) Modifier.alpha(0.4f) else Modifier)
