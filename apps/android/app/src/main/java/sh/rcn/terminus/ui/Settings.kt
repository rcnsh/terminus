package sh.rcn.terminus.ui

import android.content.Intent
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterExitState
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.createBitmap
import androidx.core.graphics.set
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import sh.rcn.terminus.BuildConfig
import sh.rcn.terminus.Campus
import sh.rcn.terminus.Clock
import sh.rcn.terminus.CrashReports
import sh.rcn.terminus.Destination
import sh.rcn.terminus.Device
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.L
import sh.rcn.terminus.Lang
import sh.rcn.terminus.LeaveAlerts
import sh.rcn.terminus.LiveService
import sh.rcn.terminus.NewToNus
import sh.rcn.terminus.ProfileDoc
import sh.rcn.terminus.R
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.Seen
import sh.rcn.terminus.Servers
import sh.rcn.terminus.Theme
import sh.rcn.terminus.TimetableClass
import sh.rcn.terminus.WEEKDAYS
import sh.rcn.terminus.Wait
import sh.rcn.terminus.contactLine
import sh.rcn.terminus.cut
import sh.rcn.terminus.dayShort
import sh.rcn.terminus.hour12
import sh.rcn.terminus.rowId
import sh.rcn.terminus.widget.redrawWidgets

internal enum class SettingsPage(val title: Int) {
    Trips(R.string.heading_your_trips),
    Timetable(R.string.heading_timetable),
    Favourites(R.string.heading_favourites),
    Notifications(R.string.notifications),
    Devices(R.string.heading_devices),
    Language(R.string.heading_language),
    Appearance(R.string.heading_appearance),
    Account(R.string.heading_your_data),
    About(R.string.about),
    Feedback(R.string.send_feedback),
    DataSources(R.string.data_sources),
    Licences(R.string.licences),
    Licence(R.string.licences),
}

@Composable
internal fun SettingsScreen(
    state: AccountState,
    account: AccountViewModel,
    main: MainViewModel,
    insets: PaddingValues,
    shown: Boolean,
    toList: Flow<Unit>,
    onPair: () -> Unit,
    onLeft: () -> Unit,
) {
    var open by rememberSaveable { mutableStateOf<SettingsPage?>(null) }
    LifecycleResumeEffect(state.generation) {
        account.refresh()
        if (open != SettingsPage.Devices) account.countDevices()
        onPauseOrDispose {}
    }
    LaunchedEffect(Unit) { account.loadCampus() }

    var over by rememberSaveable { mutableStateOf(emptyList<SettingsPage>()) }
    var licence by rememberSaveable { mutableStateOf("") }
    val licenceList = rememberLazyListState()
    val go: (SettingsPage?) -> Unit = {
        if (it != SettingsPage.Timetable) account.leaveImport()
        open = it
        over = emptyList()
    }
    LaunchedEffect(state.sharedLink, state.sharedNew) { if (state.sharedLink != null) go(SettingsPage.Timetable) }
    LaunchedEffect(open, shown) { if (shown && open == SettingsPage.Timetable) account.importPageShown() }
    LaunchedEffect(Unit) { toList.collect { go(null) } }
    DisposableEffect(open) { onDispose(account::saveNow) }
    val wide = windowWidth() == Width.Wide

    val top = insets.calculateTopPadding()
    val bottom = insets.calculateBottomPadding()
    val notices = LocalNotices.current
    LaunchedEffect(state.message) {
        val said = state.message ?: return@LaunchedEffect
        notices?.showSnackbar(Notice(said))
        account.clearMessage()
    }
    val back = { if (over.isEmpty()) go(null) else over = over.dropLast(1) }
    val page: @Composable (SettingsPage, Boolean) -> Unit = { page, hasBack ->
        if (page == SettingsPage.Licence) {
            val entry = rememberLicences().find { it.name == licence }
            if (entry != null) LicencePane(entry, licenceList, top, bottom, back) else LaunchedEffect(Unit) { back() }
        } else {
            SettingsPagePane(page, top, bottom, state.saveNote is SaveNote.Saving, back = if (hasBack) back else null) {
                when (page) {
                    SettingsPage.About ->
                        Groups {
                            AboutPage(
                                onSources = { over = listOf(SettingsPage.DataSources) },
                                onLicences = { over = listOf(SettingsPage.Licences) },
                            )
                        }
                    SettingsPage.DataSources -> Groups { DataSourcesPage() }
                    SettingsPage.Licences ->
                        Groups {
                            LicencesPage {
                                licence = it.name
                                licenceList.requestScrollToItem(0)
                                over = listOf(SettingsPage.Licences, SettingsPage.Licence)
                            }
                        }
                    else -> key(state.generation) { SettingsPageContent(page, state, account, main, onPair, onLeft) }
                }
            }
        }
    }
    val scrolls = rememberPaneScrolls()
    scrolls.keep(setOfNotNull(LIST, (if (wide) open ?: SettingsPage.Trips else open)?.name) + over.map { it.name })
    if (wide) {
        val shown = open ?: SettingsPage.Trips
        val skies = remember { PaneSkies() }
        Row(Modifier.fillMaxSize()) {
            Box(Modifier.width(Widths.PANE.dp).fillMaxHeight()) {
                CompositionLocalProvider(LocalSkyPane provides remember(skies) { SkyPane(skies, leading = true) }) {
                    Keeps(scrolls, LIST) { SettingsList(state, main, top, bottom, chosen = shown, onOpen = go) }
                }
            }
            VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            Box(Modifier.weight(1f).fillMaxHeight()) {
                CompositionLocalProvider(LocalSkyPane provides remember(skies) { SkyPane(skies, leading = false) }) {
                    key(shown) {
                        PageStack(over, onBack = back, Modifier.fillMaxSize()) { top ->
                            val at = top ?: shown
                            Keeps(scrolls, at.name) { page(at, top != null) }
                        }
                    }
                }
            }
        }
        return
    }
    if (open != null) NotShown(Seen(Wait.TabSwitch, Tab.Settings.name))
    PageStack(listOfNotNull(open) + over, onBack = back, Modifier.fillMaxSize()) { shown ->
        if (shown == null) Keeps(scrolls, LIST) { SettingsList(state, main, top, bottom, onOpen = go) }
        else Keeps(scrolls, shown.name) { page(shown, true) }
    }
}

private const val LIST = "list"

@Composable
private fun SettingsPagePane(
    page: SettingsPage,
    top: Dp,
    bottom: Dp,
    saving: Boolean,
    back: (() -> Unit)?,
    content: @Composable () -> Unit,
) {
    val phase = skyPhase()
    val scroll = rememberPaneScroll()
    Box(Modifier.fillMaxSize().padding(bottom = bottom)) {
        Column(Modifier.fillMaxSize().verticalScroll(scroll)) {
            if (back != null) SkyBand(phase, top) { BackHeader(stringResource(page.title), back) }
            else TitleBand(stringResource(page.title), phase, top, page = true)
            Column(Modifier.column().padding(horizontal = 16.dp)) {
                content()
                Spacer(Modifier.height(32.dp))
            }
        }
        StatusStrip(phase, top, scroll)
        if (saving) {
            val label = stringResource(R.string.saving)
            LinearProgressIndicator(Modifier.fillMaxWidth().padding(top = top).semantics { contentDescription = label })
        }
    }
}

@Composable
private fun SettingsList(
    state: AccountState,
    main: MainViewModel,
    top: Dp,
    bottom: Dp,
    chosen: SettingsPage? = null,
    onOpen: (SettingsPage) -> Unit,
) {
    val ui by main.state.collectAsStateWithLifecycle()
    val profile = state.profile
    if (profile != null) WhenDrawn(Seen(Wait.TabSwitch, Tab.Settings.name))
    val phase = skyPhase()
    val scroll = rememberPaneScroll()
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(bottom = bottom)) {
            TitleBand(stringResource(R.string.settings), phase, top)
            Column(Modifier.column().padding(horizontal = 16.dp)) {
                Spacer(Modifier.height(12.dp))
                SettingsGround(state, ui, profile, chosen, onOpen)
            }
        }
        StatusStrip(phase, top, scroll)
    }
}

private val GROUPS =
    listOf(
        listOf(
            SettingsPage.Trips to R.drawable.ic_pin,
            SettingsPage.Timetable to R.drawable.ic_calendar,
            SettingsPage.Favourites to R.drawable.ic_star,
            SettingsPage.Notifications to R.drawable.ic_bell,
        ),
        listOf(
            SettingsPage.Language to R.drawable.ic_globe,
            SettingsPage.Appearance to R.drawable.ic_contrast,
            SettingsPage.Devices to R.drawable.ic_devices,
        ),
        listOf(SettingsPage.Feedback to R.drawable.ic_chat, SettingsPage.Account to R.drawable.ic_lock),
    )

private const val FAVOURITE_LINES = 2

@Composable
private fun SettingsGround(state: AccountState, ui: UiState, profile: ProfileDoc?, chosen: SettingsPage?, onOpen: (SettingsPage) -> Unit) {
    val c = MaterialTheme.colorScheme
    val todo = { page: SettingsPage ->
        profile != null &&
            when (page) {
                SettingsPage.Trips -> profile.homeStops.isEmpty()
                SettingsPage.Timetable ->
                    state.needsReimport ||
                        profile.unplaced.isNotEmpty() ||
                        (profile.share == null && profile.trips.size + profile.manual.size == 0)
                else -> false
            }
    }
    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        for (group in GROUPS) {
            Group(null) {
                group.forEachIndexed { i, (page, icon) ->
                    if (i > 0) RowDivider()
                    val on = page == chosen
                    Row(
                        Modifier.fillMaxWidth()
                            .chosen(on)
                            .clickable(role = Role.Button) { onOpen(page) }
                            .heightIn(min = 56.dp)
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            Modifier.size(32.dp).background(c.primaryContainer, RoundedCornerShape(9.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(painterResource(icon), contentDescription = null, tint = c.primary, modifier = Modifier.size(18.dp))
                        }
                        Spacer(Modifier.width(14.dp))
                        val said =
                            when (page) {
                                SettingsPage.Feedback,
                                SettingsPage.Account -> null
                                SettingsPage.Language,
                                SettingsPage.Appearance -> displaySummary(page, state)
                                else -> summary(page, state, ui)
                            }
                        val off = page == SettingsPage.Notifications && ui.working.isEmpty()
                        val ask = todo(page)
                        LabelledValue(
                            stringResource(page.title),
                            said,
                            Modifier.weight(1f),
                            stacked = chosen != null,
                            color = if (off) c.tertiary else if (ask) c.primary else c.onSurfaceVariant,
                            weight = if (off || ask) FontWeight.SemiBold else null,
                            maxLines = if (page == SettingsPage.Favourites) FAVOURITE_LINES else Int.MAX_VALUE,
                        )
                        Spacer(Modifier.width(4.dp))
                        Chevron()
                    }
                }
            }
        }
    }
    Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.Center) {
        val on = chosen == SettingsPage.About
        TextButton(onClick = { onOpen(SettingsPage.About) }, modifier = Modifier.chosen(on)) {
            Text(stringResource(R.string.about))
        }
    }
    Spacer(Modifier.height(16.dp))
}

@Composable
private fun summary(page: SettingsPage, state: AccountState, ui: UiState): String? {
    val profile = state.profile
    return when (page) {
        SettingsPage.Trips ->
            profile?.let {
                val home = it.homeStops.firstOrNull()?.let { code -> state.campus?.stopName(code) ?: code }
                if (home == null) stringResource(R.string.choose_your_stop)
                else "$home · ${stringResource(R.string.pace_summary, stringResource(paceName(it.walkPace)))}"
            }
        SettingsPage.Timetable ->
            if (state.needsReimport) stringResource(R.string.reimport_needed)
            else if (state.unplaced.isNotEmpty()) unplacedCount(state.unplaced.size)
            else
                profile?.let {
                    val n = it.trips.size + it.manual.size
                    if (n == 0 && it.share == null) stringResource(R.string.import_from_nusmods) else classCount(n)
                }
        SettingsPage.Favourites ->
            profile?.let { p ->
                p.places.joinToString(stringResource(R.string.list_sep)) { it.label }.ifEmpty { stringResource(R.string.none_yet) }
            }
        SettingsPage.Notifications ->
            listOfNotNull(
                    if (LeaveAlerts.CHANNEL in ui.working) stringResource(R.string.notify_leave) else null,
                    if (LiveService.CHANNEL in ui.working) stringResource(R.string.short_live) else null,
                )
                .joinToString(stringResource(R.string.list_sep))
                .ifEmpty { stringResource(R.string.all_off) }
        SettingsPage.Devices -> state.deviceCount?.let { deviceCount(it) }
        else -> null
    }
}

@Composable
private fun classCount(n: Int): String =
    when (n) {
        0 -> stringResource(R.string.no_classes_yet)
        1 -> stringResource(R.string.one_class)
        else -> stringResource(R.string.n_classes, n)
    }

@Composable
private fun deviceCount(n: Int): String = if (n == 1) stringResource(R.string.one_device) else stringResource(R.string.n_devices, n)

@Composable
private fun displaySummary(page: SettingsPage, state: AccountState): String {
    val ctx = LocalContext.current
    return if (page == SettingsPage.Language) {
        listOfNotNull(
                when (Lang.pref(ctx)) {
                    Lang.EN -> "English"
                    Lang.ZH -> "中文"
                    else -> stringResource(DeviceKind.word(R.string.follow_device))
                },
                when (state.profile?.clock) {
                    Clock.H12 -> stringResource(R.string.clock_12)
                    Clock.H24 -> stringResource(R.string.clock_24)
                    else -> null
                },
            )
            .joinToString(" · ")
    } else {
        listOfNotNull(
                stringResource(themeName(Theme.pref(ctx))),
                stringResource(R.string.new_to_nus).takeIf { NewToNus.on(ctx) },
            )
            .joinToString(" · ")
    }
}

private fun themeName(theme: String) =
    when (theme) {
        Theme.LIGHT -> R.string.theme_light
        Theme.DARK -> R.string.theme_dark
        else -> DeviceKind.word(R.string.follow_device)
    }

@Composable
private fun SettingsSkeleton() {
    Skeleton(stringResource(R.string.checking)) {
        Groups {
            Column {
                TextBar(MaterialTheme.typography.labelMedium, Modifier.padding(start = 4.dp, bottom = 8.dp), width = 96.dp)
                Group(null) {
                    for (i in 0 until 3) {
                        if (i > 0) RowDivider()
                        Column(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 10.dp)) {
                            TextBar(MaterialTheme.typography.bodyLarge, fraction = barFraction(i) - 0.2f)
                            TextBar(MaterialTheme.typography.bodyMedium, fraction = barFraction(i, 1))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsPageContent(
    page: SettingsPage,
    state: AccountState,
    account: AccountViewModel,
    main: MainViewModel,
    onPair: () -> Unit,
    onLeft: () -> Unit,
) {
    val profile = state.profile
    val needsProfile = page in setOf(SettingsPage.Trips, SettingsPage.Timetable, SettingsPage.Favourites)
    if (needsProfile && profile == null) {
        SettingsSkeleton()
        return
    }
    when (page) {
        SettingsPage.Trips -> {
            if (profile == null) return
            TripsSettings(profile, state, account)
        }
        SettingsPage.Timetable ->
            Groups {
                if (profile == null) return@Groups
                if (state.needsReimport) {
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp)) {
                            Text(stringResource(R.string.reimport_title), style = MaterialTheme.typography.titleSmall)
                            Text(stringResource(R.string.reimport_text, state.term.orEmpty()), style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
                NusmodsImport(profile, state, account)
                PendingVenues(state, account)
                Classes(profile, state.campus, account)
                SkippedClasses(profile, state, account)
            }
        SettingsPage.Favourites -> if (profile != null) Groups { Favourites(profile, state.campus, account) }
        SettingsPage.Notifications -> Groups { NotificationSettings(main) }
        SettingsPage.Devices -> Groups { Devices(state, account, onPair) }
        SettingsPage.Language ->
            Groups {
                LanguagePicker(account)
                Group(stringResource(R.string.time_format)) {
                    ClockPills(state.profile, account)
                }
            }
        SettingsPage.Appearance ->
            Groups {
                ThemePicker()
                NearbyWidgetSettings()
            }
        SettingsPage.Account -> Groups { YourData(state, account, main, onLeft) }
        SettingsPage.Feedback -> Groups { FeedbackPage(state, account) }
        SettingsPage.About,
        SettingsPage.DataSources,
        SettingsPage.Licences,
        SettingsPage.Licence -> Unit
    }
}

@Composable
private fun AboutPage(onSources: () -> Unit, onLicences: () -> Unit) {
    val ctx = LocalContext.current
    var developer by remember { mutableStateOf(Servers.menuUnlocked(ctx)) }
    var taps by remember { mutableIntStateOf(0) }
    val links =
        listOf(
            R.string.get_apps to BuildConfig.SITE,
            R.string.status to "${BuildConfig.SITE}/status",
            R.string.privacy to "${BuildConfig.SITE}/privacy",
            R.string.source_code to "https://github.com/rcnsh/terminus",
        )
    Column(Modifier.padding(horizontal = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            BrandMark(Modifier.size(44.dp))
            Column(Modifier.padding(start = 12.dp)) {
                Text("terminus", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                Hint(
                    stringResource(R.string.about_version, BuildConfig.VERSION_NAME),
                    Modifier.clickable(interactionSource = null, indication = null) {
                        if (developer) return@clickable
                        taps++
                        if (taps >= Servers.UNLOCK_TAPS) {
                            Servers.unlockMenu(ctx)
                            developer = true
                            android.widget.Toast.makeText(ctx, L.s(R.string.developer_on), android.widget.Toast.LENGTH_SHORT).show()
                        }
                    },
                )
            }
        }
        Text(stringResource(R.string.about_what), modifier = Modifier.padding(top = 14.dp))
        Hint(stringResource(R.string.about_independent), Modifier.padding(top = 10.dp))
    }
    Group(stringResource(R.string.heading_more)) {
        links.forEachIndexed { i, (title, url) ->
            if (i > 0) RowDivider()
            LinkRow(stringResource(title), { ctx.openWeb(url) }, away = true)
        }
        RowDivider()
        LinkRow(stringResource(R.string.contact), { ctx.openEmail(SUPPORT) }, sub = SUPPORT, away = true)
        RowDivider()
        LinkRow(stringResource(R.string.data_sources), onSources)
        RowDivider()
        LinkRow(stringResource(R.string.licences), onLicences)
    }
    if (developer) DeveloperGroups()
}

private const val SUPPORT = "support@terminus.run"
private const val FEEDBACK_MAX = 1000
private const val FEEDBACK_NEAR = 900

@Composable
private fun FeedbackPage(state: AccountState, account: AccountViewModel) {
    var note by rememberSaveable { mutableStateOf("") }
    var contact by rememberSaveable { mutableStateOf("") }
    val c = MaterialTheme.colorScheme
    val count by animateColorAsState(if (note.length >= FEEDBACK_NEAR) c.tertiary else c.onSurfaceVariant, label = "count")
    val clear =
        TextFieldDefaults.colors(
            focusedContainerColor = Color.Transparent,
            unfocusedContainerColor = Color.Transparent,
            disabledContainerColor = Color.Transparent,
            focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent,
            disabledIndicatorColor = Color.Transparent,
        )
    Group(null) {
        TextField(
            value = note,
            onValueChange = { note = it.cut(FEEDBACK_MAX) },
            placeholder = { Text(stringResource(R.string.feedback_placeholder)) },
            minLines = 6,
            maxLines = 10,
            colors = clear,
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = L.s(R.string.feedback_placeholder) },
        )
        RowDivider()
        TextField(
            value = contact,
            onValueChange = { contact = contactLine(it) },
            label = { Text(stringResource(R.string.contact_line)) },
            singleLine = true,
            colors = clear,
            modifier = Modifier.fillMaxWidth(),
        )
        RowDivider()
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "${note.length} / $FEEDBACK_MAX",
                style = MaterialTheme.typography.labelMedium,
                color = count,
                modifier = Modifier.weight(1f),
            )
            InkButton(
                stringResource(R.string.send),
                { account.sendFeedback(note, contact) { note = "" } },
                enabled = note.isNotBlank() && !state.busy,
            )
        }
    }
}

@Composable
private fun NotificationSettings(main: MainViewModel) {
    val ctx = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val ui by main.state.collectAsStateWithLifecycle()
    var exact by remember { mutableStateOf(LeaveAlerts.canBeExact(ctx)) }
    LaunchedEffect(Unit) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { exact = LeaveAlerts.canBeExact(ctx) } }
    val set = { channel: String, on: Boolean -> if (channel == LeaveAlerts.CHANNEL) main.setLeaveAlerts(on) else main.setLiveUpdates(on) }
    val notify = rememberNotifyAsk(ui.generation) { set(it, true) }
    val pick = { channel: String, on: Boolean ->
        if (on) notify.turn(channel)
        else {
            notify.turnedOff(channel)
            set(channel, false)
        }
    }
    val wanted = notify.refused + notifyWanted(ui.leaveAlerts, ui.liveUpdates)
    Group(null) {
        NotifyToggle(
            stringResource(R.string.notify_leave),
            stringResource(R.string.notify_leave_short),
            ui.leaveAlerts,
            onChange = { pick(LeaveAlerts.CHANNEL, it) },
            offInAndroid = notify.channelOff(LeaveAlerts.CHANNEL, wanted),
            openSettings = { notify.openSettings(LeaveAlerts.CHANNEL) },
        )
        RowDivider()
        NotifyToggle(
            stringResource(R.string.live_notification),
            stringResource(R.string.live_notification_short),
            ui.liveUpdates,
            onChange = { pick(LiveService.CHANNEL, it) },
            offInAndroid = notify.channelOff(LiveService.CHANNEL, wanted),
            openSettings = { notify.openSettings(LiveService.CHANNEL) },
        )
    }
    NotifyPermission(notify, wanted)
    if (ui.working.isNotEmpty() && !exact) {
        Column {
            Hint(stringResource(R.string.exact_off), Modifier.padding(horizontal = 4.dp))
            TextButton(onClick = { runCatching { ctx.startActivity(LeaveAlerts.exactAlarmSettings(ctx)) } }) {
                Text(stringResource(R.string.allow_exact))
            }
        }
    }
}

@Composable
private fun NotifyPermission(notify: NotifyAsk, wanted: Set<String>) {
    val about = stringResource(R.string.notifications)
    val off = wanted.firstOrNull { notify.access(it) == NotifyAccess.AppBlocked || notify.access(it) == NotifyAccess.Ask }
    if (off != null) {
        val blocked = notify.access(off).blocked
        Column {
            Refused(
                stringResource(R.string.notifications_off),
                stringResource(if (blocked) R.string.open_settings else R.string.turn_on),
                about,
                inCard = false,
                onAction = { if (blocked) notify.openSettings(off) else notify.ask() },
                openSettings = { notify.openSettings(off) }.takeIf { notify.offersSettings },
            )
        }
    } else if (notify.offersSettings) {
        ActionAbout(stringResource(R.string.open_settings), about) { notify.openSettings(LeaveAlerts.CHANNEL) }
    } else if (notify.justAllowed) {
        Row(
            Modifier.padding(horizontal = 4.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_check), contentDescription = null, tint = goodColor(), modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.notifications_allowed), style = MaterialTheme.typography.bodyMedium, color = goodColor())
        }
    }
}

@Composable
private fun YourData(state: AccountState, account: AccountViewModel, main: MainViewModel, onLeft: () -> Unit) {
    val ctx = LocalContext.current
    var leaving by remember(state.generation) { mutableStateOf<Leave?>(null) }
    val export =
        rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri -> uri?.let(account::exportTo) }
    Group(null) {
        LinkRow(stringResource(R.string.download_data), { export.launch("terminus-export.json") })
        RowDivider()
        var crashReports by remember { mutableStateOf(CrashReports.enabled(ctx)) }
        ToggleFieldRow(stringResource(R.string.crash_reports), crashReports, stringResource(R.string.crash_reports_hint)) { on ->
            CrashReports.setEnabled(ctx, on)
            crashReports = on
        }
    }
    Group(null) {
        if (state.ending) CircularProgressIndicator(Modifier.padding(16.dp))
        else
            for (way in Leave.offered(state.deviceCount)) {
                if (way == Leave.Unpair) {
                    LinkRow(stringResource(DeviceKind.word(R.string.unpair_phone)), { leaving = way })
                    RowDivider()
                } else LinkRow(stringResource(R.string.delete_data), { leaving = way }, color = MaterialTheme.colorScheme.error)
            }
    }
    when (leaving) {
        Leave.Unpair ->
            ConfirmDialog(
                stringResource(DeviceKind.word(R.string.unpair_phone_title)),
                stringResource(R.string.unpair_text),
                stringResource(R.string.unpair),
                onDismiss = { leaving = null },
            ) {
                leaving = null
                account.leaveAccount(Leave.Unpair, state.generation) {
                    main.signedOut()
                    onLeft()
                }
            }
        Leave.Delete ->
            ConfirmDialog(
                stringResource(R.string.delete_data_title),
                stringResource(Leave.deletes(state.deviceCount)) + "\n\n" + stringResource(R.string.delete_api_keys),
                stringResource(R.string.delete),
                onDismiss = { leaving = null },
            ) {
                leaving = null
                account.leaveAccount(Leave.Delete, state.generation) {
                    main.signedOut()
                    onLeft()
                }
            }
        null -> {}
    }
}

internal enum class Leave {
    Unpair,
    Delete;

    companion object {
        fun offered(devices: Int?): List<Leave> = if (devices != null && devices > 1) listOf(Unpair, Delete) else listOf(Delete)

        fun deletes(devices: Int?): Int = if (devices == 1) R.string.delete_data_text else R.string.delete_data_everywhere
    }
}

internal fun List<Device>.underPhones(): List<Device> {
    val watches = filter { it.phone != null }.groupBy { it.phone }
    val listed = filter { it.phone == null }.flatMap { listOf(it) + watches[it.id].orEmpty() }
    return listed + (this - listed.toSet())
}

internal fun deviceIcon(d: Device): Int =
    when {
        d.watch -> R.drawable.ic_device_watch
        d.platform == "mac" -> R.drawable.ic_device_mac
        d.platform == "web" -> R.drawable.ic_globe
        else -> R.drawable.ic_device_phone
    }

@Composable
private fun Devices(state: AccountState, account: AccountViewModel, onPair: () -> Unit) {
    LifecycleResumeEffect(Unit) {
        account.loadDevices()
        onPauseOrDispose {}
    }
    var removing by remember { mutableStateOf<Device?>(null) }
    val devices = remember(state.devices) { state.devices?.underPhones() }
    if (devices == null) {
        CircularProgressIndicator(Modifier.size(20.dp))
    } else if (devices.isNotEmpty()) {
        Group(stringResource(R.string.heading_your_devices)) {
            devices.forEachIndexed { i, d ->
                if (i > 0) RowDivider()
                Row(
                    Modifier.fillMaxWidth()
                        .heightIn(min = 64.dp)
                        .padding(start = if (d.phone == null) 16.dp else 52.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        painterResource(deviceIcon(d)),
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(end = 12.dp).size(24.dp),
                    )
                    Column(Modifier.weight(1f)) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                            Text(d.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                            if (d.current) Tag(stringResource(DeviceKind.word(R.string.this_phone_tag)))
                        }
                        val now = System.currentTimeMillis()
                        val used =
                            if (now - d.lastSeenMs < 60_000) stringResource(R.string.just_now)
                            else
                                android.text.format.DateUtils.getRelativeTimeSpanString(
                                    d.lastSeenMs,
                                    now,
                                    android.text.format.DateUtils.MINUTE_IN_MILLIS,
                                )
                        Hint(listOfNotNull(d.platformName, stringResource(R.string.used_when, used)).joinToString(" · "))
                    }
                    if (!d.current) RemoveButton({ removing = d })
                }
            }
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        InkButton(stringResource(R.string.add_device), account::newPairCode, Modifier.fillMaxWidth())
        LineButton(onPair, Modifier.fillMaxWidth()) { Text(stringResource(R.string.pair_with_code)) }
    }

    removing?.let { d ->
        ConfirmDialog(
            stringResource(R.string.remove_device_title, d.name),
            stringResource(R.string.remove_other),
            stringResource(R.string.remove),
            onDismiss = { removing = null },
        ) {
            removing = null
            account.removeDevice(d)
        }
    }
    state.pairCode?.let { code -> PairCodeDialog(code, account::closePairCode) }
}

@Composable
private fun Tag(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelSmall,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier =
            Modifier.background(MaterialTheme.colorScheme.surfaceContainerHighest, RoundedCornerShape(6.dp))
                .padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

@Composable
private fun PairCodeDialog(code: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val link = "${BuildConfig.SITE}/pair?code=$code"
    val qr = remember(link) { qrBitmap(link, 480) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.add_device)) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.on_new_device_enter))
                Text(
                    "${code.take(3)} ${code.drop(3)}",
                    style = MaterialTheme.typography.headlineLarge.copy(fontWeight = FontWeight.Bold, letterSpacing = 4.sp),
                    modifier = Modifier.padding(vertical = 12.dp),
                )
                Text(stringResource(R.string.or_scan))
                Image(
                    BitmapPainter(qr.asImageBitmap()),
                    contentDescription = stringResource(R.string.qr_desc, code),
                    modifier = Modifier.size(200.dp).padding(8.dp),
                )
                Hint(stringResource(R.string.works_once))
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.done)) } },
        dismissButton = {
            TextButton(
                onClick = {
                    val send =
                        Intent(Intent.ACTION_SEND)
                            .setType("text/plain")
                            .putExtra(Intent.EXTRA_TEXT, L.s(R.string.pair_share_text, code, link))
                    ctx.startActivity(Intent.createChooser(send, L.s(R.string.send_pair_code)))
                }
            ) {
                Text(stringResource(R.string.send))
            }
        },
    )
}

private fun qrBitmap(text: String, size: Int): Bitmap {
    val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, mapOf(EncodeHintType.MARGIN to 2))
    val bmp = createBitmap(m.width, m.height)
    for (x in 0 until m.width) for (y in 0 until m.height) bmp[x, y] =
        if (m[x, y]) android.graphics.Color.BLACK else android.graphics.Color.WHITE
    return bmp
}

@Composable
private fun Classes(profile: ProfileDoc, campus: Campus?, account: AccountViewModel) {
    val ctx = LocalContext.current
    val h12 = hour12(ctx)
    val time = { m: Int -> minuteClock(m, h12) }
    val destinations = campus?.destinations.orEmpty()
    val order = WEEKDAYS.map { it.first }
    var changing by rememberSaveable { mutableStateOf<String?>(null) }
    var changingFrom by rememberSaveable { mutableStateOf<String?>(null) }
    var open by rememberSaveable { mutableStateOf(false) }
    var opened by rememberSaveable { mutableIntStateOf(0) }
    val all =
        (profile.trips.mapIndexed { i, t -> Triple(true, i, t) } + profile.manual.mapIndexed { i, t -> Triple(false, i, t) }).sortedWith(
            compareBy({ order.indexOf(it.third.day) }, { it.third.arriveByMin })
        )
    val changed = changing?.let { profile.openClass(it, changingFrom) }
    val drawn = rememberDrawn()
    var leaving by remember { mutableStateOf(mapOf<String, String>()) }
    var rows by remember { mutableStateOf(mapOf<String, String>()) }
    val scope = rememberCoroutineScope()
    val removeFirstLeaving = removing@{
        val (id, to) = leaving.entries.firstOrNull() ?: return@removing
        val now = account.state.value.profile ?: return@removing run { leaving = leaving - id }
        val removal = now.removal(id, to)
        if (now.copy().also(removal).missed) leaving = leaving - id
        else {
            val (imported, i) = now.classWithKey(id) ?: return@removing
            changing = changing?.let { now.openKeyWithout(it, changingFrom, imported, i) }
            leaving = now.leavingWithout(leaving, imported, i)
            rows = now.rowsWithout(rows, imported, i)
        }
        account.edit(change = removal)
    }
    val title =
        when {
            profile.unplaced.isEmpty() -> if (all.isEmpty()) classCount(0) else null
            all.isEmpty() -> null
            else -> stringResource(R.string.scheduled)
        }
    Group(title) {
        for ((imported, i, t) in all) {
            val seen = profile.classAt(imported, i)
            val id = profile.classKey(imported, i) ?: "$imported:$i"
            val expanded = changed == (imported to i)
            val state = stringResource(if (expanded) R.string.a11y_expanded else R.string.a11y_collapsed)
            key(rowId(rows, id)) {
                FoldRow(shown = id !in leaving, arriving = drawn && !imported) {
                    Column(Modifier.outOfReach(id in leaving)) {
                        Row(
                            Modifier.fillMaxWidth()
                                .clickable(role = Role.Button, onClickLabel = stringResource(R.string.a11y_change_stop, t.label)) {
                                    changing = if (expanded) null else profile.classKey(imported, i)
                                    changingFrom = t.to
                                }
                                .semantics { stateDescription = state }
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(t.label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
                                val about =
                                    listOfNotNull(
                                        "${dayShort(t.day)} ${time(t.arriveByMin)}",
                                        campus?.stopLine(t.to),
                                        if (imported) null else stringResource(R.string.added_by_hand),
                                    )
                                Hint(about.joinToString(" · "))
                            }
                            FoldChevron(expanded)
                        }
                        AnimatedVisibility(expanded, enter = unfold, exit = foldAway) {
                            Column(Modifier.outOfReach(!expanded).padding(start = 16.dp, end = 16.dp, bottom = 12.dp)) {
                                WherePicker(stringResource(R.string.change_stop, t.label), destinations, null, folds = true) { d ->
                                    if (d != null && seen != null) {
                                        account.edit {
                                            it.setClassStop(imported, i, seen, if (d.kind == "landmark") d.code else d.stopCode)
                                        }
                                        changing = null
                                    }
                                }
                                RemoveButton({
                                    if (seen == null || id in leaving) return@RemoveButton
                                    leaving = leaving + (id to t.to)
                                    scope.afterFold(removeFirstLeaving)
                                })
                            }
                        }
                        RowDivider()
                    }
                }
            }
        }
        AddRow(stringResource(R.string.add_by_hand)) {
            open = !open
            if (open) {
                opened++
                account.loadCampus()
            }
        }
        AnimatedVisibility(open, enter = unfold, exit = foldAway) {
            Column(Modifier.outOfReach(!open)) {
                RowDivider()
                val settled = transition.currentState == EnterExitState.Visible && !transition.isRunning
                key(opened) { AddClass(destinations, account, profile.limits.label, settled) { open = false } }
            }
        }
    }
    val usual =
        profile.usual
            .mapNotNull { u -> profile.places.firstOrNull { it.key == u.place }?.let { u to it } }
            .sortedWith(compareBy({ order.indexOf(it.first.day) }, { it.first.atMin }))
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    if (usual.isNotEmpty()) {
        Group(stringResource(R.string.every_week)) {
            usual.forEachIndexed { n, (u, place) ->
                if (n > 0) RowDivider()
                val id = "${u.place}|${u.day}|${u.atMin}"
                val expanded = editing == id
                val said = stringResource(if (expanded) R.string.a11y_expanded else R.string.a11y_collapsed)
                Row(
                    Modifier.fillMaxWidth()
                        .clickable(role = Role.Button) { editing = if (expanded) null else id }
                        .semantics { stateDescription = said }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text("${dayShort(u.day)} ${time(u.atMin)} · ${place.label}", style = MaterialTheme.typography.bodyLarge)
                        if (campus != null) Hint(campus.stopLine(place.to))
                    }
                    FoldChevron(expanded)
                }
                AnimatedVisibility(expanded, enter = unfold, exit = foldAway) {
                    Box(Modifier.outOfReach(!expanded).padding(start = 4.dp, bottom = 8.dp)) {
                        RemoveButton({ account.edit { it.removeUsual(u) } })
                    }
                }
            }
        }
    }
}

@Composable
private fun AddClass(destinations: List<Destination>, account: AccountViewModel, maxLabel: Int, settled: Boolean, onDone: () -> Unit) {
    var day by rememberSaveable { mutableIntStateOf(1) }
    var start by rememberSaveable { mutableStateOf<Int?>(null) }
    var end by rememberSaveable { mutableStateOf<Int?>(null) }
    var label by rememberSaveable { mutableStateOf("") }
    var where by remember { mutableStateOf<Destination?>(null) }
    val tooSoon = TimetableClass.endsTooSoon(start, end)
    val firstEnd = end ?: TimetableClass.suggestedEnd(start ?: USUAL_START_MIN)
    val reveal = remember { BringIntoViewRequester() }
    LaunchedEffect(settled) {
        if (!settled) return@LaunchedEffect
        withFrameNanos {}
        reveal.bringIntoView()
    }
    Column(Modifier.bringIntoViewRequester(reveal).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Choice(stringResource(R.string.day), WEEKDAYS, day, { day = it ?: 1 })
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TimeButton(stringResource(R.string.starts), start, { start = it }, Modifier.weight(1f))
            TimeButton(
                stringResource(R.string.ends),
                end,
                { end = it },
                Modifier.weight(1f),
                enabled = firstEnd != null,
                initial = { firstEnd ?: USUAL_START_MIN },
            )
        }
        if (tooSoon)
            Text(
                stringResource(R.string.ends_too_soon),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        if (firstEnd == null) Hint(stringResource(R.string.no_later_end), Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        OutlinedTextField(
            label,
            { if (it.length <= maxLabel) label = it },
            label = { Text(stringResource(R.string.name_eg_gym)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        WherePicker(stringResource(R.string.where), destinations, where) { where = it }
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onDone) { Text(stringResource(R.string.cancel)) }
            Spacer(Modifier.weight(1f))
            InkButton(
                stringResource(R.string.add),
                {
                    val s = start
                    val w = where
                    if (s != null && w != null) {
                        account.edit {
                            it.addManual(
                                TimetableClass(
                                    day,
                                    s,
                                    end,
                                    if (w.kind == "landmark") w.code else w.stopCode,
                                    label.trim(),
                                    "",
                                )
                            )
                        }
                        onDone()
                    }
                },
                enabled = start != null && !tooSoon && where != null && label.isNotBlank(),
            )
        }
    }
}

@Composable
private fun Favourites(profile: ProfileDoc, campus: Campus?, account: AccountViewModel) {
    val placeName = { code: String -> campus?.placeName(code) ?: code }
    var note by remember { mutableStateOf<String?>(null) }
    val edits = LocalFavouriteEdits.current
    val saved = profile.places.associateBy { it.to }
    val limit = profile.limits.places
    val full = saved.size >= limit
    val timetable =
        (profile.trips + profile.manual)
            .groupBy { it.to }
            .map { (to, classes) ->
                Destination(
                    to,
                    placeName(to),
                    to,
                    "timetable",
                    detail = classes.map { it.label.substringBefore(" @ ") }.distinct().joinToString(L.s(R.string.list_sep)),
                )
            }
            .sortedBy { it.label }
    val others = saved.values.filterNot { place -> timetable.any { it.code == place.to } }
    Group(null) {
        Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
            WherePicker(
                stringResource(R.string.add_favourite),
                campus?.destinations.orEmpty(),
                null,
                timetable,
                enabled = !full,
                supportingText = {
                    val message = if (full) R.string.favourites_limit else R.string.favourites_count
                    Hint(stringResource(message, saved.size, limit), Modifier.padding(top = 6.dp))
                    if (!full) note?.let { Hint(it) }
                },
                timetableRow = { d ->
                    val place = saved[d.code]
                    val custom = place?.label?.takeUnless { it == profile.placeLabel(d.label) }
                    FavouriteRow(custom ?: d.label, d.detail, place != null, !full || place != null) {
                        note = null
                        if (place == null) edits.star(d.code, d.label) else edits.remove(d.code, recoverable = custom == null)
                    }
                },
            ) { d ->
                if (d == null) return@WherePicker
                val to = if (d.kind == "landmark") d.code else d.stopCode
                val same = saved[to]
                note =
                    when {
                        same != null -> L.s(R.string.already_favourite, same.label)
                        full -> null
                        else -> {
                            val label = if (d.kind == "building" || d.kind == "room") d.code else d.label
                            account.edit { it.addPlace(label, to) }
                            null
                        }
                    }
            }
        }
    }
    if (others.isNotEmpty())
        Group(stringResource(R.string.heading_your_favourites)) {
            Column(Modifier.padding(horizontal = 16.dp)) {
                others.forEachIndexed { i, place ->
                    key(place.key) {
                        if (i > 0) RowDivider()
                        FavouriteRow(place.label, campus?.stopLine(place.to)?.takeIf { place.label != placeName(place.to) }, true, true) {
                            note = null
                            edits.remove(place.to)
                        }
                    }
                }
            }
        }
    LaunchedEffect(Unit) { account.loadCampus() }
}

@Composable
private fun FavouriteRow(label: String, detail: String?, saved: Boolean, enabled: Boolean, toggle: () -> Unit) {
    Row(
        Modifier.fillMaxWidth()
            .toggleable(saved, enabled = enabled, role = Role.Checkbox) { toggle() }
            .heightIn(min = 52.dp)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyLarge)
            if (!detail.isNullOrBlank()) Hint(detail)
        }
        StarIcon(saved, Modifier.padding(horizontal = 8.dp).alpha(if (enabled) 1f else 0.38f))
    }
}

@Composable
private fun NearbyWidgetSettings() {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val on = NewToNus.on(ctx)
    var exact by remember { mutableStateOf(LeaveAlerts.canBeExact(ctx)) }
    LifecycleResumeEffect(Unit) {
        exact = LeaveAlerts.canBeExact(ctx)
        onPauseOrDispose {}
    }
    Group(stringResource(R.string.nearby_widget)) {
        FieldRow(
            stringResource(R.string.widget_minutes),
            Modifier.clickable { runCatching { ctx.startActivity(LeaveAlerts.exactAlarmSettings(ctx)) } },
            sub = stringResource(if (exact) R.string.allowed else R.string.widget_minutes_off),
        ) {
            if (!exact)
                LineButton(onClick = { runCatching { ctx.startActivity(LeaveAlerts.exactAlarmSettings(ctx)) } }) {
                    Text(stringResource(R.string.allow))
                }
        }
        RowDivider()
        ToggleFieldRow(stringResource(R.string.new_to_nus), on) {
            NewToNus.set(ctx, it)
            scope.launch { redrawWidgets(ctx) }
        }
    }
}

@Composable
private fun ThemePicker() {
    val ctx = LocalContext.current
    var pref by remember { mutableStateOf(Theme.pref(ctx)) }
    Group(stringResource(R.string.theme)) {
        Pills(
            listOf(
                Theme.AUTO to stringResource(R.string.auto),
                Theme.LIGHT to stringResource(R.string.theme_light),
                Theme.DARK to stringResource(R.string.theme_dark),
            ),
            pref,
            {
                Theme.set(ctx, it)
                pref = it
            },
            Modifier.padding(16.dp),
        )
    }
}

@Composable
private fun ClockPills(profile: ProfileDoc?, account: AccountViewModel) {
    Pills(
        listOf(
            Clock.AUTO to stringResource(R.string.auto),
            Clock.H12 to stringResource(R.string.clock_12),
            Clock.H24 to stringResource(R.string.clock_24),
        ),
        profile?.clock ?: Clock.AUTO,
        account::setClock,
        Modifier.padding(16.dp),
    )
}

@Composable
private fun LanguagePicker(account: AccountViewModel) {
    val ctx = LocalContext.current
    Group(stringResource(R.string.language)) {
        Pills(
            listOf(Lang.AUTO to stringResource(R.string.auto), Lang.EN to "English", Lang.ZH to "中文"),
            Lang.pref(ctx),
            account::setLang,
            Modifier.padding(16.dp),
        )
    }
}
