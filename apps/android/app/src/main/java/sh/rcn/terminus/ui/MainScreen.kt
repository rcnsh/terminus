package sh.rcn.terminus.ui

import android.Manifest
import androidx.activity.compose.ReportDrawn
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.InputChip
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.BusTimes
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.Lesson
import sh.rcn.terminus.OfflineDay
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.Pull
import sh.rcn.terminus.PullScene
import sh.rcn.terminus.R
import sh.rcn.terminus.Seen
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Target
import sh.rcn.terminus.Wait
import sh.rcn.terminus.contactLine
import sh.rcn.terminus.cut
import sh.rcn.terminus.hour12
import sh.rcn.terminus.soonOnCampus
import sh.rcn.terminus.todayOnCampus
import sh.rcn.terminus.whileCardShows
import sh.rcn.terminus.widget.clock

private fun minuteOfDay(at: Long): Int =
    Instant.ofEpochMilli(ServerClock.toDevice(at)).atZone(ZoneId.systemDefault()).let { it.hour * 60 + it.minute }

internal fun untilNextMinute(now: Long): Long = 60_000 - now % 60_000

@Composable
private fun minutely(): Long {
    val now by
        produceState(ServerClock.now()) {
            while (true) {
                delay(untilNextMinute(ServerClock.now()))
                value = ServerClock.now()
            }
        }
    return now
}

@Composable internal fun skyPhase(minute: Long = minutely()): Phase = phaseAt(minuteOfDay(minute))

@Composable
internal fun MainScreen(
    held: UiState,
    vm: MainViewModel,
    profile: ProfileDoc?,
    nowAgain: SharedFlow<Unit>,
    insets: PaddingValues,
    noticeHeight: Int,
    onChooseStop: (Lesson) -> Unit,
) {
    val ctx = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val location = rememberLocationAsk { vm.load() }
    val minute = minutely()
    val sending by vm.sending.collectAsStateWithLifecycle()
    val now = ServerClock.now()
    val date = OfflineDay.sgtDate(now)
    val undoAt = undoCheckedAt(held.undoEnds())
    val state = remember(held, date, minute, undoAt) { held.withoutEarlierDay(now).withoutLateUndo(now) }
    LaunchedEffect(date, minute) { vm.dayEnded() }
    val shownCard = state.answer ?: state.fadingCard
    val old = oldNow(shownCard)
    val failed = state.updateRequired || state.error != null
    val leaving = skeletonLeaving(waiting = shownCard == null && !failed, came = shownCard != null)
    if (state.answer != null && !leaving) {
        ReportDrawn()
        if (old) WhenDrawn(Seen(Wait.OldCard))
        else {
            NotShown(Seen(Wait.OldCard))
            WhenDrawn(Seen(Wait.FirstCard), Seen(Wait.TabSwitch, Tab.Now.name))
        }
        WhenDrawn(
            Seen(Wait.FreshCard, askedAt = state.askedAt),
            Seen(Wait.TabFresh, Tab.Now.name, state.askedAt),
            Seen(Wait.OnboardingCard, askedAt = state.askedAt),
            Seen(Wait.PlaceCard, askedAt = state.askedAt.takeIf { state.target != Target.Plan }),
        )
        WhenDrawn(Seen(Wait.CardSettled, askedAt = state.settledAt))
    }

    LaunchedEffect(state.generation) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            location.recheck()
            whileCardShows(vm.launch.takeAskedAhead(), load = { waiting -> vm.load(waiting = waiting) }) {
                maxOf(POLL_MS, sh.rcn.terminus.Quiet.waitMs())
            }
        }
    }

    LaunchedEffect(state.generation) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            vm.link.collect { if (it == Link.Back) vm.load(restart = true, waiting = false) }
        }
    }

    val noticeRoom by animateDpAsState(with(LocalDensity.current) { noticeHeight.toDp() }, label = "notice")
    val scroll = rememberScrollState()
    val chips = rememberScrollState()
    var edit by rememberSaveable(state.generation, state.target.end, stateSaver = TripEdit.Saver) { mutableStateOf(TripEdit()) }
    val reveal =
        if (state.revealTarget) {
            var offset by remember(state.target) { mutableStateOf<Int?>(null) }
            val fade = with(LocalDensity.current) { CHIP_FADE.roundToPx() }
            LaunchedEffect(state.target) {
                edit = edit.closed()
                scroll.jumpTo(0)
                chips.jumpTo(snapshotFlow { offset }.filterNotNull().first())
                vm.revealed(state.target)
            }
            Modifier.onPlaced {
                offset = chipOffset(chips.value, chips.viewportSize, fade, it.positionInParent().x.roundToInt(), it.size.width)
            }
        } else Modifier
    LaunchedEffect(nowAgain, state.target) {
        nowAgain.collect {
            edit = edit.closed()
            vm.revealed(state.target)
            launch {
                scroll.jumpTo(0)
                chips.jumpTo(0)
            }
        }
    }
    val sky = rememberSky(scroll, skyPhase(minute))
    LaunchedEffect(sky.drives) { sky.drive() }
    val moves = LocalMoves.current
    val page = MaterialTheme.colorScheme.background
    val shown = sky.end != null
    val light = sky.palette.lightInk
    val wide = windowWidth() == Width.Wide
    val short = windowShort()
    val notices = Widths.notices(LocalWindowHeightDp.current)
    SideEffect { sky.short = short }
    val beside = state.today != Today.None
    NightStatusBar(shown && light, sky.palette.sky[0])
    val noticeCards: @Composable (Modifier) -> Unit = { place ->
        val notice =
            if (state.updateRequired) stringResource(R.string.update_required)
            else state.update?.let { stringResource(R.string.update_out, it) }
        if (notice != null) {
            Card(Modifier.fillMaxWidth().then(place)) {
                Row(
                    Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(notice, modifier = Modifier.weight(1f))
                    TextButton(onClick = { ctx.openUpdate() }) { Text(stringResource(R.string.update)) }
                }
            }
        }
        if (!location.allowed) LocationCard(stringResource(R.string.location_ask), location, place)
    }
    var timing by rememberSaveable(state.generation) { mutableStateOf(false) }
    if (timing) {
        TimeDialog(
            initial = { state.target.arriveByMs?.let(BusTimes::campusMinute) ?: soonOnCampus(ServerClock.now()) ?: 0 },
            onClose = { timing = false },
            allows = { todayOnCampus(it, ServerClock.now()) != null },
        ) { minute ->
            todayOnCampus(minute, ServerClock.now())?.let(vm::arriveBy)
        }
    }
    CompositionLocalProvider(LocalSky provides sky) {
        Box(Modifier.fillMaxSize()) {
            BusPull(
                sky.road.bus?.takeIf { sky.road.stop }?.color,
                scene = { if (sky.short) PullScene(it, Pull.hillSign(it)) else roadScene(it, sky.road) },
                onRefresh = vm::pull,
            ) { pull ->
                Column(
                    Modifier.fillMaxSize()
                        .verticalScroll(scroll)
                        .onGloballyPositioned { sky.contentTop = it.positionInRoot().y }
                        .skyBehind(sky, page, pull, moves)
                        .padding(top = insets.calculateTopPadding(), bottom = insets.calculateBottomPadding() + noticeRoom)
                        .column(Widths.nowColumn(LocalWindowDp.current, beside).dp)
                        .padding(horizontal = 16.dp)
                ) {
                    SkyInk(shown, light) {
                        Column(Modifier.pullLead(pull).skyDrop(sky)) {
                            if (!short) TabHeader(Modifier.skyWords(0)) { HeaderWordmark() }

                            if (notices == Notices.AboveChips) noticeCards(Modifier.skyWords(1).padding(bottom = 12.dp))

                            val inFront = LocalTabInFront.current
                            LaunchedEffect(inFront) { if (!inFront) edit = edit.closed() }
                            val select = { target: Target ->
                                edit = edit.closed()
                                vm.select(target)
                            }
                            val elsewhere: @Composable () -> Unit = {
                                AssistChip(
                                    onClick = { edit = edit.elsewhere(state.target.from) },
                                    label = { Text(stringResource(R.string.elsewhere)) },
                                    leadingIcon = {
                                        Icon(
                                            painterResource(R.drawable.ic_search),
                                            contentDescription = null,
                                            Modifier.size(AssistChipDefaults.IconSize),
                                        )
                                    },
                                )
                            }
                            val searchInRow = LocalDensity.current.fontScale >= SEARCH_IN_ROW_SCALE
                            Row(
                                Modifier.skyWords(1).then(if (short) Modifier.heightIn(min = 56.dp) else Modifier),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(Modifier.weight(1f).fadeEnd(chips).horizontalScroll(chips)) {
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        if (short)
                                            Box(Modifier.align(Alignment.CenterVertically).padding(end = 8.dp)) {
                                                Wordmark(MaterialTheme.typography.titleLarge)
                                            }
                                        FilterChip(
                                            selected = state.target == Target.Plan,
                                            modifier = if (state.target == Target.Plan) reveal else Modifier,
                                            onClick = { select(Target.Plan) },
                                            label = { Text(stringResource(R.string.chip_next)) },
                                            colors = chosenChip(),
                                        )
                                        for (p in state.places) {
                                            val target = Target.SavedPlace(p.key)
                                            val selected = state.target.end == target
                                            FilterChip(
                                                selected = selected,
                                                onClick = { select(target) },
                                                label = { Text(p.label) },
                                                colors = chosenChip(),
                                                modifier = (if (selected) reveal else Modifier).fadesIn(leaving),
                                            )
                                        }
                                        for (d in state.added) {
                                            val code = d.id.removePrefix("stop:")
                                            val selected = (state.target.end as? Target.Code)?.code == code
                                            AddedChip(
                                                label = d.label,
                                                selected = selected,
                                                modifier = if (selected) reveal else Modifier,
                                                onClick = { select(Target.Code(code, d.label)) },
                                                onRemove = { vm.removeAdded(d) },
                                            )
                                        }
                                        if (searchInRow) elsewhere()
                                    }
                                }
                                if (!searchInRow) {
                                    Spacer(Modifier.width(8.dp))
                                    elsewhere()
                                }
                            }
                            val searched = state.target != Target.Plan && state.paired
                            if (searched || (edit.open && edit.choosingTo)) {
                                TripRow(
                                    state,
                                    edit.startShown(state.target.from),
                                    onFrom = { edit = edit.tapFrom(state.target.from) },
                                    withTime = searched && !edit.open,
                                    canArriveBy = soonOnCampus(now) != null,
                                    onTime = { timing = true },
                                    onClearTime = { vm.arriveBy(null) },
                                )
                            }
                            AnimatedVisibility(
                                edit.open,
                                enter =
                                    expandVertically(tween(SEARCH_IN_MS, easing = SEARCH_EASING), Alignment.Top) +
                                        fadeIn(tween(SEARCH_IN_MS)),
                                exit =
                                    shrinkVertically(tween(SEARCH_OUT_MS, easing = SEARCH_EASING), Alignment.Top) +
                                        fadeOut(tween(SEARCH_OUT_MS)),
                            ) {
                                Search(state, vm, profile, edit) { edit = it }
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))

                    val follows = cardFade(leaving)
                    val card: @Composable () -> Unit = {
                        val fading = state.fadingCard != null
                        CompositionLocalProvider(LocalCardFade provides cardFade(fading || leaving)) {
                            Box(Modifier.outOfReach(fading || leaving).fillMaxWidth().heightIn(min = 180.dp)) {
                                val offline = state.target == Target.Plan && state.paired && state.error != null && !state.loading
                                OfflinePlanOr(offline, shownCard.takeIf { !leaving }, state.day) {
                                    AnswerCard(
                                        withoutUndoIn(
                                            shownCard.takeIf { !leaving },
                                            state.removed.map { it.item.key }.toSet() + state.undone(),
                                        ),
                                        old,
                                        failed = failed,
                                        vm::signal,
                                        busy = sending,
                                        onPlace = { vm.select(Target.SavedPlace(it)) },
                                        onChooseStop = onChooseStop,
                                        coming = shownCard.takeIf { leaving },
                                    )
                                }
                            }
                        }
                        CompositionLocalProvider(LocalCardFade provides follows) {
                            if (notices == Notices.UnderCard) noticeCards(Modifier.nowPart(AFTER_CARD).padding(top = 12.dp))
                        }
                    }
                    val footerRow: @Composable () -> Unit = {
                        val footer =
                            listOfNotNull(
                                    state.error,
                                    state.fetchedAt?.let { stringResource(R.string.updated_at, clock(ctx, it)) },
                                    if (state.finding) stringResource(R.string.finding_you) else null,
                                )
                                .joinToString(" · ")
                        val refreshing = stringResource(R.string.refreshing)
                        val small = MaterialTheme.typography.bodySmall
                        val muted = MaterialTheme.colorScheme.onSurfaceVariant
                        Row(
                            Modifier.nowPart(AFTER_CARD + 1).fillMaxWidth().padding(top = 8.dp).heightIn(min = 20.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (state.loading || state.finding) {
                                CircularProgressIndicator(
                                    Modifier.size(12.dp).semantics { contentDescription = refreshing },
                                    strokeWidth = 2.dp,
                                )
                                Spacer(Modifier.width(8.dp))
                            }
                            val failed = state.error != null
                            Text(
                                footer,
                                style = small,
                                color = muted,
                                modifier = Modifier.weight(1f, fill = false).semantics { if (failed) liveRegion = LiveRegionMode.Polite },
                            )
                            if (state.answer != null) {
                                if (footer.isNotEmpty()) Text(" · ", style = small, color = muted)
                                var reporting by remember { mutableStateOf<String?>(null) }
                                var reportingLine by remember { mutableStateOf("") }
                                var reportingFromNus by remember { mutableStateOf(false) }
                                var reportingReasons by remember { mutableStateOf<List<String>?>(null) }
                                var opened by remember { mutableStateOf(false) }
                                Text(
                                    stringResource(R.string.is_this_wrong),
                                    style = small.copy(textDecoration = TextDecoration.Underline),
                                    color = muted,
                                    modifier =
                                        Modifier.clickable(role = Role.Button) {
                                                reporting = state.rawAnswers[state.target]
                                                reportingLine = state.answer?.card?.line ?: state.answer?.label ?: ""
                                                reportingFromNus = state.answer?.card?.fromNus == true
                                                reportingReasons = state.answer?.card?.reasons
                                                opened = true
                                                vm.reportOpened()
                                            }
                                            .heightIn(min = 48.dp)
                                            .wrapContentHeight()
                                            .padding(horizontal = 4.dp),
                                )
                                if (opened) {
                                    ReportSheet(
                                        line = reportingLine,
                                        fromNus = reportingFromNus,
                                        reasons = reportReasons(reportingReasons),
                                        sending = state.reportSending,
                                        sent = state.reportSent,
                                        failure = state.reportResult,
                                        onSend = { reason, note, contact ->
                                            vm.report(reason, note, contact, reporting, BuildConfig.VERSION_NAME)
                                        },
                                        onDismiss = { opened = false },
                                    )
                                }
                            }
                        }
                    }
                    val today: @Composable () -> Unit = {
                        state.day?.let { day ->
                            val old = todayOldNow(state.dayAt, state.nextAnswer)
                            Box(Modifier.nowPart(AFTER_CARD + 1)) {
                                DayTimeline(day, old, state.removed, vm::removeFromToday, vm::undoSkip, onChooseStop)
                            }
                        }
                    }
                    when {
                        !wide -> {
                            card()
                            CompositionLocalProvider(LocalCardFade provides follows) {
                                if (state.target == Target.Plan) today()
                                footerRow()
                            }
                        }
                        beside ->
                            BesideToday(
                                sky,
                                card,
                                {
                                    when (state.today) {
                                        Today.Rows -> today()
                                        Today.Waiting -> Box(Modifier.nowPart(AFTER_CARD + 1)) { TodayToCome() }
                                        Today.Blank,
                                        Today.None -> {}
                                    }
                                },
                                footerRow,
                            )
                        else -> {
                            card()
                            footerRow()
                        }
                    }

                    Spacer(Modifier.height(24.dp))
                }
            }
            StatusStrip(sky, insets.calculateTopPadding(), scroll)
        }
    }
}

@Composable
private fun undoCheckedAt(ends: List<Long>): Long {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var at by remember { mutableLongStateOf(ServerClock.now()) }
    LaunchedEffect(ends, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            at = ServerClock.now()
            while (true) {
                val next = ends.filter { it > at }.minOrNull() ?: break
                delay((next - at).coerceIn(50, 60_000))
                at = ServerClock.now()
            }
        }
    }
    return at
}

@Composable
private fun BesideToday(sky: SkyState, card: @Composable () -> Unit, today: @Composable () -> Unit, footer: @Composable () -> Unit) {
    var top by remember { mutableFloatStateOf(0f) }
    val density = LocalDensity.current
    Row(Modifier.fillMaxWidth().onGloballyPositioned { top = it.positionInRoot().y }, horizontalArrangement = Arrangement.spacedBy(32.dp)) {
        Column(Modifier.weight(1f)) { card() }
        val below = with(density) { ((sky.groundBottom ?: top) - top).coerceAtLeast(0f).toDp() }
        Column(Modifier.weight(1f).padding(top = below)) {
            today()
            footer()
        }
    }
}

@Composable
internal fun NotifyToggle(
    title: String,
    hint: String,
    on: Boolean,
    onChange: (Boolean) -> Unit,
    openSettings: () -> Unit,
    inCard: Boolean = false,
    channel: String? = null,
) {
    val ctx = LocalContext.current
    var refused by rememberSaveable { mutableStateOf(false) }
    val ask =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            val ok = LeaveAlerts.canNotify(ctx, channel)
            refused = !ok
            if (ok) onChange(true)
        }
    ToggleLine(title, hint, on, inCard) { want ->
        when {
            !want -> onChange(false)
            LeaveAlerts.canNotify(ctx, channel) -> onChange(true)
            LeaveAlerts.needsPermission(ctx) -> @Suppress("InlinedApi") ask.launch(Manifest.permission.POST_NOTIFICATIONS)
            else -> refused = true
        }
    }
    if (refused && !on) Refused(stringResource(R.string.notifications_off), openSettings, inCard)
}

@Composable
private fun ToggleLine(title: String, hint: String, on: Boolean, inCard: Boolean, onValueChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .toggleable(value = on, role = Role.Switch, onValueChange = onValueChange)
            .padding(horizontal = if (inCard) 16.dp else 0.dp, vertical = if (inCard) 10.dp else 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title)
            Text(
                hint,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked = on, onCheckedChange = null)
    }
}

@Composable
internal fun Refused(text: String, openSettings: () -> Unit, inCard: Boolean) {
    Text(
        text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = if (inCard) 16.dp else 0.dp),
    )
    TextButton(onClick = openSettings, modifier = Modifier.padding(horizontal = if (inCard) 4.dp else 0.dp)) {
        Text(stringResource(R.string.open_settings))
    }
}

private val REPORT_REASONS =
    listOf(
        "never-came" to R.string.report_never_came,
        "times-off" to R.string.report_times_off,
        "wrong-stop" to R.string.report_wrong_stop,
        "walk-longer" to R.string.report_walk_longer,
        "wrong-class" to R.string.report_wrong_class,
    )

internal fun reportReasons(fits: List<String>?): List<Pair<String, Int>> =
    if (fits == null) REPORT_REASONS else REPORT_REASONS.filter { it.first in fits }

private val NUS_REASONS = setOf("never-came", "times-off")

private enum class ReportPage {
    Form,
    Sent,
}

private const val SENT_OUT_MS = 90
private const val SENT_IN_MS = 210
private const val TICK_MS = 250

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun ReportSheet(
    line: String,
    fromNus: Boolean,
    reasons: List<Pair<String, Int>>,
    sending: Boolean,
    sent: Boolean,
    failure: String?,
    onSend: (String?, String, String) -> Unit,
    onDismiss: () -> Unit,
) {
    var reason by rememberSaveable { mutableStateOf<String?>(null) }
    var note by rememberSaveable { mutableStateOf("") }
    var contact by rememberSaveable { mutableStateOf("") }
    val aboutNus = fromNus && reason in NUS_REASONS
    val colors = MaterialTheme.colorScheme
    val wide = Modifier.fillMaxWidth().heightIn(min = 52.dp)
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val scope = rememberCoroutineScope()
    val close: () -> Unit = { scope.launch { sheet.hide() }.invokeOnCompletion { if (!sheet.isVisible) onDismiss() } }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheet,
        sheetMaxWidth = Widths.sheetMax(LocalWindowDp.current).dp,
    ) {
        Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 20.dp).verticalScroll(rememberScrollState())) {
            AnimatedContent(
                targetState = if (sent) ReportPage.Sent else ReportPage.Form,
                transitionSpec = {
                    fadeIn(tween(SENT_IN_MS, SENT_OUT_MS)) togetherWith
                        fadeOut(tween(SENT_OUT_MS)) using
                        SizeTransform(clip = false) { _, _ -> tween(SENT_IN_MS, SENT_OUT_MS, SEARCH_EASING) }
                },
                label = "report",
            ) { page ->
                Column(Modifier.fillMaxWidth()) {
                    when (page) {
                        ReportPage.Sent -> {
                            val tick by
                                transition.animateFloat({ tween(TICK_MS, SENT_OUT_MS, SEARCH_EASING) }, label = "tick") {
                                    if (it == EnterExitState.Visible) 1f else 0.9f
                                }
                            val good = if (colors.surface.luminance() < 0.5f) GoodDark else GoodLight
                            Box(
                                Modifier.align(Alignment.CenterHorizontally)
                                    .scale(tick)
                                    .size(56.dp)
                                    .clip(CircleShape)
                                    .background(good.copy(alpha = 0.18f)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    painterResource(R.drawable.ic_check),
                                    contentDescription = null,
                                    tint = good,
                                    modifier = Modifier.size(30.dp),
                                )
                            }
                            Spacer(Modifier.height(14.dp))
                            Text(
                                stringResource(R.string.report_sent_title),
                                style = MaterialTheme.typography.titleLarge,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
                            )
                            Spacer(Modifier.height(20.dp))
                            FilledTonalButton(onClick = close, modifier = wide) { Text(stringResource(R.string.done)) }
                        }
                        ReportPage.Form -> {
                            Text(stringResource(R.string.report_title), style = MaterialTheme.typography.titleLarge)
                            if (line.isNotEmpty()) {
                                Spacer(Modifier.height(14.dp))
                                Row(
                                    Modifier.fillMaxWidth()
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(colors.surfaceVariant)
                                        .height(IntrinsicSize.Min)
                                        .padding(12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(Modifier.width(4.dp).fillMaxHeight().clip(RoundedCornerShape(2.dp)).background(colors.primary))
                                    Spacer(Modifier.width(10.dp))
                                    Text(line, style = MaterialTheme.typography.titleSmall)
                                }
                            }
                            if (reasons.isNotEmpty()) {
                                Spacer(Modifier.height(16.dp))
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    reasons.forEach { (key, label) ->
                                        val on = reason == key
                                        FilterChip(
                                            selected = on,
                                            onClick = { reason = if (on) null else key },
                                            label = { Text(stringResource(label)) },
                                            colors = chosenChip(),
                                            border =
                                                FilterChipDefaults.filterChipBorder(
                                                    enabled = true,
                                                    selected = on,
                                                    borderColor = colors.outline,
                                                ),
                                        )
                                    }
                                }
                            }
                            Box(Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite }) {
                                androidx.compose.animation.AnimatedVisibility(aboutNus, enter = unfold, exit = foldAway) {
                                    Column(
                                        Modifier.padding(top = 12.dp)
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(12.dp))
                                            .background(colors.primaryContainer)
                                            .padding(12.dp)
                                            .semantics(mergeDescendants = true) {}
                                    ) {
                                        Text(
                                            stringResource(R.string.report_nus_title),
                                            style = MaterialTheme.typography.titleSmall,
                                            color = colors.onSurface,
                                        )
                                        Spacer(Modifier.height(4.dp))
                                        Text(
                                            stringResource(R.string.report_nus_body),
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = colors.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                            Spacer(Modifier.height(if (reasons.isEmpty()) 12.dp else 8.dp))
                            val noteLabel = stringResource(R.string.report_note)
                            TextField(
                                value = note,
                                onValueChange = { note = it.cut(1000) },
                                placeholder = { Text(stringResource(R.string.report_placeholder)) },
                                minLines = 3,
                                maxLines = 6,
                                shape = RoundedCornerShape(12.dp),
                                colors = bareField(),
                                modifier = Modifier.fillMaxWidth().semantics { contentDescription = noteLabel },
                            )
                            Spacer(Modifier.height(12.dp))
                            TextField(
                                value = contact,
                                onValueChange = { contact = contactLine(it) },
                                label = { Text(stringResource(R.string.contact_line)) },
                                singleLine = true,
                                shape = RoundedCornerShape(12.dp),
                                colors = bareField(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            failure?.let {
                                Spacer(Modifier.height(8.dp))
                                Text(
                                    it,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.error,
                                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                                )
                            }
                            Spacer(Modifier.height(16.dp))
                            Button(
                                onClick = { onSend(reason, note, contact) },
                                enabled = !sent && !sending && (reason != null || note.isNotBlank()),
                                modifier = wide,
                            ) {
                                Text(
                                    stringResource(
                                        when {
                                            sending -> R.string.sending
                                            aboutNus -> R.string.send_anyway
                                            else -> R.string.send
                                        }
                                    )
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun bareField() =
    TextFieldDefaults.colors(
        focusedIndicatorColor = Color.Transparent,
        unfocusedIndicatorColor = Color.Transparent,
        disabledIndicatorColor = Color.Transparent,
    )

@Composable
private fun chosenChip() =
    MaterialTheme.colorScheme.let {
        FilterChipDefaults.filterChipColors(
            labelColor = it.onSurface,
            selectedContainerColor = it.onSurface,
            selectedLabelColor = it.background,
        )
    }

@Composable
@OptIn(ExperimentalLayoutApi::class)
private fun TripRow(
    state: UiState,
    start: Target.End?,
    onFrom: () -> Unit,
    withTime: Boolean,
    canArriveBy: Boolean,
    onTime: () -> Unit,
    onClearTime: () -> Unit,
) {
    val from = start?.let(state::labelOf) ?: state.automaticStart
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        AssistChip(
            onClick = onFrom,
            label = {
                Text(
                    if (from == null) stringResource(R.string.choose_start) else stringResource(R.string.from_start, from),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            },
            leadingIcon = {
                Icon(painterResource(R.drawable.ic_pin), contentDescription = null, Modifier.size(AssistChipDefaults.IconSize))
            },
        )
        val by = state.target.arriveByMs
        when {
            !withTime -> {}
            by != null ->
                AddedChip(
                    label = stringResource(R.string.arrive_by_time, minuteClock(BusTimes.campusMinute(by), hour12(LocalContext.current))),
                    selected = false,
                    onClick = onTime,
                    onRemove = onClearTime,
                    remove = stringResource(R.string.clear_arrive_by),
                )
            canArriveBy -> AssistChip(onClick = onTime, label = { Text(stringResource(R.string.arrive_by_unset)) })
        }
    }
}

@Composable
private fun AddedChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    onRemove: () -> Unit,
    modifier: Modifier = Modifier,
    remove: String = stringResource(R.string.remove_tab, label),
) {
    InputChip(
        selected = selected,
        onClick = onClick,
        label = { Text(label) },
        colors =
            MaterialTheme.colorScheme.let {
                InputChipDefaults.inputChipColors(
                    selectedContainerColor = it.onSurface,
                    selectedLabelColor = it.background,
                    selectedTrailingIconColor = it.background,
                )
            },
        trailingIcon = {
            Icon(
                painterResource(R.drawable.ic_close),
                contentDescription = remove,
                modifier =
                    Modifier.size(32.dp)
                        .clip(CircleShape)
                        .clickable(onClickLabel = remove, role = Role.Button, onClick = onRemove)
                        .padding(7.dp),
            )
        },
        modifier =
            modifier.semantics {
                customActions =
                    listOf(
                        CustomAccessibilityAction(remove) {
                            onRemove()
                            true
                        }
                    )
            },
    )
}

private const val SEARCH_IN_ROW_SCALE = 1.5f
private const val SEARCH_IN_MS = 200
private const val SEARCH_OUT_MS = 150
private val SEARCH_EASING = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)

private const val AFTER_CARD = 5

internal const val CARD_OUT_MS = 90
private const val CARD_IN_MS = 210

@Composable
private fun cardFade(fading: Boolean): State<Float> {
    val last = remember { Kept<Float?>(null) }
    val fade = remember(fading) { Animatable(last.value?.takeIf { fading } ?: if (last.value == null) 1f else 0f) }
    LaunchedEffect(fade) {
        fade.animateTo(if (fading) 0f else 1f, tween(if (fading) CARD_OUT_MS else CARD_IN_MS, easing = SetupMotion.Out)) {
            last.value = value
        }
        last.value = fade.value
    }
    return fade.asState()
}

@Composable
private fun Modifier.fadesIn(on: Boolean): Modifier {
    val fade = remember { Animatable(if (on) 0f else 1f) }
    LaunchedEffect(Unit) { fade.animateTo(1f, tween(CARD_IN_MS, delayMillis = CARD_OUT_MS, easing = SetupMotion.Out)) }
    return graphicsLayer { alpha = fade.value }
}

private suspend fun ScrollState.jumpTo(offset: Int) {
    scroll(MutatePriority.PreventUserInput) { scrollBy((offset - value).toFloat()) }
}

private val CHIP_FADE = 32.dp

private fun Modifier.fadeEnd(scroll: ScrollState): Modifier =
    graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
        drawContent()
        if (scroll.canScrollForward) {
            val w = CHIP_FADE.toPx()
            drawRect(
                Brush.horizontalGradient(listOf(Color.Black, Color.Transparent), startX = size.width - w, endX = size.width),
                topLeft = Offset(size.width - w, 0f),
                blendMode = BlendMode.DstIn,
            )
        }
    }
