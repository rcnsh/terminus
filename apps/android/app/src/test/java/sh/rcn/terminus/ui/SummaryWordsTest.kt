package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.Board
import sh.rcn.terminus.BoardRow
import sh.rcn.terminus.MapStop
import sh.rcn.terminus.R
import sh.rcn.terminus.StopSummary
import sh.rcn.terminus.TestStrings

class SummaryWordsTest {
    init {
        TestStrings.install()
    }

    private val stop = MapStop("PGP", "PGP Foyer", 1.2911, 103.7804, listOf("D2", "K"))
    private val ends = BoardRow("K", 480, "live", endsHere = true)

    private fun words(vararg rows: BoardRow, chosen: String? = null, note: Int? = null) =
        StopSummary.of(stop, Board("PGP", "PGP Foyer", null, true, rows.toList(), null), chosen, chosen != null).words(note, null)

    @Test
    fun aChosenServiceThatEndsHereSaysSo() {
        val words = words(ends, chosen = "K")
        assertEquals("Ends here · 8 min", words.shown)
        assertEquals("Ends here, 8 minutes, live", words.said)
    }

    @Test
    fun aServiceWhoseOnlyBusEndsHereSaysSoThoughItGoesOnFromHere() {
        val row = BoardRow("D2", 180, "live", towards = listOf("Opp TCOMS", "COM 3"), ends = true)
        assertEquals("Ends here · 3 min", words(row, chosen = "D2").shown)
        assertEquals("Buses here", words(row).shown)
        assertEquals("COM 3 · 9 min", words(row, BoardRow("D1", 540, "live", towards = listOf("COM 3"), next = true)).shown)
        TestStrings.install("values-zh")
        assertEquals("本站为终点站 · 3 分钟", words(row, chosen = "D2").shown)
    }

    @Test
    fun aStopWithBusesButNoneToBoardPointsAtItsList() {
        assertEquals("Buses here", words(ends).shown)
        assertEquals("Buses here", words(ends).said)
        TestStrings.install("values-zh")
        assertEquals("本站巴士", words(ends).shown)
    }

    @Test
    fun aStopWithNoBusesSaysNoneIsDue() {
        assertEquals("No buses due", words(note = R.string.no_buses_due).shown)
    }

    @Test
    fun aServiceWithNoLiveDataIsNotSaidToHaveStopped() {
        val row = BoardRow("D2", null, "ended", towards = listOf("COM 3"), running = false, stopped = "ended")
        val folded = { r: BoardRow, available: Boolean ->
            StopSummary.of(stop, Board("PGP", "PGP Foyer", null, available, listOf(r), null), "D2", true).words(null, "Stopped for today")
        }
        assertEquals("COM 3 · Stopped for today", folded(row, true).shown)
        for (available in listOf(false, true)) {
            val words = folded(row.copy(quality = "unknown"), available)
            assertEquals("COM 3 · No live times", words.shown)
            assertEquals("COM 3, No live times", words.said)
        }
    }

    @Test
    fun theNextBusSaysWhereItGoes() {
        assertEquals("COM 3 · 5 min", words(ends, BoardRow("D2", 300, "live", towards = listOf("COM 3"), next = true)).shown)
    }
}
