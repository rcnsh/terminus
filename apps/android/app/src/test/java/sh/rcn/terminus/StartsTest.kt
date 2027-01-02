package sh.rcn.terminus

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.ui.NearbyText
import sh.rcn.terminus.ui.nearbyNote

class StartsTest {
    init {
        TestStrings.install()
    }

    private val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }

    private fun json(name: String) = JSONObject(File(dir, "$name.json").readText())

    private fun utown(name: String) = parseNearby(json(name)).first { it.code == "UTOWN" }

    private fun at(time: String) = parseInstant(time)!!

    private fun NearbyStop.list(now: Long): List<Pair<String, String?>> {
        val words = starts!!.at(now)!!
        return splitBoard(board, now).stopped.map { it.svc to words.dayOf(it)?.label }
    }

    @Test
    fun missingLiveDataForAStoppedServiceIsSaidInTheServersWords() {
        assertEquals("No live data for some services", utown("nearby-evening-unread").starts?.note)
        assertEquals("部分线路没有实时数据", utown("zh/nearby-evening-unread").starts?.note)
        for (name in listOf("nearby-evening", "nearby-night-down")) assertNull(utown(name).starts?.note)
    }

    @Test
    fun anEveningStopKeepsItsRunningRowsAndCountsTheRest() {
        val now = at("2026-08-27T12:00:00Z")
        for ((name, title) in listOf("nearby-evening" to "3 services finished for today", "zh/nearby-evening" to "3 条线路今天已停运")) {
            val stop = utown(name)
            assertEquals(listOf("D1", "D2"), splitBoard(stop.board, now).running.map { it.svc }.sorted())
            assertEquals(3, splitBoard(stop.board, now).stopped.size)
            assertEquals(title, stop.starts!!.at(now)!!.title)
        }
    }

    @Test
    fun afterHoursEveryServiceIsListedSoonestFirstUnderTomorrow() {
        val now = at("2026-08-27T15:50:00Z")
        val stop = utown("nearby-night")
        val (running, stopped) = splitBoard(stop.board, now)
        assertTrue(running.isEmpty())
        assertEquals(stopped.map { it.resumesAtMs!! }.sorted(), stopped.map { it.resumesAtMs!! })
        assertEquals(List(stop.board.size) { "Tomorrow" }, stop.list(now).map { it.second })
    }

    @Test
    fun atMidnightTomorrowBecomesTodayAndEachServiceReturnsAtItsStart() {
        val stop = utown("nearby-night")
        val starts = stop.starts!!
        val midnight = at("2026-08-27T16:00:00Z")
        assertEquals(midnight, starts.turnAfter(at("2026-08-27T15:50:00Z")))
        assertEquals(List(stop.board.size) { "Today" }, stop.list(midnight).map { it.second })
        val first = stop.board.minOf { it.resumesAtMs!! }
        val (running, stopped) = splitBoard(stop.board, first)
        assertTrue(running.isNotEmpty() && stopped.isNotEmpty())
        assertTrue(running.all { it.running && it.etaS == null && it.resumesAtMs == first && it.quality == "scheduled" })
        assertEquals("No time yet", NearbyText.noTime(running[0]))
        val last = stop.board.maxOf { it.resumesAtMs!! }
        assertTrue(splitBoard(stop.board, last).stopped.isEmpty())
        assertEquals("the next closing", at("2026-08-28T09:25:00Z"), starts.turnAfter(last))
    }

    @Test
    fun aServiceWithNoStartFoundIsLastUnderItsOwnHeading() {
        val rows = listOf(BoardRow("P", null, "", running = false), BoardRow("D1", null, "", running = false, resumesAtMs = 500))
        val words = StartWords(0, "2 services not running now", listOf(StartDay("Today", 1_000), StartDay("No service this week", null)))
        val stopped = splitBoard(rows, 0).stopped
        assertEquals(listOf("D1" to "Today", "P" to "No service this week"), stopped.map { it.svc to words.dayOf(it)?.label })
    }

    @Test
    fun aRunningServiceWithNoTimesIsNeverListedAsStopped() {
        val stop = utown("nearby-night-down")
        assertEquals(false, stop.available)
        assertTrue("finished" !in stop.starts!!.at(at("2026-08-27T15:50:00Z"))!!.title)
        val rows = listOf(BoardRow("D1", null, "unknown"))
        assertEquals(rows, splitBoard(rows, 0).running)
        assertEquals("Bus D1, No live times", NearbyText.said(rows[0], NearbyText.cells(rows[0])))
    }

    @Test
    fun aStartIsSpokenWithItsHeadingDayAndTime() {
        val row = utown("nearby-night").board.first { it.svc == "D1" }
        assertEquals(
            "Bus D1, ${NearbyText.dest(row).text}, Service starts, Tomorrow, 07:15",
            NearbyText.saidStart(row, "Service starts", "Tomorrow", "07:15"),
        )
    }

    @Test
    fun aBusEndingHereSaysSoInPlaceOfItsDestination() {
        val row = BoardRow("D2", 120, "live", towards = listOf("COM 3", "UTown"), dest = "to UTown", destPlace = "UTown", ends = true)
        assertEquals("Ends here", NearbyText.dest(row).text)
        assertEquals("the next bus to end here has gone", "to UTown", NearbyText.dest(row.copy(etaS = null)).text)
    }

    @Test
    fun anAnswerKeptFromBeforeHasNoStarts() {
        val kept = json("nearby-night")
        val stops = kept.getJSONArray("stops")
        for (i in 0 until stops.length()) stops.getJSONObject(i).remove("starts")
        val stop = parseNearby(kept)[0]
        assertNull(stop.starts)
        val now = at("2026-08-27T15:50:00Z")
        assertEquals("it says none is running instead", R.string.buses_none_here, nearbyNote(stop, splitBoard(stop.board, now)))
        assertNull(utown("nearby-night").let { nearbyNote(it, splitBoard(it.board, now)) })
    }

    @Test
    fun withNoNewerAnswerAServiceThatHasClosedIsListedWithItsNextStart() {
        val got = at("2026-08-27T12:00:00Z")
        val stop = utown("nearby-evening")
        fun said(time: String): Pair<List<String>, List<Pair<String, String?>>> {
            val now = at(time)
            val aged = stop.aged(got, now)
            return splitBoard(aged.board, now).running.map { "${it.svc} ${it.quality}" }.sorted() to aged.list(now)
        }
        val rest = listOf("R1", "P", "R2")
        assertEquals(rest.map { it to "Tomorrow" }, said("2026-08-27T14:59:59Z").second)
        for ((time, day) in listOf("2026-08-27T15:00:00Z" to "Tomorrow", "2026-08-27T16:00:00Z" to "Today")) assertEquals(
            time,
            emptyList<String>() to (listOf("D2", "D1") + rest).map { it to day },
            said(time),
        )
        val morning = said("2026-08-27T23:20:00Z")
        assertEquals(listOf("D1 unknown", "D2 unknown") to rest.map { it to "Today" }, morning)
        val nextNight = said("2026-08-28T15:10:00Z")
        assertEquals("the next closing too", listOf("D2" to "Tomorrow", "D1" to "Tomorrow"), nextNight.second.take(2))
        assertEquals(listOf("Monday"), nextNight.second.drop(2).map { it.second }.distinct())
        val closed = splitBoard(stop.board, at("2026-08-27T15:00:00Z")).stopped.first()
        assertEquals("nothing read since says it has finished", "unknown" to null, closed.quality to closed.etaS)
    }

    @Test
    fun aServiceReadAsStoppedKeepsSayingWhatWasReadUntilItStarts() {
        val (close, start) = at("2026-08-27T15:00:00Z") to at("2026-08-27T23:15:00Z")
        val read = BoardRow("D1", null, "ended", running = false, resumesAtMs = start, offHours = listOf(OffHours(close, start)))
        assertEquals(listOf(read), splitBoard(listOf(read), close + 600_000).stopped)
        val open = read.copy(etaS = 120, quality = "live", running = true, resumesAtMs = null)
        val closed = splitBoard(listOf(open), close + 600_000).stopped.single()
        assertEquals("closed by its hours alone", listOf("unknown", start, null), listOf(closed.quality, closed.resumesAtMs, closed.etaS))
    }

    @Test
    fun aServiceListedWithItsStartIsNotOfferedAgain() {
        val stop = MapStop("YIH", "YIH", 1.2988, 103.7745, listOf("D1", "K"))
        assertEquals(listOf("K"), stop.unlisted(listOf(BoardRow("D1", null, "ended", running = false))))
        assertEquals(listOf("D1", "K"), stop.unlisted(emptyList()))
    }

    @Test
    fun onTheSecondDayAServiceRunsUntilThatDaysClosing() {
        val d1 = utown("nearby-evening").board.first { it.svc == "D1" }
        val noon = BusTimes.aged(d1, at("2026-08-27T12:00:00Z"), at("2026-08-28T13:30:00Z"))
        assertEquals(listOf("D1" to at("2026-08-28T15:00:00Z")), BusTimes.endingSoon(listOf(noon), at("2026-08-28T13:30:00Z")))
    }
}
