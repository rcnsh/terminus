package sh.rcn.terminus.ui

import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.FastOutLinearInEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.FirstLaunch
import sh.rcn.terminus.L
import sh.rcn.terminus.Lang
import sh.rcn.terminus.R
import sh.rcn.terminus.RemovedPlace
import sh.rcn.terminus.Seen
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Store
import sh.rcn.terminus.Target
import sh.rcn.terminus.Timings
import sh.rcn.terminus.Wait
import sh.rcn.terminus.Waits
import sh.rcn.terminus.cut
import sh.rcn.terminus.nusmodsLink
import sh.rcn.terminus.terminusPrefs

class MainActivity : ComponentActivity() {
    private val vm: MainViewModel by viewModels()
    private val account: AccountViewModel by viewModels()
    private val map: MapViewModel by viewModels()
    private val buses: BusesViewModel by viewModels()

    override fun attachBaseContext(base: Context) = super.attachBaseContext(Lang.wrap(base))

    private var linkTab by mutableStateOf<Tab?>(null)
    private var firstLaunch = false

    private var shown: Configuration? = null

    private var createdAt: Long? = null
    private var recreated = false
    private var onCard = false

    override fun onCreate(savedInstanceState: Bundle?) {
        Timings.inFront.entered()
        createdAt = SystemClock.uptimeMillis()
        recreated = savedInstanceState != null
        super.onCreate(savedInstanceState)
        keepUpright(resources.configuration)
        enableEdgeToEdge()
        shown = Configuration(resources.configuration)
        if (savedInstanceState == null) {
            handle(intent)
            account.openedAfresh()
            val linked = intent?.data != null || intent?.action == Intent.ACTION_SEND
            val onWelcome = !linked && !vm.state.value.paired && account.state.value.message == null
            firstLaunch = FirstLaunch.opens(terminusPrefs(this), onWelcome)
            if (firstLaunch) splashScreen.setOnExitAnimationListener { it.remove() }
        }
        vm.checkForUpdate(BuildConfig.VERSION_NAME)
        vm.launch.launched(onCard = savedInstanceState?.getBoolean(ON_CARD) ?: ((linkTab ?: Tab.Now) == Tab.Now))
        setContent {
            TerminusTheme {
                ProvideWindowWidth { App(vm, account, map, buses, linkTab, firstLaunch, onLinkTab = { linkTab = null }) { onCard = it } }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(ON_CARD, onCard)
    }

    private fun keepUpright(c: Configuration) {
        val want =
            if (Widths.upright(c.smallestScreenWidthDp)) ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
            else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        if (requestedOrientation != want) requestedOrientation = want
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        keepUpright(newConfig)
        val before = shown
        shown = Configuration(newConfig)
        if (before == null) return
        val night = Configuration.UI_MODE_NIGHT_MASK
        if (before.uiMode and night != newConfig.uiMode and night) enableEdgeToEdge()
        if (before.locales != newConfig.locales) {
            vm.languageChanged()
            account.languageChanged()
            buses.languageChanged()
        }
    }

    override fun onStart() {
        super.onStart()
        Timings.inFront.entered()
        vm.forgetEarlierDays()
        Waits.launched(createdAt, recreated, hasCard = vm.state.value.paired && !Store(this).needsSetup)
        createdAt = null
        recreated = false
    }

    override fun onPause() {
        super.onPause()
        if (!isChangingConfigurations) vm.launch.left()
        Timings.inFront.left()
        Waits.leftApp()
    }

    override fun onResume() {
        super.onResume()
        Timings.inFront.entered()
        vm.recheckNotifications()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND) {
            nusmodsLink(intent.getStringExtra(Intent.EXTRA_TEXT))?.let(account::shared)
            return
        }
        val data = intent?.data ?: return
        if (data.scheme == "https" && data.host in Servers.siteHosts && data.path?.startsWith("/pair") == true) {
            val code = data.getQueryParameter("code")?.filter { it.isLetterOrDigit() }?.uppercase()
            if (code != null && code.length == 6 && account.state.value.signIn == null) vm.checkPairLink(code)
            return
        }
        if (data.scheme != "terminus") return
        if (intent.action == Intent.ACTION_VIEW) {
            val id =
                when (data.host) {
                    "place" -> data.lastPathSegment?.let { "place:$it" }
                    "plan" -> "next"
                    else -> data.host
                }
            id?.let { androidx.core.content.pm.ShortcutManagerCompat.reportShortcutUsed(this, it) }
        }
        val target =
            when (data.host) {
                "plan" -> Target.Plan
                "place" -> data.lastPathSegment?.let { Target.SavedPlace(it) }
                "to" ->
                    data.lastPathSegment
                        ?.takeIf { intent.getStringExtra(EXTRA_KEY) == Store(this).intentKey }
                        ?.let { Target.Code(it, (data.getQueryParameter("label") ?: it).cut(MAX_LABEL)) }
                else -> null
            }
        target?.let(vm::select)
        if (target != null || data.host == "nearby") linkTab = Tab.ofLink(data.host)
    }

    companion object {
        private const val ON_CARD = "on_card"
        private const val EXTRA_KEY = "sh.rcn.terminus.KEY"
        private const val MAX_LABEL = 40

        fun intentFor(ctx: Context, place: String? = null, nearby: Boolean = false, to: String? = null, label: String? = null): Intent =
            Intent(ctx, MainActivity::class.java).apply {
                data =
                    when {
                        place != null -> "terminus://place/${Uri.encode(place)}".toUri()
                        nearby -> "terminus://nearby".toUri()
                        to != null -> "terminus://to/${Uri.encode(to)}?label=${Uri.encode(label ?: to)}".toUri()
                        else -> "terminus://plan".toUri()
                    }
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(EXTRA_KEY, Store(ctx).intentKey)
            }
    }
}

@Composable
private fun TerminusTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = fading(if (isSystemInDarkTheme()) BrandDark else BrandLight), typography = TerminusType) {
        Surface(color = MaterialTheme.colorScheme.background, content = content)
    }
}

private val TerminusType =
    Typography().run {
        fun TextStyle.digits() = copy(fontFeatureSettings = "tnum")
        fun TextStyle.heading() = digits().copy(lineBreak = LineBreak.Heading)
        fun TextStyle.body() = digits().copy(lineBreak = LineBreak.Paragraph)
        Typography(
            displayLarge = displayLarge.heading(),
            displayMedium = displayMedium.heading(),
            displaySmall = displaySmall.heading(),
            headlineLarge = headlineLarge.heading(),
            headlineMedium = headlineMedium.heading(),
            headlineSmall = headlineSmall.heading(),
            titleLarge = titleLarge.heading(),
            titleMedium = titleMedium.heading(),
            titleSmall = titleSmall.heading(),
            bodyLarge = bodyLarge.body(),
            bodyMedium = bodyMedium.body(),
            bodySmall = bodySmall.body(),
            labelLarge = labelLarge.digits(),
            labelMedium = labelMedium.digits(),
            labelSmall = labelSmall.digits(),
        )
    }

@Composable
private fun fading(to: ColorScheme): ColorScheme {
    @Composable fun Color.fade() = animateColorAsState(this, tween(350), label = "theme").value
    return to.copy(
        primary = to.primary.fade(),
        onPrimary = to.onPrimary.fade(),
        primaryContainer = to.primaryContainer.fade(),
        onPrimaryContainer = to.onPrimaryContainer.fade(),
        secondary = to.secondary.fade(),
        onSecondary = to.onSecondary.fade(),
        secondaryContainer = to.secondaryContainer.fade(),
        onSecondaryContainer = to.onSecondaryContainer.fade(),
        tertiary = to.tertiary.fade(),
        onTertiary = to.onTertiary.fade(),
        error = to.error.fade(),
        onError = to.onError.fade(),
        background = to.background.fade(),
        onBackground = to.onBackground.fade(),
        surface = to.surface.fade(),
        onSurface = to.onSurface.fade(),
        surfaceVariant = to.surfaceVariant.fade(),
        onSurfaceVariant = to.onSurfaceVariant.fade(),
        surfaceContainerHighest = to.surfaceContainerHighest.fade(),
        surfaceContainerHigh = to.surfaceContainerHigh.fade(),
        surfaceContainer = to.surfaceContainer.fade(),
        surfaceContainerLow = to.surfaceContainerLow.fade(),
        outline = to.outline.fade(),
        outlineVariant = to.outlineVariant.fade(),
        inverseSurface = to.inverseSurface.fade(),
        inverseOnSurface = to.inverseOnSurface.fade(),
        inversePrimary = to.inversePrimary.fade(),
    )
}

@Composable
private fun App(
    vm: MainViewModel,
    account: AccountViewModel,
    map: MapViewModel,
    buses: BusesViewModel,
    linkTab: Tab?,
    firstLaunch: Boolean,
    onLinkTab: () -> Unit,
    onCard: (Boolean) -> Unit,
) {
    WhenDrawn(Seen(Wait.FirstFrame))
    val state by vm.state.collectAsStateWithLifecycle()
    val acct by account.state.collectAsStateWithLifecycle()
    val ctx = LocalContext.current
    val store = remember { Store(ctx) }
    var screen by rememberSaveable { mutableStateOf(Screen.Main) }
    var trail by rememberSaveable(stateSaver = TRAIL_SAVER) { mutableStateOf(TabTrail(linkTab ?: Tab.Now)) }
    val tab = trail.tab
    val still = animationsOff()
    val moves = remember {
        Moves().apply { if (firstLaunch && !still && !screenReaderOn(ctx)) start(Move.Open()) }
    }
    val follow = { to: TabTrail ->
        if (to.tab != trail.tab) {
            moves.end()
            Waits.left()
            vm.leftTab()
        }
        trail = to
    }
    val go = { to: Tab -> follow(trail.to(to)) }
    val goBack = {
        if (trail.tab == Tab.Buses) buses.backTo(trail.previous)
        follow(trail.back())
        if (trail.tab == Tab.Now) vm.load(restart = true)
    }
    val show = { to: Screen ->
        Waits.left()
        vm.leftTab()
        screen = to
    }
    LaunchedEffect(linkTab) {
        if (linkTab != null) {
            follow(TabTrail(linkTab))
            onLinkTab()
        }
    }
    var setup by rememberSaveable { mutableStateOf(store.needsSetup) }
    val starting = acct.newAccount != null
    val showing = Showing.of(state.paired, setup, starting, screen, acct.setupPaused)
    val last = remember { Shown(showing) }
    if (last.showing != showing) {
        moves.start(if (still) null else SetupMotion.between(last.showing, showing, onNow = tab == Tab.Now, signedIn = last.signedIn))
        last.showing = showing
        last.signedIn = false
    }
    Plays(moves)
    LaunchedEffect(state.pairing, state.pendingPair) { if (state.pairing || state.pendingPair != null) moves.endOpening() }
    val signedIn = {
        last.signedIn = true
        setup = store.needsSetup
        screen = Screen.Main
        trail = TabTrail()
        vm.signedIn()
    }
    val signedOut = {
        account.reset()
        setup = false
        screen = Screen.Main
        trail = TabTrail()
    }
    LaunchedEffect(state.paired, acct.setupDone) {
        if (state.paired && !store.needsSetup && screen == Screen.Pair) {
            setup = store.needsSetup
            screen = Screen.Main
        }
    }
    LaunchedEffect(state.paired, state.fetchedAt) {
        if (state.paired && store.setupUnknown) account.settleSetup()
    }
    LaunchedEffect(acct.setupDue, state.paired, screen) {
        if (acct.setupDue && state.paired && screen == Screen.Main) {
            setup = true
            account.setupShown()
        }
    }
    LaunchedEffect(acct.setupDone) {
        if (acct.setupDone) {
            setup = false
            account.setupLeft()
        }
    }
    val cardShows = showing == Showing.Tabs && tab == Tab.Now
    SideEffect { onCard(cardShows) }
    if (!cardShows) NotShown(Seen(Wait.FirstCard), Seen(Wait.FreshCard), Seen(Wait.CardSettled), Seen(Wait.OldCard))
    val page = MaterialTheme.colorScheme.background
    val leaving = moves.leaving?.takeIf { it != showing }
    val leavingOnTop = moves.move?.leavingOnTop == true
    CompositionLocalProvider(LocalMoves provides moves, LocalStill provides still) {
        Box(Modifier.fillMaxSize()) {
            for (on in listOfNotNull(leaving, showing)) key(on) {
                val leaves = on != showing
                val opaque = on == Showing.SignIn || on == Showing.Pair
                Box(
                    Modifier.fillMaxSize()
                        .zIndex(if (leaves && leavingOnTop) 1f else 0f)
                        .screenMoved(leaves)
                        .then(if (opaque) Modifier.background(page) else Modifier)
                        .inert(leaves || (on == Showing.Setup && state.pairing) || moves.opening, onTouch = moves::end)
                ) {
                    CompositionLocalProvider(LocalLeaves provides leaves) {
                        when (on) {
                            Showing.Tabs ->
                                Tabs(
                                    tab,
                                    go,
                                    previousTab = trail.previous,
                                    onBack = goBack,
                                    vm,
                                    account,
                                    map,
                                    buses,
                                    acct,
                                    onAddEmail = {
                                        account.beginSignIn()
                                        show(Screen.SignIn)
                                    },
                                    onSignedOut = signedOut,
                                )
                            Showing.Welcome ->
                                WelcomeScreen(
                                    resume = lastWhile(!leaves, acct.resumesSetup),
                                    busy = lastWhile(!leaves, acct.busy || state.pairing),
                                    message = lastWhile(!leaves, acct.message ?: state.pairMessage()),
                                    onShown = account::welcomeShown,
                                    onStart = {
                                        vm.forgetPairError()
                                        account.start(onStarted = { setup = true }, onMade = vm::accountMade)
                                    },
                                    onSignIn = {
                                        account.beginSignIn()
                                        show(Screen.SignIn)
                                    },
                                    onPair = {
                                        vm.openPairing()
                                        show(Screen.Pair)
                                    },
                                    onLang = { pref ->
                                        Lang.set(ctx, pref)
                                        vm.forgetFailedPair()
                                        account.clearMessage()
                                        recreateOn12(ctx)
                                    },
                                )
                            Showing.SignIn -> {
                                BackHandler(enabled = !leaves) {
                                    last.signedIn = false
                                    account.cancelSignIn()
                                    screen = Screen.Main
                                }
                                SignInScreen(
                                    lastWhile(!leaves, acct),
                                    adding = lastWhile(!leaves, state.paired && !acct.setupPaused),
                                    phase = skyPhase(),
                                    onSend = { account.sendSignIn(it, signedIn) },
                                    onCode = { account.enterCode(it, signedIn) },
                                    onChoose = { keepPhone -> account.choose(keepPhone, signedIn) },
                                    onDifferentEmail = account::differentEmail,
                                    onEdit = account::clearMessage,
                                    onCancel = {
                                        last.signedIn = false
                                        account.cancelSignIn()
                                        screen = Screen.Main
                                    },
                                )
                            }
                            Showing.Pair,
                            Showing.Setup ->
                                Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().column().padding(horizontal = 16.dp)) {
                                    if (on == Showing.Pair) {
                                        val back = {
                                            vm.leavePairing()
                                            screen = Screen.Main
                                        }
                                        BackHandler(enabled = !leaves, onBack = back)
                                        PairScreen(lastWhile(!leaves, state), { vm.submitPair(it, acct.setupAnswers) }, onBack = back)
                                    } else
                                        OnboardingScreen(
                                            lastWhile(!leaves, acct),
                                            account,
                                            vm,
                                            lastWhile(!leaves, state.pairMessage()),
                                            starting || store.anonymousSetup,
                                        )
                                }
                        }
                    }
                }
            }
        }
    }
    LaunchedEffect(acct.langChanged) {
        if (acct.langChanged) {
            account.langShown()
            recreateOn12(ctx)
        }
    }
    LaunchedEffect(acct.langSaved) {
        if (acct.langSaved > 0) {
            vm.languageChanged()
        }
    }
    acct.sharedLink?.let { link ->
        if (state.paired && !setup) {
            ConfirmDialog(
                stringResource(R.string.import_timetable_title),
                stringResource(R.string.import_timetable_text),
                stringResource(R.string.import_action),
                onDismiss = account::dismissShared,
            ) {
                account.import(link)
                go(Tab.Settings)
            }
        }
    }
    state.pendingPair?.let { p ->
        val warning = stringResource(R.string.pair_discard)
        val details = p.account?.let { stringResource(DeviceKind.word(R.string.pair_phone_text), it) }
        val warns = details == null || acct.setupAnswers
        AlertDialog(
            onDismissRequest = vm::dismissPairLink,
            title = { Text(stringResource(DeviceKind.word(R.string.pair_phone_title))) },
            text = { Text(listOfNotNull(details, warning.takeIf { warns }).joinToString("\n\n")) },
            confirmButton = {
                TextButton(onClick = { vm.pair(p.code) }) {
                    Text(stringResource(if (warns) R.string.pair_discard_confirm else R.string.pair))
                }
            },
            dismissButton = { TextButton(onClick = vm::dismissPairLink) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

private val TRAIL_SAVER = listSaver<TabTrail, String>(save = { it.saved() }, restore = { TabTrail.of(it) })

private class Shown(var showing: Showing, var signedIn: Boolean = false)

@Composable
private fun Plays(moves: Moves) {
    LaunchedEffect(moves.run) { moves.play() }
}

@Composable
private fun Tabs(
    tab: Tab,
    onTab: (Tab) -> Unit,
    previousTab: Tab?,
    onBack: () -> Unit,
    vm: MainViewModel,
    account: AccountViewModel,
    map: MapViewModel,
    buses: BusesViewModel,
    acct: AccountState,
    onAddEmail: () -> Unit,
    onSignedOut: () -> Unit,
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val snackbars = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val settingsAgain = remember { MutableSharedFlow<Unit>(extraBufferCapacity = 1) }
    val pins = acct.profile?.pinnedStops.orEmpty()
    val pinsKnown = acct.profile != null
    val pinLimit = (acct.profile?.limits ?: sh.rcn.terminus.Limits.DEFAULT).pinnedStops
    val onPin = { code: String ->
        val on = code !in account.state.value.profile?.pinnedStops.orEmpty()
        account.edit(tell = false) { it.pinnedStops = sh.rcn.terminus.Pins.set(it.pinnedStops, code, on, it.limits.pinnedStops) }
    }
    val openStops = { route: BusRoute? ->
        if (route == null) buses.home() else buses.openFrom(tab, route)
        onTab(Tab.Buses)
    }
    val tabs =
        listOf(
            Triple(Tab.Now, R.string.tab_now, R.drawable.ic_tab_now),
            Triple(Tab.Nearby, R.string.chip_nearby, R.drawable.ic_tab_nearby),
            Triple(Tab.Buses, R.string.tab_buses, R.drawable.ic_tab_buses),
            Triple(Tab.Map, R.string.tab_map, R.drawable.ic_tab_map),
            Triple(Tab.Settings, R.string.settings, R.drawable.ic_tab_settings),
        )
    val choose = { t: Tab ->
        onTab(t)
        if (t != tab) {
            if (t == Tab.Map) {
                Waits.begin(Wait.MapFrame)
                Waits.begin(Wait.MapStreets)
            } else Waits.begin(Wait.TabSwitch, t.name)
            if (t == Tab.Now || t == Tab.Nearby) Waits.begin(Wait.TabFresh, t.name)
            if (t == Tab.Now) Waits.begin(Wait.CardSettled)
        }
        if (t == Tab.Now && tab != Tab.Now) vm.load(restart = true)
        if (t == Tab.Settings && tab == Tab.Settings) settingsAgain.tryEmit(Unit)
        if (t == Tab.Buses) if (tab == Tab.Buses) buses.home() else buses.closePageLeft()
        if (t == Tab.Map && tab == Tab.Map) map.home()
    }
    LaunchedEffect(acct.saveNote) {
        val note = acct.saveNote ?: return@LaunchedEffect
        snackbars.showSaveNote(note)
        account.saveNoteShown(note)
    }
    val rail = windowWidth().rail
    val side = trailing()
    Scaffold(
        containerColor = Color.Transparent,
        contentColor = MaterialTheme.colorScheme.onBackground,
        snackbarHost = { SnackbarHost(snackbars) { NoticeBar(it) } },
        bottomBar = {
            if (!rail)
                NavigationBar(
                    Modifier.moved { move, ms ->
                        if (move is Move.ToNow) translationY = (1f - SetupMotion.ToNow.bar.at(ms)) * size.height
                    }
                ) {
                    for ((t, label, icon) in tabs) {
                        NavigationBarItem(
                            selected = tab == t,
                            onClick = { choose(t) },
                            icon = { Icon(painterResource(icon), contentDescription = null) },
                            label = { Text(stringResource(label)) },
                        )
                    }
                }
        },
    ) { inner ->
        Row(Modifier.fillMaxSize()) {
            if (rail)
                Box(
                    Modifier.moved { move, ms ->
                        if (move is Move.ToNow) translationX = -side * (1f - SetupMotion.ToNow.bar.at(ms)) * size.width
                    }
                ) {
                    NavigationRail(
                        windowInsets =
                            WindowInsets.systemBars
                                .union(WindowInsets.displayCutout)
                                .only(WindowInsetsSides.Vertical + WindowInsetsSides.Start)
                    ) {
                        for ((t, label, icon) in tabs) {
                            NavigationRailItem(
                                selected = tab == t,
                                onClick = { choose(t) },
                                icon = { Icon(painterResource(icon), contentDescription = null) },
                                label = { Text(stringResource(label)) },
                                modifier = Modifier.padding(vertical = 2.dp),
                            )
                        }
                    }
                    val strip = StatusSky.color
                    val statusTop = WindowInsets.statusBars.getTop(LocalDensity.current).toFloat()
                    if (strip != null) Box(Modifier.matchParentSize().drawBehind { drawRect(strip, size = Size(size.width, statusTop)) })
                }
            Box(
                Modifier.weight(1f)
                    .fillMaxHeight()
                    .then(
                        if (rail)
                            Modifier.windowInsetsPadding(
                                WindowInsets.systemBars.union(WindowInsets.displayCutout).only(WindowInsetsSides.End)
                            )
                        else Modifier
                    )
            ) {
                BackHandler(enabled = previousTab != null, onBack = onBack)
                val saved = rememberSaveableStateHolder()
                AnimatedContent(targetState = tab, transitionSpec = { fadeThrough() }, label = "tab") { t ->
                    val visible = fadedIn(FADE_DELAY_MS)
                    saved.SaveableStateProvider(t.name) {
                        CompositionLocalProvider(LocalFadedIn provides visible, LocalTabCurrent provides (t == tab)) {
                            if (t != Tab.Settings) LaunchedEffect(Unit) { if (acct.profile == null) account.refresh() }
                            when (t) {
                                Tab.Map ->
                                    Box(Modifier.fillMaxSize().padding(bottom = if (rail) 0.dp else inner.calculateBottomPadding())) {
                                        val publicBuses = acct.profile?.publicBuses == true
                                        SideEffect { map.publicBuses = publicBuses }
                                        MapScreen(
                                            map,
                                            onGoThere = { code, name ->
                                                onTab(Tab.Now)
                                                vm.select(Target.Code(code, name))
                                            },
                                            places =
                                                PlacesForMap(
                                                    savedAs = { code -> acct.profile?.places?.firstOrNull { it.to == code }?.label },
                                                    full = {
                                                        acct.profile.let { p ->
                                                            (p?.places?.size ?: 0) >= (p?.limits ?: sh.rcn.terminus.Limits.DEFAULT).places
                                                        }
                                                    },
                                                    save = { code, name -> account.edit(tell = false) { it.addPlace(name, code) } },
                                                    remove = { code ->
                                                        var removed: RemovedPlace? = null
                                                        account.edit(tell = false) { removed = it.removePlaceAt(code) }
                                                        removed?.let { r ->
                                                            scope.launch {
                                                                val undo =
                                                                    snackbars.showUndo(
                                                                        Notice(
                                                                            L.s(R.string.favourite_removed, r.label),
                                                                            actionLabel = L.s(R.string.undo),
                                                                        )
                                                                    )
                                                                if (undo == SnackbarResult.ActionPerformed)
                                                                    account.edit(tell = false) { it.restorePlace(r) }
                                                            }
                                                        }
                                                    },
                                                ),
                                            bottomInset = if (rail) inner.calculateBottomPadding() else 0.dp,
                                            onShowList = { svc, stop ->
                                                openStops(
                                                    when {
                                                        stop != null -> BusRoute.Stop(stop)
                                                        svc != null -> BusRoute.Line(svc, null)
                                                        else -> null
                                                    }
                                                )
                                            },
                                        )
                                    }
                                Tab.Buses ->
                                    Box(Modifier.fillMaxSize().consumeWindowInsets(inner).imePadding()) {
                                        BusesScreen(
                                            buses,
                                            insets = inner,
                                            previousTab = previousTab,
                                            pins = pins,
                                            pinsKnown = pinsKnown,
                                            publicBuses = acct.profile?.publicBuses == true,
                                            pinLimit = pinLimit,
                                            onPin = onPin,
                                            onShowOnMap = { svc ->
                                                onTab(Tab.Map)
                                                map.show(svc)
                                            },
                                        )
                                    }
                                Tab.Settings ->
                                    Box(Modifier.fillMaxSize().consumeWindowInsets(inner).imePadding()) {
                                        CompositionLocalProvider(LocalNotices provides snackbars) {
                                            SettingsScreen(
                                                acct,
                                                account,
                                                vm,
                                                inner,
                                                toList = settingsAgain,
                                                onAddEmail = onAddEmail,
                                                onSignedOut = onSignedOut,
                                            )
                                        }
                                    }
                                Tab.Now ->
                                    Box(Modifier.fillMaxSize().consumeWindowInsets(inner).imePadding()) {
                                        if (state.askedAt != null) MapAheadOfTime(map)
                                        MainScreen(state, vm, insets = inner, email = acct.email, onAddEmail = onAddEmail)
                                    }
                                Tab.Nearby ->
                                    Box(Modifier.fillMaxSize().consumeWindowInsets(inner)) {
                                        NearbyScreen(
                                            state,
                                            vm,
                                            insets = inner,
                                            act =
                                                NearbyActions(
                                                    pins,
                                                    pinsKnown,
                                                    pinLimit,
                                                    onPin,
                                                    openStop = { openStops(BusRoute.Stop(it)) },
                                                    openLine = { svc, stop -> openStops(BusRoute.Line(svc, stop)) },
                                                ),
                                        )
                                    }
                            }
                        }
                    }
                }
            }
        }
    }
}

private const val FADE_DELAY_MS = 90

private fun fadeThrough(): ContentTransform =
    (fadeIn(tween(210, delayMillis = FADE_DELAY_MS, easing = LinearOutSlowInEasing)) +
            scaleIn(tween(210, delayMillis = FADE_DELAY_MS, easing = LinearOutSlowInEasing), initialScale = 0.92f))
        .togetherWith(fadeOut(tween(90, easing = FastOutLinearInEasing)))

private fun recreateOn12(ctx: Context) {
    if (android.os.Build.VERSION.SDK_INT < 33) (ctx as? android.app.Activity)?.recreate()
}
