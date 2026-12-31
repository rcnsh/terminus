package sh.rcn.terminus.ui

import androidx.compose.foundation.gestures.FlingBehavior
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Velocity
import kotlin.math.abs
import kotlin.math.sign
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

@Stable
internal class OneSwipe(
    private val usual: NestedScrollConnection,
    private val betweenPages: () -> Boolean,
    private val settle: suspend (Float) -> Unit,
) : NestedScrollConnection {
    private class Hold(val pages: Boolean, val way: Float = 0f)

    private var held by mutableStateOf<Hold?>(null)

    val movesPages: Boolean
        get() = held?.pages == true

    fun begin() {
        held = null
    }

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source != NestedScrollSource.UserInput || available.x == 0f) return usual.onPreScroll(available, source)
        if (held == null && betweenPages()) held = Hold(pages = true)
        val hold = held?.takeIf { it.pages } ?: return Offset.Zero
        val moved = usual.onPreScroll(available, source)
        return if (available.x.sign == hold.way) moved else available.copy(y = 0f)
    }

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        val absorbed = usual.onPostScroll(consumed, available, source)
        if (source != NestedScrollSource.UserInput || absorbed != Offset.Zero) return absorbed
        if (held == null)
            if (abs(consumed.x) >= 1f) held = Hold(pages = false)
            else if (available.x != 0f) held = Hold(pages = true, way = available.x.sign)
        return if (held?.pages == false) available.copy(y = 0f) else Offset.Zero
    }

    override suspend fun onPreFling(available: Velocity): Velocity {
        val hold = held ?: return Velocity.Zero
        try {
            if (!hold.pages) return Velocity.Zero
            settle(available.x)
        } catch (_: CancellationException) {
            currentCoroutineContext().ensureActive()
        } finally {
            if (held === hold) held = null
        }
        return available.copy(y = 0f)
    }

    override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity = usual.onPostFling(consumed, available)
}

internal fun betweenPages(offset: Float): Boolean = abs(offset) > 0.01f

@Composable
internal fun rememberOneSwipe(pager: PagerState, fling: FlingBehavior): OneSwipe {
    val usual = PagerDefaults.pageNestedScrollConnection(pager, Orientation.Horizontal)
    val forward = if (LocalLayoutDirection.current == LayoutDirection.Rtl) 1f else -1f
    return remember(pager, usual, fling, forward) {
        OneSwipe(usual, { betweenPages(pager.currentPageOffsetFraction) }) { velocity ->
            pager.scroll { with(fling) { performFling(velocity * forward) } }
        }
    }
}

internal fun Modifier.beginsSwipes(swipe: OneSwipe): Modifier =
    pointerInput(swipe) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            swipe.begin()
        }
    }
