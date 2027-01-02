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
        assertNull(starts.turnAfter(last))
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
}
