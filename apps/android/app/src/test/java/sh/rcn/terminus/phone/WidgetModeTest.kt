package sh.rcn.terminus.phone

import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.state.PreferencesGlanceStateDefinition
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.Store
import sh.rcn.terminus.widget.Face
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetModes

class WidgetModeTest {
    private val com3 = Mode.To(Destinations.Dest("stop:COM3", "COM 3"))
    private val answer = File("../../../fixtures/answers/place.json").readText()
    private val nearby = File("../../../fixtures/answers/nearby-list.json").readText()

    private inner class Widget {
        val app = App()
        val id =
            Class.forName("androidx.glance.appwidget.AppWidgetId")
                .getDeclaredConstructor(Int::class.javaPrimitiveType)
                .apply { isAccessible = true }
                .newInstance(41) as GlanceId
        private var service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val taps = mutableListOf<Job>()

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            app.prefs.values["crash-reports"] = false
            Store(app).startWith("A")
            runBlocking { updateAppWidgetState(app, id) { it.clear() } }
        }

        val kept: Preferences
            get() = runBlocking { getAppWidgetState(app, PreferencesGlanceStateDefinition, id) }

        val says
            get() = kept[WidgetModes.MODE_ERROR]

        val face
            get() =
                Face.of(
                    true,
                    Mode.of(kept[WidgetModes.MODE], kept[WidgetModes.MODE_LABEL]),
                    kept[WidgetModes.MODE_JSON]?.let { NextAnswer.parse(JSONObject(it)) },
                    says,
                    null,
                    0,
                ) {
                    ""
                }

        fun taps(mode: Mode) {
            taps += service.launch { WidgetModes.show(app, id, mode, fresh = false) }
            Net.settle()
        }

        fun refreshes(mode: Mode) {
            taps += service.launch { WidgetModes.refresh(app, listOf(id), mode) }
            Net.settle()
        }

        fun sends(ask: () -> Unit): FakeConn {
            val before = Net.open()
            ask()
            return Net.open().single { it !in before }
        }

        fun FakeConn.gets(status: Int, json: String) {
            reply.complete(Reply(status, json))
            Net.settle()
        }

        fun asked(path: String) = Net.open().single { it.path == path }

        fun answers(path: String, status: Int, json: String) {
            asked(path).reply.complete(Reply(status, json))
            ends()
        }

        fun serviceStops() {
            service.cancel()
            service = CoroutineScope(SupervisorJob() + Dispatchers.IO)
            ends()
        }

        private fun ends() {
            runBlocking { taps.forEach { it.join() } }
            taps.clear()
            Net.settle()
        }

        fun close() {
            service.cancel()
            Net.conns.forEach { it.disconnect() }
            ends()
        }
    }

    private fun widget(test: Widget.() -> Unit) {
        val w = Widget()
        try {
            w.test()
        } finally {
            w.close()
        }
    }

    @Test
    fun aPlaceWhoseRequestIsGivenUpSaysItCouldNotLoadNotThatItIsUpdating() = widget {
        taps(com3)
        assertEquals(UPDATING, says)
        assertTrue("it looks like loading while the request runs", face.placeholder)
        serviceStops()
        assertEquals(L.s(R.string.couldnt_load), says)
        assertEquals(com3.id, kept[WidgetModes.MODE])
        assertFalse("it no longer looks like loading", face.placeholder)
        assertEquals(L.s(R.string.couldnt_load), face.headline)
    }

    @Test
    fun nearbyGivenUpSaysItCouldNotLoadToo() = widget {
        taps(Mode.Nearby)
        assertEquals(UPDATING, says)
        serviceStops()
        assertEquals(L.s(R.string.couldnt_load), says)
    }

    @Test
    fun aKeptAnswerIsShownAgainWithoutTheWordWhenItsRefreshIsGivenUp() = widget {
        taps(com3)
        answers("/api/me/next", 200, answer)
        assertNull(says)
        val before = kept[WidgetModes.MODE_JSON]
        assertEquals(JSONObject(answer).toString(), before)
        taps(com3)
        assertEquals(UPDATING, says)
        serviceStops()
        assertNull(says)
        assertEquals(before, kept[WidgetModes.MODE_JSON])
    }

    @Test
    fun aTapAfterTheOneGivenUpStillLoadsAndShowsItsAnswer() = widget {
        taps(Mode.Nearby)
        serviceStops()
        taps(Mode.Nearby)
        assertEquals(UPDATING, says)
        answers("/api/me/nearby", 200, nearby)
        assertNull(says)
        assertEquals(JSONObject(nearby).toString(), kept[WidgetModes.MODE_JSON])
    }

    @Test
    fun theTimetableGivenUpStopsSayingItIsUpdating() = widget {
        taps(Mode.Timetable)
        assertEquals(UPDATING, Store(app).lastError)
        assertNull(says)
        serviceStops()
        assertNull(Store(app).lastError)
        assertEquals(Mode.Timetable.id, kept[WidgetModes.MODE])
    }

    @Test
    fun aRequestThatFailsStillSaysWhy() = widget {
        taps(com3)
        answers("/api/me/next", 500, """{"error":"No buses today"}""")
        assertEquals("No buses today.", says)
    }

    @Test
    fun aPlaceNotRefreshedStaysMarkedThroughARetryUntilItIsAnswered() = widget {
        taps(com3)
        answers("/api/me/next", 200, answer)
        assertNull(kept[WidgetModes.MODE_FAILED])
        taps(com3)
        answers("/api/me/next", 500, "{}")
        assertEquals(true, kept[WidgetModes.MODE_FAILED])
        taps(com3)
        assertEquals(UPDATING, says)
        assertEquals(true, kept[WidgetModes.MODE_FAILED])
        answers("/api/me/next", 200, answer)
        assertNull(kept[WidgetModes.MODE_FAILED])
    }

    private val later = JSONObject(answer).put("label", "later").toString()

    private fun Widget.shows(json: String, why: String) {
        assertEquals(why, JSONObject(json).toString(), kept[WidgetModes.MODE_JSON])
        assertNull(why, kept[WidgetModes.MODE_FAILED])
        assertNull(why, says)
    }

    @Test
    fun choosingABusReplacesOnlyMatchingDestinationWidgetsAndSurvivesAnOlderRefresh() = widget {
        val gym = Mode.To(Destinations.Dest("place:gym", "Gym"))
        for (mode in listOf(com3, gym)) {
            taps(mode)
            answers("/api/me/next", 200, answer)
            val pending = sends { refreshes(mode) }
            val other = if (mode == gym) com3 else gym
            runBlocking {
                WidgetModes.applyChoice(app, id, other, "A", JSONObject(later))
                WidgetModes.applyChoice(app, id, mode, "another", JSONObject(later))
            }
            shows(answer, "ignores a different destination or account")
            runBlocking { WidgetModes.applyChoice(app, id, mode, "A", JSONObject(later)) }
            shows(later, "available immediately")
            pending.gets(200, answer)
            shows(later, "after an older refresh")
        }
    }

    @Test
    fun aTapsLateResultDoesNotReplaceTheNextTaps() = widget {
        for ((status, json) in listOf(500 to "{}", 200 to answer)) {
            val first = sends { taps(com3) }
            val second = sends { taps(com3) }
            second.gets(200, later)
            shows(later, "$status")
            first.gets(status, json)
            shows(later, "$status, late")
        }
    }

    @Test
    fun aTapOvertakenByTheNextLeavesItUpdating() = widget {
        val first = sends { taps(com3) }
        val second = sends { taps(com3) }
        first.gets(500, "{}")
        assertEquals(UPDATING, says)
        assertNull(kept[WidgetModes.MODE_FAILED])
        second.gets(500, """{"error":"No buses today"}""")
        assertEquals("No buses today.", says)
        assertEquals(true, kept[WidgetModes.MODE_FAILED])
    }

    @Test
    fun aResultForAModeLeftDoesNotShowInTheNewOne() = widget {
        val gym = Mode.To(Destinations.Dest("place:gym", "Gym"))
        for ((status, json) in listOf(500 to "{}", 200 to answer)) {
            for (ask in listOf<(Mode) -> Unit>({ taps(it) }, { refreshes(it) })) {
                taps(com3)
                Net.open().single().gets(200, answer)
                val left = sends { ask(com3) }
                val chosen = sends { taps(gym) }
                left.gets(status, json)
                assertEquals(UPDATING, says)
                assertNull(kept[WidgetModes.MODE_JSON])
                assertNull(kept[WidgetModes.MODE_FAILED])
                chosen.gets(200, later)
                shows(later, "$status")
                assertEquals(gym.id, kept[WidgetModes.MODE])
            }
        }
    }

    @Test
    fun aBackgroundRefreshAndATapKeepWhicheverWasAskedLast() = widget {
        sends { taps(com3) }.gets(200, answer)
        for ((status, json) in listOf(500 to "{}", 200 to answer)) {
            val refresh = sends { refreshes(com3) }
            sends { taps(com3) }.gets(200, later)
            refresh.gets(status, json)
            shows(later, "$status: the tap is newer")
            val tap = sends { taps(com3) }
            sends { refreshes(com3) }.gets(200, later)
            tap.gets(status, json)
            shows(later, "$status: the refresh is newer")
        }
        val tap = sends { taps(com3) }
        sends { refreshes(com3) }.gets(500, "{}")
        assertEquals(true, kept[WidgetModes.MODE_FAILED])
        tap.gets(200, answer)
        shows(answer, "an answer still beats a failure")
    }

    @Test
    fun aRefreshForAModeNoLongerChosenAsksForNothing() = widget {
        sends { taps(com3) }.gets(200, answer)
        refreshes(Mode.Nearby)
        assertTrue(Net.open().isEmpty())
        shows(answer, "left alone")
    }

    @Test
    fun aReplyThatCannotBeReadIsAFailureAndKeepsWhatWasShown() {
        for ((mode, good, bad) in
            listOf(Triple(com3, answer, listOf("{}", "{")), Triple(Mode.Nearby, nearby, listOf("{}", """{"stops":[{}]}""")))) {
            widget {
                sends { taps(mode) }.gets(200, good)
                val number = kept[WidgetModes.MODE_KEPT]
                for (json in bad) for (ask in listOf<(Mode) -> Unit>({ taps(it) }, { refreshes(it) })) {
                    sends { ask(mode) }.gets(200, json)
                    assertEquals(json, L.s(R.string.unexpected_answer), says)
                    assertEquals(json, true, kept[WidgetModes.MODE_FAILED])
                    assertEquals(json, JSONObject(good).toString(), kept[WidgetModes.MODE_JSON])
                    assertEquals(json, number, kept[WidgetModes.MODE_KEPT])
                    assertTrue("$json: not asked again", Net.open().isEmpty())
                }
            }
        }
    }

    @Test
    fun anOlderAnswerForTheSamePlaceStillLandsAfterANewerOneThatCannotBeRead() = widget {
        for (older in listOf<(Mode) -> Unit>({ taps(it) }, { refreshes(it) })) {
            taps(Mode.Nearby)
            Net.open().single().gets(200, nearby)
            if (kept[WidgetModes.MODE] != com3.id) sends { taps(com3) }.gets(500, "{}")
            val first = sends { older(com3) }
            sends { taps(com3) }.gets(200, "{}")
            assertEquals(L.s(R.string.unexpected_answer), says)
            first.gets(200, answer)
            shows(answer, "the only answer there is")
        }
    }

    @Test
    fun anOlderAnswerForTheSamePlaceLandsWhileTheNextTapIsStillAsking() = widget {
        val first = sends { taps(com3) }
        val second = sends { taps(com3) }
        first.gets(200, answer)
        assertEquals(JSONObject(answer).toString(), kept[WidgetModes.MODE_JSON])
        assertEquals(UPDATING, says)
        second.gets(200, later)
        shows(later, "the newer answer")
    }
}
