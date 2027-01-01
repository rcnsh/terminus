package sh.rcn.terminus.ui

import android.animation.ValueAnimator
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateIntAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.updateTransition
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedIconButton
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.LongState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameMillis
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.ColorPainter
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.roundToIntRect
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch
import org.maplibre.compose.camera.CameraAnimation
import org.maplibre.compose.camera.CameraMoveReason
import org.maplibre.compose.camera.CameraPosition
import org.maplibre.compose.camera.CameraUpdate
import org.maplibre.compose.expressions.ast.Expression
import org.maplibre.compose.expressions.dsl.asDpOffset
import org.maplibre.compose.expressions.dsl.asNumber
import org.maplibre.compose.expressions.dsl.asString
import org.maplibre.compose.expressions.dsl.condition
import org.maplibre.compose.expressions.dsl.const
import org.maplibre.compose.expressions.dsl.contains
import org.maplibre.compose.expressions.dsl.convertToColor
import org.maplibre.compose.expressions.dsl.eq
import org.maplibre.compose.expressions.dsl.feature
import org.maplibre.compose.expressions.dsl.image
import org.maplibre.compose.expressions.dsl.interpolate
import org.maplibre.compose.expressions.dsl.linear
import org.maplibre.compose.expressions.dsl.neq
import org.maplibre.compose.expressions.dsl.switch
import org.maplibre.compose.expressions.dsl.textOffset
import org.maplibre.compose.expressions.dsl.zoom
import org.maplibre.compose.expressions.value.IconRotationAlignment
import org.maplibre.compose.expressions.value.LineCap
import org.maplibre.compose.expressions.value.LineJoin
import org.maplibre.compose.expressions.value.NumberValue
import org.maplibre.compose.expressions.value.SymbolAnchor
import org.maplibre.compose.interaction.ClickResult
import org.maplibre.compose.interaction.MapInteractions
import org.maplibre.compose.layers.CircleLayer
import org.maplibre.compose.layers.FeaturesClickHandler
import org.maplibre.compose.layers.LineLayer
import org.maplibre.compose.layers.SymbolLayer
import org.maplibre.compose.map.AndroidRenderMode
import org.maplibre.compose.map.CameraConstraints
import org.maplibre.compose.map.MapEvent
import org.maplibre.compose.map.MapState
import org.maplibre.compose.map.MapUiOptions
import org.maplibre.compose.map.MaplibreMap
import org.maplibre.compose.map.RenderStats
import org.maplibre.compose.map.StyleLoadState
import org.maplibre.compose.map.rememberMapState
import org.maplibre.compose.overlay.AttributionDefaults
import org.maplibre.compose.overlay.ExpandingAttributionButton
import org.maplibre.compose.overlay.MapOverlay
import org.maplibre.compose.overlay.MaplibreLogo
import org.maplibre.compose.sources.GeoJsonData
import org.maplibre.compose.sources.rememberGeoJsonSource
import org.maplibre.compose.style.BaseStyle
import org.maplibre.compose.util.MaplibreComposable
import org.maplibre.spatialk.geojson.BoundingBox
import org.maplibre.spatialk.geojson.Position
import sh.rcn.terminus.Board
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.BusStrip
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.Cover
import sh.rcn.terminus.Free
import sh.rcn.terminus.HandPan
import sh.rcn.terminus.Ink
import sh.rcn.terminus.Keep
import sh.rcn.terminus.L
import sh.rcn.terminus.Lang
import sh.rcn.terminus.LiveBus
import sh.rcn.terminus.Locator
import sh.rcn.terminus.MapCamera
import sh.rcn.terminus.MapFiles
import sh.rcn.terminus.MapGeoJson
import sh.rcn.terminus.MapStop
import sh.rcn.terminus.Marked
import sh.rcn.terminus.PanLimit
import sh.rcn.terminus.PhoneLetters
import sh.rcn.terminus.Quiet
import sh.rcn.terminus.R
import sh.rcn.terminus.Seen
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Slides
import sh.rcn.terminus.Spoken
import sh.rcn.terminus.StopSummary
import sh.rcn.terminus.Stopped
import sh.rcn.terminus.VisibleArea
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits
import sh.rcn.terminus.hour12
import sh.rcn.terminus.parseColor
import sh.rcn.terminus.runningFirst

private const val NEAR_CAMPUS_DEG = 0.027

private const val CLOSE_ZOOM = 17.0
private val NAME_SIZE = 14.sp

private fun Long.color() = Color(this.toInt())

private fun box(b: DoubleArray) = BoundingBox(west = b[0], south = b[1], east = b[2], north = b[3])

internal fun creditLift(height: Int, top: Int, inset: Int, sheet: Int, room: Int): Int =
    (sheet - inset).coerceIn(0, (height - top - inset - room).coerceAtLeast(0))

private val CREDIT_ROOM = 56.dp
private val STACKED_ROOM = 88.dp
private val CREDIT_BUTTON = 48.dp
private val MARKER_ROOM = (2 * VisibleArea.MARGIN).dp

private val SHEET_USABLE = 240.dp

internal fun sheetMax(clear: Dp, room: Dp): Dp = (clear - room).coerceIn(120.dp, 480.dp)

private val CREDIT_BESIDE_LOGO = 280.dp
private const val NARROW_MAP = 320f

internal class SheetRest {
    var rows by mutableStateOf(0 to 0)
    var foot by mutableStateOf(0 to 0)

    val toGo: Int
        get() = rows.second - rows.first + foot.second - foot.first
}

internal class MapCover {
    var height by mutableIntStateOf(0)
    var top by mutableIntStateOf(0)
    var countLine by mutableIntStateOf(0)
    var countShown by mutableIntStateOf(0)
    var words by mutableStateOf(IntRect.Zero)
    var aside by mutableStateOf<Pair<Double, Double>?>(null)
    var rtl by mutableStateOf(false)
    var beside by mutableIntStateOf(0)
    var inset by mutableIntStateOf(0)
    var credit by mutableIntStateOf(0)
    var button by mutableStateOf(IntSize.Zero)
    var logo by mutableIntStateOf(0)
    var info by mutableIntStateOf(0)
        private set

    var stacked by mutableStateOf(false)
    var creditRoom by mutableIntStateOf(0)

    var sheetShown by mutableIntStateOf(0)
    var sheetMost by mutableIntStateOf(0)
    var floatShown by mutableIntStateOf(0)
    val rest = SheetRest()

    fun creditMeasured(width: Int, edge: Int) {
        info = edge + width
    }

    val sheet: Int
        get() = if (sheetShown == 0) 0 else minOf(sheetShown + rest.toGo, sheetMost)

    val floatTop: Int
        get() = if (floatShown == 0) 0 else floatShown + rest.toGo

    val topRoom: Int
        get() = if (countShown == 0) top else top - countShown + countLine

    val lift: Int
        get() = creditLift(height, topRoom, inset, sheet, creditRoom)

    var started by mutableStateOf(false)

    var moving by mutableIntStateOf(0)
    val hand = HandPan()

    suspend fun loosened(move: suspend () -> Unit) {
        moving++
        try {
            withFrameNanos {}
            withFrameNanos {}
            move()
            withFrameNanos {}
        } finally {
            moving--
        }
    }

    val loose: Boolean
        get() = !started || moving > 0

    fun area(density: Density, size: DpSize): VisibleArea =
        with(density) {
            fun Int.dps() = toDp().value.toDouble()
            val w = size.width.value.toDouble()
            val h = size.height.value.toDouble()
            val foot = h - inset.dps()
            val under = foot - lift.dps()
            val covers = buildList {
                if (topRoom > 0) add(Cover(0.0, 0.0, w, topRoom.dps()))
                if (inset > 0) add(Cover(0.0, foot, w, h))
                if (sheet > 0) add(Cover(0.0, h - sheet.dps(), w, h))
                if (beside > 0) add(Cover(0.0, foot - floatTop.dps(), beside.dps(), h))
                if (credit > 0) {
                    if (!stacked && logo > 0) add(Cover(0.0, under - credit.dps(), beside.dps() + logo.dps(), under))
                    add(Cover(w - (if (stacked) maxOf(logo, info) else info).dps(), under - credit.dps(), w, under))
                }
                if (button.height > 0) add(Cover(w - button.width.dps(), under - credit.dps() - button.height.dps(), w, under))
            }
            VisibleArea(w, h, if (rtl) covers.map { Cover(w - it.right, it.top, w - it.left, it.bottom) } else covers)
        }

    fun wordsAside(density: Density, size: DpSize, open: Marked?, camera: MapCamera): Pair<Double, Double>? {
        if (open == null || words.isEmpty) return null
        return with(density) {
            fun Int.dps() = toDp().value.toDouble()
            val (w, h) = size.width.value.toDouble() to size.height.value.toDouble()
            val side = beside.dps()
            val free = Free(if (rtl) 0.0 else side, if (rtl) w - side else w, h - maxOf(inset, sheet).dps())
            val box = Cover(words.left.dps(), words.top.dps() + CHIP_GAP.value, words.right.dps(), words.bottom.dps())
            open.keep.stepAside(box, VisibleArea(w, h, emptyList()).px(open.lat, open.lon, camera), free)
        }
    }

    fun panLimit(density: Density, width: Double, height: Double, zoom: Double): DoubleArray {
        val (side, south) = with(density) { beside.toDp().value.toDouble() to (floatTop + sheet).toDp().value.toDouble() }
        return if (rtl) PanLimit.centre(width, height, zoom, 0.0, south, side) else PanLimit.centre(width, height, zoom, side, south)
    }

    fun shift(ui: MapUi, density: Density): IntOffset {
        val (x, y) = aside.takeUnless { ui.saysOnlyACount } ?: return IntOffset.Zero
        return with(density) { IntOffset(x.dp.roundToPx(), y.dp.roundToPx()) }
    }
}

private val LocalSheetRest = compositionLocalOf { SheetRest() }

private val LocalSheetInset = compositionLocalOf { 0.dp }

private val LocalSheetRoom = compositionLocalOf<Dp?> { null }

private val LocalSheetMax = compositionLocalOf { 480.dp }

@Composable
private fun mapLook(): Pair<Boolean, Boolean> {
    val ctx = LocalContext.current
    val locales = LocalConfiguration.current.locales
    return isSystemInDarkTheme() to remember(locales) { Lang.current(ctx) == Lang.ZH }
}

@Composable
internal fun MapAheadOfTime(map: MapViewModel) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val (dark, zh) = mapLook()
    LaunchedEffect(dark, zh) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { map.whileCardShows(dark, zh) } }
}

@Composable
internal fun MapScreen(
    map: MapViewModel,
    onGoThere: (code: String, name: String) -> Unit,
    places: PlacesForMap,
    onShowList: (svc: String?, stop: String?) -> Unit,
    bottomInset: Dp = 0.dp,
) {
    val ui by map.state.collectAsStateWithLifecycle()
    val ctx = LocalContext.current
    val (dark, zh) = mapLook()
    LaunchedEffect(dark, zh) { map.open(dark, zh) }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(ui.selected) {
        if (ui.selected == null) return@LaunchedEffect
        lifecycle.every(5_000) { map.refreshBuses() }
    }
    val openStop = (ui.sheet as? MapSheet.Stop)?.code
    LaunchedEffect(openStop) {
        if (openStop == null) return@LaunchedEffect
        lifecycle.every(15_000) { map.refreshBoard() }
    }
    LaunchedEffect(Unit) { lifecycle.every(20_000) { map.locate() } }
    BackHandler(enabled = ui.sheet != null && LocalTabCurrent.current) { map.back() }
    val drawn = LocalTabDrawn.current
    LaunchedEffect(ui.failed) { if (ui.failed) drawn() }
    MapLayout(
        ui,
        dark,
        MapActions(
            choose = map::choose,
            openStop = map::openStop,
            openBus = map::openBus,
            closeSheet = map::closeSheet,
            unfold = map::unfold,
            movedByHand = map::movedByHand,
            recentre = map::recentre,
            goThere = onGoThere,
            places = places,
            showList = onShowList,
            showStop = map::showStop,
        ),
        bottomInset = bottomInset,
    )
}

private val FLOAT_GAP = 16.dp

@Composable
internal fun GivingWay(cover: MapCover, ui: MapUi, within: () -> LayoutCoordinates?, content: @Composable ColumnScope.() -> Unit) =
    Column(
        Modifier.onPlaced { at -> within()?.let { cover.words = it.localBoundingBoxOf(at).roundToIntRect() } }
            .absoluteOffset { cover.shift(ui, this) }
            .drawWithContent { drawWords(cover, ui) },
        horizontalAlignment = Alignment.CenterHorizontally,
        content = content,
    )

private suspend fun Lifecycle.every(ms: Long, block: suspend () -> Unit) =
    repeatOnLifecycle(Lifecycle.State.RESUMED) {
        while (true) {
            block()
            delay(maxOf(ms, Quiet.waitMs()))
        }
    }

internal class MapActions(
    val choose: (String?) -> Unit,
    val openStop: (String) -> Unit,
    val openBus: (String) -> Unit,
    val closeSheet: () -> Unit,
    val unfold: (Boolean) -> Unit,
    val movedByHand: () -> Unit,
    val recentre: () -> Unit,
    val goThere: (code: String, name: String) -> Unit,
    val places: PlacesForMap,
    val showList: (svc: String?, stop: String?) -> Unit,
    val showStop: (code: String, from: MapSheet.Bus?) -> Unit,
)

private const val SHEET_IN_MS = 280
private const val SHEET_OUT_MS = 200
private const val ROWS_FADE_MS = 150
private const val EXTRA_FADE_MS = 90
private const val MORE_FADE_MS = 150
private const val MORE_AFTER_MS = 60
private const val SETTLED_MS = 100L
private val SHEET_EASING = CubicBezierEasing(0.32f, 0.72f, 0f, 1f)

@Composable
internal fun MapLayout(ui: MapUi, dark: Boolean, actions: MapActions, bottomInset: Dp = 0.dp) {
    val campus = ui.campus
    val style = ui.style
    val cover = remember { MapCover() }
    val floats = Widths.floatingSheet(LocalWindowDp.current)
    val narrow = LocalWindowDp.current < NARROW_MAP
    val density = LocalDensity.current
    val sheets = remember { OpenSheets() }
    val open = sheets.follow(ui)
    val sliding = updateTransition(open, label = "sheet")
    cover.inset = with(density) { bottomInset.roundToPx() }
    cover.rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    LaunchedEffect(ui.sheet == null, floats) {
        if (ui.sheet == null || floats) cover.sheetShown = 0
        if (ui.sheet == null || !floats) {
            cover.beside = 0
            cover.floatShown = 0
        }
    }
    var frame by remember { mutableStateOf<LayoutCoordinates?>(null) }
    Box(Modifier.fillMaxSize().onPlaced { frame = it }.onSizeChanged { cover.height = it.height }) {
        when {
            campus != null && style != null ->
                CampusMapView(ui, campus, style, dark, actions, cover) {
                    if (floats || !(sliding.currentState && sliding.targetState)) RecentreButton(actions.recentre)
                }
            ui.failed ->
                Text(
                    stringResource(R.string.map_needs_connection),
                    modifier = Modifier.align(Alignment.Center).padding(32.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            else -> CircularProgressIndicator(Modifier.align(Alignment.Center))
        }
        if (campus != null) {
            Column(
                Modifier.fillMaxWidth()
                    .onSizeChanged { cover.top = it.height }
                    .statusBarsPadding()
                    .padding(start = 8.dp, top = 8.dp, end = 8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Pills(campus, ui.selected, actions.choose)
                OneLine { cover.countLine = it }
                GivingWay(cover, ui, { frame }) {
                    Box(Modifier.onSizeChanged { cover.countShown = it.height }) {
                        ui.busStatus?.let { BusStatusLine(it, ui.selected.orEmpty()) }
                    }
                    if (ui.busesStale) StatusChip(stringResource(R.string.map_buses_stale))
                    when {
                        ui.downloading -> StatusChip(stringResource(R.string.map_downloading), busy = true)
                        ui.downloadFailed -> StatusChip(stringResource(R.string.map_download_failed))
                    }
                }
            }
            sliding.AnimatedVisibility(
                visible = { it },
                modifier = if (floats) Modifier.align(Alignment.BottomStart) else Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
                enter = slideInVertically(tween(SHEET_IN_MS, easing = SHEET_EASING)) { it },
                exit = slideOutVertically(tween(SHEET_OUT_MS, easing = SHEET_EASING)) { it },
            ) {
                val drawn = sheets.drawn ?: return@AnimatedVisibility
                if (floats && cover.top == 0) return@AnimatedVisibility
                val gap = with(density) { FLOAT_GAP.roundToPx() }
                key(sheets.opened) {
                    Box(
                        if (floats)
                            Modifier.outOfReach(!open)
                                .padding(start = FLOAT_GAP, top = FLOAT_GAP, end = FLOAT_GAP, bottom = FLOAT_GAP + bottomInset)
                                .width(Widths.PANE.dp)
                                .onSizeChanged {
                                    if (!sheets.open) return@onSizeChanged
                                    cover.beside = it.width + gap
                                    cover.floatShown = it.height + gap * 2
                                }
                        else Modifier.outOfReach(!open).fillMaxWidth().onSizeChanged { if (sheets.open) cover.sheetShown = it.height }
                    ) {
                        val room = with(density) { (cover.height - cover.topRoom).toDp() } - FLOAT_GAP * 2 - bottomInset
                        val most =
                            sheetMax(
                                clear = with(density) { (cover.height - cover.topRoom).toDp() },
                                room = (if (narrow) STACKED_ROOM else CREDIT_ROOM) + MARKER_ROOM,
                            )
                        cover.sheetMost = with(density) { most.roundToPx() }
                        CompositionLocalProvider(
                            LocalSheetRoom provides if (floats) room.coerceAtLeast(120.dp) else null,
                            LocalSheetMax provides most,
                            LocalSheetInset provides if (floats) 0.dp else bottomInset,
                            LocalSheetRest provides cover.rest,
                        ) {
                            when (val sheet = drawn.sheet) {
                                is MapSheet.Stop ->
                                    campus.stop(sheet.code)?.let {
                                        Aged(drawn) { now -> StopSheet(it, sheet, now, campus, actions) }
                                    }
                                is MapSheet.Bus ->
                                    drawn.openBus()?.let { bus ->
                                        val svc = drawn.selected.orEmpty()
                                        key(bus.id) {
                                            BusSheet(bus, svc, campus.routes[svc]?.color?.color() ?: Color.Gray, campus, actions, sheet)
                                        }
                                    }
                                null -> {}
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RecentreButton(onClick: () -> Unit) {
    SmallFloatingActionButton(
        onClick = onClick,
        modifier = Modifier.padding(end = 4.dp, bottom = 4.dp),
        containerColor = MaterialTheme.colorScheme.surface,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Icon(painterResource(R.drawable.ic_recentre), contentDescription = stringResource(R.string.map_recentre))
    }
}

@Composable
private fun CampusMapView(
    ui: MapUi,
    campus: CampusMap,
    style: String,
    dark: Boolean,
    actions: MapActions,
    cover: MapCover,
    aboveCredit: @Composable () -> Unit,
) {
    val ctx = LocalContext.current
    val density = LocalDensity.current
    val ink = if (dark) Color(0xFFF2EFEB) else Color(0xFF1C1917)
    val paper = if (dark) Color(0xFF1A1816) else Color.White
    val edge = if (dark) paper else ink
    val edgeAlpha = if (dark) 1f else 0.6f
    val routes = ui.routesJson
    val stops = ui.stopsJson

    val slides = remember(ui.selected) { Slides() }
    val now = remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    val path = ui.selected?.let { campus.routes[it]?.path }
    LaunchedEffect(ui.busAnswers, ui.buses, slides) {
        slides.update(ui.buses, path, SystemClock.elapsedRealtime(), still = !ValueAnimator.areAnimatorsEnabled())
        do {
            withFrameMillis { now.longValue = SystemClock.elapsedRealtime() }
        } while (slides.moving(now.longValue))
    }
    val color = ui.selected?.let { campus.routes[it]?.color } ?: 0xFF8A939CL
    val me = remember(ui.me) { ui.me?.let { (lat, lon) -> MapGeoJson.me(lat, lon) } ?: MapGeoJson.EMPTY }
    val openBus = (ui.sheet as? MapSheet.Bus)?.let { sheet -> ui.buses.firstOrNull { it.id == sheet.id } }
    val stretch = remember(color, path, openBus?.stretch) { MapGeoJson.stretch(color, path, openBus?.stretch) }
    val stretchOn = stretch != MapGeoJson.EMPTY

    val heading = painterResource(R.drawable.ic_heading)
    val busIcon = remember(color, edge) { BusIcon(Color(color), edge) }
    val ringIcon = remember(ink) { RingIcon(ink) }
    val stopMark = remember { ColorPainter(Color.Transparent) }
    val busSize = interpolate(linear(), zoom(), 13 to const(0.64f), 17 to const(1f))
    val busOpacity = const(if (ui.busesStale) 0.4f else 1f)
    val selected = ui.selected
    val marked = (ui.sheet as? MapSheet.Stop)?.code.orEmpty()
    val brand = MaterialTheme.colorScheme.primary
    PhoneLetters.use(ctx)
    val state =
        rememberMapState(baseStyle = BaseStyle.Json(style)) {
            val routeSource = rememberGeoJsonSource(GeoJsonData.JsonString(routes))
            val stopSource = rememberGeoJsonSource(GeoJsonData.JsonString(stops))
            val meSource = rememberGeoJsonSource(GeoJsonData.JsonString(me))
            val stretchSource = rememberGeoJsonSource(GeoJsonData.JsonString(stretch))
            val lineWidth = interpolate(linear(), zoom(), 13 to const(1.5.dp), 16 to const(4.dp), 18 to const(7.dp))
            LineLayer(
                id = "route-casing",
                source = routeSource,
                color = const(edge),
                width = interpolate(linear(), zoom(), 13 to const(3.dp), 16 to const(7.dp), 18 to const(11.dp)),
                opacity = const((if (selected == null) 0.9f else 0.3f) * edgeAlpha),
                cap = const(LineCap.Round),
                join = const(LineJoin.Round),
            )
            LineLayer(
                id = "routes",
                source = routeSource,
                color = feature["color"].asString().convertToColor(),
                width = lineWidth,
                opacity = const(if (selected == null) 0.9f else 0.18f),
                cap = const(LineCap.Round),
                join = const(LineJoin.Round),
            )
            if (selected != null) {
                LineLayer(
                    id = "route-on",
                    source = routeSource,
                    filter = feature["svc"].asString() eq const(selected),
                    color = feature["color"].asString().convertToColor(),
                    width = interpolate(linear(), zoom(), 13 to const(3.dp), 16 to const(6.dp), 18 to const(9.dp)),
                    opacity = const(if (stretchOn) 0.2f else 1f),
                    cap = const(LineCap.Round),
                    join = const(LineJoin.Round),
                )
            }
            LineLayer(
                id = "stretch-casing",
                source = stretchSource,
                color = const(edge),
                opacity = const(edgeAlpha),
                width = interpolate(linear(), zoom(), 13 to const(7.dp), 16 to const(13.dp), 18 to const(18.dp)),
                cap = const(LineCap.Round),
                join = const(LineJoin.Round),
            )
            LineLayer(
                id = "stretch",
                source = stretchSource,
                color = feature["color"].asString().convertToColor(),
                width = interpolate(linear(), zoom(), 13 to const(5.dp), 16 to const(9.dp), 18 to const(13.dp)),
                cap = const(LineCap.Round),
                join = const(LineJoin.Round),
            )
            val openNearestStop: FeaturesClickHandler = { features ->
                val codes = features.mapNotNull { it.properties?.get("code")?.toString()?.trim('"') }
                campus.nearest(codes, position?.latitude, position?.longitude)?.let(actions.openStop)
                ClickResult.Consume
            }
            SymbolLayer(
                id = "stop-on-reach",
                source = stopSource,
                filter = feature["code"].asString() eq const(marked),
                textField = feature["name"].asString(),
                textFont = const(listOf("Noto Sans Medium")),
                textSize = const(NAME_SIZE),
                textAnchor = const(SymbolAnchor.Bottom),
                textOffset = textOffset(0.dp, (-Keep.NAME_LIFT).dp),
                textMaxWidth = const(20.em),
                textAllowOverlap = const(true),
                textOpacity = const(0f),
                hitPadding = 4.dp,
                onClick = openNearestStop,
            )
            val onRoute = if (selected == null) const(true) else feature["services"].asString().contains(" $selected ")
            CircleLayer(
                id = "stops",
                source = stopSource,
                radius = interpolate(linear(), zoom(), 13 to const(2.5.dp), 16 to const(5.5.dp), 18 to const(8.dp)),
                color = const(paper),
                strokeColor = const(ink),
                strokeWidth = interpolate(linear(), zoom(), 13 to const(1.dp), 16 to const(2.dp)),
                opacity = switch(condition(onRoute, const(1f)), fallback = const(0.35f)),
                strokeOpacity = switch(condition(onRoute, const(1f)), fallback = const(0.35f)),
                hitPadding = 24.dp,
                onClick = openNearestStop,
            )
            SymbolLayer(
                id = "stop-names",
                source = stopSource,
                filter = feature["code"].asString() neq const(marked),
                minZoom = 15f,
                textField = feature["name"].asString(),
                textFont = const(listOf("Noto Sans Medium")),
                textSize = interpolate(linear(), zoom(), 15 to const(11.sp), 18 to const(14.sp)),
                textColor = const(ink),
                textHaloColor = const(paper),
                textHaloWidth = const(2.5.dp),
                textVariableAnchor = const(listOf(SymbolAnchor.Top, SymbolAnchor.Bottom, SymbolAnchor.Right, SymbolAnchor.Left)),
                textRadialOffset = const(0.9.em),
                textOptional = const(true),
                textMaxWidth = const(8.em),
                textOpacity = switch(condition(onRoute, const(1f)), fallback = const(0.4f)),
                hitPadding = 4.dp,
                onClick = openNearestStop,
            )
            SymbolLayer(
                id = "stop-marks",
                source = stopSource,
                minZoom = 15f,
                iconImage = image(stopMark, size = DpSize(16.dp, 16.dp)),
                iconSize = interpolate(linear(), zoom(), 15 to const(0.6f), 18 to const(1f)),
                iconAllowOverlap = const(true),
                iconOpacity = const(0f),
            )
            CircleLayer(
                id = "stop-on",
                source = stopSource,
                filter = feature["code"].asString() eq const(marked),
                radius = interpolate(linear(), zoom(), 13 to const(9.dp), 16 to const(11.5.dp), 18 to const(14.dp)),
                color = const(brand),
                strokeColor = const(paper),
                strokeWidth = const(2.dp),
            )
            CircleLayer(
                id = "stop-on-dot",
                source = stopSource,
                filter = feature["code"].asString() eq const(marked),
                radius = interpolate(linear(), zoom(), 13 to const(3.dp), 16 to const(4.dp), 18 to const(5.dp)),
                color = const(ink),
                strokeColor = const(paper),
                strokeWidth = interpolate(linear(), zoom(), 13 to const(2.5.dp), 18 to const(4.dp)),
            )
            CircleLayer(id = "me-halo", source = meSource, radius = const(14.dp), color = const(Color(0xFF2B7BF3)), opacity = const(0.18f))
            CircleLayer(
                id = "me",
                source = meSource,
                radius = const(6.5.dp),
                color = const(Color(0xFF2B7BF3)),
                strokeColor = const(Color.White),
                strokeWidth = const(2.5.dp),
            )
            BusLayers(
                BusLook(selected.orEmpty(), color, openBus?.id.orEmpty(), busOpacity, busSize, busIcon, ringIcon, heading),
                slides,
                now,
                actions.openBus,
            )
            SymbolLayer(
                id = "stop-on-name",
                source = stopSource,
                filter = feature["code"].asString() eq const(marked),
                textField = feature["name"].asString(),
                textFont = const(listOf("Noto Sans Medium")),
                textSize = const(NAME_SIZE),
                textColor = const(ink),
                textHaloColor = const(paper),
                textHaloWidth = const(3.dp),
                textAnchor = const(SymbolAnchor.Bottom),
                textOffset = textOffset(0.dp, (-Keep.NAME_LIFT).dp),
                textMaxWidth = const(20.em),
                textAllowOverlap = const(true),
            )
        }

    MapDrawn(state)
    BusesDrawn(state, ui.buses)
    val picture = pictureWhileDrawing(state, ui, cover)

    val latest by rememberUpdatedState(ui)
    var framed by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(state) {
        if (!framed) {
            framed = true
            if (ui.aim == MapAim.Campus()) firstView(state, campus, ctx, cover, actions.movedByHand)
        }
        launch { watchHand(state, cover, actions.movedByHand) }
        launch { countLooks(state, cover, density) { latest }.onceStill { cover.aside = it } }
        keepInView(state, cover, density) { latest }
    }

    val mapLabel = stringResource(R.string.a11y_map)
    val listLabel = stringResource(R.string.a11y_show_list)
    val openStop = (ui.sheet as? MapSheet.Stop)?.code
    val limits by
        remember(state) {
            derivedStateOf {
                val view = state.viewport
                val w = view?.size?.width?.value?.toDouble() ?: 0.0
                val h = view?.size?.height?.value?.toDouble() ?: 0.0
                if (view == null || w <= 0 || h <= 0 || cover.loose)
                    return@derivedStateOf CameraConstraints {
                        minZoom = 13.0
                        maxZoom = 19.0
                        boundingBox = box(PanLimit.EXTENT)
                    }
                val min = cover.leastZoom(density, w, h)
                val zoom = floor(max(min, view.cameraPosition.zoom) * 16) / 16
                CameraConstraints {
                    minZoom = min
                    maxZoom = 19.0
                    boundingBox = box(cover.panLimit(density, w, h, zoom))
                }
            }
        }
    MaplibreMap(
        state = state,
        modifier =
            Modifier.fillMaxSize().noticeTouch(cover).semantics {
                contentDescription = mapLabel
                customActions =
                    listOf(
                        CustomAccessibilityAction(listLabel) {
                            actions.showList(selected, openStop)
                            true
                        }
                    )
            },
        cameraConstraints = limits,
        uiOptions = MapUiOptions { renderMode = AndroidRenderMode.Texture },
        interactions =
            MapInteractions {
                camera {
                    rotate { enabled = false }
                    pitch { enabled = false }
                }
                callbacks {
                    click {
                        onEvent {
                            actions.closeSheet()
                            ClickResult.Pass
                        }
                    }
                }
            },
        overlay = {
            picture?.let { Image(it, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds) }
            val covered = with(density) { PaddingValues(start = cover.beside.toDp(), bottom = cover.inset.toDp()) }
            BoxWithConstraints(
                Modifier.fillMaxSize()
                    .padding(covered)
                    .consumeWindowInsets(covered)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
                    .padding(MapOverlay.Spacing)
            ) {
                val stacked = maxWidth < CREDIT_BESIDE_LOGO
                cover.stacked = stacked
                val spacing = with(density) { MapOverlay.Spacing.roundToPx() }
                cover.creditRoom = with(density) { (if (stacked) STACKED_ROOM else CREDIT_ROOM).roundToPx() }
                val sides = WindowInsets.safeDrawing.asPaddingValues()
                val direction = LocalLayoutDirection.current
                val start = with(density) { sides.calculateStartPadding(direction).roundToPx() } + spacing
                val end = with(density) { sides.calculateEndPadding(direction).roundToPx() } + spacing
                val lift by
                    animateIntAsState(
                        cover.lift,
                        tween(SHEET_IN_MS, easing = SHEET_EASING),
                        label = "credit",
                    )
                Row(
                    Modifier.align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .offset { IntOffset(0, -lift) }
                        .onSizeChanged {
                            cover.credit = it.height - cover.button.height + spacing
                        },
                    verticalAlignment = Alignment.Bottom,
                ) {
                    if (!stacked) Box(Modifier.onSizeChanged { cover.logo = start + it.width }) { MaplibreLogo() }
                    Column(Modifier.weight(1f).padding(start = 8.dp), horizontalAlignment = Alignment.End) {
                        Box(Modifier.onSizeChanged { cover.button = IntSize(if (it.width > 0) end + it.width else 0, it.height) }) {
                            aboveCredit()
                        }
                        if (stacked) MaplibreLogo(Modifier.padding(bottom = 8.dp).onSizeChanged { cover.logo = end + it.width })
                        Box(Modifier.onSizeChanged { cover.creditMeasured(it.width, end) }) { Credit() }
                    }
                }
            }
        },
    )
}

private const val BACKGROUND_DRAWS = 1L

@Composable
private fun MapDrawn(state: MapState) {
    val view = LocalView.current
    val visible = LocalFadedIn.current
    LaunchedEffect(state) {
        var shown = false
        state.events
            .takeWhile { !shown || Waits.waiting(Wait.MapFrame, Wait.MapStreets) }
            .filterIsInstance<MapEvent.FrameRendered>()
            .mapNotNull { it.stats }
            .collect { frame ->
                if (state.style.loadState != StyleLoadState.Ready || frame.drawCallCount <= BACKGROUND_DRAWS) return@collect
                snapshotFlow { visible.value }.first { it }
                view.endWhenDrawn(Waits.due(listOf(Seen(Wait.MapFrame))))
                val whole = frame.mode == RenderStats.Mode.Full
                if (whole && hasStreets(state.style.baseStyle)) {
                    shown = true
                    view.endWhenDrawn(Waits.due(listOf(Seen(Wait.MapStreets))))
                }
            }
    }
}

@Composable
private fun pictureWhileDrawing(state: MapState, ui: MapUi, cover: MapCover): ImageBitmap? {
    val view = LocalView.current
    val current = LocalTabCurrent.current
    val pictures = LocalMapPicture.current
    val drawn = LocalTabDrawn.current
    val look = ui.look(LocalWindowInfo.current.containerSize)
    val latest by rememberUpdatedState(look)
    val picture = remember(state, pictures) { pictures.of(look) }
    val pictured = remember(state) { look }
    var whole by remember(state) { mutableStateOf(false) }
    var live by remember(state) { mutableStateOf(false) }
    LaunchedEffect(state) {
        if (picture != null) drawn()
        launch {
            state.events
                .takeWhile { !live }
                .filterIsInstance<MapEvent.FrameRendered>()
                .mapNotNull { it.stats }
                .collect {
                    whole =
                        state.style.loadState == StyleLoadState.Ready &&
                            it.drawCallCount > BACKGROUND_DRAWS &&
                            it.mode == RenderStats.Mode.Full
                }
        }
        snapshotFlow { whole && cover.started && cover.moving == 0 }.first { it }
        repeat(2) { withFrameNanos {} }
        live = true
        drawn()
    }
    LaunchedEffect(live, current) {
        if (!live) return@LaunchedEffect
        if (current) pictures.drop() else pictures.keep(latest, view.mapSurface())
    }
    return picture.takeIf { !live && look?.fits(pictured) == true }
}

private const val BUSES_LAYER = "buses"

@Composable
private fun BusesDrawn(state: MapState, buses: List<LiveBus>) {
    val view = LocalView.current
    val visible = LocalFadedIn.current
    LaunchedEffect(state) {
        snapshotFlow { state.cameraMoveReason to state.cameraPosition }
            .collect { (reason, _) -> if (reason == CameraMoveReason.Gesture) Waits.drop(Seen(Wait.MapBus)) }
    }
    LaunchedEffect(state, buses) {
        if (buses.isEmpty() || !Waits.waiting(Wait.MapBus)) return@LaunchedEffect
        val ids = buses.mapTo(mutableSetOf()) { it.id }
        state.events.filterIsInstance<MapEvent.FrameRendered>().conflate().firstOrNull { state.draws(ids) } ?: return@LaunchedEffect
        snapshotFlow { visible.value }.first { it }
        view.endWhenDrawn(Waits.due(listOf(Seen(Wait.MapBus))))
    }
}

private suspend fun MapState.draws(ids: Set<String>): Boolean {
    val size = viewport?.size ?: return false
    return try {
        queryRenderedFeatures(DpRect(DpOffset.Zero, size), setOf(BUSES_LAYER)).any {
            it.properties?.get("id")?.toString()?.trim('"') in ids
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        false
    }
}

private fun hasStreets(style: BaseStyle): Boolean = style is BaseStyle.Json && MapFiles.hasStreets(style.json)

private suspend fun firstView(state: MapState, campus: CampusMap, ctx: Context, cover: MapCover, movedByHand: () -> Unit) {
    val at = Locator.lastKnown(ctx) ?: return
    val near =
        campus.stops
            .minByOrNull { (it.lat - at.latitude) * (it.lat - at.latitude) + (it.lon - at.longitude) * (it.lon - at.longitude) }
            ?.takeIf { abs(it.lat - at.latitude) < NEAR_CAMPUS_DEG && abs(it.lon - at.longitude) < NEAR_CAMPUS_DEG } ?: return
    movedByHand()
    cover.loosened {
        state.setCameraPosition(CameraPosition(center = Position(longitude = near.lon, latitude = near.lat), zoom = CLOSE_ZOOM))
    }
}

private suspend fun watchHand(state: MapState, cover: MapCover, movedByHand: () -> Unit) {
    snapshotFlow { state.cameraMoveReason to state.cameraPosition }
        .collect { (reason, _) -> if (cover.hand.endsAim(reason == CameraMoveReason.Gesture)) movedByHand() }
}

private fun Modifier.noticeTouch(cover: MapCover) =
    pointerInput(cover) {
        awaitPointerEventScope {
            while (true) {
                val type = awaitPointerEvent(PointerEventPass.Initial).type
                if (type == PointerEventType.Press || type == PointerEventType.Scroll) cover.hand.touch()
            }
        }
    }

private data class Frame(val size: DpSize, val aim: MapAim?, val area: VisibleArea, val opening: Boolean)

private suspend fun keepInView(state: MapState, cover: MapCover, density: Density, ui: () -> MapUi) {
    var last: Frame? = null
    var arrived = 0
    var goal: MapCamera? = null
    snapshotFlow {
        val now = ui()
        state.viewport?.size?.let { size ->
            Frame(size, now.aim, cover.area(density, size), now.showsSheet() && cover.sheetShown == 0 && cover.beside == 0)
        }
    }
        .filterNotNull()
        .filter { it.size.width.value > 0 && it.size.height.value > 0 }
        .distinctUntilChanged()
        .collectLatest { f ->
            val was = last
            last = f
            val aim = f.aim
            if (aim == null) {
                goal = null
                cover.started = true
                return@collectLatest
            }
            if (was?.aim?.turn != aim.turn) {
                goal = null
                cover.hand.newAim()
            }
            if (f.opening) return@collectLatest
            val from = goal ?: state.cameraPosition.let { MapCamera(it.center.latitude, it.center.longitude, it.zoom) }
            val text = with(density) { NAME_SIZE.toDp().value.toDouble() }
            val least = cover.leastZoom(density, f.area.width, f.area.height)
            val to = f.area.cameraFor(aim, ui(), from, least, text, arrived) ?: goal ?: return@collectLatest
            goal = to
            val glide = cover.started && was?.size == f.size && ValueAnimator.areAnimatorsEnabled()
            cover.loosened {
                val at = Position(longitude = to.lon, latitude = to.lat)
                if (glide) state.animateCamera(CameraUpdate(center = at, zoom = to.zoom), CameraAnimation.Ease.Standard)
                else state.setCameraPosition(CameraPosition(center = at, zoom = to.zoom))
            }
            arrived = aim.turn
            cover.started = true
        }
}

internal data class CountLook(val camera: MapCamera, val moving: Boolean, val aside: Pair<Double, Double>?)

private fun countLooks(state: MapState, cover: MapCover, density: Density, ui: () -> MapUi): Flow<CountLook> = snapshotFlow {
    val size = state.viewport?.size
    val text = with(density) { NAME_SIZE.toDp().value.toDouble() }
    val camera = state.cameraPosition.let { MapCamera(it.center.latitude, it.center.longitude, it.zoom) }
    CountLook(camera, cover.moving > 0, size?.let { cover.wordsAside(density, it, ui().openMark(text), camera) })
}

internal suspend fun Flow<CountLook>.onceStill(step: (Pair<Double, Double>?) -> Unit) = collectLatest {
    if (it.moving) return@collectLatest
    delay(SETTLED_MS)
    step(it.aside)
}

internal fun ContentDrawScope.drawWords(cover: MapCover, ui: MapUi) {
    if (cover.aside == null || !ui.saysOnlyACount) drawContent()
}

private fun CampusMap.marked(code: String, text: Double) = stop(code)?.let { Marked(it.lat, it.lon, Keep.named(it.name, text)) }

private fun MapUi.openMark(text: Double) = (sheet as? MapSheet.Stop)?.let { campus?.marked(it.code, text) }

internal fun VisibleArea.cameraFor(aim: MapAim, ui: MapUi, from: MapCamera, least: Double, text: Double, arrived: Int): MapCamera? {
    fun point(lat: Double, lon: Double, close: Boolean, keep: Keep) =
        if (close && arrived != aim.turn) centre(lat, lon, max(from.zoom, CLOSE_ZOOM), keep) else show(lat, lon, from, keep)
    val campus = ui.campus ?: return null
    return when (aim) {
        is MapAim.Campus -> fit(campus.coreExtent(ui.core), least)
        is MapAim.Line -> campus.routes[aim.svc]?.let { fit(it.bounds(), least, mark = ui.openMark(text)) }
        is MapAim.Stop -> campus.marked(aim.code, text)?.let { point(it.lat, it.lon, aim.close, it.keep) }
        is MapAim.Bus -> point(aim.lat, aim.lon, aim.close, Keep.MARK)
    }
}

private fun MapCover.leastZoom(density: Density, width: Double, height: Double): Double =
    with(density) { max(13.0, PanLimit.minZoom(width, height, beside.toDp().value.toDouble(), (floatTop + sheet).toDp().value.toDouble())) }

private class BusLook(
    val svc: String,
    val color: Long,
    val openId: String,
    val opacity: Expression<NumberValue<Number>>,
    val size: Expression<NumberValue<Number>>,
    val icon: Painter,
    val ring: Painter,
    val heading: Painter,
)

@Composable
@MaplibreComposable
private fun BusLayers(look: BusLook, slides: Slides, now: LongState, onOpen: (String) -> Unit) {
    val drawn = slides.at(now.longValue)
    val busSource = rememberGeoJsonSource(GeoJsonData.JsonString(MapGeoJson.buses(look.svc, look.color, drawn)))
    SymbolLayer(
        id = "bus-on",
        source = busSource,
        iconOpacity = look.opacity,
        filter = feature["id"].asString() eq const(look.openId),
        iconImage = image(look.ring, size = DpSize(40.dp, 40.dp)),
        iconSize = look.size,
        iconRotate = feature["heading"].asNumber(),
        iconRotationAlignment = const(IconRotationAlignment.Map),
        iconOffset = feature["offset"].asDpOffset(),
        iconAllowOverlap = const(true),
        iconIgnorePlacement = const(true),
    )
    SymbolLayer(
        id = BUSES_LAYER,
        source = busSource,
        iconOpacity = look.opacity,
        iconImage = image(look.icon, size = DpSize(27.dp, 27.dp)),
        iconSize = look.size,
        iconRotate = feature["heading"].asNumber(),
        iconRotationAlignment = const(IconRotationAlignment.Map),
        iconOffset = feature["offset"].asDpOffset(),
        iconAllowOverlap = const(true),
        iconIgnorePlacement = const(false),
        hitPadding = 8.dp,
        onClick = { features ->
            features.firstOrNull()?.properties?.get("id")?.toString()?.trim('"')?.let(onOpen)
            ClickResult.Consume
        },
    )
    SymbolLayer(
        id = "bus-heading",
        source = busSource,
        iconOpacity = look.opacity,
        iconImage = image(look.heading, size = DpSize(12.dp, 12.dp)),
        iconSize = look.size,
        iconOffset = feature["offset"].asDpOffset(),
        iconRotate = feature["heading"].asNumber(),
        iconRotationAlignment = const(IconRotationAlignment.Map),
        iconAllowOverlap = const(true),
        iconIgnorePlacement = const(true),
    )
}

@Composable
private fun Pills(campus: CampusMap, selected: String?, onChoose: (String?) -> Unit) {
    FloatingBar {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            for (svc in campus.services) {
                val c = campus.routes[svc]?.color?.color() ?: Color.Gray
                val on = svc == selected
                FilterChip(
                    selected = on,
                    onClick = { onChoose(svc) },
                    label = { Text(svc, fontWeight = FontWeight.SemiBold) },
                    leadingIcon = { Box(Modifier.size(10.dp).background(if (on) inkOn(c) else c, CircleShape)) },
                    shape = CircleShape,
                    colors =
                        FilterChipDefaults.filterChipColors(
                            containerColor = Color.Transparent,
                            labelColor = MaterialTheme.colorScheme.onSurface,
                            selectedContainerColor = c,
                            selectedLabelColor = inkOn(c),
                        ),
                    border = null,
                )
            }
        }
    }
}

@Composable
private fun FloatingBar(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(modifier = modifier, shape = CircleShape, color = MaterialTheme.colorScheme.surface, shadowElevation = 3.dp, content = content)
}

@Composable
private fun BusStatusLine(status: BusStatus, svc: String) {
    val text =
        when (status) {
            BusStatus.Finding -> stringResource(R.string.map_finding_buses, svc)
            is BusStatus.Running ->
                if (status.count == 1) stringResource(R.string.map_one_bus, svc) else stringResource(R.string.map_buses, status.count, svc)
            BusStatus.NoneRunning -> stringResource(R.string.map_no_buses, svc)
            BusStatus.Unavailable -> stringResource(R.string.map_buses_unavailable)
        }
    StatusChip(text)
}

private val CHIP_GAP = 8.dp

@Composable
private fun OneLine(onHeight: (Int) -> Unit) {
    Layout({ Box(Modifier.onSizeChanged { onHeight(it.height) }) { StatusChip(" ") } }) { chips, constraints ->
        chips.forEach { it.measure(constraints.copy(minWidth = 0, minHeight = 0)) }
        layout(0, 0) {}
    }
}

@Composable
private fun StatusChip(text: String, busy: Boolean = false) {
    FloatingBar(Modifier.padding(top = CHIP_GAP)) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (busy) {
                CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 2.dp)
                Spacer(Modifier.size(8.dp))
            }
            Text(
                text,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }
}

internal fun inkOn(c: Color): Color = Color(Ink.on(c.toArgb().toLong() and 0xFFFFFFFFL))

@Composable
private fun SvcTag(svc: String, color: Color, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(7.dp), color = color) {
        val said = stringResource(R.string.a11y_bus, svc)
        Text(
            svc,
            color = inkOn(color),
            fontWeight = FontWeight.Bold,
            style = MaterialTheme.typography.labelLarge,
            modifier = Modifier.semantics { contentDescription = said }.padding(horizontal = 8.dp, vertical = 3.dp).widthIn(min = 24.dp),
        )
    }
}

@Composable
private fun MapSheetFrame(
    paneName: String,
    focusKey: Any,
    title: String,
    sub: String?,
    onClose: () -> Unit,
    lead: @Composable () -> Unit,
    facts: (@Composable () -> Unit)? = null,
    handle: ((Boolean?) -> Boolean)? = null,
    footer: (@Composable RowScope.() -> Unit)? = null,
    body: @Composable ColumnScope.() -> Unit,
) {
    val c = MaterialTheme.colorScheme
    val focus = remember { FocusRequester() }
    var dragged by remember { mutableFloatStateOf(0f) }
    var dragging by remember { mutableStateOf(false) }
    var caught by remember { mutableFloatStateOf(0f) }
    val drag = rememberDraggableState { dragged += it }
    val density = LocalDensity.current
    val dragMin = with(density) { 24.dp.toPx() }
    val closeMin = with(density) { 96.dp.toPx() }
    val flingMin = with(density) { 800.dp.toPx() }
    val lift = with(density) { 22.dp.toPx() }
    val settle = remember { Animatable(0f) }
    var height by remember { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val showing by rememberUpdatedState(focusKey)
    val room = LocalSheetRoom.current
    val rest = LocalSheetRest.current
    val tight = room == null && LocalSheetMax.current - LocalSheetInset.current < SHEET_USABLE
    val y = { (if (dragging) Fling.rubber(dragged, lift) else settle.value).let { if (room != null) it.coerceAtLeast(0f) else it } }
    LaunchedEffect(focusKey) {
        settle.snapTo(0f)
        runCatching { focus.requestFocus() }
    }
    val motion = spring(Spring.DampingRatioNoBouncy, Spring.StiffnessMediumLow, visibilityThreshold = 1f)
    val surface = c.surface
    Surface(
        modifier =
            Modifier.fillMaxWidth()
                .heightIn(max = room ?: LocalSheetMax.current)
                .onSizeChanged { height = it.height }
                .offset { IntOffset(0, y().roundToInt()) }
                .drawWithContent {
                    drawContent()
                    if (y() < 0f) drawRect(surface, Offset(0f, size.height - 1f), Size(size.width, -y() + 1f))
                }
                .semantics { paneTitle = paneName },
        shape = if (room != null) RoundedCornerShape(20.dp) else RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        color = c.surface,
        shadowElevation = 8.dp,
    ) {
        Column(Modifier.padding(bottom = LocalSheetInset.current)) {
            Column(Modifier.weight(1f, fill = false).growingScroll(rest)) {
                Column(
                    Modifier.draggable(
                        drag,
                        Orientation.Vertical,
                        startDragImmediately = settle.isRunning,
                        onDragStarted = {
                            dragged = Fling.unrubber(settle.value, lift)
                            caught = dragged
                            dragging = true
                            settle.stop()
                        },
                        onDragStopped = { velocity ->
                            val d = dragged
                            val moved = d - caught
                            settle.snapTo(Fling.rubber(d, lift))
                            dragging = false
                            dragged = 0f
                            val closing = (d > closeMin && moved > dragMin) || (moved > dragMin && velocity > flingMin)
                            if (closing && handle?.invoke(false) != true) {
                                val mine = focusKey
                                scope.launch {
                                    settle.animateTo(height + lift, motion, initialVelocity = velocity)
                                    if (showing == mine) onClose()
                                }
                            } else {
                                if (moved < -dragMin) handle?.invoke(true)
                                val back = Fling.backSpeed(velocity, d, lift, sqrt(motion.stiffness))
                                scope.launch { settle.animateTo(0f, motion, initialVelocity = back) }
                            }
                        },
                    )
                ) {
                    Box(
                        Modifier.fillMaxWidth()
                            .height(20.dp)
                            .then(if (handle != null) Modifier.clearAndSetSemantics {}.clickable { handle(null) } else Modifier),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(Modifier.size(width = 36.dp, height = 4.dp).background(c.outlineVariant, RoundedCornerShape(2.dp)))
                    }
                    Row(Modifier.padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        lead()
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(
                                title,
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.focusRequester(focus).focusable().semantics { heading() },
                            )
                            sub?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = c.onSurfaceVariant) }
                        }
                        IconButton(onClick = onClose) {
                            Icon(painterResource(R.drawable.ic_close), contentDescription = stringResource(R.string.close))
                        }
                    }
                    if (facts != null) Box(Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp)) { facts() }
                }
                Spacer(Modifier.height(12.dp))
                body()
                if (footer == null) Spacer(Modifier.height(16.dp)) else if (tight) SheetFooter(footer)
            }
            Column(
                Modifier.fillMaxWidth()
                    .onSizeChanged { rest.foot = rest.foot.copy(first = it.height) }
                    .animateContentSize(tween(SHEET_IN_MS, easing = SHEET_EASING))
                    .onSizeChanged { rest.foot = rest.foot.copy(second = it.height) }
            ) {
                if (footer != null && !tight) SheetFooter(footer)
            }
        }
    }
}

@Composable
private fun SheetFooter(content: @Composable RowScope.() -> Unit) {
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Row(
        Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

@Composable
private fun Modifier.growingScroll(rest: SheetRest): Modifier {
    val scroll = rememberScrollState()
    var content by remember { mutableIntStateOf(0) }
    val end by remember { derivedStateOf { maxOf(0, content - scroll.viewportSize) } }
    val past by remember { derivedStateOf { content > 0 && scroll.value > end } }
    LaunchedEffect(past, end) {
        if (past)
            animate(scroll.value.toFloat(), end.toFloat(), animationSpec = tween(SHEET_IN_MS, easing = SHEET_EASING)) { at, _ ->
                scroll.dispatchRawDelta(at - scroll.value)
            }
    }
    return fillMaxWidth()
        .onSizeChanged { rest.rows = rest.rows.copy(first = it.height) }
        .animateContentSize(tween(SHEET_IN_MS, easing = SHEET_EASING))
        .onSizeChanged { rest.rows = rest.rows.copy(second = it.height) }
        .layout { scroller, room ->
            val drawn = scroller.measure(room.copy(minHeight = room.maxHeight))
            layout(drawn.width, minOf(content, drawn.height)) { drawn.place(0, 0) }
        }
        .verticalScroll(scroll)
        .layout { rows, room ->
            val drawn = rows.measure(room.copy(minHeight = 0))
            content = drawn.height
            val held = if (ValueAnimator.areAnimatorsEnabled()) scroll.value else 0
            layout(drawn.width, maxOf(drawn.height, room.minHeight + held)) { drawn.place(0, 0) }
        }
}

@Composable
private fun ColumnScope.FadingRows(
    shown: Boolean,
    fade: FiniteAnimationSpec<Float> = tween(ROWS_FADE_MS),
    rows: @Composable ColumnScope.() -> Unit,
) {
    AnimatedVisibility(
        shown,
        modifier =
            Modifier.layout { list, room ->
                    val drawn = list.measure(room)
                    layout(drawn.width, if (shown) drawn.height else 0) { drawn.place(0, 0) }
                }
                .outOfReach(!shown),
        enter = EnterTransition.None,
        exit = fadeOut(fade),
    ) {
        Column(content = rows)
    }
}

@Composable
private fun SheetTile(color: Color, said: String?, content: @Composable () -> Unit) {
    Box(
        Modifier.size(48.dp)
            .background(color, RoundedCornerShape(12.dp))
            .then(if (said != null) Modifier.semantics { contentDescription = said } else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }
}

@Composable
private fun BusSheet(bus: LiveBus, svc: String, color: Color, campus: CampusMap, actions: MapActions, sheet: MapSheet.Bus) {
    var all by rememberSaveable(bus.id) { mutableStateOf(sheet.all) }
    val hidden = BusStrip.of(bus).more.takeIf { it > 1 } ?: 0
    val strip = BusStrip.of(bus, all = all || hidden == 0)
    val where =
        when {
            bus.at != null -> stringResource(R.string.map_bus_at, bus.at)
            bus.nextStop != null -> stringResource(R.string.map_bus_next, bus.nextStop)
            else -> null
        }
    val title = bus.towards?.let { stringResource(R.string.map_bus_towards, it) } ?: where ?: stringResource(R.string.a11y_bus, svc)
    val sub = if (bus.towards != null) where else null
    var expanded by rememberSaveable(bus.id) { mutableStateOf(sheet.stops) }
    fun stopFor(code: String?): MapStop? = code?.let(campus::stop)
    val open: (MapStop) -> Unit = { actions.showStop(it.code, MapSheet.Bus(bus.id, stops = expanded, all = all)) }
    val stop = stopFor(if (bus.at != null) strip.hereCode else strip.nextCode)
    MapSheetFrame(
        paneName = stringResource(R.string.a11y_bus, svc),
        focusKey = bus.id,
        title = title,
        sub = sub,
        onClose = actions.closeSheet,
        lead = { SvcPill(svc, color) },
        facts = { BusFacts(bus) },
        handle =
            if (strip.any)
                ({ open ->
                    val next = open ?: !expanded
                    (next != expanded).also { expanded = next }
                })
            else null,
        footer =
            stop?.let { s ->
                {
                    LineButton(onClick = { open(s) }, modifier = Modifier.weight(1f)) {
                        Text(stringResource(R.string.map_show_stop, s.name))
                    }
                }
            },
    ) {
        if (strip.any) {
            SectionBand(stringResource(R.string.map_bus_stops_ahead), expanded) { expanded = !expanded }
            FadingRows(expanded) {
                Spacer(Modifier.height(6.dp))
                BusStripList(strip, color, ::stopFor, open)
                if (hidden > 0) {
                    TextButton(onClick = { all = !all }, modifier = Modifier.padding(start = 4.dp)) {
                        Text(if (all) stringResource(R.string.map_show_fewer) else stringResource(R.string.map_show_more_stops, hidden))
                    }
                }
                Spacer(Modifier.height(6.dp))
            }
        }
    }
}

@Composable
private fun SvcPill(svc: String, color: Color) {
    SheetTile(color, stringResource(R.string.a11y_bus, svc)) {
        Text(svc, color = inkOn(color), fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, maxLines = 1)
    }
}

@Composable
private fun BusFacts(bus: LiveBus) {
    val c = MaterialTheme.colorScheme
    val muted = c.onSurfaceVariant
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        bus.plate?.let {
            Surface(shape = RoundedCornerShape(5.dp), border = BorderStroke(1.dp, c.outline), color = Color.Transparent) {
                Text(
                    it,
                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 1.dp),
                    style = MaterialTheme.typography.labelMedium,
                    fontFamily = FontFamily.Monospace,
                    letterSpacing = 0.5.sp,
                    color = muted,
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(8.dp).background(c.outline, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text(
                stringResource(if (bus.moving) R.string.map_bus_moving else R.string.map_bus_stopped),
                style = MaterialTheme.typography.bodyMedium,
                color = muted,
            )
        }
        val crowd =
            when (bus.crowd) {
                "low" -> Triple(1, R.string.buses_seats, goodColor())
                "medium" -> Triple(2, R.string.buses_busy, c.tertiary)
                "high" -> Triple(3, R.string.buses_packed, c.error)
                else -> null
            }
        crowd?.let { (level, word, fill) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(
                    Modifier.clearAndSetSemantics {},
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                    verticalAlignment = Alignment.Bottom,
                ) {
                    for ((i, h) in listOf(6.dp, 10.dp, 14.dp).withIndex()) {
                        Box(
                            Modifier.size(width = 4.dp, height = h)
                                .background(if (i < level) fill else c.outlineVariant, RoundedCornerShape(1.dp))
                        )
                    }
                }
                Spacer(Modifier.width(6.dp))
                Text(stringResource(word), style = MaterialTheme.typography.bodyMedium, color = muted)
            }
        }
    }
}

@Composable
private fun SectionBand(text: String, expanded: Boolean = true, onToggle: (() -> Unit)? = null) {
    val c = MaterialTheme.colorScheme
    val turn by animateFloatAsState(if (expanded) -90f else 90f, label = "chevron")
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = 44.dp)
            .background(c.surfaceContainerHigh)
            .then(
                if (onToggle == null) Modifier.semantics { heading() }
                else
                    Modifier.clickable(role = Role.Button, onClick = onToggle).semantics {
                        if (expanded)
                            collapse {
                                onToggle()
                                true
                            }
                        else
                            expand {
                                onToggle()
                                true
                            }
                    }
            )
            .padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = MaterialTheme.typography.labelLarge, color = c.onSurfaceVariant, modifier = Modifier.weight(1f))
        if (onToggle != null)
            Icon(
                painterResource(R.drawable.ic_chevron),
                contentDescription = null,
                tint = c.onSurfaceVariant,
                modifier = Modifier.rotate(if (rtl) -turn else turn),
            )
    }
}

private enum class StripMark {
    Passed,
    Bus,
    Here,
    Next,
    Ahead,
}

@Composable
private fun BusStripList(strip: BusStrip, color: Color, stopFor: (code: String?) -> MapStop?, onStop: (MapStop) -> Unit) {
    val c = MaterialTheme.colorScheme
    val muted = c.onSurfaceVariant
    Column(Modifier.padding(horizontal = 16.dp)) {
        val openLabel = stringResource(R.string.map_open_stop)
        val rows = buildList {
            strip.passed?.let { add(Triple(StripMark.Passed, it, strip.passedCode)) }
            if (strip.between) add(Triple(StripMark.Bus, null, null)) else add(Triple(StripMark.Here, strip.here, strip.hereCode))
            strip.next?.let { add(Triple(StripMark.Next, it, strip.nextCode)) }
            strip.after.forEachIndexed { j, s -> add(Triple(StripMark.Ahead, s, strip.afterCodes.getOrNull(j))) }
        }
        rows.forEachIndexed { i, (mark, name, code) ->
            val first = i == 0
            val last = i == rows.lastIndex && strip.more == 0
            val said =
                when (mark) {
                    StripMark.Passed -> stringResource(R.string.map_bus_passed)
                    StripMark.Here -> stringResource(R.string.map_bus_here)
                    StripMark.Next -> stringResource(R.string.map_bus_next_tag)
                    else -> null
                }
            val stop = if (name != null && mark != StripMark.Bus) stopFor(code) else null
            val tap = if (stop != null) Modifier.clickable(role = Role.Button, onClickLabel = openLabel) { onStop(stop) } else Modifier
            Row(
                Modifier.fillMaxWidth().height(if (mark == StripMark.Next || mark == StripMark.Here) 44.dp else 40.dp).then(tap).semantics(
                    mergeDescendants = true
                ) {
                    if (said != null) stateDescription = said
                },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                StripRail(color, mark, first, last)
                Spacer(Modifier.width(10.dp))
                when (mark) {
                    StripMark.Bus ->
                        Text(
                            stringResource(R.string.map_bus_on_its_way),
                            style = MaterialTheme.typography.bodyMedium,
                            color = muted,
                            modifier = Modifier.weight(1f),
                        )
                    else ->
                        Text(
                            name.orEmpty(),
                            style =
                                if (mark == StripMark.Next || mark == StripMark.Here) MaterialTheme.typography.titleMedium
                                else MaterialTheme.typography.bodyLarge,
                            fontWeight = if (mark == StripMark.Next || mark == StripMark.Here) FontWeight.Bold else null,
                            color = if (mark == StripMark.Passed) muted.copy(alpha = 0.7f) else c.onSurface,
                            maxLines = 1,
                            modifier = Modifier.weight(1f),
                        )
                }
                if (stop != null)
                    Icon(painterResource(R.drawable.ic_chevron), contentDescription = null, tint = muted, modifier = Modifier.size(18.dp))
            }
        }
        if (strip.more > 0) {
            Row(Modifier.fillMaxWidth().height(16.dp).clearAndSetSemantics {}) {
                StripRail(color, null, first = false, last = true)
            }
        }
    }
}

@Composable
private fun StripRail(color: Color, mark: StripMark?, first: Boolean, last: Boolean) {
    val paper = MaterialTheme.colorScheme.surface
    val been = MaterialTheme.colorScheme.outlineVariant
    Canvas(Modifier.width(20.dp).fillMaxHeight()) {
        val x = size.width / 2
        val y = size.height / 2
        val w = 3.dp.toPx()
        val above = if (mark == StripMark.Passed || mark == StripMark.Bus || mark == StripMark.Here) been else color
        val below = if (mark == StripMark.Passed) been else color
        if (mark == null) {
            if (!first) drawLine(color.copy(alpha = 0.35f), Offset(x, 0f), Offset(x, size.height / 2), w)
            return@Canvas
        }
        if (!first) drawLine(above, Offset(x, 0f), Offset(x, y), w)
        if (!last) drawLine(below, Offset(x, y), Offset(x, size.height), w)
        when (mark) {
            StripMark.Bus,
            StripMark.Here -> {
                drawCircle(paper, 9.dp.toPx(), Offset(x, y))
                drawCircle(color, 7.dp.toPx(), Offset(x, y))
            }
            else -> {
                val r = if (mark == StripMark.Next) 6.dp.toPx() else 4.5.dp.toPx()
                val ring = if (mark == StripMark.Passed) been else color
                drawCircle(paper, r, Offset(x, y))
                drawCircle(ring, r, Offset(x, y), style = Stroke(if (mark == StripMark.Next) 3.dp.toPx() else 2.dp.toPx()))
            }
        }
    }
}

internal class PlacesForMap(
    val savedAs: (code: String) -> String?,
    val full: () -> Boolean,
    val save: (code: String, name: String) -> Unit,
    val remove: (code: String) -> Unit,
)

private const val PEEK_ROWS = 3

@Composable
private fun StopSheet(stop: MapStop, sheet: MapSheet.Stop, ui: MapUi, campus: CampusMap, actions: MapActions) {
    val places = actions.places
    val ctx = LocalContext.current
    val c = MaterialTheme.colorScheme
    var all by remember(stop.code) { mutableStateOf(false) }
    var folded by remember(stop.code) { mutableStateOf(false) }
    val beside = LocalSheetRoom.current != null
    val open = beside || sheet.open
    val foot: @Composable RowScope.() -> Unit = {
        Button(onClick = { actions.goThere(stop.code, stop.name) }, modifier = Modifier.weight(1f)) {
            Text(stringResource(R.string.map_go_there))
        }
        OutlinedIconButton(
            onClick = {
                val uri = "https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lon}&travelmode=walking".toUri()
                runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, uri)) }
            }
        ) {
            Icon(painterResource(R.drawable.ic_walk), contentDescription = stringResource(R.string.map_walking_directions))
        }
        val saved = places.savedAs(stop.code) != null
        val full = !saved && places.full()
        OutlinedIconButton(
            onClick = { if (saved) places.remove(stop.code) else places.save(stop.code, stop.name) },
            enabled = saved || !full,
        ) {
            Icon(
                painterResource(if (saved) R.drawable.ic_star_filled else R.drawable.ic_star),
                contentDescription =
                    stringResource(
                        if (saved) R.string.map_remove_place else if (full) R.string.map_places_full else R.string.map_save_place
                    ),
                tint = if (saved) c.primary else LocalContentColor.current,
            )
        }
    }
    MapSheetFrame(
        paneName = stop.name,
        focusKey = stop.code,
        title = stop.name,
        sub = stop.longName?.takeIf { it != stop.name },
        onClose = actions.closeSheet,
        lead = {
            SheetTile(c.surfaceVariant, null) { Icon(painterResource(R.drawable.ic_pin), contentDescription = null, tint = c.onSurface) }
        },
        handle =
            if (beside) null
            else
                ({ up ->
                    val next = up ?: !sheet.open
                    (next != sheet.open).also { if (it) actions.unfold(next) }
                }),
        footer = foot.takeIf { open || !sheet.line },
    ) {
        if (beside) SectionBand(stringResource(R.string.map_buses_here))
        else UnfoldRow(StopSummary.of(stop, ui.board, ui.selected, sheet.line), sheet, ui, campus) { actions.unfold(!sheet.open) }
        FadingRows(open) {
            StopRows(stop, ui, campus, actions, peek = beside, all, folded) { now ->
                folded = all
                all = now
            }
        }
    }
}

@Composable
private fun UnfoldRow(summary: StopSummary, sheet: MapSheet.Stop, ui: MapUi, campus: CampusMap, onToggle: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Box(
        Modifier.fillMaxWidth()
            .heightIn(min = if (sheet.open) 44.dp else 56.dp)
            .background(if (sheet.open) c.surfaceContainerHigh else c.surface)
            .clickable(role = Role.Button, onClick = onToggle)
            .semantics {
                if (sheet.open)
                    collapse {
                        onToggle()
                        true
                    }
                else
                    expand {
                        onToggle()
                        true
                    }
            },
        contentAlignment = Alignment.CenterStart,
    ) {
        if (sheet.open)
            Row(Modifier.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.map_buses_here),
                    style = MaterialTheme.typography.labelLarge,
                    color = c.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    painterResource(R.drawable.ic_chevron),
                    contentDescription = null,
                    tint = c.onSurfaceVariant,
                    modifier = Modifier.rotate(if (LocalLayoutDirection.current == LayoutDirection.Rtl) 90f else -90f),
                )
            }
        else {
            HorizontalDivider(Modifier.align(Alignment.TopCenter), color = c.outlineVariant)
            FlowRow(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                NextBus(summary, ui, campus)
                Text(
                    if (sheet.line || summary.services < 2) stringResource(R.string.map_show_arrivals)
                    else stringResource(R.string.map_all_services, summary.services),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = c.primary,
                )
            }
        }
    }
}

@Composable
private fun Credit() {
    val c = MaterialTheme.colorScheme
    ExpandingAttributionButton(
        toggleButton = { toggle ->
            IconButton(onClick = toggle, modifier = Modifier.size(CREDIT_BUTTON)) {
                Icon(AttributionDefaults.icon(), contentDescription = AttributionDefaults.contentDescription(), tint = c.onSurface)
            }
        },
        expandedStyle = AttributionDefaults.expandedStyle().copy(containerColor = c.surface, contentColor = c.onSurface),
    )
}

@Composable
private fun NextBus(summary: StopSummary, ui: MapUi, campus: CampusMap) {
    val c = MaterialTheme.colorScheme
    val row = summary.row
    val svc = summary.svc ?: row?.svc
    val ctx = LocalContext.current
    val h12 = remember { hour12(ctx) }
    val stopped = row?.takeIf { !it.running }?.let { Stopped.of(running = false, it.stopped, it.resumesAtMs, ticking()) }
    val words = summary.words(summaryNote(ui), stopped?.lines(h12)?.first)
    Row(
        Modifier.padding(end = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        svc?.let {
            SvcChip(it, row?.color?.let(::parseColor) ?: campus.routes[it]?.color ?: 0xFF8A939CL, paid = row?.paid == true, small = true)
        }
        Text(
            words.shown,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.SemiBold,
            color = if (row == null) c.onSurfaceVariant else c.onSurface,
            modifier = Modifier.semantics { contentDescription = words.said },
        )
    }
}

@Composable internal fun Aged(ui: MapUi, content: @Composable (MapUi) -> Unit) = content(ui.copy(board = aged(ui.board)))

@Composable
private fun aged(board: Board?): Board? {
    val shown = remember(board) { mutableStateOf(board?.aged(ServerClock.now())) }
    LaunchedEffect(board) {
        while (true) {
            delay(1_000)
            shown.value = board?.aged(ServerClock.now())
        }
    }
    return shown.value
}

internal class SummaryWords(val shown: String, val said: String)

internal fun StopSummary.words(note: Int?, stopped: String?): SummaryWords {
    val r = row
    val time =
        when {
            !servedHere -> L.s(R.string.map_not_here)
            r == null -> L.s(note ?: if (svc == null) R.string.map_buses_here else R.string.map_no_times)
            stopped != null -> stopped
            r.etaS == null -> L.s(if (r.quality == "unknown") R.string.buses_no_live_times else R.string.buses_no_time_yet)
            else -> r.eta ?: eta(r.etaS, r.quality)
        }
    val said = r?.etaS?.let { Spoken.eta(it, r.quality) } ?: time
    val to = r?.let { if (it.ends) L.s(R.string.buses_ends_here) else destination(it) }
    return SummaryWords(listOfNotNull(to, time).joinToString(" · "), listOfNotNull(to, said).joinToString(L.s(R.string.clause_sep)))
}

internal fun summaryNote(ui: MapUi): Int? = if (ui.boardFailed || ui.boardError) R.string.pull_failed else boardNote(ui)

internal fun boardNote(ui: MapUi): Int? {
    val board = ui.board
    return when {
        ui.boardFailed -> R.string.map_times_need_connection
        ui.boardError -> R.string.map_times_failed
        board == null -> R.string.refreshing
        board.rows.isEmpty() -> if (board.available) R.string.no_buses_due else R.string.map_no_times
        else -> null
    }
}

@Composable
private fun ColumnScope.StopRows(
    stop: MapStop,
    ui: MapUi,
    campus: CampusMap,
    actions: MapActions,
    peek: Boolean,
    all: Boolean,
    folded: Boolean,
    onAll: (Boolean) -> Unit,
) {
    val c = MaterialTheme.colorScheme
    val board = ui.board
    val note = boardNote(ui)
    if (note != null || board == null) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(note ?: R.string.refreshing), color = c.onSurfaceVariant)
            if (note != R.string.refreshing) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (svc in stop.services) SvcTag(svc, campus.routes[svc]?.color?.color() ?: Color.Gray) {
                        if (ui.selected != svc) actions.choose(svc)
                    }
                }
            }
        }
    } else {
        val rows = runningFirst(board.rows)
        val more = if (peek) rows.size - PEEK_ROWS else 0
        val colors = remember(campus) { campus.routes.mapValues { it.value.color } }
        val part: @Composable (List<BoardRow>, Boolean) -> Unit = { some, dividerFirst ->
            BoardRows(
                some,
                colors,
                compact = true,
                dividerFirst = dividerFirst,
                clickLabel = { stringResource(R.string.on_the_map, it) },
                picked = Picked(ui.selected),
            ) {
                actions.choose(if (ui.selected == it.svc) null else it.svc)
            }
        }
        part(if (more > 1) rows.take(PEEK_ROWS) else rows, false)
        if (more > 1) {
            val button = Modifier.padding(start = 4.dp)
            val fewer = stringResource(R.string.map_show_fewer)
            FadingRows(all, tween(EXTRA_FADE_MS, easing = SetupMotion.Ease)) {
                part(rows.drop(PEEK_ROWS), true)
                if (!all) {
                    HorizontalDivider(color = c.outlineVariant)
                    TextButton(onClick = {}, modifier = button) { Text(fewer) }
                }
            }
            HorizontalDivider(color = c.outlineVariant)
            val label = remember(all) { Animatable(if (folded && !all) 0f else 1f) }
            LaunchedEffect(label) { label.animateTo(1f, tween(MORE_FADE_MS, delayMillis = MORE_AFTER_MS, easing = SetupMotion.Ease)) }
            TextButton(
                onClick = { onAll(!all) },
                modifier = button,
            ) {
                Text(
                    if (all) fewer else stringResource(R.string.map_show_more, more),
                    modifier = Modifier.graphicsLayer { alpha = label.value },
                )
            }
        }
    }
}

private class RingIcon(private val ink: Color) : Painter() {
    override val intrinsicSize: Size = Size.Unspecified

    override fun DrawScope.onDraw() {
        val stroke = size.minDimension * 2.5f / 40f
        drawCircle(ink, radius = size.minDimension * 16.5f / 40f, style = Stroke(stroke))
    }

    override fun equals(other: Any?) = other is RingIcon && other.ink == ink

    override fun hashCode() = ink.hashCode()
}

private class BusIcon(private val fill: Color, private val ring: Color) : Painter() {
    override val intrinsicSize: Size = Size.Unspecified

    override fun DrawScope.onDraw() {
        val r = size.minDimension / 2
        drawCircle(ring, radius = r)
        drawCircle(fill, radius = r * 22f / 27f)
    }

    override fun equals(other: Any?) = other is BusIcon && other.fill == fill && other.ring == ring

    override fun hashCode() = fill.hashCode() * 31 + ring.hashCode()
}
