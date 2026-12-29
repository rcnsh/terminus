package sh.rcn.terminus.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.Lang
import sh.rcn.terminus.R

@Composable
internal fun WelcomeScreen(
    resume: Boolean,
    busy: Boolean,
    message: String?,
    onShown: () -> Unit,
    onStart: () -> Unit,
    onPair: () -> Unit,
    onLang: (String) -> Unit,
) {
    val ctx = LocalContext.current
    val bg = MaterialTheme.colorScheme.background
    val side = trailing()
    val words = Modifier.moved { move, ms ->
        if (move is Move.Enter) leave(SetupMotion.Enter.words.at(ms), dx = -side * SetupMotion.Enter.WORDS_SLIDE)
    }
    val start = remember { MutableInteractionSource() }
    val pair = remember { MutableInteractionSource() }
    val moves = LocalMoves.current
    var middle by remember { mutableFloatStateOf(0f) }
    var toMiddle by remember { mutableFloatStateOf(0f) }
    LifecycleStartEffect(Unit) {
        onShown()
        onStopOrDispose { moves.endOpening() }
    }
    LaunchedEffect(message) { if (message != null) moves.endOpening() }
    BoxWithConstraints(
        Modifier.fillMaxSize()
            .onPlaced { middle = it.positionInRoot().y + it.size.height / 2f }
            .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))
    ) {
        val livery = (maxHeight * 0.4f).coerceIn(240.dp, 360.dp)
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(
                Modifier.fillMaxWidth()
                    .moved { move, ms -> if (move is Move.Enter) alpha = 1f - SetupMotion.Enter.language.at(ms) }
                    .opens(SetupMotion.Open.language, rise = 0f)
                    .padding(horizontal = 8.dp),
                horizontalArrangement = Arrangement.End,
            ) {
                LanguageSwitch(onLang)
            }
            Box(Modifier.fillMaxWidth().height(livery)) {
                Livery(
                    Modifier.matchParentSize().moved { move, ms ->
                        if (move is Move.Open) {
                            val open = SetupMotion.Open.livery.at(ms)
                            alpha = if (open > 0f) 1f else 0f
                            transformOrigin = TransformOrigin(0.5f, 1f - (MARK_SIDE / 2 + MARK_HALO).toPx() / size.height)
                            translationY = toMiddle * (1f - SetupMotion.Open.climb.at(ms))
                            scaleX = open
                            scaleY = open
                        }
                    }
                )
                Box(
                    Modifier.align(Alignment.BottomCenter)
                        .onPlaced { toMiddle = middle - it.positionInRoot().y - it.size.height / 2f }
                        .moved { move, ms ->
                            if (move is Move.Open) {
                                alpha = SetupMotion.Open.tile.at(ms)
                                translationY = toMiddle * (1f - SetupMotion.Open.climb.at(ms))
                                scaleX = SetupMotion.Open.markScale(ms)
                                scaleY = scaleX
                            }
                            if (move is Move.Enter)
                                leave(
                                    SetupMotion.Enter.mark.at(ms),
                                    dx = -side * SetupMotion.Enter.MARK_SLIDE,
                                    to = SetupMotion.Enter.MARK_SHRINK,
                                )
                        }
                        .drawBehind {
                            val shown = if (moves.move is Move.Open) SetupMotion.Open.climb.at(moves.ms) else 1f
                            drawRoundRect(bg, cornerRadius = CornerRadius(30.dp.toPx()), alpha = shown)
                        }
                        .padding(MARK_HALO)
                ) {
                    BrandMark(
                        Modifier.size(MARK_SIDE).graphicsLayer {
                            val lifted = if (moves.move is Move.Open) SetupMotion.Open.pole.at(moves.ms) else 1f
                            shadowElevation = 16.dp.toPx() * lifted
                            shape = RoundedCornerShape(24.dp)
                            clip = true
                        }
                    ) {
                        val ms = if (moves.move is Move.Open) moves.ms else MotionClock.REST
                        MarkParts(SetupMotion.Open.pole.at(ms), SetupMotion.Open.flag.at(ms), SetupMotion.Open.dot.at(ms))
                    }
                }
            }
            Box(words.opens(SetupMotion.Open.wordmark).padding(top = 16.dp)) {
                Wordmark(MaterialTheme.typography.displaySmall.copy(fontSize = 46.sp, letterSpacing = (-1).sp))
            }
            Text(
                stringResource(R.string.tagline),
                style = MaterialTheme.typography.titleMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = words.opens(SetupMotion.Open.tagline).padding(horizontal = 40.dp, vertical = 8.dp),
            )
            Row(words.opens(SetupMotion.Open.badges).padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                LIVERY.forEach { (svc, color) -> BusBadge(svc, color, 13.sp, pad = 7.dp) }
            }
            Spacer(Modifier.height(32.dp))
            Spacer(Modifier.weight(1f))
            Column(words.column().padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                ErrorLine(message, Modifier.padding(bottom = 12.dp), LocalTextStyle.current, stays = Alignment.Bottom)
                Button(
                    onClick = onStart,
                    enabled = !busy,
                    modifier = Modifier.opens(SetupMotion.Open.start).pressed(start).fillMaxWidth().heightIn(min = 52.dp),
                    interactionSource = start,
                ) {
                    Text(
                        if (busy) stringResource(R.string.starting)
                        else stringResource(if (resume) R.string.resume_setup else R.string.start)
                    )
                }
                Spacer(Modifier.height(12.dp))
                LineButton(
                    onClick = onPair,
                    enabled = !busy,
                    modifier = Modifier.opens(SetupMotion.Open.pair).pressed(pair).fillMaxWidth().heightIn(min = 52.dp),
                    interactionSource = pair,
                ) {
                    Text(stringResource(R.string.pair_with_code))
                }
                Row(Modifier.opens(SetupMotion.Open.links).padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { ctx.openWeb("${BuildConfig.SITE}/privacy") }) {
                        Text(stringResource(R.string.privacy), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}

private val MARK_SIDE = 92.dp
private val MARK_HALO = 6.dp

internal val LIVERY =
    listOf(
        "A1" to 0xFFD32F2F,
        "A2" to 0xFFD9A000,
        "D1" to 0xFFEC4FA0,
        "D2" to 0xFF8E44C9,
        "K" to 0xFF2B9AD6,
        "R1" to 0xFFF57C1F,
        "R2" to 0xFF34A853,
        "P" to 0xFF8A939C,
    )

@Composable
private fun Livery(modifier: Modifier) {
    val accent = MaterialTheme.colorScheme.primary
    val moves = LocalMoves.current
    val side = trailing()
    Canvas(modifier.clipToBounds()) {
        val move = moves.move
        val ms = moves.ms.takeIf { move is Move.Enter }
        val rise = minOf(size.width * 0.25f, 110.dp.toPx())
        val unit = size.height / 300f
        val left = size.height - 60 * unit + rise / 2
        val stripes = LIVERY.filter { it.first != "P" }.asReversed()
        fun strip(drawn: Int, from: Float, to: Float, color: Color) {
            val pulled =
                if (ms == null) 0f
                else SetupMotion.Enter.stripes.at(ms, SetupMotion.stripeTurn(drawn, stripes.size + 1)) * SetupMotion.Enter.STRIPE_PULL
            if (pulled >= 1f) return
            fun y(x: Float, up: Float) = left - rise * x / size.width - up
            translate(left = -side * pulled * size.width, top = pulled * rise) {
                drawPath(
                    Path().apply {
                        moveTo(0f, y(0f, from))
                        lineTo(size.width, y(size.width, from))
                        lineTo(size.width, y(size.width, to + 1f))
                        lineTo(0f, y(0f, to + 1f))
                        close()
                    },
                    color,
                )
            }
        }
        strip(0, 0f, 6 * unit, accent)
        val stripe = 20 * unit
        var at = 16 * unit
        stripes.forEachIndexed { i, (_, color) ->
            strip(i + 1, at, at + stripe, Color(color))
            at += stripe
        }
    }
}

@Composable
internal fun RestoringScreen(restore: Restore, onAgain: () -> Unit, onLeave: () -> Unit) {
    val failed = restore as? Restore.Failed
    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.Center) {
        Column(
            Modifier.column().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            BrandMark(Modifier.size(MARK_SIDE).clip(RoundedCornerShape(24.dp)))
            Text(
                stringResource(if (failed == null) R.string.restoring else R.string.not_restored),
                style = MaterialTheme.typography.titleLarge,
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = 24.dp).semantics { liveRegion = LiveRegionMode.Polite },
            )
            if (failed == null) CircularProgressIndicator(Modifier.padding(top = 24.dp).size(28.dp))
            ErrorLine(failed?.why, Modifier.padding(top = 8.dp), LocalTextStyle.current.copy(textAlign = TextAlign.Center))
            if (failed != null) {
                Button(onClick = onAgain, modifier = Modifier.padding(top = 24.dp).fillMaxWidth().heightIn(min = 52.dp)) {
                    Text(stringResource(R.string.try_again))
                }
                TextButton(onClick = onLeave, modifier = Modifier.padding(top = 4.dp)) { Text(stringResource(R.string.start_without_it)) }
            }
        }
    }
}

@Composable
private fun LanguageSwitch(onLang: (String) -> Unit) {
    val zh = Lang.current(LocalContext.current) == Lang.ZH
    Row(Modifier.selectableGroup()) {
        for ((lang, name, tag) in listOf(Triple(Lang.EN, "English", "en"), Triple(Lang.ZH, "中文", "zh-Hans"))) {
            val on = (lang == Lang.ZH) == zh
            TextButton(
                onClick = { if (!on) onLang(lang) },
                colors =
                    ButtonDefaults.textButtonColors(
                        contentColor = if (on) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary
                    ),
                modifier = Modifier.semantics { selected = on },
            ) {
                Text(AnnotatedString(name, SpanStyle(localeList = LocaleList(tag))), fontWeight = if (on) FontWeight.SemiBold else null)
            }
        }
    }
}
