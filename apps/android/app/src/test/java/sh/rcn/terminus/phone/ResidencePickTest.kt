@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import java.io.File
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Campus
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel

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
                if (c.path == "/api/me") answer(c, 200, """{"email":null,"anonymous":true}""") else answer(c, 404, "{}")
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
            assertEquals(picked.minutes, sent.getInt("homeWalkMin"))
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
    fun aServerFromBeforeTheFieldShowsTheFirstResidenceWithTheStops() = phone {
        reads("""{"stops":["UTOWN"]}""")
        assertEquals("UTown Residence", shown)
        vm.edit { it.setResidence(residence("TEMBUSU")) }
        assertEquals("TEMBUSU", saving().getJSONObject("home").getString("residence"))
        saves("""{"stops":["UTOWN"]}""")
        assertEquals("UTown Residence", shown)
        reads("""{"stops":["HSSML-OPP","BIZ2"]}""")
        assertEquals("Kent Ridge Hall", shown)
    }
}
