@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.Lesson
import sh.rcn.terminus.R
import sh.rcn.terminus.SaveNote
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel

class ChooseStopTest {
    private val lesson = Lesson("GEA1000", "E-Hybrid_B", 4, 660, 780)

    private fun row(module: String) =
        JSONObject().put("module", module).put("venue", "E-Hybrid_B").put("day", 4).put("arriveByMin", 660).put("endMin", 780)

    private fun profile(vararg unresolved: JSONObject) =
        JSONObject().put("trips", JSONArray()).put("unresolved", JSONArray(unresolved.toList())).toString()

    private inner class Phone {
        val app = App()
        val vm: AccountViewModel
        private var version = 1

        val state
            get() = vm.state.value

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            app.prefs.values["crash-reports"] = false
            Store(app).pairWith("A")
            Pump.thread = Thread.currentThread()
            vm = AccountViewModel(app)
            Net.settle()
        }

        fun asked(method: String) = Net.open().filter { it.path == "/api/me/profile" && it.requestMethod == method }

        private fun others() {
            var n = 0
            while (true) {
                check(n++ < 20) { "requests without end" }
                val c = Net.open().firstOrNull { it.path != "/api/me/profile" } ?: return
                c.reply.complete(if (c.path == "/api/me") Reply(200, """{"devices":1}""") else Reply(404, "{}"))
                Net.settle()
            }
        }

        fun answers(method: String, reply: Reply) {
            others()
            asked(method).single().reply.complete(reply)
            Net.settle()
            others()
        }

        fun gives(method: String, json: String) = answers(method, Reply(200, json, headers = mapOf("etag" to "\"${version++}\"")))

        fun opens(json: String) {
            vm.chooseStop(lesson)
            Net.settle()
            gives("GET", json)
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

    @Test
    fun theStopIsSavedForTheLessonTheServerNamed() = phone {
        opens(profile(row("HSI1000"), row("GEA1000")))
        assertEquals("GEA1000", state.choosing?.row?.module)
        assertFalse(vm.takeUnplacedSaved())
        vm.placeChosen("CLB")
        Net.settle()
        assertTrue("open while it saves", state.choosing!!.saving)
        val sent = asked("PUT").single().body
        assertEquals("CLB", sent.getJSONArray("trips").getJSONObject(0).getString("to"))
        assertEquals("HSI1000", sent.getJSONArray("unresolved").getJSONObject(0).getString("module"))
        gives("PUT", sent.toString())
        assertNull(state.choosing)
        assertTrue("Now is asked for again", vm.takeUnplacedSaved())
        assertFalse("once", vm.takeUnplacedSaved())
    }

    @Test
    fun aSaveThatFailsKeepsTheChoiceOpenAndSaysWhy() = phone {
        opens(profile(row("GEA1000")))
        vm.placeChosen("CLB")
        Net.settle()
        answers("PUT", Reply(0, "", lost = true))
        answers("GET", Reply(0, "", lost = true))
        assertEquals(L.s(R.string.not_saved, L.s(R.string.cant_reach)), state.choosing?.error)
        assertFalse(state.choosing!!.saving)
        assertFalse(vm.takeUnplacedSaved())
        vm.placeChosen("CLB")
        Net.settle()
        gives("PUT", asked("PUT").single().body.toString())
        assertNull(state.choosing)
        assertTrue(vm.takeUnplacedSaved())
    }

    @Test
    fun aLessonAlreadyPlacedElsewhereIsNotOpened() = phone {
        opens(profile(row("HSI1000")))
        assertNull(state.choosing)
        assertEquals(SaveNote.NotSaved(L.s(R.string.class_changed_elsewhere)), state.saveNote)
        assertTrue("Now is asked for again", vm.takeUnplacedSaved())
    }

    @Test
    fun withNoConnectionAndNoTimetableItSaysSo() = phone {
        vm.chooseStop(lesson)
        Net.settle()
        answers("GET", Reply(0, "", lost = true))
        assertNull(state.choosing)
        assertEquals(SaveNote.NotSaved(L.s(R.string.cant_reach)), state.saveNote)
    }

    @Test
    fun aSheetClosedWhileItSavesStillSaysTheStopWasNotSaved() = phone {
        opens(profile(row("GEA1000")))
        vm.placeChosen("CLB")
        vm.closeChoice()
        Net.settle()
        vm.chooseStop(lesson)
        Net.settle()
        assertTrue("still on its way", state.choosing?.saving == true)
        vm.closeChoice()
        answers("PUT", Reply(0, "", lost = true))
        answers("GET", Reply(0, "", lost = true))
        assertNull(state.choosing)
        assertEquals(SaveNote.NotSaved(L.s(R.string.not_saved, L.s(R.string.cant_reach))), state.saveNote)
    }

    @Test
    fun eachOfTwoStopsBeingSavedIsStillOnItsWay() = phone {
        opens(profile(row("GEA1000"), row("HSI1000")))
        for (module in listOf("GEA1000", "HSI1000")) {
            vm.chooseStop(lesson.copy(module = module))
            Net.settle()
            vm.placeChosen("CLB")
            vm.closeChoice()
            Net.settle()
        }
        for (module in listOf("GEA1000", "HSI1000")) {
            vm.chooseStop(lesson.copy(module = module))
            Net.settle()
            assertEquals(module, state.choosing?.row?.module)
            assertTrue(state.choosing!!.saving)
        }
        repeat(2) { gives("PUT", asked("PUT").single().body.toString()) }
        assertNull(state.choosing)
        assertNull(state.saveNote)
    }

    @Test
    fun aStopThatWasNotSavedCanBeChosenAgainWhileAnotherIsStillSaving() = phone {
        opens(profile(row("GEA1000"), row("HSI1000")))
        for (module in listOf("GEA1000", "HSI1000")) {
            vm.chooseStop(lesson.copy(module = module))
            Net.settle()
            vm.placeChosen("CLB")
            vm.closeChoice()
            Net.settle()
        }
        answers("PUT", Reply(0, "", lost = true))
        answers("GET", Reply(0, "", lost = true))
        assertEquals(SaveNote.NotSaved(L.s(R.string.not_saved, L.s(R.string.cant_reach))), state.saveNote)
        vm.chooseStop(lesson)
        Net.settle()
        assertEquals("GEA1000", state.choosing?.row?.module)
        assertFalse(state.choosing!!.saving)
        vm.chooseStop(lesson.copy(module = "HSI1000"))
        Net.settle()
        assertTrue("the other is still on its way", state.choosing!!.saving)
        vm.chooseStop(lesson)
        Net.settle()
        gives("PUT", asked("PUT").single().body.toString())
        assertEquals("GEA1000", state.choosing?.row?.module)
        assertFalse(state.choosing!!.saving)
    }

    @Test
    fun aClassMovedElsewhereAfterTheSheetClosedIsSaid() = phone {
        opens(profile(row("GEA1000")))
        vm.placeChosen("CLB")
        vm.closeChoice()
        Net.settle()
        answers("PUT", Reply(412, "{}"))
        gives("GET", profile(row("HSI1000")))
        asked("PUT").singleOrNull()?.let { gives("PUT", it.body.toString()) }
        assertEquals(SaveNote.NotSaved(L.s(R.string.class_changed_elsewhere)), state.saveNote)
    }
}
