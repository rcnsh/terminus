package sh.rcn.terminus.phone

import android.content.Intent
import android.location.Location
import androidx.glance.GlanceId
import androidx.glance.appwidget.GlanceAppWidgetManager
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

private const val DAY_S = 86_400L

private fun seconds(clock: String): Long = clock.split(":").let { (h, m) -> h.toLong() * 3_600 + m.toLong() * 60 }

private val LOOK_S = DAY_S + seconds("08:20")
private val END_S = DAY_S + seconds("15:00")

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
        WidgetModes.setter = { alarms }
        HomeScreen(app, *widgets.toTypedArray()).use {
            Net.onAsk = { sent ->
                asked++
                val stop = boards.keys.firstOrNull { it in sent.url.toString() }
                sent.reply.complete(
                    when {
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
                val (due, next) = alarms.next()?.takeIf { it.second <= 1_805_000 } ?: break
                alarms.at -= due
                pass(maxOf(0, next - elapsed()))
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

    private class Service(val svc: String, opens: String, closes: String, val phase: Int) {
        val opensS = seconds(opens)
        val closesS = seconds(closes)
    }

    private val timetable =
        mapOf(
            "UTOWN" to listOf(Service("D1", "07:15", "23:00", 3), Service("D2", "07:15", "23:00", 7), Service("R1", "07:40", "19:30", 5)),
            "MUSEUM" to listOf(Service("K", "07:04", "23:04", 1), Service("A2", "07:15", "23:00", 9)),
        )

    private fun row(s: Service, nowS: Long, iso: (Long) -> String): JSONObject {
        val midnight = nowS / DAY_S * DAY_S
        val (opens, closes) = midnight + s.opensS to midnight + s.closesS
        val due =
            if (nowS !in opens until closes) emptyList()
            else generateSequence(opens + s.phase * 60) { it + 720 }.takeWhile { it <= closes }.filter { it >= nowS }.take(2).toList()
        val closesAt = maxOf(closes, (due.lastOrNull() ?: 0) + 60)
        val isOpen = nowS in opens until closesAt
        val off = if (nowS < opens) closes - DAY_S to opens else closesAt to opens + DAY_S
        val next = off.first + DAY_S to off.second + DAY_S
        val later = JSONArray(due.drop(1).map { JSONObject().put("etaS", it - nowS).put("quality", "live") })
        val hours = JSONArray(listOf(off, next).map { (from, until) -> JSONObject().put("from", iso(from)).put("until", iso(until)) })
        return JSONObject()
            .put("svc", s.svc)
            .put("etaS", due.firstOrNull()?.let { it - nowS } ?: JSONObject.NULL)
            .put("quality", if (isOpen) "live" else "ended")
            .put("later", later)
            .put("running", isOpen)
            .put("stopped", if (isOpen) JSONObject.NULL else "ended")
            .put("resumesAt", if (isOpen) JSONObject.NULL else iso(off.second))
            .put("offHours", hours)
    }

    private fun served(nowS: Long): String {
        val began = System.currentTimeMillis()
        val stops = timetable.map { (code, services) ->
            val board = JSONArray(services.map { s -> row(s, nowS) { at(began + (it - nowS) * 1_000) } })
            JSONObject().put("stop", JSONObject().put("code", code).put("name", code)).put("board", board)
        }
        return JSONObject().put("stops", JSONArray(stops)).toString()
    }

    private class PlacedButNotWritten(private val id: GlanceId) : AbstractList<GlanceId>() {
        override val size = 1

        override fun get(index: Int) = id

        override fun iterator() = emptyList<GlanceId>().iterator()
    }

    private class Line(val isOffline: (Long) -> Boolean = { false }, val fails: (Int) -> Boolean = { false })

    private fun day(read: Long, line: Line, exact: Boolean): Pair<Int, List<String>> {
        val app = App()
        Net.install()
        Net.conns.forEach { it.disconnect() }
        Net.settle()
        forgetStatics()
        Net.onAsk = {}
        app.prefs.values["crash-reports"] = false
        Store(app).startWith("A")
        Store(app).needsSetup = false
        val id = widgetId(98)
        val (locate, setter, online) = Triple(NearbyShared.locate, WidgetModes.setter, Refresher.online)
        NearbyShared.locate = { _, _ -> object : Location("test") {} }
        var asked = 0
        var nowS = read
        var began = System.currentTimeMillis()
        val alarms = Alarms(exact) { (nowS - read) * 1_000 - began }
        WidgetModes.setter = { alarms }
        var said = emptyList<String>()
        HomeScreen(app, NearbyWidget() to id).use {
            GlanceAppWidgetManager.onHomeScreen = mapOf(NearbyWidget::class.java to PlacedButNotWritten(id))
            Net.onAsk = { sent ->
                sent.reply.complete(if (asked++ > 0 && line.fails(asked - 1)) Reply(500, "{}") else Reply(200, served(nowS)))
            }
            runBlocking { NearbyShared.refresh(app, fresh = false, tapped = false) }
            Net.settle()
            while (true) {
                val (due, next) = alarms.next() ?: break
                val dueS = read + maxOf(next / 1_000, nowS - read)
                val at = System.currentTimeMillis()
                if (nowS <= LOOK_S && dueS > LOOK_S) said = runBlocking { draw(id) }.words
                if (dueS > END_S) break
                alarms.at -= due
                val ms = (dueS - nowS) * 1_000 - (at - began)
                (app.prefs.values["nearby"] as? String)?.let { json ->
                    app.prefs.values["nearby"] = moment.replace(json) { at(Instant.parse(it.value).toEpochMilli() - ms) }
                }
                (app.prefs.values["nearby-fetched"] as? Long)?.let { app.prefs.values["nearby-fetched"] = it - ms }
                nowS = dueS
                began = at
                Refresher.online = { !line.isOffline(nowS - read) }
                val before = asked
                RefreshReceiver().onReceive(app, Sent(if (due == "bus gone") Refresher.ACTION_REDRAW else Refresher.ACTION_REDRAW_CHOSEN))
                Net.settle()
                if (due == "bus gone") assertEquals("a silent redraw asks for nothing", before, asked)
            }
            if (nowS <= LOOK_S) said = runBlocking { draw(id) }.words
        }
        WidgetModes.setter = setter
        NearbyShared.locate = locate
        Refresher.online = online
        Net.onAsk = {}
        return asked - 1 to said
    }

    @Test
    fun aNearbyWidgetAsksAsOftenAsItDidBeforeItKnewTheHours() {
        val lines =
            mapOf(
                "online" to Line(),
                "offline for 10 min" to Line(isOffline = { it < 600 }),
                "one failed refresh" to Line(fails = { it == 1 }),
                "failing" to Line(fails = { true }),
                "offline" to Line(isOffline = { true }),
            )
        val asksOnMain =
            mapOf(
                "12:00" to listOf(634 to 634, 630 to 630, 634 to 635, 11 to 53, 0 to 0),
                "20:00" to listOf(434 to 434, 430 to 430, 434 to 435, 10 to 64, 0 to 0),
                "22:20" to listOf(375 to 375, 372 to 372, 375 to 376, 9 to 58, 0 to 0),
                "23:50" to listOf(341 to 341, 198 to 294, 199 to 295, 4 to 31, 0 to 0),
                "26:00" to listOf(298 to 298, 198 to 265, 199 to 266, 4 to 31, 0 to 0),
            )
        val wrong = mutableListOf<String>()
        for ((read, asks) in asksOnMain) for ((line, expected) in lines.entries.zip(asks)) for (exact in listOf(true, false)) {
            val (asked, said) = day(seconds(read), line.value, exact)
            val main = if (exact) expected.first else expected.second
            val isLive = "R1" in said && said.none { "Tap ↻" in it }
            if (asked != main || isLive != line.key !in listOf("failing", "offline"))
                wrong += "$read ${line.key} exact=$exact: $asked for $main, at 08:20 $said"
        }
        assertEquals("", wrong.joinToString("\n"))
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
