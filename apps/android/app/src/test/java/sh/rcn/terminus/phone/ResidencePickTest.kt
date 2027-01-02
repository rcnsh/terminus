@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import android.location.Location
import androidx.lifecycle.ViewModel
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Campus
import sh.rcn.terminus.L
import sh.rcn.terminus.R
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.HomePick

class ResidencePickTest {
    private val campus = Campus.parse(JSONObject(File("../../../fixtures/setup/campus-en.json").readText()))

    private fun residence(code: String) = campus.residences.first { it.code == code }

    private inner class Phone {
        val app = App()
        val vm: AccountViewModel
        private var version = 1

        val shown
            get() = vm.state.value.profile?.let { campus.residenceOf(it) }?.name

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            app.prefs.values["crash-reports"] = false
            Store(app).startWith("A")
            Pump.thread = Thread.currentThread()
            vm = AccountViewModel(app)
            Net.settle()
        }

        private fun asked(method: String) = Net.open().filter { it.path == "/api/me/profile" && it.requestMethod == method }

        private fun answer(c: FakeConn, status: Int, json: String, headers: Map<String, String> = emptyMap()) {
            c.reply.complete(Reply(status, json, headers = headers))
            Net.settle()
        }

        private fun others() {
            var n = 0
            while (true) {
                check(n++ < 20) { "requests without end" }
                val c = Net.open().firstOrNull { it.path != "/api/me/profile" } ?: return
                if (c.path == "/api/me") answer(c, 200, """{"devices":1}""") else answer(c, 404, "{}")
            }
        }

        private fun tagged(c: FakeConn, home: String) =
            answer(c, 200, """{"home":$home,"homeWalkMin":5,"walkPace":"normal"}""", mapOf("etag" to "\"${version++}\""))

        fun reads(home: String) {
            vm.refresh()
            Net.settle()
            others()
            tagged(asked("GET").single(), home)
            others()
        }

        fun saving(): JSONObject {
            Net.settle()
            others()
            return asked("PUT").single().body
        }

        fun saves(home: String) {
            tagged(asked("PUT").single(), home)
            others()
        }

        fun saves(doc: JSONObject) {
            answer(asked("PUT").single(), 200, doc.toString(), mapOf("etag" to "\"${version++}\""))
            others()
        }

        fun isSaving(): Boolean {
            Net.settle()
            others()
            return asked("PUT").isNotEmpty()
        }

        fun fails(status: Int) {
            Net.settle()
            others()
            answer(asked("PUT").single(), status, """{"error":"bad home"}""")
        }

        fun refused(status: Int, newer: JSONObject) {
            Net.settle()
            others()
            answer(asked("PUT").single(), status, """{"error":"changed elsewhere"}""")
            answer(asked("GET").single(), 200, newer.toString(), mapOf("etag" to "\"${version++}\""))
        }

        fun savesAll(home: String) {
            Net.settle()
            others()
            while (true) {
                tagged(asked("PUT").firstOrNull() ?: return, home)
                others()
            }
        }

        fun close() {
            val clear = ViewModel::class.java.declaredMethods.first { it.name.startsWith("clear") && it.parameterCount == 0 }
            clear.isAccessible = true
            clear.invoke(vm)
            Net.conns.forEach { it.disconnect() }
            Net.settle()
        }
    }

    private fun phone(test: Phone.() -> Unit) {
        val p = Phone()
        try {
            p.test()
        } finally {
            p.close()
        }
    }

    private fun home(stops: List<String>, residence: String?) =
        JSONObject().put("stops", JSONArray(stops)).put("residence", residence ?: JSONObject.NULL).toString()

    @Test
    fun aResidenceSharingItsStopsStaysTheOnePickedThroughTheSaveAndTheNextRead() {
        for ((code, first) in listOf("TEMBUSU" to "UTR", "SHEARES" to "KRH")) phone {
            val picked = residence(code)
            reads(home(picked.stops, first))
            assertEquals(residence(first).name, shown)
            vm.edit { it.setResidence(picked) }
            assertEquals("at once, before the server answers", picked.name, shown)
            val sent = saving()
            assertEquals(code, sent.getJSONObject("home").getString("residence"))
            assertEquals(JSONArray(picked.stops).toString(), sent.getJSONObject("home").getJSONArray("stops").toString())
            assertEquals(picked.walkMin, sent.getInt("homeWalkMin"))
            assertEquals("while the save is on its way", picked.name, shown)
            saves(home(picked.stops, code))
            assertEquals("as the server answers", picked.name, shown)
            reads(home(picked.stops, code))
            assertEquals("when the profile is read again", picked.name, shown)
        }
    }

    @Test
    fun stopsChosenByHandAreSentWithNoResidence() = phone {
        reads(home(listOf("UTOWN"), "TEMBUSU"))
        vm.edit { it.setHomeStops(listOf("COM3")) }
        assertNull(shown)
        val sent = saving().getJSONObject("home")
        assertTrue("residence is sent as null", sent.has("residence") && sent.isNull("residence"))
        assertEquals("""["COM3"]""", sent.getJSONArray("stops").toString())
        saves(home(listOf("COM3"), null))
        assertNull(shown)
    }

    @Test
    fun onceAHomeIsSavedAPressOrTheSameChoiceLeavesAnotherDevicesAndANewWalkDoesNotCarryIt() {
        val pgp = residence("PGP")
        for ((stops, code) in listOf(listOf("KR-MRT") to null, pgp.stops to "PGP")) phone {
            val pick = HomePick(CoroutineScope(Dispatchers.Main), vm) { null }
            val choose = { if (code == null) pick.stop(campus, "KR-MRT") else pick.residence(pgp) }
            reads("null")
            choose()
            assertEquals(JSONArray(stops).toString(), saving().getJSONObject("home").getJSONArray("stops").toString())
            saves(saving())
            vm.saveNow()
            choose()
            assertFalse("nothing is changed", isSaving())
            vm.edit { it.homeWalkMin = 9 }
            refused(412, JSONObject().put("home", JSONObject(home(listOf("COM3"), null))).put("homeWalkMin", 11))
            val sent = saving()
            assertEquals("the walk alone is changed", home(listOf("COM3"), null), sent.getJSONObject("home").toString())
            assertEquals(9, sent.getInt("homeWalkMin"))
            saves(sent)
            pick.stop(campus, "UTOWN")
            refused(412, JSONObject().put("home", JSONObject(home(listOf("KR-MRT"), null))).put("homeWalkMin", 11))
            assertEquals("the home alone is changed", 11, saving().getInt("homeWalkMin"))
            assertEquals("UTOWN", saving().getJSONObject("home").getJSONArray("stops").getString(0))
        }
    }

    @Test
    fun aResidencePickedAgainAfterANewWalkCarriesTheHomeOnlyWhileItIsNotSaved() {
        val pgp = residence("PGP")
        val com3 = JSONObject().put("home", JSONObject(home(listOf("COM3"), null))).put("homeWalkMin", 11)
        for (isSaved in listOf(true, false)) phone {
            val pick = HomePick(CoroutineScope(Dispatchers.Main), vm) { null }
            reads("null")
            pick.residence(pgp)
            if (isSaved) saves(saving())
            vm.edit { it.homeWalkMin = 9 }
            if (isSaved) saves(saving())
            pick.residence(pgp)
            if (isSaved) refused(412, com3) else fails(400)
            val sent = saving()
            val stops = if (isSaved) listOf("COM3") else pgp.stops
            assertEquals(JSONArray(stops).toString(), sent.getJSONObject("home").getJSONArray("stops").toString())
            assertEquals(pgp.walkMin, sent.getInt("homeWalkMin"))
        }
    }

    @Test
    fun anotherResidenceWithTheSameUsualWalkIsSavedWithItOverOneSetOnAnotherDevice() = phone {
        val (pgp, utr) = listOf(residence("PGP"), residence("UTR"))
        assertEquals(pgp.walkMin, utr.walkMin)
        val pick = HomePick(CoroutineScope(Dispatchers.Main), vm) { null }
        reads("null")
        pick.residence(pgp)
        saves(saving())
        pick.residence(utr)
        refused(412, JSONObject().put("home", JSONObject(home(listOf("COM3"), null))).put("homeWalkMin", 8))
        val sent = saving()
        assertEquals(home(utr.stops, "UTR"), sent.getJSONObject("home").toString())
        assertEquals(utr.walkMin, sent.getInt("homeWalkMin"))
    }

    private fun at(stop: String, accuracy: Float = 10f): Location {
        val s = campus.stop(stop)!!
        return object : Location("test") {
            override fun getLatitude() = s.lat

            override fun getLongitude() = s.lon

            override fun hasAccuracy() = true

            override fun getAccuracy() = accuracy

            override fun getTime() = System.currentTimeMillis()
        }
    }

    private fun Phone.looking(test: (HomePick, CompletableDeferred<Location?>) -> Unit) {
        val fix = CompletableDeferred<Location?>()
        val scope = CoroutineScope(Dispatchers.Main)
        val pick = HomePick(scope, vm) { fix.await() }
        try {
            pick.nearest(campus)
            Net.settle()
            assertEquals(L.s(R.string.finding_stop), pick.locating)
            test(pick, fix)
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun aResidencePickedWhileTheNearestStopIsLookedUpStaysTheHome() {
        val tembusu = residence("TEMBUSU")
        for (before in listOf(home(listOf("COM3"), null), home(tembusu.stops, "TEMBUSU"), home(tembusu.stops, "UTR"))) {
            for (fixFirst in listOf(false, true)) phone {
                reads(before)
                looking { pick, fix ->
                    if (fixFirst) fix.complete(at("KR-MRT"))
                    pick.residence(tembusu)
                    fix.complete(at("KR-MRT"))
                    Net.settle()
                    val told = "from $before, the fix ${if (fixFirst) "before" else "after"} the pick"
                    assertEquals(told, tembusu.stops, vm.state.value.profile?.homeStops)
                    assertEquals(told, tembusu.name, shown)
                    assertNull(told, pick.locating)
                    savesAll(home(tembusu.stops, "TEMBUSU"))
                    assertEquals("$told, as the server answers", tembusu.name, shown)
                }
            }
        }
    }

    @Test
    fun theNearestStopBecomesTheFirstHomeStopWithNoResidence() = phone {
        reads(home(listOf("UTOWN"), "TEMBUSU"))
        looking { pick, fix ->
            assertEquals("Tembusu College", shown)
            fix.complete(at("KR-MRT"))
            Net.settle()
            assertNull(shown)
            assertEquals(L.s(R.string.picked_stop, campus.stopName("KR-MRT")), pick.locating)
            val sent = saving().getJSONObject("home")
            assertTrue("residence is sent as null", sent.has("residence") && sent.isNull("residence"))
            assertEquals("""["KR-MRT"]""", sent.getJSONArray("stops").toString())
            saves(home(listOf("KR-MRT"), null))
            assertNull(shown)
        }
    }

    private fun sentStops(p: Phone) = p.saving().getJSONObject("home").getJSONArray("stops").toString()

    @Test
    fun aStopPickedByHandWhileTheNearestIsLookedUpStaysTheHome() {
        for (fixFirst in listOf(false, true)) phone {
            reads(home(listOf("COM3"), null))
            looking { pick, fix ->
                if (fixFirst) fix.complete(at("KR-MRT"))
                pick.stop(campus, "PGP")
                fix.complete(at("KR-MRT"))
                Net.settle()
                assertEquals(listOf("PGP"), vm.state.value.profile?.homeStops)
                assertNull(pick.locating)
            }
        }
    }

    @Test
    fun leavingAResidenceLeavesNoneOfItsStops() {
        val sheares = residence("SHEARES")
        assertEquals("a residence with two stops", 2, sheares.stops.size)
        val before = home(sheares.stops, "SHEARES")
        phone {
            reads(before)
            HomePick(CoroutineScope(Dispatchers.Main), vm) { null }.stop(campus, "KR-MRT")
            assertEquals("by hand", """["KR-MRT"]""", sentStops(this))
        }
        phone {
            reads(before)
            looking { _, fix ->
                fix.complete(at("KR-MRT"))
                assertEquals("nearest", """["KR-MRT"]""", sentStops(this))
            }
        }
        phone {
            reads(before)
            HomePick(CoroutineScope(Dispatchers.Main), vm) { null }.stop(campus, null)
            assertTrue("no stop chosen", saving().isNull("home"))
        }
    }

    @Test
    fun aSecondStopSetByHandIsKept() {
        val before = home(listOf("COM3", "PGP"), null)
        phone {
            reads(before)
            HomePick(CoroutineScope(Dispatchers.Main), vm) { null }.stop(campus, "KR-MRT")
            assertEquals("""["KR-MRT","PGP"]""", sentStops(this))
        }
        phone {
            reads(before)
            looking { _, fix ->
                fix.complete(at("PGP"))
                assertEquals("no stop twice", """["PGP"]""", sentStops(this))
            }
        }
    }

    @Test
    fun aFixTooRoughToTellStopsApartSavesNoHomeAndOffersTheSearch() {
        for (accuracy in listOf(201f, 2_000f)) phone {
            reads(home(listOf("PGP"), null))
            looking { pick, fix ->
                fix.complete(at("UTOWN", accuracy))
                Net.settle()
                assertEquals(listOf("PGP"), vm.state.value.profile?.homeStops)
                assertEquals(L.s(R.string.rough_location), pick.locating)
                assertTrue(pick.stuck)
                pick.stop(campus, "KR-MRT")
                assertFalse("gone once a stop is chosen", pick.stuck)
                savesAll(home(listOf("KR-MRT"), null))
            }
        }
    }

    @Test
    fun aFixGoodEnoughToTellStopsApartSavesTheNearest() = phone {
        reads(home(listOf("PGP"), null))
        looking { pick, fix ->
            fix.complete(at("UTOWN", 199f))
            Net.settle()
            assertEquals(listOf("UTOWN"), vm.state.value.profile?.homeStops)
            assertFalse(pick.stuck)
            savesAll(home(listOf("UTOWN"), "UTR"))
        }
    }

    @Test
    fun withNoFixTheHomeStaysAndThePickerSaysSo() = phone {
        reads(home(listOf("UTOWN"), "TEMBUSU"))
        looking { pick, fix ->
            fix.complete(null)
            Net.settle()
            assertEquals("Tembusu College", shown)
            assertEquals(L.s(R.string.no_location), pick.locating)
            assertTrue(pick.stuck)
        }
    }
}
