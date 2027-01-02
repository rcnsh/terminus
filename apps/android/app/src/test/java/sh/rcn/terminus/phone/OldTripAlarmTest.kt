package sh.rcn.terminus.phone

import android.content.Intent
import android.location.Location
import androidx.glance.appwidget.state.updateAppWidgetState
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Destinations
import sh.rcn.terminus.Store
import sh.rcn.terminus.widget.Mode
import sh.rcn.terminus.widget.NearbyShared
import sh.rcn.terminus.widget.NearbyWidget
import sh.rcn.terminus.widget.PlacesWidget
import sh.rcn.terminus.widget.RefreshReceiver
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.WidgetModes

class OldTripAlarmTest {
    private val place = File("../../../fixtures/answers/place.json").readText()
    private val nearby = File("../../../fixtures/answers/nearby-list.json").readText()
    private val moment = Regex("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(\\.\\d+)?Z")

    private class Sent(private val what: String) : Intent() {
        override fun getAction() = what
    }

    private class Seen(val asked: Int, val redraws: Int, val dueShownAt: Map<String, Long>, val nearbyAt: Map<Long, List<String>>)

    private class Alarms(override val isExact: Boolean, private val toElapsed: () -> Long) : WidgetModes.Setter {
        val at = mutableMapOf<String, Long>()

        fun next() = at.minByOrNull { it.value }?.toPair()

        private fun set(name: String, ms: Long?) {
            if (ms == null) at -= name else at[name] = ms + toElapsed()
        }

        override fun refreshAt(at: Long?) = set("refresh", at)

        override fun backstopAt(at: Long?) = set("backstop", at)

        override fun busGoneAt(at: Long?) = set("bus gone", at)
    }

    private fun at(ms: Long) = Instant.ofEpochMilli(ms).toString()

    private fun trip(boardS: Long): String {
        val now = System.currentTimeMillis()
        val json = JSONObject(place).put("asOf", at(now)).put("refreshAt", JSONObject.NULL)
        json.getJSONObject("leave").put("at", at(now + (boardS - 320) * 1_000)).put("board", at(now + boardS * 1_000))
        val card = json.getJSONObject("card").put("staleAt", at(now + 900_000)).put("nextChangeAt", at(now + 900_000))
        card.getJSONObject("journey").put("boardAt", at(now + boardS * 1_000))
        return json.toString()
    }

    private fun failuresFor(
        boards: Map<String, Long>,
        hasNearby: Boolean,
        exact: Boolean,
        spanMs: Long = 1_805_000,
        isOffline: (Long) -> Boolean = { false },
        isAnswered: Boolean = false,
        nearby: () -> String = { this.nearby },
    ): Seen {
        val app = App()
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        Net.onAsk = {}
        app.prefs.values["crash-reports"] = false
        Store(app).startWith("A")
        Store(app).needsSetup = false
        val onNearby = widgetId(99)
        val ids = boards.keys.withIndex().associate { (i, stop) -> stop to widgetId(60 + i) }
        val widgets = ids.values.map { PlacesWidget() to it } + if (hasNearby) listOf(NearbyWidget() to onNearby) else emptyList()
        val locate = NearbyShared.locate
        NearbyShared.locate = { _, _ -> object : Location("test") {} }
        var asked = 0
        var redraws = 0
        val shownAt = mutableMapOf<String, Long>()
        val nearbyAt = mutableMapOf<Long, List<String>>()
        runBlocking { ids.values.forEach { id -> updateAppWidgetState(app, id) { it.clear() } } }
        val began = System.currentTimeMillis()
        var skipped = 0L
        val board = nearby()
        fun earlier(json: String, ms: Long) = moment.replace(json) { at(Instant.parse(it.value).toEpochMilli() - ms) }
        fun elapsed() = skipped + System.currentTimeMillis() - began
        val alarms = Alarms(exact) { skipped - began }
        val setter = WidgetModes.setter
        val online = Refresher.online
        WidgetModes.setter = { alarms }
        HomeScreen(app, *widgets.toTypedArray()).use {
            Net.onAsk = { sent ->
                asked++
                val stop = boards.keys.firstOrNull { it in sent.url.toString() }
                sent.reply.complete(
                    when {
                        isAnswered && stop == null -> Reply(200, earlier(board, skipped))
                        skipped > 0 -> Reply(500, "{}")
                        stop == null -> Reply(200, board)
                        else -> Reply(200, trip(boards.getValue(stop)))
                    }
                )
            }
            for ((stop, id) in ids) {
                runBlocking { WidgetModes.show(app, id, Mode.To(Destinations.Dest("stop:$stop", stop)), fresh = false) }
                Net.settle()
            }
            if (hasNearby) runBlocking { NearbyShared.refresh(app, fresh = false, tapped = false) }
            Net.settle()
            asked = 0

            fun pass(ms: Long) {
                skipped += ms
                (app.prefs.values["nearby"] as? String)?.let { app.prefs.values["nearby"] = earlier(it, ms) }
                runBlocking {
                    for (id in ids.values) updateAppWidgetState(app, id) { kept ->
                        for (key in listOf(WidgetModes.MODE_AT, WidgetModes.MODE_FETCHED)) kept[key]?.let { kept[key] = it - ms }
                        kept[WidgetModes.MODE_JSON]?.let { kept[WidgetModes.MODE_JSON] = earlier(it, ms) }
                    }
                }
                (app.prefs.values["nearby-fetched"] as? Long)?.let { app.prefs.values["nearby-fetched"] = it - ms }
            }

            while (true) {
                val (due, next) = alarms.next()?.takeIf { it.second <= spanMs } ?: break
                alarms.at -= due
                pass(maxOf(0, next - elapsed()))
                Refresher.online = { !isOffline(next) }
                val before = asked
                val isRedraw = due == "bus gone"
                RefreshReceiver().onReceive(app, Sent(if (isRedraw) Refresher.ACTION_REDRAW else Refresher.ACTION_REDRAW_CHOSEN))
                Net.settle()
                if (isRedraw) {
                    redraws++
                    assertEquals("the redraw asks for nothing", before, asked)
                }
                if (hasNearby) nearbyAt[elapsed() / 1_000] = last(onNearby).words
                for ((stop, id) in ids) if (last(id).words.any { "was " in it }) shownAt.putIfAbsent(stop, elapsed() / 1_000)
            }
        }
        WidgetModes.setter = setter
        Refresher.online = online
        NearbyShared.locate = locate
        Net.onAsk = {}
        return Seen(asked, redraws, shownAt, nearbyAt)
    }

    @Test
    fun theRedrawWhenAnOldTripsBusIsDueAsksForNothing() {
        val one = mapOf("UTOWN" to 1_500L)
        val two = mapOf("UTOWN" to 1_400L, "COM3" to 1_600L)
        val three = two + ("KRMRT" to 1_250L)
        val asks =
            listOf(
                Triple(one, false, true) to 2,
                Triple(two, false, true) to 6,
                Triple(three, false, true) to 12,
                Triple(one, true, true) to 15,
                Triple(one, false, false) to 16,
                Triple(two, false, false) to 44,
                Triple(three, false, false) to 72,
                Triple(one, true, false) to 75,
            )
        for ((case, expected) in asks) {
            val (boards, hasNearby, exact) = case
            val seen = failuresFor(boards, hasNearby, exact)
            val at = "${boards.keys}, nearby $hasNearby, exact $exact"
            assertEquals(at, expected, seen.asked)
            assertTrue("$at: ${seen.redraws}", seen.redraws >= if (exact) boards.size else 4 * boards.size)
            for ((stop, board) in boards) assertTrue("$at: ${seen.dueShownAt}", seen.dueShownAt.getValue(stop) in board..board + 10)
        }
    }

    private fun closing(hasHours: Boolean): String {
        val now = System.currentTimeMillis()
        val hours = JSONArray().put(JSONObject().put("from", at(now + 600_000)).put("until", at(now + 1_200_000)))
        val row = JSONObject().put("svc", "D2").put("etaS", 60).put("quality", "live").put("running", true)
        if (hasHours) row.put("offHours", hours)
        val stop = JSONObject().put("code", "UTOWN").put("name", "UTown")
        return JSONObject().put("stops", JSONArray().put(JSONObject().put("stop", stop).put("board", JSONArray().put(row)))).toString()
    }

    @Test
    fun theRedrawsAtClosingAndWhenTheFirstBusHasGoneAskForNothing() {
        for (exact in listOf(true, false)) {
            val seen = { hasHours: Boolean -> failuresFor(emptyMap(), hasNearby = true, exact) { closing(hasHours) } }
            val (without, with) = seen(false) to seen(true)
            assertEquals("exact $exact", without.asked, with.asked)
            val starts = with.nearbyAt.filterValues { words -> words.any { it.trim() in listOf("Starts today", "Starts tomorrow") } }.keys
            assertTrue("exact $exact: ${with.nearbyAt}", starts.min() in 600..610)
            assertTrue("exact $exact: ${with.nearbyAt}", with.nearbyAt.keys.first { it > starts.max() } in 1_200..1_270)
        }
    }

    private fun evening(name: String, minutesOn: Long, without: Set<String>): String {
        val json = JSONObject(File("../../../fixtures/answers/$name.json").readText())
        val stops = json.getJSONArray("stops")
        for (i in 0 until stops.length()) {
            val board = stops.getJSONObject(i).getJSONArray("board")
            for (j in 0 until board.length()) for (key in without) board.getJSONObject(j).remove(key)
        }
        val on = System.currentTimeMillis() - Instant.parse(json.getString("asOf")).toEpochMilli() - minutesOn * 60_000
        return moment.replace(json.toString()) { at(Instant.parse(it.value).toEpochMilli() + on) }
    }

    @Test
    fun fromEveningToTheNextNoonAWidgetAsksNoMoreForKnowingTheHours() {
        val hour = 3_600_000L
        val reads =
            mapOf(
                "20:00" to ("nearby-evening" to 0L),
                "22:20" to ("nearby-evening" to 140L),
                "12:00" to ("nearby-evening" to -480L),
                "23:50, all stopped" to ("nearby-night" to 0L),
            )
        val lines: Map<String, (Long) -> Boolean> =
            mapOf("online" to { _ -> false }, "offline" to { _ -> true }, "back after two hours" to { ms -> ms < 2 * hour })
        for ((read, board) in reads) for ((line, isOffline) in lines) for (exact in listOf(true, false)) {
            val expected = if (line != "online") 0 else if (board.first == "nearby-night") 1 else if (exact) 7 else 45
            val asked =
                listOf(emptySet(), setOf("offHours"), setOf("offHours", "resumesAt")).map { without ->
                    failuresFor(emptyMap(), hasNearby = true, exact, spanMs = 20 * hour, isOffline) {
                            evening(board.first, board.second, without)
                        }
                        .asked
                }
            assertEquals("$read, $line, exact $exact", List(3) { expected }, asked)
        }
    }

    @Test
    fun aWidgetThatIsAnsweredAsksNoMoreForKnowingTheHours() {
        for (exact in listOf(true, false)) {
            val asked = { without: Set<String> ->
                failuresFor(emptyMap(), hasNearby = true, exact, spanMs = 3_600_000, isAnswered = true) {
                        evening("nearby-evening", 140, without)
                    }
                    .asked
            }
            assertEquals("exact $exact", asked(setOf("offHours")), asked(emptySet()))
        }
    }

    @Test
    fun theAlarmForThatRedrawCannotAsk() {
        val refresher = File("src/main/java/sh/rcn/terminus/widget/Refresher.kt").readText()
        val modes = File("src/main/java/sh/rcn/terminus/widget/WidgetModes.kt").readText()
        fun String.body(start: String) = substringAfter(start).substringBefore("fun ")
        assertTrue("redrawIntent(ctx, requestCode = 12)" in refresher.body("fun busGoneIntent("))
        assertTrue("Refresher.busGoneIntent(ctx)" in modes.substringAfter("class SystemSetter").body("fun busGoneAt("))
        assertTrue("oldBusGoneAt(it, now)" in refresher.body("fun armRedraw("))
    }
}
