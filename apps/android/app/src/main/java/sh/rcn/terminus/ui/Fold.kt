package sh.rcn.terminus.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal const val FOLD_MS = 220

@Composable
internal fun rememberDrawn(): Boolean {
    var drawn by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { drawn = true }
    return drawn
}

internal const val UNFOLD_MS = 260

internal val unfold =
    expandVertically(tween(UNFOLD_MS, easing = SetupMotion.Out), expandFrom = Alignment.Top) + fadeIn(tween(200, easing = SetupMotion.Out))

private fun foldTo(edge: Alignment.Vertical) =
    fadeOut(tween(150)) + shrinkVertically(tween(FOLD_MS, easing = FastOutSlowInEasing), shrinkTowards = edge, clip = edge == Alignment.Top)

internal val foldAway = foldTo(Alignment.Top)

@Composable
internal fun ErrorLine(
    message: String?,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium,
    stays: Alignment.Vertical = Alignment.Top,
) {
    val said = lastWhile(message != null, message)
    val arrival = lastWhile(message != null, remember(message != null) { Any() })
    val above = with(LocalDensity.current) { SetupMotion.Inside.ERROR_DROP.dp.roundToPx() }
    val ms = SetupMotion.Inside.ERROR_MS
    AnimatedVisibility(
        message != null,
        enter =
            expandVertically(tween(ms, easing = SetupMotion.Out), expandFrom = stays, clip = stays == Alignment.Top) +
                slideInVertically(tween(ms, easing = SetupMotion.Out)) { -above } +
                fadeIn(tween(ms, easing = SetupMotion.Out)),
        exit = foldTo(stays),
    ) {
        key(arrival) {
            Text(
                said.orEmpty(),
                style = style,
                color = MaterialTheme.colorScheme.error,
                modifier = modifier.semantics { liveRegion = LiveRegionMode.Assertive },
            )
        }
    }
}

internal fun Modifier.outOfReach(on: Boolean): Modifier =
    pointerInput(on) {
            if (on) awaitPointerEventScope { while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() } }
        }
        .onPreviewKeyEvent { on && it.key != Key.Back }
        .then(if (on) Modifier.clearAndSetSemantics {} else Modifier)

@Composable
internal fun FoldRow(shown: Boolean, arriving: Boolean, content: @Composable () -> Unit) {
    val state = remember { MutableTransitionState(!arriving) }
    state.targetState = shown
    val wash = remember { Animatable(if (arriving) 1f else 0f) }
    LaunchedEffect(Unit) {
        if (wash.value == 0f) return@LaunchedEffect
        delay(600)
        wash.animateTo(0f, tween(900))
    }
    val accent = MaterialTheme.colorScheme.primary
    AnimatedVisibility(
        state,
        enter =
            expandVertically(tween(260, easing = FastOutSlowInEasing), expandFrom = Alignment.Top) + fadeIn(tween(200, delayMillis = 100)),
        exit = foldAway,
    ) {
        Box(Modifier.drawBehind { if (wash.value > 0f) drawRect(accent.copy(alpha = 0.14f * wash.value)) }) { content() }
    }
}

internal fun CoroutineScope.afterFold(then: () -> Unit) =
    launch(start = CoroutineStart.UNDISPATCHED) {
        withContext(NonCancellable) {
            delay(FOLD_MS.toLong())
            then()
        }
    }
