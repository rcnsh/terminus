package sh.rcn.terminus.ui

import android.view.View
import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.platform.LocalView
import androidx.lifecycle.compose.LifecycleStartEffect
import sh.rcn.terminus.Begun
import sh.rcn.terminus.Seen
import sh.rcn.terminus.Waits

internal val LocalFadedIn = compositionLocalOf<State<Boolean>> { mutableStateOf(true) }

@Composable
internal fun WhenDrawn(vararg seen: Seen) {
    val view = LocalView.current
    val visible = LocalFadedIn.current.value
    LifecycleStartEffect(visible, *seen) {
        if (visible) view.endWhenDrawn(Waits.due(seen.asList()))
        onStopOrDispose {}
    }
}

@Composable
internal fun NotShown(vararg seen: Seen) {
    LifecycleStartEffect(*seen) {
        Waits.drop(*seen)
        onStopOrDispose {}
    }
}

internal fun View.endWhenDrawn(due: List<Begun>) {
    if (due.isEmpty()) return
    viewTreeObserver.registerFrameCommitCallback { Waits.drawn(due) }
    invalidate()
}

@Composable
internal fun AnimatedVisibilityScope.fadedIn(delayMs: Int): State<Boolean> {
    val visible = remember { mutableStateOf(transition.currentState == transition.targetState) }
    LaunchedEffect(Unit) {
        if (visible.value) return@LaunchedEffect
        val from = withFrameNanos { it }
        while (transition.currentState != transition.targetState) {
            if (withFrameNanos { it } - from > delayMs * 1_000_000L) break
        }
        visible.value = true
    }
    return visible
}
