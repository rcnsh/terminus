package sh.rcn.terminus.phone

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.Campus
import sh.rcn.terminus.CampusMap
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.R
import sh.rcn.terminus.Store
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.MapViewModel

class LanguageChangeTest {
    @Test
    fun aFailedPairingIsForgottenWhenTheLanguageChanges() {
        val p = RealPhone()
        p.vm.unpair()
        p.vm.pair("ABC234")
        Net.settle()
        Net.open().single { it.path == "/api/pair" }.reply.complete(Reply(400, """{"error":"验证码不对或已失效"}"""))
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
                    "/api/me" -> Reply(200, """{"email":null,"anonymous":true}""")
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
            assertEquals(picked, p.prefs.values["lang_applied"])
            close(p.vm)
        }
    }
}
