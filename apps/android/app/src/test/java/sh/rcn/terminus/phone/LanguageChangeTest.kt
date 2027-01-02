package sh.rcn.terminus.phone

import java.io.File
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.Campus
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.L
import sh.rcn.terminus.Lang
import sh.rcn.terminus.R
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.Store
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.BusesViewModel
import sh.rcn.terminus.ui.MapViewModel

class LanguageChangeTest {
    @After fun inEnglishAgain() = TestStrings.install()

    @Test
    fun aFailedPairingIsForgottenWhenTheLanguageChanges() {
        val p = RealPhone()
        p.vm.signedOut()
        p.vm.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(400, """{"error":"配对代码不对或已失效"}"""))
        Net.settle()
        assertNotNull(p.vm.state.value.pairError)
        p.vm.languageChanged()
        assertNull(p.vm.state.value.pairError)
        close(p.vm)
    }

    @Test
    fun theReasonForASignOutStaysToBeSaidInTheNewLanguage() {
        val p = RealPhone()
        p.prefs.values["signed-out"] = Store.SIGNED_OUT_REMOVED
        p.prefs.values.remove("token")
        close(p.vm)
        p.start()
        val why = DeviceKind.word(R.string.signed_out_removed)
        assertEquals(why, p.vm.state.value.signedOut)
        p.vm.languageChanged()
        assertEquals(why, p.vm.state.value.signedOut)
        close(p.vm)
    }

    @Test
    fun onlyVisibleNearbyBoardsAskForAPreciseFix() {
        val p = RealPhone()
        p.vm.load(restart = true)
        Net.settle()
        assertEquals(0, p.app.preciseFixesAsked)
        p.vm.nearbyShown(true)
        p.vm.loadNearby()
        Net.settle()
        assertEquals(1, p.app.preciseFixesAsked)
        p.vm.load(restart = true)
        Net.settle()
        assertEquals(1, p.app.preciseFixesAsked)
        p.vm.nearbyShown(false)
        p.vm.languageChanged()
        Net.settle()
        assertEquals(1, p.app.preciseFixesAsked)
        close(p.vm)
    }

    @Test
    fun theOpenNearbyBoardsAreAskedForAgainInTheNewLanguage() {
        val p = RealPhone()
        val boards = { Net.open().filter { it.path == "/api/me/nearby" } }
        p.vm.nearbyShown(true)
        p.vm.loadNearby(waiting = false)
        Net.settle()
        boards().single().reply.complete(Reply(200, """{"stops":[]}"""))
        Net.settle()
        TestStrings.install("values-zh")
        p.vm.languageChanged()
        Net.settle()
        assertEquals(listOf("zh-Hans"), boards().map { it.props["accept-language"] })
        boards().forEach { it.reply.complete(Reply(200, """{"stops":[]}""")) }
        Net.settle()
        p.vm.nearbyShown(false)
        assertNotNull(p.vm.nearbyFreshAt(true))
        assertNull(p.vm.nearbyFreshAt(false))
        TestStrings.install()
        p.vm.languageChanged()
        assertNull(p.vm.nearbyFreshAt(true))
        Net.settle()
        assertEquals("only while they are open", 0, boards().size)
        close(p.vm)
    }

    private val campuses = listOf("en", "zh").associateWith { File("../../../fixtures/setup/campus-$it.json").readText() }
    private val folder = File(App().filesDir, "map")

    private fun inBothLanguages(test: (zh: () -> Unit) -> Unit) {
        folder.mkdirs()
        val files = campuses.map { (lang, text) -> File(folder, "campus-$lang.json").apply { writeText(text) } }
        try {
            test {
                TestStrings.install("values-zh")
                Net.settle()
            }
        } finally {
            TestStrings.install()
            files.forEach { it.delete() }
        }
    }

    private fun names(lang: String) = Campus.parse(JSONObject(campuses.getValue(lang)))

    private fun lines(lang: String) = CampusMap.parse(JSONObject(campuses.getValue(lang))).first.lines

    @Test
    fun theTwoCampusesDiffer() {
        assertNotEquals(names("en").destinations, names("zh").destinations)
        assertNotEquals(lines("en"), lines("zh"))
    }

    @Test
    fun searchDestinationsFollowTheLanguage() = inBothLanguages { zh ->
        val p = RealPhone()
        p.vm.loadDestinations()
        Net.settle()
        assertEquals(names("en").destinations, p.vm.state.value.destinations)
        zh()
        p.vm.languageChanged()
        Net.settle()
        assertEquals(names("zh").destinations, p.vm.state.value.destinations)
        close(p.vm)
    }

    @Test
    fun theMapsCampusFollowsTheLanguage() = inBothLanguages { zh ->
        val p = RealPhone()
        val map = MapViewModel(p.app)
        fun opens(inZh: Boolean) {
            map.open(dark = false, zh = inZh)
            Net.settle()
        }
        opens(false)
        assertEquals(lines("en"), map.state.value.campus?.lines)
        zh()
        opens(true)
        assertEquals(lines("zh"), map.state.value.campus?.lines)
        close(p.vm)
    }

    @Test
    fun aMapCampusLoadedAcrossALanguageChangeIsLoadedAgain() = inBothLanguages { zh ->
        File(folder, "campus-en.json").delete()
        val p = RealPhone()
        val map = MapViewModel(p.app)
        map.open(dark = false, zh = false)
        Net.settle()
        val campus = Net.open().single { it.path == "/api/campus" }
        zh()
        campus.reply.complete(Reply(200, campuses.getValue("en")))
        Net.settle()
        map.open(dark = false, zh = true)
        Net.settle()
        assertEquals(lines("zh"), map.state.value.campus?.lines)
        close(map)
        close(p.vm)
    }

    @Test
    fun theStopsTabsCampusFollowsTheLanguage() {
        for (loaded in listOf(true, false)) inBothLanguages { zh ->
            if (!loaded) File(folder, "campus-en.json").delete()
            phone {
                vm.loadCampus()
                Net.settle()
                assertEquals(lines("en").takeIf { loaded }, state.campus?.lines)
                val late = asked("/api/campus")
                assertEquals(if (loaded) 0 else 1, late.size)
                zh()
                vm.languageChanged()
                Net.settle()
                assertEquals(lines("zh"), state.campus?.lines)
                late.forEach { it.reply.complete(Reply(200, campuses.getValue("en"))) }
                Net.settle()
                assertEquals(lines("zh"), state.campus?.lines)
            }
        }
    }

    @Test
    fun aStopsTabNeverOpenedLoadsNoCampusWhenTheLanguageChanges() = phone {
        vm.languageChanged()
        Net.settle()
        assertEquals(emptyList<FakeConn>(), asked("/api/campus"))
    }

    private class Loaded(val shown: () -> Any?, val changes: () -> Unit)

    private fun flips(names: (String) -> Any?, screen: (RealPhone) -> Loaded) = inBothLanguages { zh ->
        val zhFile = File(folder, "campus-zh.json")
        zhFile.delete()
        val p = RealPhone()
        val on = screen(p)
        Net.settle()
        assertEquals(names("en"), on.shown())
        zh()
        on.changes()
        Net.settle()
        val late = Net.open().filter { it.path == "/api/campus" }
        assertEquals(listOf("zh-Hans"), late.map { it.props["accept-language"] })
        TestStrings.install()
        on.changes()
        Net.settle()
        late.forEach { it.reply.complete(Reply(200, campuses.getValue("zh"))) }
        Net.settle()
        assertEquals("the late list is not shown", names("en"), on.shown())
        zhFile.writeText(campuses.getValue("zh"))
        zh()
        on.changes()
        Net.settle()
        assertEquals("nor taken for the other language's", names("zh"), on.shown())
        close(p.vm)
    }

    @Test
    fun searchDestinationsLateInALanguageLeftAreNotShown() =
        flips({ names(it).destinations }) { p ->
            p.vm.loadDestinations()
            Loaded({ p.vm.state.value.destinations }, p.vm::languageChanged)
        }

    @Test
    fun aStopsCampusLateInALanguageLeftIsNotShown() =
        flips(::lines) { p ->
            val buses = BusesViewModel(p.app)
            buses.loadCampus()
            Loaded({ buses.state.value.campus?.lines }, buses::languageChanged)
        }

    @Test
    fun aMapCampusLateInALanguageLeftIsNotShown() =
        flips(::lines) { p ->
            val map = MapViewModel(p.app)
            map.open(dark = false, zh = false)
            Loaded({ map.state.value.campus?.lines }, { map.open(dark = false, zh = L.zh) })
        }

    @Test
    fun aSettingsCampusLateInALanguageLeftIsNotShown() =
        flips({ names(it).destinations }) { p ->
            val account = account(p)
            account.loadCampus()
            Loaded({ account.state.value.campus?.destinations }, account::languageChanged)
        }

    @Test
    fun aMapLeftWhileItsCampusLoadsHasTheLanguageItIsOpenedIn() = inBothLanguages { zh ->
        File(folder, "campus-en.json").delete()
        val p = RealPhone()
        val map = MapViewModel(p.app)
        map.open(dark = false, zh = false)
        Net.settle()
        zh()
        Net.open().single { it.path == "/api/campus" }.reply.complete(Reply(200, campuses.getValue("en")))
        Net.settle()
        assertEquals("loaded again by itself", lines("zh"), map.state.value.campus?.lines)
        close(map)
        close(p.vm)
    }

    @Test
    fun aDaysListLateInALanguageLeftIsNotShown() {
        val p = RealPhone()
        try {
            TestStrings.install("values-zh")
            p.vm.languageChanged()
            Net.settle()
            assertEquals(listOf("zh-Hans"), p.lists().map { it.props["accept-language"] })
            TestStrings.install()
            p.vm.languageChanged()
            Net.settle()
            assertEquals("nobody waits for it", emptyList<FakeConn>(), p.lists().filter { it.props["accept-language"] != "en" })
        } finally {
            TestStrings.install()
        }
        close(p.vm)
    }

    private fun account(p: RealPhone): AccountViewModel {
        val vm = AccountViewModel(p.app)
        Net.settle()
        return vm
    }

    @Test
    fun placesInSettingsFollowTheLanguage() = inBothLanguages { zh ->
        val p = RealPhone()
        val account = account(p)
        account.loadCampus()
        Net.settle()
        assertEquals(names("en").destinations, account.state.value.campus?.destinations)
        zh()
        account.languageChanged()
        Net.settle()
        assertEquals(names("zh").destinations, account.state.value.campus?.destinations)
        close(p.vm)
    }

    private fun AccountViewModel.reads(lang: String) {
        refresh()
        Net.settle()
        var n = 0
        while (true) {
            check(n++ < 20) { "requests without end" }
            val c = Net.open().firstOrNull { it.requestMethod == "GET" } ?: return
            c.reply.complete(
                when (c.path) {
                    "/api/me" -> Reply(200, """{"devices":1}""")
                    "/api/me/profile" -> Reply(200, """{"lang":"$lang"}""", headers = mapOf("etag" to "\"1\""))
                    else -> Reply(404, "{}")
                }
            )
            Net.settle()
        }
    }

    private fun saved() = Net.open().filter { it.path == "/api/me/profile" && it.requestMethod == "PUT" }.map { it.body.getString("lang") }

    @Test
    fun aLanguagePickedInTheSystemsSettingsIsSavedToTheAccount() {
        for ((of, picked) in listOf("en" to "zh", "zh" to "en", "zh" to "auto", "auto" to "zh")) for (whileOpen in listOf(false, true)) {
            val p = RealPhone()
            p.prefs.values["lang"] = of
            p.prefs.values["lang_applied"] = of
            val account = account(p)
            if (whileOpen) account.reads(of)
            assertEquals(emptyList<String>(), saved())
            p.prefs.values["lang"] = picked
            if (whileOpen) account.languageChanged() else account.reads(of)
            Net.settle()
            assertEquals("$of to $picked", listOf(picked), saved())
            assertEquals("not the account's until it is saved", of, p.prefs.values["lang_applied"])
            saves(200, picked)
            assertEquals(picked, p.prefs.values["lang_applied"])
            close(p.vm)
        }
    }

    private fun saves(status: Int, lang: String) {
        val put = Net.open().single { it.path == "/api/me/profile" && it.requestMethod == "PUT" }
        put.reply.complete(Reply(status, """{"lang":"$lang"}""", headers = mapOf("etag" to "\"2\"")))
        Net.settle()
    }

    @Test
    fun aLanguageThatCouldNotBeSavedIsKeptAndSentAgain() {
        val inTheSystem = { p: RealPhone, vm: AccountViewModel ->
            p.prefs.values["lang"] = "zh"
            vm.languageChanged()
        }
        val onScreen = { _: RealPhone, vm: AccountViewModel -> vm.setLang("zh") }
        for (pick in listOf(inTheSystem, onScreen)) {
            val p = RealPhone()
            p.prefs.values["lang"] = "en"
            p.prefs.values["lang_applied"] = "en"
            val account = account(p)
            account.reads("en")
            pick(p, account)
            Net.settle()
            saves(400, "en")
            assertEquals(emptyList<String>(), saved())
            account.reads("en")
            assertEquals("zh", p.prefs.values["lang"])
            assertEquals(listOf("zh"), saved())
            saves(200, "zh")
            account.reads("zh")
            assertEquals("zh", p.prefs.values["lang"])
            assertEquals(emptyList<String>(), saved())
            close(p.vm)
        }
    }

    @Test
    fun theLanguageAlreadyChosenTappedAgainDoesNotComeBackOverOneChosenOnAnotherDevice() {
        val p = RealPhone()
        p.prefs.values["lang"] = "en"
        p.prefs.values["lang_applied"] = "en"
        val account = account(p)
        account.reads("en")
        account.setLang("en")
        Net.settle()
        assertEquals(emptyList<String>(), saved())
        account.edit { it.preferBus = !it.preferBus }
        Net.settle()
        saves(200, "zh")
        account.reads("zh")
        assertEquals(emptyList<String>(), saved())
        assertEquals("zh", p.prefs.values["lang"])
        close(p.vm)
    }

    @Test
    fun aLanguageFirstGivenToAnAccountIsKeptWhenItCouldNotBeSaved() {
        val p = RealPhone()
        p.prefs.values["lang"] = "zh"
        val account = account(p)
        account.reads("auto")
        saves(400, "auto")
        account.reads("auto")
        assertEquals("zh", p.prefs.values["lang"])
        assertEquals(listOf("zh"), saved())
        close(p.vm)
    }

    @Test
    fun aSecondLanguagePickedWhileTheFirstIsSavingIsSavedToo() {
        val p = RealPhone()
        p.prefs.values["lang"] = "en"
        p.prefs.values["lang_applied"] = "en"
        val account = account(p)
        account.reads("en")
        for (pick in listOf("zh", "auto")) {
            p.prefs.values["lang"] = pick
            account.languageChanged()
            Net.settle()
        }
        saves(200, "zh")
        assertEquals("zh", p.prefs.values["lang_applied"])
        assertEquals(listOf("auto"), saved())
        saves(200, "auto")
        assertEquals("auto", p.prefs.values["lang_applied"])
        account.reads("auto")
        assertEquals("auto", p.prefs.values["lang"])
        close(p.vm)
    }

    private fun nextAccount(p: RealPhone): AccountViewModel {
        Store(p.app).clear()
        Store(p.app).startWith("B")
        return account(p)
    }

    @Test
    fun aLanguageFollowedFromOneAccountIsNotGivenToTheNext() {
        val p = RealPhone()
        account(p).reads("zh")
        assertEquals("zh", p.prefs.values["lang"])
        nextAccount(p).reads("auto")
        assertEquals(emptyList<String>(), saved())
        assertEquals("auto", p.prefs.values["lang"])
        close(p.vm)
    }

    @Test
    fun aLanguageChosenOnThisDeviceIsGivenToTheNextAccount() {
        val onScreen = { p: RealPhone -> Lang.set(p.app, "en") }
        val inTheSystem = { p: RealPhone -> p.prefs.values["lang"] = "en" }
        for (choose in listOf(onScreen, inTheSystem)) {
            val p = RealPhone()
            account(p).reads("zh")
            choose(p)
            nextAccount(p).reads("auto")
            assertEquals(listOf("en"), saved())
            close(p.vm)
        }
    }

    @Test
    fun theLanguageAccountsShareIsAChoiceOnceItIsPickedHere() {
        val p = RealPhone()
        val account = account(p)
        account.reads("zh")
        account.setLang("zh")
        Net.settle()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        nextAccount(p).reads("auto")
        assertEquals(listOf("zh"), saved())
        close(p.vm)
    }

    @Test
    fun aFavouriteWithNoRoomLeftIsSaidOnceSaved() {
        val p = RealPhone()
        val account = account(p)
        account.reads("auto")
        fun places(n: Int) = (1..n).joinToString(",", "[", "]") { """{"key":"p$it","label":"P$it","to":"S$it"}""" }
        account.edit(tell = false) { it.addPlace("Gym", "UTOWN") }
        Net.settle()
        fun answer(method: String, status: Int, json: String) {
            val c = Net.open().single { it.path == "/api/me/profile" && it.requestMethod == method }
            c.reply.complete(Reply(status, json, headers = mapOf("etag" to "\"2\"")))
            Net.settle()
        }
        answer("PUT", 412, """{"error":"changed"}""")
        val full = """{"lang":"auto","places":${places(12)}}"""
        answer("GET", 200, full)
        answer("PUT", 200, full)
        assertEquals(SaveNote.NotSaved("Not saved. Favourites are full"), account.state.value.saveNote)
        assertEquals(12, account.state.value.profile?.places?.size)
        close(p.vm)
    }
}
