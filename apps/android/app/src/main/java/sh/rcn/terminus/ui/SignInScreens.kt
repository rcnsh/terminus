package sh.rcn.terminus.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonColors
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.contentType
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.CODE_LENGTH
import sh.rcn.terminus.DIGITS
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.Lang
import sh.rcn.terminus.R
import sh.rcn.terminus.codeEdit

@Composable
internal fun WelcomeScreen(
    resume: Boolean,
    busy: Boolean,
    message: String?,
    onShown: () -> Unit,
    onStart: () -> Unit,
    onSignIn: () -> Unit,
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
    val signIn = remember { MutableInteractionSource() }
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
                        else stringResource(if (resume) R.string.resume_setup else R.string.get_started)
                    )
                }
                Spacer(Modifier.height(12.dp))
                LineButton(
                    onClick = onSignIn,
                    enabled = !busy,
                    modifier = Modifier.opens(SetupMotion.Open.signIn).pressed(signIn).fillMaxWidth().heightIn(min = 52.dp),
                    interactionSource = signIn,
                ) {
                    Text(stringResource(R.string.sign_in))
                }
                Row(Modifier.opens(SetupMotion.Open.links).padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = onPair, enabled = !busy) { Text(stringResource(R.string.pair_instead)) }
                    TextButton(onClick = { ctx.openWeb("${BuildConfig.LINK_BASE}/privacy") }) {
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

internal fun SignIn?.order(): Int =
    when (this) {
        is SignIn.Waiting -> 1
        is SignIn.Choose -> 2
        else -> 0
    }

private fun stepMoves(d: Int, arrives: Int, leaves: Int): ContentTransform {
    val new = SetupMotion.Step.blocks
    val old = SetupMotion.Step.old
    return ContentTransform(
        fadeIn(tween(new.lasts, new.starts, new.curve)) + slideInHorizontally(tween(new.lasts, new.starts, new.curve)) { d * arrives },
        fadeOut(tween(old.lasts, old.starts, old.curve)) + slideOutHorizontally(tween(old.lasts, old.starts, old.curve)) { -d * leaves },
        sizeTransform = SizeTransform(clip = false) { _, _ -> snap() },
    )
}

@Composable
internal fun SignInScreen(
    state: AccountState,
    adding: Boolean,
    phase: Phase,
    onSend: (String) -> Unit,
    onCode: (String) -> Unit,
    onChoose: (Boolean) -> Unit,
    onDifferentEmail: () -> Unit,
    onEdit: () -> Unit,
    onCancel: () -> Unit,
) {
    val s = state.signIn
    val title =
        when (s) {
            is SignIn.Waiting -> R.string.check_email
            is SignIn.Choose -> R.string.which_setup
            else -> if (adding) R.string.add_email else R.string.sign_in
        }
    val top = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val scroll = rememberScrollState()
    val side = trailing()
    val (arrives, leaves) =
        with(LocalDensity.current) { SetupMotion.Step.BLOCK_SLIDE.dp.roundToPx() to SetupMotion.Step.OLD_SLIDE.dp.roundToPx() }
    Box(Modifier.fillMaxSize().imePadding()) {
        Column(Modifier.fillMaxSize().verticalScroll(scroll)) {
            SkyBand(phase, top) {
                BackHeader(stringResource(title), onCancel)
            }
            Column(
                Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
                    .column()
                    .padding(horizontal = 16.dp)
            ) {
                AnimatedContent(
                    s,
                    transitionSpec = { stepMoves(if (targetState.order() >= initialState.order()) side else -side, arrives, leaves) },
                    contentKey = { it.order() },
                    label = "sign in",
                ) { step ->
                    val here = transition.targetState == EnterExitState.Visible
                    val shown = lastWhile(here, state)
                    Box(Modifier.inert(!here)) {
                        Groups {
                            when (step) {
                                is SignIn.Waiting -> Waiting(step, shown.busy, shown.message, onCode, onDifferentEmail, onEdit)
                                is SignIn.Choose -> Choose(step, shown.busy, shown.message, onChoose)
                                else -> EmailStep(adding, shown.busy, shown.message, onSend, onEdit)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(32.dp))
            }
        }
        StatusStrip(phase, top, scroll)
    }
}

@Composable
private fun Action(text: String, enabled: Boolean, message: String?, onClick: () -> Unit) {
    Column {
        InkButton(text, onClick, Modifier.fillMaxWidth().heightIn(min = 48.dp), enabled = enabled)
        ErrorLine(message, Modifier.padding(start = 4.dp, end = 4.dp, top = 10.dp))
    }
}

internal fun looksLikeEmail(s: String) = Regex("^[^@\\s]+@[^@\\s]+\\.[a-zA-Z]{2,}$").matches(s.trim())

@Composable
private fun EmailStep(adding: Boolean, busy: Boolean, message: String?, onSend: (String) -> Unit, onEdit: () -> Unit) {
    var email by rememberSaveable { mutableStateOf("") }
    val ok = looksLikeEmail(email)
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Group(
        stringResource(R.string.your_email),
        stringResource(if (adding) R.string.add_email_why else R.string.sign_in_why),
    ) {
        OutlinedTextField(
            value = email,
            onValueChange = {
                if (it != email && message != null) onEdit()
                email = it
            },
            label = { Text(stringResource(R.string.email_label)) },
            placeholder = { Text(stringResource(R.string.email_example)) },
            isError = message != null,
            singleLine = true,
            shape = RoundedCornerShape(12.dp),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false, imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { if (ok && !busy) onSend(email) }),
            modifier = Modifier.fillMaxWidth().padding(12.dp).focusRequester(focus).semantics { if (message != null) error(message) },
        )
    }
    Action(stringResource(if (busy) R.string.sending else R.string.email_me_code), ok && !busy, message) { onSend(email) }
}

@Composable
private fun ColumnScope.Waiting(
    s: SignIn.Waiting,
    busy: Boolean,
    message: String?,
    onCode: (String) -> Unit,
    onDifferentEmail: () -> Unit,
    onEdit: () -> Unit,
) {
    var field by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue()) }
    val code = field.text
    Group(stringResource(R.string.code_from_email), stringResource(R.string.code_sent_hint, s.email)) {
        CodeBoxes(
            field,
            onChange = { next ->
                val full = next.text.length == CODE_LENGTH && code.length < CODE_LENGTH
                if (next.text != code && message != null) onEdit()
                field = next
                if (full && !busy) onCode(next.text)
            },
            onDone = { if (code.length == CODE_LENGTH && !busy) onCode(code) },
            modifier = Modifier.padding(12.dp),
        )
    }
    Action(stringResource(if (busy) R.string.checking else R.string.sign_in), code.length == CODE_LENGTH && !busy, message) { onCode(code) }
    Group(stringResource(R.string.other_device_title)) {
        FieldRow(stringResource(R.string.other_device_row), sub = stringResource(DeviceKind.word(R.string.signs_in_itself))) {
            val numberLabel = stringResource(R.string.number_to_choose, s.match.toString())
            Box(
                Modifier.background(MaterialTheme.colorScheme.surfaceContainerHighest, RoundedCornerShape(14.dp))
                    .heightIn(min = 52.dp)
                    .widthIn(min = 64.dp)
                    .padding(horizontal = 12.dp)
                    .semantics { contentDescription = numberLabel },
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    s.match.toString(),
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
        }
    }
    TextButton(
        onClick = onDifferentEmail,
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
        modifier = Modifier.align(Alignment.CenterHorizontally),
    ) {
        Text(stringResource(R.string.different_email))
    }
}

@Composable
private fun CodeBoxes(field: TextFieldValue, onChange: (TextFieldValue) -> Unit, onDone: () -> Unit, modifier: Modifier = Modifier) {
    val c = MaterialTheme.colorScheme
    val focus = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { focus.requestFocus() }
    val label = stringResource(R.string.code_from_email)
    BasicTextField(
        value = field,
        onValueChange = { v ->
            val code = codeEdit(field.text, v.text, DIGITS)
            onChange(if (code == v.text) v.copy(selection = TextRange(code.length)) else TextFieldValue(code, TextRange(code.length)))
        },
        singleLine = true,
        textStyle = TextStyle(color = Color.Transparent),
        cursorBrush = SolidColor(Color.Transparent),
        keyboardOptions =
            KeyboardOptions(
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.NumberPassword,
                imeAction = ImeAction.Done,
            ),
        keyboardActions = KeyboardActions(onDone = { onDone() }),
        modifier =
            modifier
                .fillMaxWidth()
                .focusRequester(focus)
                .onFocusChanged { focused = it.isFocused }
                .semantics {
                    contentDescription = label
                    contentType = ContentType.SmsOtpCode
                },
        decorationBox = { inner ->
            Box {
                Box(Modifier.matchParentSize()) { inner() }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (i in 0 until CODE_LENGTH) {
                        val next = focused && i == minOf(field.text.length, CODE_LENGTH - 1)
                        Box(
                            Modifier.weight(1f)
                                .height(52.dp)
                                .background(c.background, RoundedCornerShape(12.dp))
                                .border(if (next) 2.dp else 1.5.dp, if (next) c.onSurface else c.outlineVariant, RoundedCornerShape(12.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                field.text.getOrNull(i)?.toString().orEmpty(),
                                style = MaterialTheme.typography.headlineSmall,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            }
        },
    )
}

@Composable
private fun Choose(s: SignIn.Choose, busy: Boolean, message: String?, onChoose: (Boolean) -> Unit) {
    val c = MaterialTheme.colorScheme
    Column(Modifier.padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(stringResource(R.string.which_setup_text), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        Hint(stringResource(R.string.which_setup_email, s.email))
    }
    Column {
        SetupChoice(
            stringResource(R.string.keep_account),
            stringResource(DeviceKind.word(R.string.keep_account_hint)),
            ButtonDefaults.buttonColors(containerColor = c.onSurface, contentColor = c.background),
            null,
            !busy,
        ) {
            onChoose(false)
        }
        Spacer(Modifier.height(10.dp))
        SetupChoice(
            stringResource(DeviceKind.word(R.string.keep_phone)),
            stringResource(R.string.keep_phone_hint),
            ButtonDefaults.outlinedButtonColors(contentColor = c.onSurface),
            BorderStroke(1.dp, c.outline),
            !busy,
        ) {
            onChoose(true)
        }
        ErrorLine(message, Modifier.padding(start = 4.dp, end = 4.dp, top = 10.dp))
    }
}

@Composable
private fun SetupChoice(title: String, hint: String, colors: ButtonColors, border: BorderStroke?, enabled: Boolean, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = RoundedCornerShape(18.dp),
        colors = colors,
        border = border,
        contentPadding = PaddingValues(16.dp),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            Text(hint, style = MaterialTheme.typography.bodySmall)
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
