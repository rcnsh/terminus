package sh.rcn.terminus

import java.io.File
import java.util.Properties
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class WiringTest {
    private fun source(name: String) = File("src/main/java/sh/rcn/terminus/$name.kt").readText()

    @Test
    fun aRequestThatIsNotHarmlessTwiceGoesOnce() {
        val sends = Regex("""Http\.status\(conn, body.*\)""").findAll(source("Api")).map { it.value }.toList()
        assertTrue(sends.toString(), sends.size == 1 && sends.single().endsWith("once = !harmlessTwice(method, path))"))
    }

    @Test
    fun aListOnItsWayIsKeptUntilThePhoneHasMoved() {
        val load = source("ui/MainViewModel").substringAfter("private fun loadDay(place: Fix?)").substringBefore("viewModelScope.launch")
        val kept = load.indexOf("if (dayJobLang == lang && DayAsk.samePlace(dayJobPlace, place)) return")
        assertTrue(kept in 0 until load.indexOf("dayJob?.cancel()"))
        assertTrue("dayJobPlace = place" in load)
    }

    @Test
    fun aReplyIsUsedOnlyWhileItsTokenIsTheOneKept() {
        val reading = source("ui/AccountViewModel").substringAfter("inner class Reading(").substringBefore("private fun noAccount()")
        assertTrue(reading, Regex("""val current\s+get\(\) = store\.token == token""").containsMatchIn(reading))
        assertTrue(reading, "if (!saver.takes(token, askedAt)) return" in reading)
    }

    @Test
    fun searchReadsTheCampusListThePhoneKeeps() {
        val model = source("ui/MainViewModel")
        assertTrue("MapFiles.campus(" in model.substringAfter("fun loadDestinations()"))
        assertTrue("and takes up a changed one", "MapFiles.onCampusChange({ _state.value.destinations.isNotEmpty() }" in model)
        assertTrue("fun destinations()" !in source("Api"))
    }

    @Test
    fun setupsHomeStopIsReadOutAsOneButton() {
        val field = source("ui/HomeStopPicker").substringAfter("fun HomeStopField(").substringBefore("\n}\n")
        assertTrue(field, "clickable(role = Role.Button)" in field)
        assertFalse("text merged on its own is read without its button", "semantics(" in field)
    }

    private fun metaData(): List<Element> {
        val config =
            Properties().apply { WiringTest::class.java.getResourceAsStream("/com/android/tools/test_config.properties").use(::load) }
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(config.getProperty("android_merged_manifest")))
        val all = doc.getElementsByTagName("meta-data")
        return (0 until all.length).map { all.item(it) as Element }
    }

    @Test
    fun firebaseGivesNoTokenUntilOneIsAskedFor() {
        val autoInit = metaData().filter { it.getAttribute("android:name") == "firebase_messaging_auto_init_enabled" }
        assertEquals(listOf("false"), autoInit.map { it.getAttribute("android:value") })
        val sync = source("Push").substringAfter("fun sync(ctx: Context) {").substringBefore("\n    }\n")
        assertTrue(sync, sync.indexOf("if (!Store(app).paired") in 0 until sync.indexOf("FirebaseMessaging.getInstance().token"))
    }

    @Test
    fun eachTodayRowIsOneChildOfTheWidgetsColumnWhichKeepsTen() {
        val today = source("widget/WidgetLayouts").substringAfter("private fun Today(").substringBefore("\n}\n")
        val rows = today.substringAfter("items.forEach { item ->\n").substringBefore("\n        }\n")
        val children = rows.lines().filter { Regex("^ {12}\\S").containsMatchIn(it) }
        assertEquals(listOf("            Column(GlanceModifier.fillMaxWidth()) {", "            }"), children)
    }

    @Test
    fun theWidgetsDrawOnlyTheAnswerTheirFrameKeeps() {
        val content = source("widget/NextBusWidget").substringAfter("private fun Content(").substringBefore("sealed interface Tap")
        assertTrue("val answer = frame.answer\n" in content)
        assertEquals("kept is only for the frame", 2, Regex("\\bkept\\b").findAll(content).count())
    }

    @Test
    fun noWidgetCountsDownToABusAsNothingRedrawsItEachMinute() {
        val widgets = File("src/main/java/sh/rcn/terminus/widget").listFiles()!!
        assertTrue(widgets.any { it.name == "WidgetJourney.kt" })
        assertEquals(emptyList<String>(), widgets.filter { "busIn(" in it.readText() }.map { it.name })
    }

    @Test
    fun theLiveNotificationShowsAndRestartsOnlyForATripThatIsNotOver() {
        val live = source("LiveService")
        assertTrue("val cached = showable(store.lastAnswer()?.first, ServerClock.now())" in live)
        val run = live.substringAfter("private suspend fun run()").substringBefore("private fun draw(")
        assertTrue("store.liveWakeOwed = false" in run.substringBefore("while (scope.isActive)"))
        assertTrue("if (!holdLive(wait, wake, Store.answerChanges) { draw(store) }) break" in run)
        assertFalse("only draw shows it", "notify(" in run)
        val draw = live.substringAfter("private fun draw(").substringBefore("override fun onDestroy()")
        assertTrue("val answer = showable(kept, now)" in draw)
        assertTrue("store.liveWakeOwed = answer == null || ended\n            return null" in draw.substringBefore("notify("))
        val show = draw.substringAfter("private fun show(").substringBefore("notify(")
        assertTrue("a refresh that lands after the trip was ended draws nothing", "if (store.hasEnded(answer)) return false" in show)
        assertTrue("synchronized(showing)" in show && "synchronized(showing)" in live.substringAfter("fun endTrip("))
        assertTrue("LiveService.showable(store.lastAnswer()?.first" in source("widget/Refresher").substringAfter("class RefreshReceiver"))
    }

    @Test
    fun everyScreenHearsOfANewLanguage() {
        val changed = source("ui/MainActivity").substringAfter("before.locales != newConfig.locales").substringBefore("}")
        for (model in listOf("vm", "account", "buses")) assertTrue(model, "$model.languageChanged()" in changed)
    }

    @Test
    fun workManagerDoesNotStartItself() {
        val started = metaData().filter { it.getAttribute("android:value") == "androidx.startup" }.map { it.getAttribute("android:name") }
        assertFalse("androidx.work.WorkManagerInitializer" in started)
        assertTrue("the others still start: $started", "androidx.lifecycle.ProcessLifecycleInitializer" in started)
    }

    @Test
    fun theAppTellsWorkManagerWhatToDoWithAStoreItCannotOpen() {
        val app = source("Push").substringAfter("class TerminusApp")
        assertTrue(app.startsWith(" : Application(), WorkConfiguration.Provider"))
        assertTrue("get() = WorkConfiguration.Builder().surviving { CrashReports.caught(this, it) }" in app)
        assertTrue("WorkManager.getInstance(this)" in app.substringAfter("onCreate").substringBefore("\n    }\n"))
    }

    @Test
    fun theStorageKeyIsMadeBeforeATokenIsAskedFor() {
        val room = source("Store").substringAfter("val tokenRoom = ").substringBefore("\n")
        assertTrue(room, "makeKey = { key() }" in room)
    }

    @Test
    fun aTokenThatCannotBeKeptIsSaidInItsOwnWords() {
        val fail = source("ui/AccountViewModel").substringAfter("private fun fail(e: Throwable)").substringBefore("\n        }\n")
        assertTrue(fail, "is TokenNotKept -> e.said()" in fail)
        val pair = source("ui/MainViewModel").substringAfter("fun <T : Any> pairingStep(").substringBefore("\n    }\n")
        val caught = pair.substringAfter("catch (e: TokenNotKept) {").substringBefore("}")
        assertEquals("e.said()", caught.trim())
    }

    @Test
    fun bothResidencePickersShowTheResidenceTheProfileNamesAndSaveItsCode() {
        val pickers =
            mapOf(
                "setup" to source("ui/Onboarding").substringAfter("\ninternal fun HomePicker(").substringBefore("\n}\n"),
                "Settings" to source("ui/TripsSettings").substringAfter("\nprivate fun HomeGroup(").substringBefore("\n}\n"),
            )
        for ((where, picker) in pickers) {
            assertTrue("$where shows the profile's residence", "val residence = campus.residenceOf(profile)\n" in picker)
            assertTrue("$where saves the residence picked", "pick.residence(r)\n" in picker)
            assertFalse("$where finds no residence by its stops", Regex("""\.stops\s*==|==\s*stops\b""").containsMatchIn(picker))
            assertFalse("$where saves no residence as stops alone", "setHomeStops(r.stops)" in picker)
        }
        val picked = source("ui/HomePick").substringAfter("fun residence(r: Residence) {").substringBefore("\n    }\n")
        assertTrue(picked, picked.endsWith("account.edit { it.setResidence(r) }"))
    }

    @Test
    fun bothHomeStopSearchesLeaveTheOtherStopsToHomePick() {
        for (screen in listOf("ui/Onboarding", "ui/TripsSettings")) {
            val code = source(screen)
            assertTrue(screen, "HomeStopSheet(campus, stops.firstOrNull(), pick)" in code)
            assertFalse("$screen sets the stops itself", "setHomeStops(" in code)
        }
    }

    @Test
    fun continueAndBackInSetupSendAHomeThatWaits() {
        val setup = source("ui/Onboarding")
        val back = setup.substringAfter("val back: () -> Unit = {").substringBefore("\n    }\n")
        val next = setup.substringAfter("val next: () -> Unit = {").substringBefore("\n        }\n")
        for (press in listOf(back, next)) assertTrue(press, press.indexOf("account.saveNow()") in 0 until press.indexOf("go(step"))
    }

    @Test
    fun theHomeStopSearchMarksTheChosenStopAndCanRemoveIt() {
        val picker = source("ui/HomeStopPicker")
        assertTrue("if (selected != null && query.isBlank())" in picker)
        assertTrue("TextButton(onClick = { choose(null) }) { Text(stringResource(R.string.remove_home_stop)) }" in picker)
        assertTrue(".selectable(chosen, role = Role.RadioButton) { choose(stop.code) }" in picker)
        assertTrue("if (chosen) Tick(" in picker)
    }

    @Test
    fun residencesInSetupTakeTheColumnsTheirNamesFitIn() {
        val step = source("ui/Onboarding").substringAfter("val columns = residenceColumns(campus, room)").substringBefore("SIGN_GAP")
        val grids = Regex("TwoColumns\\((common|cells), .*").findAll(step).map { it.value }.toList()
        assertEquals(grids.toString(), 2, grids.size)
        assertTrue(grids.toString(), grids.all { "columns = columns" in it })
    }

    @Test
    fun aClosingHomeStopSearchTakesNoSecondStop() {
        val choose = source("ui/HomeStopPicker").substringAfter("val choose = {").substringBefore("\n    }\n")
        val open = choose.indexOf("if (!closing && sheet.targetValue != SheetValue.Hidden) {")
        assertTrue(open in 0 until choose.indexOf("pick.stop(campus, code)"))
        assertTrue("close()" in choose)
    }

    @Test
    fun aSectionSlideStartedByATapNeverChoosesAPageItPasses() {
        val buses = source("ui/BusesScreen")
        assertTrue("sections.settledPage.takeUnless { sections.isScrollInProgress || sectionPlace.led || swipe.movesPages }" in buses)
        val slide = buses.substringAfter("fun slideTo(target: Int) {").substringBefore("\n    }\n")
        assertTrue(slide.indexOf("led = true") in 0 until slide.indexOf("slide = scope.launch {"))
        assertTrue(slide.indexOf("ensureActive()") in 0 until slide.indexOf("led = false"))
    }

    @Test
    fun aSegmentShowsKeyboardFocusWithoutATouchRipple() {
        val segment = source("ui/BusesScreen").substringAfter("private fun Modifier.segment(").substringBefore("\n}\n")
        assertTrue("interactionSource = touches, indication = null" in segment)
        assertTrue("if (focused) Modifier.border(" in segment)
    }

    @Test
    fun theSheetClosesOnlyOnceAChoiceIsSaved() {
        val sheet = source("ui/BusComparison")
        assertTrue("panel.choice.eachEnded { if (it.closesSheet(vm.state.value.answers[it.target])) panel.sheet.close() }" in sheet)
        val closed = sheet.substringAfter("WhenClosed(panel.sheet.modal) {").substringBefore("\n    }\n")
        assertTrue("vm.forgetChoice()" in closed && "panel.closed()" in closed)
        assertTrue("its buses gone, it goes with its choice", "if (panel.over && choice == null) panel.sheet.close()" in sheet)
        assertTrue("onDispose(panel::gone)" in sheet)
        assertTrue("val canChoose = !busy && saved == null" in sheet)
        assertTrue("enabled = row.selected || canChoose," in sheet)
        assertTrue("TextButton(onClick = { choose(null) }, enabled = canChoose," in sheet)
        assertTrue("LostChoiceNotice(vm, snackbars)" in source("ui/MainActivity"))
        assertEquals("a note speaks once per failure", 2, sheet.split("{ if (speaks) liveRegion = LiveRegionMode.Polite }").size - 1)
        assertFalse("{ liveRegion" in sheet)
        assertTrue("remember(choice) { SaidOnce(over = choice != null && choice === told) }" in sheet)
        assertTrue("the card leaves it to the snackbar", "ChoiceNote(it.said(compare), it, null," in sheet)
        assertTrue("if (closing != null || !sheet.modal" in source("ui/WarmSheet"))
    }

    @Test
    fun aConnectionThatComesBackRefreshesNowOnce() {
        assertTrue("vm.link.collect { if (it == Link.Back) vm.load(restart = true, waiting = false) }" in source("ui/MainScreen"))
    }

    @Test
    fun nowOffersLocationUntilItIsAllowed() {
        assertFalse("location.ask()" in source("ui/NearbyScreen"))
        assertTrue("if (!location.blocked) TextButton(onClick = location.ask)" in source("ui/LocationAsk"))
        assertTrue("if (location.blocked || location.offersSettings) {\n" in source("ui/LocationAsk"))
        assertTrue("vm.nearbyShown(false)\n                location.left()\n" in source("ui/NearbyScreen"))
        val now = source("ui/MainScreen")
        assertTrue("val location = rememberLocationAsk { vm.load() }" in now)
        assertTrue("location.recheck()\n            whileCardShows(" in now)
        assertTrue("if (!location.allowed) LocationCard(stringResource(R.string.location_ask), location, place)" in now)
    }

    @Test
    fun setupShowsAnImportedTimetableUntilContinueAndNeverAsksForAStop() {
        val step = source("ui/Onboarding").substringAfter("\nprivate fun TimetableStep(").substringBefore("\n}\n")
        assertTrue("next = { if (pending) account.import(link) else next() }," in step)
        assertEquals("only Continue and I'll do this later move on", 2, Regex("\\bnext\\(\\)|= next\\b").findAll(step).count())
        assertTrue("Week(classes, state.campus, added)" in step)
        assertFalse("WherePicker(" in source("ui/Onboarding"))
    }

    @Test
    fun settingsAndSetupCutNoValueClassPlaceOrStop() {
        val limit = Regex("""maxLines = .*|softWrap = false.*|singleLine = .*""")
        val files =
            listOf(
                "Settings",
                "SettingsParts",
                "TripsSettings",
                "TimetableSettings",
                "DeveloperSettings",
                "Onboarding",
                "Pickers",
                "PairScreen",
                "WelcomeScreen",
            )
        val limits =
            files.associateWith { f -> source("ui/$f").lines().mapNotNull { limit.find(it)?.value } }.filterValues { it.isNotEmpty() }
        val typed = "singleLine = true,"
        assertEquals(
            mapOf(
                "Settings" to
                    listOf(
                        "maxLines = if (page == SettingsPage.Favourites) FAVOURITE_LINES else Int.MAX_VALUE,",
                        "maxLines = 10,",
                        typed,
                        typed,
                    ),
                "Onboarding" to listOf("maxLines = 1,", "softWrap = false,", typed),
                "PairScreen" to listOf(typed),
            ),
            limits,
        )
        assertTrue(
            "the names of setup's steps",
            "stringResource(name)," in source("ui/Onboarding").substringBefore("maxLines = 1,").takeLast(300),
        )
    }

    @Test
    fun skippedClassesStayFoldedBelowTheTimetableAndCanBeRestored() {
        val page =
            source("ui/Settings")
                .substringAfter("\n        SettingsPage.Timetable ->\n            Groups {")
                .substringBefore("\n            }\n")
        assertTrue(
            page,
            page.indexOf("Classes(profile, state.campus, account)") in 0 until page.indexOf("SkippedClasses(profile, state, account)"),
        )
        val list = source("ui/TimetableSettings").substringAfter("\ninternal fun SkippedClasses(").substringBefore("\n}\n")
        assertTrue("if (rows.isEmpty() || state.importing) return\n" in list)
        assertTrue("var open by rememberSaveable { mutableStateOf(false) }" in list)
        assertTrue("TextButton(onClick = { account.restoreSkipped(u) })" in list)
        assertFalse("SkippedClasses(" in source("ui/Onboarding"))
    }

    @Test
    fun theTimetablePageOpensWithTheLinkItsImportIsAbout() {
        val form = source("ui/TimetableSettings").substringAfter("\ninternal fun NusmodsImport(").substringBefore("\n}\n")
        assertTrue("var link by rememberSaveable { mutableStateOf(state.linkShown) }\n" in form)
        assertTrue("var changing by rememberSaveable { mutableStateOf(state.importLink != null) }\n" in form)
    }

    @Test
    fun aLinePageScrollsToItsMessageOrYourStop() {
        val page = source("ui/BusesScreen").substringAfter("\nprivate fun LineRoute(").substringBefore("\n}\n")
        assertTrue("val aim = LineAim.of(line?.running, failure)\n" in page)
        assertTrue("LaunchedEffect(aim) {" in page)
        assertTrue("lineScroll.follow(aim, { scroll.value }, yourStop) { scroll.animateScrollTo(it) }" in page)
    }

    @Test
    fun aBusesSectionDrawnBesideTheOneShownAsksForNothing() {
        val home = source("ui/BusesScreen").substringAfter("\nprivate fun Home(").substringBefore("\n}\n")
        val pages = home.substringAfter("HorizontalPager(\n                    sections,")
        assertTrue(pages, "selected,\n                                    nearbyActive,\n" in pages)
        assertTrue(pages, "if (state.section == BusSection.Pinned)\n                                    Refreshing(pinned," in pages)
        assertTrue(pages, "if (services) LinesPolling(vm)\n" in pages)
        assertEquals(1, Regex("""\bRefreshing\(""").findAll(home).count())
        assertEquals(1, Regex("""\bLinesPolling\(""").findAll(home).count())
        assertTrue("val nearbyActive = state.section == BusSection.Nearby && " in source("ui/BusesScreen"))
    }

    @Test
    fun nearbyTakesBlockedFromWhatTheLocationDialogDid() {
        val prompt =
            source("ui/PermissionAsk")
                .substringAfter("\ninternal fun rememberPermissionAsk(")
                .substringBefore("\nprivate class AndroidPrompt(")
        assertTrue(prompt, "            if (prompt.answered(it)) onAnswered()\n" in prompt)
        assertTrue(prompt, "        prompt.resumed()\n        onPauseOrDispose { prompt.paused() }\n" in prompt)
        assertTrue("override val sdk = Build.VERSION.SDK_INT\n" in source("ui/PermissionAsk"))
        val ask = source("ui/LocationAsk").substringAfter("\ninternal fun rememberLocationAsk(").substringBefore("\n}\n")
        assertTrue(ask, "rememberPermissionAsk(" in ask)
        assertTrue(ask, "ask = permission::ask,\n" in ask)
        assertTrue(ask, "        allowed,\n        precise,\n        permission.blocked,\n        permission.offersSettings,\n" in ask)
    }

    @Test
    fun notificationsAskThroughTheSamePromptAsLocationAndAreCheckedAgainWhenTheWindowIsUsed() {
        val ask = source("ui/NotifyAsk").substringAfter("\ninternal fun rememberNotifyAsk(").substringBefore("\n}\n")
        assertTrue(ask, "rememberPermissionAsk(\n                listOf(Manifest.permission.POST_NOTIFICATIONS)," in ask)
        for (screen in listOf("ui/Onboarding", "ui/Settings", "ui/MainScreen")) {
            assertFalse(screen, "POST_NOTIFICATIONS" in source(screen))
        }
        assertTrue("if (hasFocus) vm.windowFocused()\n" in source("ui/MainActivity"))
    }

    @Test
    fun setupsReminderRowOpensSettingsOnlyWhenBlocked() {
        val step = source("ui/Onboarding").substringAfter("\nprivate fun PermissionsStep(").substringBefore("\n}\n")
        assertTrue(step, "val notify = rememberNotifyAsk(state.generation) { main.setLeaveAlerts(true) }\n" in step)
        assertTrue(step, "val notifyBlocked = notify.access(LeaveAlerts.CHANNEL).blocked\n" in step)
        assertTrue(step, "ask = stringResource(if (notifyBlocked) R.string.open_settings else R.string.turn_on),\n" in step)
        assertTrue(step, "openSettings = { notify.openSettings(LeaveAlerts.CHANNEL) }.takeIf { notify.offersSettings },\n" in step)
        assertTrue(step, "openSettings = location.openSettings.takeIf { location.offersSettings },\n" in step)
        assertTrue(step, "show(StepBar(NextLabel.of(STEPS - 1, STEPS, chosen = true), next, back))" in step)
    }

    @Test
    fun eachNotificationSwitchTurnsOnItsOwnSettingAndWarnsAboutItsOwnChannel() {
        val page = source("ui/Settings").substringAfter("\nprivate fun NotificationSettings(").substringBefore("\n}\n")
        assertTrue(page, "if (channel == LeaveAlerts.CHANNEL) main.setLeaveAlerts(on) else main.setLiveUpdates(on)" in page)
        for ((channel, choice) in listOf("LeaveAlerts.CHANNEL" to "ui.leaveAlerts", "LiveService.CHANNEL" to "ui.liveUpdates")) {
            assertTrue(page, "$choice,\n            onChange = { pick($channel, it) },\n" in page)
            assertTrue(page, "offInAndroid = notify.channelOff($channel, wanted),\n" in page)
            assertTrue(page, "openSettings = { notify.openSettings($channel) },\n" in page)
        }
    }

    @Test
    fun setupsLocationRowAsksThroughTheSameLocationDialogAndLooksAgainOnComingBack() {
        val step = source("ui/Onboarding").substringAfter("\nprivate fun PermissionsStep(").substringBefore("\n}\n")
        assertTrue(step, "val location = rememberLocationAsk {}\n" in step)
        assertTrue(step, "done = location.precise,\n" in step)
        assertTrue(step, "val roughly = location.allowed && !location.precise\n" in step)
        assertTrue(step, "partly = stringResource(R.string.location_approximate).takeIf { roughly },\n" in step)
        assertTrue(step, "if (location.blocked) location.openSettings() else location.ask()\n" in step)
        assertTrue(step, "LookAgain {\n        location.recheck()\n" in step)
        assertFalse(step, "ACCESS_FINE_LOCATION" in step)
    }

    @Test
    fun aSaveEndsItsTiming() {
        val saved = source("ui/AccountViewModel").substringAfter("override fun saved(").substringBefore("notes.saved(more)")
        assertTrue(saved, "\n                        Waits.drawn(listOfNotNull(saveWait))" in saved)
    }

    @Test
    fun aClassOrAPlaceIsNamedByWhereItGoesWhichMayBeNoStop() {
        for (screen in listOf("ui/Settings", "ui/Onboarding")) {
            val asStops = Regex("""\bstopName\((\w+\.)?to\)""").findAll(source(screen)).map { it.value }.toList()
            assertTrue("$screen names $asStops as stops", asStops.isEmpty())
        }
        val classes = source("ui/Settings").substringAfter("\nprivate fun Classes(").substringBefore("\n}\n")
        assertTrue("a class", "campus?.stopLine(t.to)" in classes)
        assertTrue("a weekly place", "Hint(campus.stopLine(place.to))" in classes)
        assertTrue("a favourite", "campus?.stopLine(place.to)" in source("ui/Settings").substringAfter("\nprivate fun Favourites("))
        assertTrue("a class in setup", "StopChip(campus?.placeName(t.to) ?: t.to)" in source("ui/Onboarding"))
    }

    @Test
    fun aFailedRefreshRedrawsAnAlertThatIsShowingAndTouchesNoAlarm() {
        val alerts = source("LeaveAlerts")
        val unconfirm = alerts.substringAfter("fun unconfirm(ctx: Context) {").substringBefore("\n    }\n")
        assertTrue(unconfirm, unconfirm.trimStart().startsWith("if (!showing(ctx)) return"))
        assertTrue("a newer answer waits", "takeIf { isAbout(" in unconfirm.substringAfter("store.whileFailed {"))
        assertTrue(unconfirm, "post(ctx, it, now, quiet = true)" in unconfirm)
        assertFalse(unconfirm, "larm(" in unconfirm)
        val post = alerts.substringAfter("private fun post(").substringBefore("\n    }\n")
        assertTrue("if (quiet) return true" in post.substringBefore("larm(ctx, ACTION_RIDE"))
        assertTrue("val alert = !quiet &&" in post)
        assertTrue("if (!quiet) store.leaveAlertedMoment = moment" in post)
        val app = source("ui/MainViewModel").substringAfter("private fun keepFailure(").substringBefore("\n    }\n")
        assertTrue(app, "!= Store.Failure.First) return" in app.substringBefore("LeaveAlerts.unconfirm("))
        val waiting = source("widget/Refresher").substringAfter("suspend fun redrawWhileWaiting(").substringBefore("\n    }\n")
        assertTrue(waiting, "if (failure == Store.Failure.First) LeaveAlerts.unconfirm(ctx)" in waiting)
    }
}
