package sh.rcn.terminus.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.BottomSheet
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal class WarmSheetState {
    val opener = FocusRequester()
    var modal by mutableStateOf(false)
        internal set

    var closing by mutableStateOf(false)
        internal set

    internal var pageHasFocus = false
    internal var show: (() -> Unit)? = null

    fun open() {
        show?.invoke()
    }
}

@Composable
internal fun BehindSheet(sheet: WarmSheetState, active: Boolean, page: @Composable () -> Unit) {
    Box(
        Modifier.fillMaxSize()
            .outOfReach(active && sheet.modal)
            .onFocusChanged { sheet.pageHasFocus = it.hasFocus }
            .focusProperties { onEnter = { if (active && sheet.modal) cancelFocusChange() } }
            .focusGroup()
    ) {
        page()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun <T : Any> WarmSheet(
    sheet: WarmSheetState,
    current: T,
    busy: Boolean,
    content: @Composable (T, close: () -> Boolean) -> Unit,
) {
    var closing by remember { mutableStateOf<T?>(null) }
    val shown = closing ?: current
    val latest = rememberUpdatedState(current)
    val drawer = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val colors = MaterialTheme.colorScheme
    val opening = drawer.targetValue == SheetValue.Expanded
    val visible = opening || drawer.isVisible || drawer.isAnimationRunning
    DisposableEffect(sheet, drawer) {
        sheet.show = { scope.launch { drawer.show() } }
        onDispose {
            sheet.show = null
            sheet.modal = false
            sheet.closing = false
        }
    }
    SideEffect { sheet.modal = visible }
    val close: () -> Boolean =
        remember(sheet, drawer, scope) {
            {
                if (closing != null || !sheet.modal || drawer.targetValue == SheetValue.Hidden) false
                else {
                    closing = latest.value
                    sheet.closing = true
                    scope.launch {
                        try {
                            drawer.hide()
                        } finally {
                            closing = null
                            sheet.closing = false
                        }
                    }
                    true
                }
            }
        }
    val pull = rememberSheetPull()
    val focus = LocalFocusManager.current
    val input = LocalInputModeManager.current
    val inside = remember { FocusRequester() }
    var restoreFocus by remember { mutableStateOf(false) }
    LaunchedEffect(visible, input.inputMode) {
        if (visible) {
            focus.clearFocus()
            if (input.inputMode == InputMode.Keyboard) inside.requestFocus()
            restoreFocus = true
        }
    }
    LaunchedEffect(visible, busy) {
        if (!visible && !busy && restoreFocus) {
            restoreFocus = false
            if (!sheet.pageHasFocus && input.inputMode == InputMode.Keyboard) sheet.opener.requestFocus()
        }
    }
    val shade =
        animateFloatAsState(
            if (opening) 0.32f else 0f,
            if (opening) spring() else MaterialTheme.motionScheme.fastEffectsSpec(),
            label = "sheet scrim",
        )
    if (visible) {
        BackHandler { close() }
        Box(
            Modifier.fillMaxSize()
                .drawBehind { drawRect(colors.scrim, alpha = shade.value) }
                .clearAndSetSemantics {}
                .focusProperties { canFocus = false }
                .clickable(interactionSource = null, indication = null, role = Role.Button) { close() }
        )
    }
    Box(
        Modifier.fillMaxSize()
            .statusBarsPadding()
            .then(if (visible) Modifier else Modifier.clearAndSetSemantics {})
            .onKeyEvent { it.key == Key.Escape && it.type == KeyEventType.KeyUp && close() }
            .focusRequester(inside)
            .focusProperties {
                canFocus = false
                if (visible) onExit = { cancelFocusChange() } else onEnter = { cancelFocusChange() }
            }
            .focusGroup(),
        contentAlignment = Alignment.TopCenter,
    ) {
        BottomSheet(
            modifier =
                Modifier.graphicsLayer { translationY = -pull.lift }
                    .drawBehind {
                        val lift = pull.lift
                        if (lift > 0f) {
                            val bottom = drawer.requireOffset() + size.height
                            drawRect(colors.surface, Offset(0f, bottom - 1f), Size(size.width, lift + 1f))
                        }
                    },
            dragHandle = null,
            state = drawer,
            maxWidth = Widths.sheetMax(LocalWindowDp.current).dp,
            backHandlerEnabled = false,
            onDismissRequest = {},
            contentWindowInsets = { WindowInsets(0) },
            tonalElevation = 0.dp,
            containerColor = colors.surface,
        ) {
            Column(Modifier.fillMaxWidth().navigationBarsPadding().nestedScroll(pull)) { content(shown, close) }
        }
    }
}

@Composable
private fun rememberSheetPull(): SheetPull {
    val limit = with(LocalDensity.current) { 44.dp.toPx() }
    val scope = rememberCoroutineScope()
    return remember(limit, scope) { SheetPull(limit, scope) }
}

private class SheetPull(private val limit: Float, private val scope: CoroutineScope) : NestedScrollConnection {
    private var distance by mutableFloatStateOf(0f)
    private var returning: Job? = null
    val lift: Float
        get() = limit * distance / (distance + 2 * limit)

    override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source != NestedScrollSource.UserInput || available.y <= 0f || distance <= 0f) return Offset.Zero
        returning?.cancel()
        val used = minOf(distance, available.y)
        distance -= used
        return Offset(0f, used)
    }

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        if (source != NestedScrollSource.UserInput || available.y >= 0f) return Offset.Zero
        returning?.cancel()
        distance -= available.y
        return Offset(0f, available.y)
    }

    override suspend fun onPreFling(available: Velocity): Velocity {
        if (distance <= 0f) return Velocity.Zero
        returning?.cancel()
        returning = scope.launch {
            animate(distance, 0f, animationSpec = spring(dampingRatio = 1f, stiffness = 420f)) { value, _ ->
                distance = value.coerceAtLeast(0f)
            }
        }
        return available
    }
}
