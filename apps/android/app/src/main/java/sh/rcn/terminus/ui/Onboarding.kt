package sh.rcn.terminus.ui

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import sh.rcn.terminus.Campus
import sh.rcn.terminus.ImportResult
import sh.rcn.terminus.L
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.Leaving
import sh.rcn.terminus.NUSMODS_TIMETABLE
import sh.rcn.terminus.NewAccount
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.Residence
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.Seen
import sh.rcn.terminus.TimetableClass
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits
import sh.rcn.terminus.dayShort
import sh.rcn.terminus.hour12

private const val STEPS = 3

internal fun stepForShare(step: Int, link: String?) = if (link != null) 1 else step

internal fun offersSkip(step: Int, loaded: Boolean, leaving: Leaving?) = step < STEPS - 1 || !loaded || leaving == Leaving.SKIP

@Composable
internal fun OnboardingScreen(state: AccountState, account: AccountViewModel, main: MainViewModel, pairError: String?, canPause: Boolean) {
    val c = MaterialTheme.colorScheme
    val moves = LocalMoves.current
    val still = LocalStill.current
    val leaves = LocalLeaves.current
    var step by rememberSaveable { mutableIntStateOf(state.setupStep.coerceIn(0, STEPS - 1)) }
    LaunchedEffect(step) { account.stepShown(step) }
    val taps = remember { StepTaps() }
    val go = { to: Int ->
        if (to != step) {
            moves.start(if (still) null else Move.Step(step, to))
            step = to
            taps.stepChanged(SystemClock.uptimeMillis())
        }
    }
    LaunchedEffect(Unit) { if (state.profile == null) account.refresh() }
    val leave = { from: Leaving ->
        if (state.leaving == null) {
            Waits.left()
            Waits.begin(Wait.OnboardingCard)
            account.finishSetup(from, main::afterSetup)
        }
    }
    val late = leavingLate(state.leaving)
    LaunchedEffect(state.sharedLink) { go(stepForShare(step, state.sharedLink)) }
    val back: () -> Unit = {
        account.saveNow()
        if (step > 0) go(step - 1) else if (canPause) account.pauseSetup()
    }
    BackHandler(enabled = (step > 0 || canPause) && !leaves) { if (state.leaving == null) back() }

    WhenDrawn(Seen(Wait.StartTapFrame))
    if (step != 0) NotShown(Seen(Wait.StartTap))
    WhenDrawn(Seen(Wait.OnboardingStep, detail = "$step"))
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            StepLine(step, Modifier.weight(1f))
            val busy = late == Leaving.SKIP
            val offered = offersSkip(step, state.profile != null, state.leaving)
            val shown by animateFloatAsState(if (offered) 1f else 0f, if (still) snap() else tween(170), label = "skip")
            TextButton(
                onClick = { leave(Leaving.SKIP) },
                enabled = offered && late == null,
                colors =
                    when {
                        busy -> ButtonDefaults.textButtonColors(disabledContentColor = c.onSurface)
                        !offered -> ButtonDefaults.textButtonColors(disabledContentColor = c.primary)
                        else -> ButtonDefaults.textButtonColors()
                    },
                modifier =
                    Modifier.graphicsLayer { alpha = shown }
                        .moved { move, ms -> if (move is Move.Enter) alpha = SetupMotion.Enter.skip.at(ms) }
                        .then(if (offered) Modifier else Modifier.clearAndSetSemantics {}),
            ) {
                if (busy) Starting() else Text(stringResource(R.string.skip_setup))
            }
        }
        if (state.accountLate)
            Text(
                stringResource(R.string.still_making_account),
                style = MaterialTheme.typography.bodySmall,
                color = c.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 6.dp).semantics { liveRegion = LiveRegionMode.Polite },
            )
        if (pairError != null)
            Text(
                pairError,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(vertical = 6.dp).semantics { liveRegion = LiveRegionMode.Assertive },
            )
        val profile = state.profile
        if (profile == null) {
            if (state.message == null && step == 0) {
                Column(Modifier.weight(1f).fillMaxWidth().padding(top = 12.dp)) {
                    Title(stringResource(R.string.where_live), stringResource(R.string.home_saved))
                    HomePickerSkeleton()
                }
                if (canPause) TextButton(onClick = back) { Text(stringResource(R.string.back)) }
                return@Column
            }
            Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) {
                if (state.message == null) CircularProgressIndicator()
                else
                    Text(
                        state.message,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Assertive },
                    )
            }
            if (canPause) TextButton(onClick = back) { Text(stringResource(R.string.back)) }
            if (state.message != null) Button(onClick = account::refresh) { Text(stringResource(R.string.try_again)) }
            return@Column
        }
        val next: () -> Unit = {
            main.forgetPairError()
            if (step + 1 >= STEPS) leave(Leaving.LAST_BUTTON)
            else {
                account.saveNow()
                go(step + 1)
                Waits.begin(Wait.OnboardingStep, detail = "$step")
            }
        }
        val bar = remember { mutableStateOf<StepBar?>(null) }
        val old = moves.leavingStep?.takeIf { it != step && !leaves }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            for (at in listOfNotNull(old, step)) key(at) {
                val live = at == step
                val show = { shown: StepBar -> if (live) bar.value = shown }
                CompositionLocalProvider(LocalLeaves provides (leaves || !live)) {
                    Box(Modifier.fillMaxSize().stepLeaves(!live).inert(!live)) {
                        when (at) {
                            0 -> HomeStep(profile, state, account, next, back.takeIf { canPause }, show)
                            1 -> TimetableStep(state, account, next, back, show)
                            else -> PermissionsStep(state, account, main, next, back, show)
                        }
                    }
                }
            }
        }
        StepButtons(state.leaving, late, bar, taps)
    }
}

@Composable
private fun leavingLate(leaving: Leaving?): Leaving? {
    val leaves = LocalLeaves.current
    var late by remember { mutableStateOf<Leaving?>(null) }
    LaunchedEffect(leaving, leaves) {
        if (leaves) return@LaunchedEffect
        if (leaving != null) delay(SHOW_AFTER_MS)
        late = leaving
    }
    return late
}

@Composable private fun Starting() = Text(stringResource(R.string.starting), Modifier.semantics { liveRegion = LiveRegionMode.Polite })

@Composable
private fun StepLine(step: Int, modifier: Modifier = Modifier) {
    val names = listOf(R.string.step_home, R.string.step_classes, R.string.step_alerts)
    val c = MaterialTheme.colorScheme
    val moves = LocalMoves.current
    val side = trailing()
    val said = stringResource(R.string.step_of, step + 1, STEPS)
    Box(modifier.semantics(mergeDescendants = true) { contentDescription = said }) {
        Canvas(Modifier.matchParentSize()) {
            val move = moves.move
            val ms = moves.ms
            val enters = move is Move.Enter
            val cell = size.width / STEPS
            val y = 9.dp.toPx()
            fun x(i: Float) = if (side > 0) cell * i + cell / 2 else size.width - cell * i - cell / 2
            val at = if (move is Move.Step) SetupMotion.lineAt(move, ms) else step.toFloat()
            val drawn = if (enters) SetupMotion.Enter.track.at(ms) else 1f
            val last = (STEPS - 1).toFloat()
            if (drawn > 0f) drawLine(c.outlineVariant, Offset(x(0f), y), Offset(x(last * drawn), y), 4.dp.toPx(), StrokeCap.Round)
            if (at > 0f && drawn > 0f)
                drawLine(c.primary, Offset(x(0f), y), Offset(x(minOf(at, last * drawn)), y), 4.dp.toPx(), StrokeCap.Round)
            for (i in 0 until STEPS) {
                val grown = if (enters && i != step) SetupMotion.Enter.stops.at(ms, SetupMotion.stopTurn(i, step)) else 1f
                if (enters && i == step || grown <= 0f) continue
                val size = SetupMotion.Enter.STOP_FROM + (1f - SetupMotion.Enter.STOP_FROM) * grown
                val stop = Offset(x(i.toFloat()), y)
                val passed = SetupMotion.passed(i, step, move, ms)
                if (passed < 1f) {
                    drawCircle(c.background, 6.dp.toPx() * size, stop, alpha = grown)
                    drawCircle(c.outline, 4.5.dp.toPx() * size, stop, alpha = grown, style = Stroke(3.dp.toPx() * size))
                }
                if (passed > 0f) drawCircle(c.primary, 6.dp.toPx() * size, stop, alpha = grown * passed)
            }
            val marker = if (enters) SetupMotion.Enter.marker.at(ms) else 1f
            if (marker > 0f) {
                val size = SetupMotion.Enter.STOP_FROM + (1f - SetupMotion.Enter.STOP_FROM) * marker
                val stop = Offset(x(at), y)
                drawCircle(c.background, 8.dp.toPx() * size, stop, alpha = marker)
                drawCircle(c.primary, 6.5.dp.toPx() * size, stop, alpha = marker, style = Stroke(5.dp.toPx() * size))
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 24.dp)) {
            val style = MaterialTheme.typography.labelSmall.merge(fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
            names.forEachIndexed { i, name ->
                BasicText(
                    stringResource(name),
                    style = style,
                    color = { lerp(c.onSurfaceVariant, c.onSurface, SetupMotion.named(i, step, moves.move, moves.ms)) },
                    maxLines = 1,
                    modifier = Modifier.weight(1f).moved { move, ms -> if (move is Move.Enter) alpha = SetupMotion.Enter.names.at(ms, i) },
                )
            }
        }
    }
}

internal class StepBar(val label: NextLabel, val next: () -> Unit, val back: (() -> Unit)?, val enabled: Boolean = true)

@Composable
private fun StepError(said: String) =
    Text(
        said,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.stepBlock(SetupMotion.LAST_BLOCK).padding(top = 12.dp).semantics { liveRegion = LiveRegionMode.Assertive },
    )

@Composable
private fun StepPage(state: AccountState, account: AccountViewModel, content: @Composable ColumnScope.() -> Unit) {
    val failed = state.newAccount as? NewAccount.Failed
    val scroll = rememberScrollState()
    var waited by remember { mutableStateOf(false) }
    LaunchedEffect(state.leaving) {
        val stayed = waited && state.leaving == null && failed != null
        waited = state.leaving != null
        if (stayed) {
            withFrameNanos {}
            scroll.animateScrollTo(Int.MAX_VALUE)
        }
    }
    Column(
        Modifier.fillMaxSize()
            .outOfUse(state.leaving != null, dimmed = leavingLate(state.leaving) != null)
            .verticalScroll(scroll)
            .padding(top = 12.dp)
    ) {
        content()
        for (said in listOfNotNull(state.message, (state.saveNote as? SaveNote.NotSaved)?.why, failed?.why)) StepError(said)
        if (failed != null) {
            val ctx = LocalContext.current
            Button(
                onClick = { if (failed.outdated) ctx.openUpdate() else account.tryAgain() },
                modifier = Modifier.stepBlock(SetupMotion.LAST_BLOCK).padding(top = 8.dp),
            ) {
                Text(stringResource(if (failed.outdated) R.string.update else R.string.try_again))
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
private fun StepButtons(leaving: Leaving?, late: Leaving?, shown: State<StepBar?>, taps: StepTaps) {
    val bar = shown.value ?: return
    val busy = late == Leaving.LAST_BUTTON
    val c = MaterialTheme.colorScheme
    val filled by
        animateFloatAsState(
            if (bar.label.filled) 1f else 0f,
            tween(SetupMotion.Step.LOOK_MS, easing = SetupMotion.Ease),
            label = "look",
        )
    val back =
        animateFloatAsState(if (bar.back != null) 1f else 0f, tween(SetupMotion.Step.BACK_MS, easing = SetupMotion.Out), label = "back")
    val backLeaves by remember { derivedStateOf { back.value > 0f } }
    val press = remember { MutableInteractionSource() }
    Row(
        Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 16.dp).moved { move, ms ->
            if (move is Move.Enter) arrive(SetupMotion.Enter.buttons.at(ms), dy = SetupMotion.Enter.BUTTONS_RISE)
        },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (bar.back != null || backLeaves)
            Box(Modifier.slidIn(back, 8.dp).inert(bar.back == null)) {
                TextButton(
                    onClick = { if (taps.taken(SystemClock.uptimeMillis())) bar.back?.invoke() },
                    modifier = Modifier.outOfUse(leaving != null, dimmed = late != null),
                ) {
                    Text(stringResource(R.string.back))
                }
            }
        Button(
            onClick = { if (leaving == null && taps.taken(SystemClock.uptimeMillis())) bar.next() },
            enabled = (bar.enabled || bar.label == NextLabel.Later) && !busy,
            modifier =
                Modifier.weight(1f).pressed(press).heightIn(min = 52.dp).outOfUse(leaving == Leaving.SKIP, dimmed = late == Leaving.SKIP),
            colors =
                ButtonDefaults.buttonColors(
                    containerColor = c.primary.copy(alpha = filled),
                    contentColor = lerp(c.onSurface, c.onPrimary, filled),
                    disabledContentColor = if (busy) c.onSurface else Color.Unspecified,
                ),
            border = if (filled < 1f) BorderStroke(1.dp, c.outline.copy(alpha = 1f - filled)) else null,
            interactionSource = press,
        ) {
            AnimatedContent(
                targetState = bar.label.takeIf { !busy },
                transitionSpec = {
                    fadeIn(tween(SetupMotion.Step.LOOK_MS, easing = SetupMotion.Ease))
                        .togetherWith(fadeOut(tween(SetupMotion.Step.LOOK_MS, easing = SetupMotion.Ease)))
                        .using(null)
                },
                contentAlignment = Alignment.Center,
                label = "next",
            ) { label ->
                when (label) {
                    null -> Starting()
                    NextLabel.Later -> Text(stringResource(R.string.later))
                    NextLabel.Import -> Text(stringResource(R.string.import_action))
                    NextLabel.Importing -> Text(stringResource(R.string.importing))
                    NextLabel.Continue -> Text(stringResource(R.string.continue_))
                    NextLabel.Start -> Text(stringResource(R.string.start_using))
                }
            }
        }
    }
}

private fun Modifier.slidIn(shown: State<Float>, gap: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints.copy(minWidth = 0))
    val full = placeable.width + gap.roundToPx()
    val width = (full * shown.value).roundToInt()
    layout(width, placeable.height) { placeable.placeRelativeWithLayer(width - full, 0) { alpha = shown.value } }
}

@Composable
private fun Title(text: String, sub: String? = null) {
    val focus = remember { FocusRequester() }
    val leaves = LocalLeaves.current
    LaunchedEffect(text, leaves) { if (!leaves) runCatching { focus.requestFocus() } }
    Text(
        text,
        style = MaterialTheme.typography.headlineMedium,
        fontWeight = FontWeight.Bold,
        modifier = Modifier.stepBlock(0).focusRequester(focus).focusable().semantics { heading() },
    )
    if (sub != null) {
        Spacer(Modifier.height(6.dp))
        Text(sub, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.stepBlock(1))
    }
    Spacer(Modifier.height(18.dp))
}

@Composable
private fun HomeStep(
    profile: ProfileDoc,
    state: AccountState,
    account: AccountViewModel,
    next: () -> Unit,
    back: (() -> Unit)?,
    show: (StepBar) -> Unit,
) {
    show(StepBar(NextLabel.of(0, STEPS, chosen = profile.homeStops.isNotEmpty()), next, back))
    StepPage(state, account) {
        Title(stringResource(R.string.where_live), stringResource(R.string.home_saved))
        val campus = state.campus
        if (campus == null) HomePickerSkeleton()
        else {
            BoxWithConstraints(Modifier.fillMaxWidth()) {
                val room = maxWidth
                Column { HomePicker(profile, campus, account, room) }
            }
            WhenDrawn(Seen(Wait.StartTap))
        }
    }
}

@Composable
private fun HomePickerSkeleton() {
    val c = MaterialTheme.colorScheme
    Skeleton(stringResource(R.string.checking), Modifier.stepBlock(2)) {
        TextBar(MaterialTheme.typography.labelMedium, Modifier.padding(bottom = 8.dp), width = 110.dp)
        TwoColumns((0 until 6).toList()) { i, mod ->
            Column(
                mod.heightIn(min = 64.dp)
                    .border(1.dp, c.outlineVariant, RoundedCornerShape(16.dp))
                    .padding(horizontal = 13.dp, vertical = 11.dp)
            ) {
                TextBar(MaterialTheme.typography.titleSmall, fraction = barFraction(i))
                TextBar(MaterialTheme.typography.bodySmall, fraction = barFraction(i, 1) + 0.2f)
            }
        }
    }
}

@Composable
internal fun residenceHeadings(residences: List<Residence>): Map<Int, String> {
    val common = residences.count { it.common }
    if (common == 0) return emptyMap()
    return mapOf(0 to stringResource(R.string.most_common), common to stringResource(R.string.other_residences))
}

private const val FEW_RESIDENCES = 4
private const val ADDED = 3
private const val MORE = "more"
private const val OFF = "off"

@Composable
internal fun HomePicker(profile: ProfileDoc, campus: Campus, account: AccountViewModel, room: Dp) {
    val pick = rememberHomePick(account)
    val stops = profile.homeStops
    val residence = campus.residenceOf(profile)
    var offCampus by rememberSaveable { mutableStateOf(stops.isNotEmpty() && residence == null) }
    var all by rememberSaveable { mutableStateOf(false) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val more = risesOn(all, SetupMotion.Inside.tiles.ends(campus.residences.size), rises = all)
    val picksStop = offCampus || (residence == null && stops.isNotEmpty())
    val asked = risesOn(picksStop, SetupMotion.Inside.added.ends(), rises = picksStop)
    val added = risesOn(stops, SetupMotion.Inside.added.ends(ADDED))

    val (common, others) = campus.residences.partition { it.common }
    val columns = residenceColumns(campus, room)
    val few = others.size > FEW_RESIDENCES + 1 && !all
    val shown =
        if (!few) others
        else if (columns == 1) listOfNotNull(residence?.takeUnless { it.common })
        else
            others.take(FEW_RESIDENCES).let {
                if (residence != null && !residence.common && residence !in it) it.dropLast(1) + residence else it
            }
    val tile: @Composable (Residence, Modifier) -> Unit = { r, mod ->
        ChoiceTile(
            residence == r && !offCampus,
            {
                offCampus = false
                pick.residence(r)
            },
            mod,
        ) {
            Text(r.name, style = residenceName())
            val stop = r.stops.firstOrNull()?.let(campus::stopName)
            val walk = stringResource(R.string.min_walk, r.walkMin)
            Text(
                walkLine(stop, unbroken(walk)),
                Modifier.semantics { contentDescription = walkLine(stop, walk) },
                style = MaterialTheme.typography.bodySmall,
                color = muted,
            )
        }
    }
    if (common.isNotEmpty()) {
        Label(stringResource(R.string.most_common), Modifier.stepBlock(2).padding(bottom = 8.dp))
        TwoColumns(common, Modifier.stepBlock(2), columns = columns, cell = tile)
        Label(stringResource(R.string.elsewhere), Modifier.stepBlock(3).padding(top = 18.dp, bottom = 8.dp))
    }
    val cells = shown + listOfNotNull(if (few) MORE else null, OFF)
    TwoColumns(cells, Modifier.stepBlock(if (common.isEmpty()) 2 else 3), columns = columns) { cell, place ->
        val turn = cells.indexOf(cell) - FEW_RESIDENCES
        val mod = if (turn < 0) place else place.rises(more, SetupMotion.Inside.tiles, turn, SetupMotion.Inside.TILES_RISE)
        when (cell) {
            is Residence -> tile(cell, mod)
            MORE ->
                ChoiceTile(false, { all = true }, mod) {
                    Text(
                        stringResource(R.string.all_residences, campus.residences.size),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            else ->
                ChoiceTile(picksStop, { offCampus = true }, mod) {
                    Text(stringResource(R.string.off_campus), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                }
        }
    }
    if (picksStop) {
        Spacer(Modifier.height(16.dp))
        Column(Modifier.stepBlock(4).rises(asked, SetupMotion.Inside.added, dy = SetupMotion.Inside.ADDED_RISE)) {
            HomeStopField(campus, stops.firstOrNull(), pick)
            NearestStop(campus, pick)
            HomeStopSheet(campus, stops.firstOrNull(), pick)
        }
    }
    if (stops.isNotEmpty()) {
        val block = Modifier.stepBlock(5)
        val rise = { turn: Int -> block.rises(added, SetupMotion.Inside.added, turn, SetupMotion.Inside.ADDED_RISE) }
        Label(stringResource(R.string.your_stops_heading), rise(0).padding(top = 22.dp, bottom = 8.dp))
        TwoColumns(stops, rise(1), gap = SIGN_GAP, columns = signColumns(stops.map(campus::stopName), room)) { code, mod ->
            val s = campus.stop(code)
            StopSign(s?.name ?: code, mod) {
                ServiceBadges(s?.services.orEmpty(), campus.colors, Modifier.padding(horizontal = 11.dp, vertical = 10.dp))
            }
        }
        Row(rise(2).fillMaxWidth().padding(top = 18.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.home_walk), modifier = Modifier.weight(1f))
            LineButton(
                onClick = { account.edit(inARun = true) { it.homeWalkMin = profile.homeWalkMin - 1 } },
                enabled = profile.homeWalkMin > profile.limits.homeWalkMin.first,
                modifier = Modifier.semantics { contentDescription = L.s(R.string.walk_one_less) },
            ) {
                Text("−")
            }
            Text(stringResource(R.string.n_min, profile.homeWalkMin), modifier = Modifier.padding(horizontal = 12.dp))
            LineButton(
                onClick = { account.edit(inARun = true) { it.homeWalkMin = profile.homeWalkMin + 1 } },
                enabled = profile.homeWalkMin < profile.limits.homeWalkMin.last,
                modifier = Modifier.semantics { contentDescription = L.s(R.string.walk_one_more) },
            ) {
                Text("+")
            }
        }
        Hint(stringResource(R.string.home_walk_hint), rise(2).padding(top = 4.dp))
    }
}

@Composable
private fun TimetableStep(state: AccountState, account: AccountViewModel, next: () -> Unit, back: () -> Unit, show: (StepBar) -> Unit) {
    var link by rememberSaveable(state.sharedLink) { mutableStateOf(state.sharedLink ?: state.profile?.share.orEmpty()) }
    val pending = link.isNotBlank() && link.trim() != state.profile?.share
    val classes = state.profile?.let { it.trips + it.manual }.orEmpty()
    val added = risesOn(classes, SetupMotion.Inside.added.ends(1 + classes.size))
    show(
        StepBar(
            NextLabel.timetable(state.importing, pending, chosen = state.profile?.share != null || classes.isNotEmpty()),
            next = { if (pending) account.import(link) else next() },
            back = back,
            enabled = !state.importing,
        )
    )
    val leaves = LocalLeaves.current
    LaunchedEffect(state.importError, leaves) { if (state.importError != null && !leaves) account.importErrorSeen() }
    StepPage(state, account) {
        Title(stringResource(R.string.your_timetable), stringResource(R.string.your_timetable_sub))
        LinkField(state, link, Modifier.stepBlock(2).fillMaxWidth()) { link = it }
        Hint(stringResource(R.string.nusmods_hint), Modifier.stepBlock(3).padding(top = 4.dp))
        Box(Modifier.stepBlock(3).padding(top = 8.dp)) { OpenNusmods() }
        state.importError?.let {
            StepError(it)
            if (pending) TextButton(onClick = next) { Text(stringResource(R.string.later)) }
        }
        if (state.timetableSaved) {
            Column(Modifier.stepBlock(4).rises(added, SetupMotion.Inside.added, dy = SetupMotion.Inside.ADDED_RISE).padding(top = 8.dp)) {
                Text(importedText(state.imported))
                ImportNotices(state.imported)
            }
        }
        Week(classes, state.campus, added)
    }
}

@Composable
private fun Week(classes: List<TimetableClass>, campus: Campus?, added: MotionClock) {
    if (classes.isEmpty()) return
    val h12 = hour12(LocalContext.current)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val days = classes.sortedWith(compareBy({ (it.day + 6) % 7 }, { it.arriveByMin })).groupBy { it.day }
    Column(Modifier.stepBlock(4).padding(top = 18.dp)) {
        for ((row, entry) in days.entries.withIndex()) {
            val (day, list) = entry
            val rise = Modifier.rises(added, SetupMotion.Inside.added, 1 + row, SetupMotion.Inside.ADDED_RISE)
            HorizontalDivider(rise, color = MaterialTheme.colorScheme.outlineVariant)
            Row(rise.padding(vertical = 10.dp)) {
                Text(
                    dayShort(day),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    color = muted,
                    softWrap = false,
                    modifier = Modifier.widthIn(min = 52.dp).padding(top = 2.dp, end = 4.dp),
                )
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (t in list) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                minuteClock(t.arriveByMin, h12),
                                style = MaterialTheme.typography.bodySmall,
                                color = muted,
                                modifier = Modifier.widthIn(min = 64.dp).padding(end = 6.dp),
                            )
                            BesideOrUnder(
                                label = {
                                    Column {
                                        Text(t.label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                                        if (t.venue.isNotEmpty() && t.venue !in t.label)
                                            Text(t.venue, style = MaterialTheme.typography.bodySmall, color = muted)
                                    }
                                },
                                value = { StopChip(campus?.placeName(t.to) ?: t.to) },
                                modifier = Modifier.weight(1f),
                                of = t,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun StopChip(name: String) {
    Text(
        name,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.surface,
        modifier =
            Modifier.background(MaterialTheme.colorScheme.onSurface, RoundedCornerShape(7.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

@Composable
internal fun unplacedCount(n: Int) = if (n == 1) stringResource(R.string.unplaced_one) else stringResource(R.string.unplaced_n, n)

@Composable
internal fun importedText(r: ImportResult?) =
    when (r?.classes ?: 0) {
        0 -> stringResource(R.string.timetable_saved)
        1 -> stringResource(R.string.imported_one, r?.term.orEmpty())
        else -> stringResource(R.string.imported_n, r?.classes ?: 0, r?.term.orEmpty())
    }

@Composable
internal fun ImportNotices(r: ImportResult?) {
    if (r == null) return
    if (r.outsideNetwork > 0) Hint(stringResource(R.string.outside_network, r.outsideNetwork))
    if (r.dropped > 0) Hint(stringResource(R.string.timetable_full))
    if (r.missing.isNotEmpty()) Hint(stringResource(R.string.nusmods_missing, r.missing.joinToString(stringResource(R.string.list_sep))))
}

@Composable
private fun TimetableSaved(state: AccountState, modifier: Modifier) {
    Column(modifier.padding(top = 24.dp)) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Row(Modifier.padding(top = 18.dp)) {
            Icon(painterResource(R.drawable.ic_check), contentDescription = null, tint = goodColor(), modifier = Modifier.size(20.dp))
            Column(Modifier.padding(start = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(R.string.timetable_saved), style = MaterialTheme.typography.titleSmall)
                if (state.unplaced.isNotEmpty()) {
                    Hint(unplacedCount(state.unplaced.size))
                    Hint(stringResource(R.string.venues_later))
                }
                ImportNotices(state.imported)
            }
        }
    }
}

@Composable
internal fun LinkField(state: AccountState, link: String, modifier: Modifier, onLink: (String) -> Unit) {
    val focus = LocalFocusManager.current
    LaunchedEffect(state.importing) { if (state.importing) focus.clearFocus() }
    OutlinedTextField(
        value = link,
        onValueChange = onLink,
        readOnly = state.importing,
        label = { Text(stringResource(R.string.nusmods_link)) },
        placeholder = { Text("https://nusmods.com/timetable/sem-1/share?…") },
        singleLine = true,
        modifier = modifier,
    )
}

@Composable
private fun OpenNusmods() {
    val ctx = LocalContext.current
    val press = remember { MutableInteractionSource() }
    OutlinedButton(
        onClick = { ctx.openWeb(NUSMODS_TIMETABLE) },
        modifier = Modifier.pressed(press),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.onBackground),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        contentPadding = PaddingValues(start = 20.dp, top = 8.dp, end = 16.dp, bottom = 8.dp),
        interactionSource = press,
    ) {
        Text(stringResource(R.string.open_nusmods))
        Icon(painterResource(R.drawable.ic_open), contentDescription = null, modifier = Modifier.padding(start = 8.dp).size(18.dp))
    }
}

@Composable
private fun PermissionsStep(
    state: AccountState,
    account: AccountViewModel,
    main: MainViewModel,
    next: () -> Unit,
    back: () -> Unit,
    show: (StepBar) -> Unit,
) {
    val ctx = LocalContext.current
    val mainState by main.state.collectAsStateWithLifecycle()
    val location = rememberLocationAsk {}
    val roughly = location.allowed && !location.precise
    var exact by remember { mutableStateOf(LeaveAlerts.canBeExact(ctx)) }
    val needsExact = rememberSaveable { !exact }
    LookAgain {
        location.recheck()
        exact = LeaveAlerts.canBeExact(ctx)
    }
    val notify = rememberNotifyAsk(state.generation) { main.setLeaveAlerts(true) }
    val notifyBlocked = notify.access(LeaveAlerts.CHANNEL).blocked
    val reminds = LeaveAlerts.CHANNEL in mainState.working
    val rows =
        listOfNotNull(
            PermissionItem(
                title = stringResource(R.string.notify_leave),
                hint = stringResource(R.string.notify_leave_short),
                done = reminds,
                ask = stringResource(if (notifyBlocked) R.string.open_settings else R.string.turn_on),
                openSettings = { notify.openSettings(LeaveAlerts.CHANNEL) }.takeIf { notify.offersSettings },
            ) {
                notify.turn(LeaveAlerts.CHANNEL)
                if (notifyBlocked && notify.access(LeaveAlerts.CHANNEL).blocked) notify.openSettings(LeaveAlerts.CHANNEL)
            },
            if (reminds && needsExact)
                PermissionItem(title = stringResource(R.string.on_time_title), done = exact, ask = stringResource(R.string.allow)) {
                    runCatching { ctx.startActivity(LeaveAlerts.exactAlarmSettings(ctx)) }
                }
            else null,
            PermissionItem(
                title = stringResource(R.string.location_title),
                hint =
                    stringResource(
                        when {
                            !roughly -> R.string.location_text
                            state.profile?.homeStops.isNullOrEmpty() -> R.string.location_approximate_no_home
                            else -> R.string.location_approximate_text
                        }
                    ),
                done = location.precise,
                partly = stringResource(R.string.location_approximate).takeIf { roughly },
                ask = stringResource(if (location.blocked) R.string.open_settings else R.string.continue_),
                openSettings = location.openSettings.takeIf { location.offersSettings },
            ) {
                if (location.blocked) location.openSettings() else location.ask()
            },
        )
    show(StepBar(NextLabel.of(STEPS - 1, STEPS, chosen = true), next, back))
    StepPage(state, account) {
        Title(stringResource(R.string.last_things))
        Box(Modifier.stepBlock(1)) {
            PermissionRows(rows)
        }
        if (state.timetableSaved) TimetableSaved(state, Modifier.stepBlock(2))
    }
}

private val BUTTON_GAP = 8.dp

private class PermissionItem(
    val title: String,
    val done: Boolean,
    val ask: String,
    val hint: String? = null,
    val partly: String? = null,
    val openSettings: (() -> Unit)? = null,
    val onAsk: () -> Unit,
)

@Composable
private fun PermissionRows(rows: List<PermissionItem>) {
    val density = LocalDensity.current
    val fit = remember(density) { ValueFit() }
    val measurer = rememberTextMeasurer()
    val (name, value) = MaterialTheme.typography.bodyLarge to MaterialTheme.typography.labelLarge
    val direction = LocalLayoutDirection.current
    val sides = { padding: PaddingValues -> with(density) { 2 * padding.calculateLeftPadding(direction).roundToPx() } }
    val settings = stringResource(R.string.open_settings)
    val also = measurer.measure(settings, value).size.width + sides(ButtonDefaults.TextButtonContentPadding)
    val between = with(density) { BUTTON_GAP.roundToPx() }
    val widths = rows.map {
        val said = if (it.done) "✓ ${stringResource(R.string.on_)}" else it.partly ?: it.ask
        val style = if (it.done) value.copy(fontWeight = FontWeight.Bold) else value
        val asks = !it.done && it.partly == null
        val first = measurer.measure(said, style).size.width + if (asks) sides(ButtonDefaults.ContentPadding) else 0
        val second = if (asks && it.openSettings != null) between + also else 0
        RowWidths(measurer.measure(it.title, name).size.width, first + second)
    }
    Group(null) {
        for (row in rows) key(row.title) {
            if (row !== rows.first()) RowDivider()
            PermissionRow(row, SharedFit(fit, widths))
        }
    }
}

@Composable
private fun PermissionRow(row: PermissionItem, fit: SharedFit) {
    val title = row.title
    val done = row.done
    val partly = row.partly
    val turned = risesOn(done, SetupMotion.Inside.on.ends(), rises = done)
    val press = remember { MutableInteractionSource() }
    BesideOrUnder(
        label = { Text(title, style = MaterialTheme.typography.bodyLarge) },
        sub = { row.hint?.let { Hint(it) } },
        valueLast = !done && partly == null,
        shared = fit,
        modifier = Modifier.fillMaxWidth().heightIn(min = 68.dp).padding(horizontal = 16.dp, vertical = 10.dp),
        value = {
            if (done)
                Text(
                    "✓ ${stringResource(R.string.on_)}",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    color = goodColor(),
                    modifier =
                        Modifier.rises(turned, SetupMotion.Inside.on, from = SetupMotion.Inside.ON_FROM).semantics {
                            liveRegion = LiveRegionMode.Polite
                        },
                )
            else if (partly != null)
                Text(
                    partly,
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            else
                FlowRow(horizontalArrangement = Arrangement.spacedBy(BUTTON_GAP)) {
                    Button(onClick = row.onAsk, modifier = Modifier.pressed(press), interactionSource = press) {
                        Text(row.ask, Modifier.clearAndSetSemantics { contentDescription = "${row.ask}, $title" })
                    }
                    row.openSettings?.let { ActionAbout(stringResource(R.string.open_settings), title, it) }
                }
        },
    )
}
