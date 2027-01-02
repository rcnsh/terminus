package sh.rcn.terminus.phone

import android.content.Intent
import android.location.Location
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.appwidget.state.getAppWidgetState
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.state.PreferencesGlanceStateDefinition
import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.CompletableDeferred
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.FakePrefs
import sh.rcn.terminus.L
import sh.rcn.terminus.NearbyReply
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.ServerClock
import sh.rcn.terminus.Session
import sh.rcn.terminus.Store
import sh.rcn.terminus.sessionFor
import sh.rcn.terminus.widget.Face
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.NearbyShared
import sh.rcn.terminus.widget.NearbyView
import sh.rcn.terminus.widget.NearbyWidget
import sh.rcn.terminus.widget.NextBusWidget
import sh.rcn.terminus.widget.PlacesWidget
import sh.rcn.terminus.widget.RefreshReceiver
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.TapsOut
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.WidgetModes

class WidgetModeTest {
    private val com3 = Mode.To(Destinations.Dest("stop:COM3", "COM 3"))
    private val answer = File("../../../fixtures/answers/place.json").readText()
    private val nearby = File("../../../fixtures/answers/nearby-list.json").readText()

    private inner class Widget {
        val app = App()
        val id = widgetId(41)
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

        val mode
            get() = Mode.of(kept[WidgetModes.MODE], kept[WidgetModes.MODE_LABEL])

        val says
            get() = if (mode == Mode.Nearby) NearbyShared.says(Store(app)) else kept[WidgetModes.MODE_ERROR]

        fun saysAt(now: Long) =
            WidgetModes.says(
                kept[WidgetModes.MODE_ERROR],
                kept[WidgetModes.MODE_AT],
                kept[WidgetModes.MODE_JSON] != null,
                kept[WidgetModes.MODE_FAILED] == true,
                now,
            )

        val tappedAt
            get() = kept[WidgetModes.MODE_AT]!!

        val face
            get() =
                Face.of(
                    true,
                    mode,
                    kept[WidgetModes.MODE_JSON]?.let { NextAnswer.parse(JSONObject(it)) },
                    says,
                    null,
                    0,
                ) {
                    ""
                }

        fun taps(mode: Mode, on: GlanceId = id) {
            taps += service.launch { WidgetModes.show(app, on, mode, fresh = false) }
            Net.settle()
        }

        fun tapsNearbyWidget() {
            taps += service.launch { NearbyShared.refresh(app, fresh = true, tapped = true) }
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
    fun nearbyGivenUpStopsSayingItIsUpdating() = widget {
        taps(Mode.Nearby)
        assertEquals(UPDATING, says)
        serviceStops()
        assertNull(says)
    }

    @Test
    fun aPlaceTappedJustBeforeTheProcessEndedSaysUpdatingOnlyUntilTheLimit() = widget {
        taps(com3)
        val end = tappedAt + TapsOut.LONGEST_MS
        assertEquals(UPDATING to L.s(R.string.couldnt_load), saysAt(end - 1) to saysAt(end))
        assertEquals("a clock set back ends it too", L.s(R.string.couldnt_load), saysAt(tappedAt - 1))
        answers("/api/me/next", 200, answer)
        taps(com3)
        assertEquals(UPDATING to null, saysAt(tappedAt) to saysAt(tappedAt + TapsOut.LONGEST_MS))
        answers("/api/me/next", 500, "{}")
        taps(com3)
        assertEquals("the failure before it", L.s(R.string.couldnt_load), saysAt(tappedAt + TapsOut.LONGEST_MS))
    }

    @Test
    fun theTimetableTappedJustBeforeTheProcessEndedSaysUpdatingOnlyUntilTheLimit() = widget {
        val store = Store(app)
        store.refreshFailed(System.currentTimeMillis(), "A", "Offline")
        taps(Mode.Timetable)
        val asked = store.tapAskedAt!!
        assertEquals(UPDATING, Refresher.says(store))
        assertEquals("the failure beneath it is kept", "Offline", store.lastError)
        store.tapAskedAt = asked - TapsOut.LONGEST_MS
        assertEquals("Offline", Refresher.says(store))
        store.tapAskedAt = asked
        answers("/api/me/next", 200, answer)
        assertNull(Refresher.says(store))
        assertNull(store.tapAskedAt)
    }

    @Test
    fun everyTapIsRedrawnAtItsLimitAndSigningOutCancelsThat() = widget {
        val real = TapsOut.armEnd
        var alarm: Long? = null
        TapsOut.armEnd = { _, at -> alarm = at }
        try {
            for (mode in listOf(com3, Mode.Nearby, Mode.Timetable)) {
                val before = System.currentTimeMillis()
                taps(mode)
                assertTrue("$mode: $alarm", alarm!! in before + TapsOut.LONGEST_MS..System.currentTimeMillis() + TapsOut.LONGEST_MS)
                serviceStops()
                assertNull("$mode has ended", alarm)
                taps(mode)
                assertNotNull("$mode", alarm)
                Session.clearLocal(app)
                assertNull("$mode: signed out", alarm)
                serviceStops()
                assertNull("$mode: nor does the tap that ends late set it again", alarm)
                Store(app).startWith("A")
            }
        } finally {
            TapsOut.armEnd = real
        }
    }

    private fun endsProcess() {
        for (field in TapsOut::class.java.declaredFields) {
            field.isAccessible = true
            (field.get(TapsOut) as? MutableMap<*, *>)?.clear()
        }
    }

    @Test
    fun aTapInANewProcessKeepsTheAlarmOfTheTapBeforeIt() {
        val real = TapsOut.armEnd
        var alarm: Long? = null
        TapsOut.armEnd = { _, at -> alarm = at }
        try {
            val modes = listOf(com3, Mode.Timetable, Mode.Nearby)
            for (first in modes) for (second in modes - first) widget {
                val other = widgetId(42)
                taps(first)
                val limit = alarm!!
                endsProcess()
                val asked = sends { taps(second, on = other) }
                assertEquals("$first, then $second: the first limit comes first", limit, alarm)
                asked.gets(200, if (second == Mode.Nearby) nearby else answer)
                assertEquals("$first, then $second: and is still to come", limit, alarm)
                Session.clearLocal(app)
                assertNull("$first, then $second: signed out", alarm)
            }
        } finally {
            TapsOut.armEnd = real
        }
    }

    @Test
    fun eachSignIsRedrawnAtItsOwnLimit() = widget {
        val real = TapsOut.armEnd
        var alarm: Long? = null
        TapsOut.armEnd = { _, at -> alarm = at }
        try {
            val now = System.currentTimeMillis()
            Store(app).tapLimits = setOf(now - 1, now + 5_000, now + 9_000, now + 86_400_000)
            RefreshReceiver().onReceive(app, Sent(Refresher.ACTION_REDRAW))
            Net.settle()
            assertEquals("the next one is set when the one before is drawn", now + 5_000, alarm)
            assertEquals("a limit no tap can have is dropped", setOf(now + 5_000, now + 9_000), Store(app).tapLimits)
            assertEquals(emptyList<FakeConn>(), Net.open())
        } finally {
            TapsOut.armEnd = real
        }
    }

    @Test
    fun aSignThatHasEndedIsRedrawnBeforeADueRefreshIsSent() = widget {
        Store(app).leaveAlerts = true
        Store(app).needsSetup = false
        Store(app).tapLimits = setOf(System.currentTimeMillis() - 1)
        RefreshReceiver().onReceive(app, Sent(Refresher.ACTION_REFRESH))
        Net.settle()
        assertEquals("/api/me/next", Net.open().single().path)
        assertEquals("redrawn while the refresh waits", emptySet<Long>(), Store(app).tapLimits)
    }

    private class Sent(private val what: String) : Intent() {
        override fun getAction() = what
    }

    @Test
    fun theAlarmAtATapsLimitRedrawsAndAsksForNothing() = widget {
        taps(Mode.Nearby)
        answers("/api/me/nearby", 200, nearby)
        app.prefs.values["nearby-fetched"] = System.currentTimeMillis() - 3_600_000
        RefreshReceiver().onReceive(app, Sent(Refresher.ACTION_REDRAW))
        Net.settle()
        assertEquals(emptyList<FakeConn>(), Net.open())
        val refresher = File("src/main/java/sh/rcn/terminus/widget/Refresher.kt").readText()
        assertTrue("redrawIntent(ctx, requestCode = 11)" in refresher.substringAfter("fun armTapEnd(").substringBefore("fun "))
        assertTrue("setAction(ACTION_REDRAW))" in refresher.substringAfter("private fun redrawIntent(").substringBefore("fun "))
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
        assertEquals(JSONObject(nearby).toString(), Store(app).nearbyJson)
    }

    private fun Widget.whileLocating(test: (answerAll: () -> Unit) -> Unit) {
        val real = NearbyShared.locate
        val waiting = mutableListOf<CompletableDeferred<Location?>>()
        NearbyShared.locate = { _, _ -> CompletableDeferred<Location?>().also { synchronized(waiting) { waiting += it } }.await() }
        try {
            test {
                synchronized(waiting) { waiting.toList() }.forEach { it.complete(null) }
                Net.settle()
            }
        } finally {
            NearbyShared.locate = real
            close()
        }
    }

    private fun nearbyAsks() = Net.open().filter { it.path == "/api/me/nearby" }

    @Test
    fun aNearbyTapLeftForAnotherChoiceWhileLocatingAsksForNothing() {
        for (next in listOf(com3, Mode.Timetable)) widget {
            whileLocating { found ->
                taps(Mode.Nearby)
                assertEquals(UPDATING, NearbyShared.says(Store(app)))
                taps(next)
                found()
                assertEquals("$next", emptyList<FakeConn>(), nearbyAsks())
                assertNull("$next: no widget waits for it", NearbyShared.says(Store(app)))
                assertEquals("$next: its own request still goes", 1, Net.open().count { it.path == "/api/me/next" })
            }
        }
    }

    @Test
    fun twoNearbyTapsOnOneWidgetWhileLocatingAskOnce() = widget {
        whileLocating { found ->
            taps(Mode.Nearby)
            taps(Mode.Nearby)
            found()
            nearbyAsks().single().gets(200, nearby)
            assertEquals(JSONObject(nearby).toString(), Store(app).nearbyJson)
            assertNull(says)
        }
    }

    @Test
    fun aNearbyTapLeftWhileLocatingDoesNotStopAnotherWidgetsTap() {
        val other = widgetId(42)
        val asks = listOf<Widget.() -> Unit>({ taps(Mode.Nearby, on = other) }, { tapsNearbyWidget() })
        for (ask in asks) for (isFirst in listOf(true, false)) widget {
            whileLocating { found ->
                if (isFirst) ask()
                taps(Mode.Nearby)
                if (!isFirst) ask()
                taps(com3)
                found()
                val sent = nearbyAsks().single()
                assertEquals("the other widget still waits", UPDATING, NearbyShared.says(Store(app)))
                sent.gets(200, nearby)
                assertEquals(JSONObject(nearby).toString(), Store(app).nearbyJson)
                assertNull(NearbyShared.says(Store(app)))
            }
        }
    }

    @Test
    fun twoWidgetsThatTapNearbyEachAskOnce() = widget {
        whileLocating { found ->
            taps(Mode.Nearby)
            taps(Mode.Nearby, on = widgetId(42))
            found()
            assertEquals(2, nearbyAsks().size)
        }
    }

    @Test
    fun aNearbyReplyThatWasSentCountsThoughItsWidgetHasLeft() = widget {
        val sent = sends { taps(Mode.Nearby) }
        taps(com3)
        sent.gets(200, nearby)
        assertEquals(JSONObject(nearby).toString(), Store(app).nearbyJson)
    }

    @Test
    fun aNearbyRefreshWhoseWidgetLeavesWhileLocatingAsksForNothing() = widget {
        sends { taps(Mode.Nearby) }.gets(200, nearby)
        whileLocating { found ->
            refreshes(Mode.Nearby)
            taps(com3)
            found()
            assertEquals(emptyList<FakeConn>(), nearbyAsks())
        }
    }

    private val earlier = JSONObject(nearby).put("earlier", true).toString()

    private fun Widget.updatesFromAnEarlierVersion(
        board: String?,
        at: Long,
        error: String? = null,
        on: GlanceId = id,
        mode: Mode = Mode.Nearby,
    ) {
        app.prefs.values.remove("nearby-moved")
        runBlocking {
            updateAppWidgetState(app, on) {
                it[WidgetModes.MODE] = mode.id
                it[WidgetModes.MODE_LABEL] = mode.label
                it[WidgetModes.MODE_AT] = at
                if (board != null) it[WidgetModes.MODE_JSON] = board
                it[WidgetModes.MODE_FETCHED] = at
                if (error != null) it[WidgetModes.MODE_ERROR] = error else it.remove(WidgetModes.MODE_ERROR)
            }
        }
    }

    private fun Widget.moves(vararg ids: GlanceId = arrayOf(id)) = runBlocking { WidgetModes.moveNearby(app, ids.toList()) }

    private val Widget.shared
        get() = Store(app).run { Triple(nearbyJson, nearbyFetchedAt, nearbyError) }

    @Test
    fun aBoardKeptByTheEarlierVersionIsSharedOnceWithItsOwnTime() = widget {
        val at = System.currentTimeMillis() - 600_000
        for ((said, kept) in listOf(null to null, "Offline" to "Offline", UPDATING to null)) {
            app.prefs.values.keys.removeAll { it.startsWith("nearby") }
            updatesFromAnEarlierVersion(nearby, at, said)
            moves()
            assertEquals("$said", Triple(nearby, at, kept), shared)
            val view = NearbyView.of(true, NearbyReply.kept(nearby), null, at, NearbyShared.says(Store(app)), 0, at + 600_000)
            assertTrue("it is marked as old", view.old(at + 600_000))
            runBlocking { updateAppWidgetState(app, id) { it[WidgetModes.MODE_FETCHED] = at + 1 } }
            moves()
            assertEquals("once", at, shared.second)
        }
    }

    @Test
    fun theNewestBoardOfAllWidgetsIsKept() = widget {
        val now = System.currentTimeMillis()
        val other = widgetId(42)
        val store = Store(app)
        for ((first, second, already) in listOf(Triple(3, 2, 1), Triple(2, 3, 1), Triple(1, 2, 3))) {
            app.prefs.values.keys.removeAll { it.startsWith("nearby") }
            store.saveNearby(JSONObject("""{"stops":[]}"""), now - 600_000 + already, "Offline", sentWith = "A")
            updatesFromAnEarlierVersion(nearby, now - 600_000 + first)
            updatesFromAnEarlierVersion(earlier, now - 600_000 + second, on = other)
            moves(id, other)
            val newest = listOf(first to nearby, second to earlier, already to """{"stops":[]}""").maxBy { it.first }
            assertEquals(Triple(newest.second, now - 600_000 + newest.first, "Offline"), shared)
        }
    }

    @Test
    fun aPlacesAnswerIsNotTakenForABoard() = widget {
        updatesFromAnEarlierVersion(answer, System.currentTimeMillis(), mode = com3)
        moves()
        assertEquals(Triple(null, 0L, null), shared)
    }

    @Test
    fun aKeptBoardIsNeverSharedWithAnotherAccount() {
        val at = System.currentTimeMillis() - 1_000
        val switches =
            mapOf<String, Widget.() -> Unit>(
                "signed out and in" to
                    {
                        Store(app).clear()
                        Store(app).startWith("B")
                    },
                "replaced" to { Store(app).pairWith("B") },
                "signed out before the update" to
                    {
                        Store(app).clear()
                        app.prefs.values.remove("nearby-moved")
                        Store(app).startWith("B")
                    },
            )
        for ((how, switch) in switches) widget {
            updatesFromAnEarlierVersion(nearby, at)
            switch()
            moves()
            assertEquals(how, Triple(null, 0L, null), shared)
        }
        val prefs = FakePrefs()
        prefs.edit().putString("token", "sealed").commit()
        prefs.sessionFor("http://localhost:1", "https://example.test")
        assertEquals("another server", true, prefs.values["nearby-moved"])
    }

    @Test
    fun everyWidgetMovesTheKeptBoardBeforeItReadsTheSharedOne() {
        for (file in listOf("NextBusWidget", "NearbyWidget")) {
            val draws = File("src/main/java/sh/rcn/terminus/widget/$file.kt").readText().substringAfter("fun provideGlance(")
            assertEquals(file, "WidgetModes.moveNearby(context)", draws.lines()[1].trim())
        }
    }

    @Test
    fun theTimetableGivenUpStopsSayingItIsUpdating() = widget {
        taps(Mode.Timetable)
        assertEquals(UPDATING, Refresher.says(Store(app)))
        assertNull(says)
        serviceStops()
        assertNull(Refresher.says(Store(app)))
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

    private val nearbyId = widgetId(43)

    private fun Widget.onHomeScreen(test: HomeScreen.() -> Unit) =
        HomeScreen(app, PlacesWidget() to id, NearbyWidget() to nearbyId).use(test)

    private fun HomeScreen.showsUpdating(on: GlanceId): Boolean {
        val drawn = last(on)
        val isShown = L.s(R.string.updating) in drawn.words
        assertEquals("heard as seen: ${drawn.spoken}", isShown, "Updating" in drawn.spoken!!)
        return isShown
    }

    private val fresh: String
        get() = Server().card().toString()

    private fun Widget.endsProcessAndLimit() {
        endsProcess()
        val past = System.currentTimeMillis() - TapsOut.LONGEST_MS - 1
        runBlocking { updateAppWidgetState(app, id) { it[WidgetModes.MODE_AT] = past } }
        if (app.prefs.values["tap-asked"] != null) app.prefs.values["tap-asked"] = past
        Store(app).tapLimits = setOf(System.currentTimeMillis() - 1)
    }

    @Test
    fun aTapIsDrawnWhenItStartsAndAgainWhenItEndsHoweverItEnds() {
        val ends =
            mapOf<String, Widget.(FakeConn) -> Unit>(
                "answered" to { it.gets(200, if (it.path == "/api/me/nearby") nearby else fresh) },
                "failed" to { it.gets(500, "{}") },
                "given up" to { serviceStops() },
            )
        for (mode in listOf(com3, Mode.Nearby, Mode.Timetable)) for ((how, end) in ends) widget {
            onHomeScreen {
                val sent = sends { taps(mode) }
                assertTrue("${mode.id}: ${last(id).words}", showsUpdating(id) || last(id).said.any { it == L.s(R.string.loading) })
                assertEquals("drawn before it asks", 0, redraws.first { it.id == id }.asking)
                val before = redraws.size
                end(sent)
                assertTrue("${mode.id}, $how", redraws.size > before)
                assertFalse("${mode.id}, $how: ${last(id).words}", showsUpdating(id))
                assertFalse("${mode.id}, $how", mode == com3 && last(id).said.any { it == L.s(R.string.loading) })
            }
        }
    }

    @Test
    fun theAlarmAtATapsLimitTakesTheSignAwayOnEveryWidgetWithoutAsking() {
        for (mode in listOf(com3, Mode.Timetable)) for (isAnswered in listOf(true, false)) widget {
            onHomeScreen {
                if (isAnswered) sends { taps(mode) }.gets(200, fresh)
                Store(app).apply { if (mode == Mode.Timetable) app.prefs.values["fetched"] = System.currentTimeMillis() - 60_000 }
                sends { taps(mode) }
                val loading = L.s(R.string.loading)
                assertTrue("${mode.id}: ${last(id).words}", showsUpdating(id) || loading in last(id).said)
                val asked = Net.open().size
                endsProcessAndLimit()
                redraws.clear()
                RefreshReceiver().onReceive(app, Sent(Refresher.ACTION_REDRAW))
                Net.settle()
                assertEquals("${mode.id}: each widget once", setOf(id, nearbyId), redraws.map { it.id }.toSet())
                assertFalse("${mode.id}: ${last(id).words}", showsUpdating(id))
                if (mode == com3) assertFalse("${last(id).said}", loading in last(id).said)
                assertEquals("asks for nothing", asked, Net.open().size)
            }
        }
    }

    @Test
    fun aSignThatHasEndedIsDrawnAwayBeforeTheRefreshThatIsDueAsks() = widget {
        onHomeScreen {
            Store(app).leaveAlerts = true
            Store(app).needsSetup = false
            Store(app).tapLimits = setOf(System.currentTimeMillis() - 1)
            RefreshReceiver().onReceive(app, Sent(Refresher.ACTION_REFRESH))
            Net.settle()
            assertEquals(1, Net.open().size)
            assertEquals("before it asks", 0, redraws.first().asking)
        }
    }

    @Test
    fun aSignThatHasEndedIsDrawnAwayBeforeTheOldPlaceThatIsDueAsks() = widget {
        onHomeScreen {
            sends { taps(com3) }.gets(200, answer)
            runBlocking { updateAppWidgetState(app, id) { it[WidgetModes.MODE_FETCHED] = System.currentTimeMillis() - 3_600_000 } }
            Store(app).tapLimits = setOf(System.currentTimeMillis() - 1)
            redraws.clear()
            RefreshReceiver().onReceive(app, Sent(Refresher.ACTION_REDRAW_CHOSEN))
            Net.settle()
            assertEquals(1, Net.open().size)
            assertEquals("before it asks", 0, redraws.first().asking)
        }
    }

    @Test
    fun theCombinedWidgetShowsAndSpeaksWhyNearbyOrItsPlaceWasNotRefreshed() {
        for (mode in listOf(com3, Mode.Nearby)) widget {
            onHomeScreen {
                sends { taps(mode) }.gets(200, if (mode == com3) fresh else nearby)
                val calm = last(id)
                sends { taps(mode) }.gets(500, """{"error":"No buses today"}""")
                val drawn = last(id)
                for (text in listOf(drawn.words.joinToString(), drawn.spoken!!)) assertTrue("${mode.id}: $text", "No buses today" in text)
                assertFalse("${calm.words}", calm.words.any { "No buses today" in it })
            }
        }
    }

    @Test
    fun aPlacesAlarmsFollowTheServersClock() = widget {
        HomeScreen(app, PlacesWidget() to id).use {
            val json = JSONObject(answer)
            val leave = Instant.parse(json.getJSONObject("leave").getString("at")).toEpochMilli()
            val stale = leave - 60_000
            val old = Instant.ofEpochMilli(stale).toString()
            json.getJSONObject("card").put("staleAt", old).put("nextChangeAt", old)
            val due = NextAnswer.parse(json).card!!.journey!!.boardAtMs!!
            sends { taps(com3) }.gets(200, json.toString())
            fun date(ms: Long) = DateTimeFormatter.RFC_1123_DATE_TIME.format(Instant.ofEpochMilli(ms).atOffset(ZoneOffset.UTC))
            fun alarmsAt(now: Long) = runBlocking {
                updateAppWidgetState(app, id) { it[WidgetModes.MODE_AT] = now }
                WidgetModes.alarms(app, now, exact = true)
            }
            val real = System.currentTimeMillis() / 1_000 * 1_000
            try {
                for (ahead in listOf(0L, 600_000L, -600_000L)) {
                    ServerClock.observe(date(real + ahead), real)
                    assertEquals("$ahead: old", stale - ahead + 1_000, alarmsAt(stale - ahead - 1).refreshAt)
                    assertEquals("$ahead: leave", leave - ahead + 1_000, alarmsAt(stale - ahead).refreshAt)
                    assertEquals("$ahead: bus gone", due - ahead + 1_000, alarmsAt(due - ahead - 1).busGoneAt)
                    assertNull("$ahead: only once", alarmsAt(due - ahead).busGoneAt)
                }
            } finally {
                ServerClock.observe(date(real), real)
            }
        }
    }

    @Test
    fun aPlanForTheDayShownOfflineIsHeard() = widget {
        HomeScreen(app, NextBusWidget() to id).use {
            val moment = Regex("2026-08-[\\dT:.-]+Z")
            val now = System.currentTimeMillis()
            val later = now + 3_600_000 - Instant.parse(ROWS.first().getString("startsAt")).toEpochMilli()
            val day = moment.replace(Server().list().toString()) { Instant.parse(it.value).plusMillis(later).toString() }
            Store(app).saveDay(JSONObject(day), 1, now, "A", "en", null)
            Store(app).refreshFailed(now, "A", "Offline")
            val drawn = runBlocking { draw(id) }
            val title = Store(app).lastDay()!!.first.items.first().title
            assertTrue("${drawn.words}", drawn.words.any { title in it })
            assertTrue("${drawn.spoken}", drawn.spoken!!.startsWith("Offline. ") && title in drawn.spoken)
        }
    }

    @Test
    fun aChosenNearbyBoardIsRedrawnWhenItTurnsOldAndIsNotAskedForTwice() = widget {
        HomeScreen(app, PlacesWidget() to id).use {
            sends { taps(Mode.Nearby) }.gets(200, nearby)
            val now = System.currentTimeMillis()
            val next = runBlocking { WidgetModes.alarms(app, now, exact = true).refreshAt }
            assertEquals(NearbyShared.redrawAt(app, now)!! + 1_000, next)
            assertTrue("$next", next!! < now + WidgetModes.KEEP_MS - 60_000)
            runBlocking { updateAppWidgetState(app, id) { it[WidgetModes.MODE_FETCHED] = now - 3_600_000 } }
            assertFalse("the shared board is fresh", runBlocking { WidgetModes.anyDue(app) })
            app.prefs.values["nearby-fetched"] = now - 3_600_000
            assertTrue(runBlocking { WidgetModes.anyDue(app) })
        }
    }

    @Test
    fun anotherAccountDoesNotStartWithTheLastOnesUpdating() {
        for (switch in
            listOf<(Store) -> Unit>(
                { it.pairWith("B") },
                {
                    it.clear()
                    it.startWith("B")
                },
            )) widget {
            taps(Mode.Timetable)
            assertEquals(UPDATING, Refresher.says(Store(app)))
            switch(Store(app))
            assertNull(Refresher.says(Store(app)))
        }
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
                    val shown = if (mode == Mode.Nearby) Store(app).nearbyJson else kept[WidgetModes.MODE_JSON]
                    assertEquals(json, JSONObject(good).toString(), shown)
                    if (mode == com3) assertEquals(json, true, kept[WidgetModes.MODE_FAILED])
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
