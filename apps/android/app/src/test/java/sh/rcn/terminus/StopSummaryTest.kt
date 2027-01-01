package sh.rcn.terminus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StopSummaryTest {
    private val stop = MapStop("UTOWN", "UTown", 1.3036, 103.7745, listOf("D1", "D2", "R1"))

    private fun row(svc: String, etaS: Int?, running: Boolean = true, next: Boolean = false) =
        BoardRow(svc, etaS, "live", running = running, next = next)

    private fun board(vararg rows: BoardRow) = Board("UTOWN", "UTown", null, true, rows.toList(), null)

    @Test
    fun theRowTheServerCallsNextSpeaksForTheStopWhereverItIs() {
        val summary = StopSummary.of(stop, board(row("R1", null, running = false), row("D1", 60), row("D2", 300, next = true)), null, false)
        assertEquals("D2", summary.row?.svc)
        assertNull(summary.svc)
        assertEquals(3, summary.services)
    }

    @Test
    fun aChosenServiceSpeaksForItWhenItStopsHere() {
        val board = board(row("D1", 60, next = true), row("D2", 300))
        assertEquals("D2", StopSummary.of(stop, board, "D2", false).row?.svc)
        assertEquals("another line says nothing of this stop", "D1", StopSummary.of(stop, board, "K", false).row?.svc)
    }

    @Test
    fun aLineJustChosenThatDoesNotStopHereSaysSo() {
        val summary = StopSummary.of(stop, board(row("D1", 60)), "K", true)
        assertFalse(summary.servedHere)
        assertEquals("K", summary.svc)
        assertNull(summary.row)
    }

    @Test
    fun withNothingLeftToBoardThereIsNoNextBus() {
        val summary = StopSummary.of(stop, board(row("D1", 60), row("D2", null, running = false)), null, false)
        assertNull(summary.row)
        assertEquals(2, summary.services)
    }

    @Test
    fun beforeTheTimesArriveItCountsTheStopsOwnServices() {
        val summary = StopSummary.of(stop, null, null, false)
        assertTrue(summary.servedHere)
        assertEquals(3, summary.services)
    }
}
