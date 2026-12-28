package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.R
import sh.rcn.terminus.ui.LineFailure
import sh.rcn.terminus.ui.lineKey

class LineFailureTest {
    private val key = lineKey("D2", "COM3")
    private val refused = Reply(400, """{"error":"unknown service"}""")

    private fun StopsPhone.fails(vararg replies: Reply): LineFailure? {
        opens { refreshLine("D2", "COM3", force = true) }
        for (r in replies) {
            asked("/api/line").single().reply.complete(r)
            Net.settle()
        }
        assertEquals(0, asked("/api/line").size)
        return state.lineFailed[key]
    }

    @Test
    fun aLineIsUnavailableOnlyWhenTheServerRefusesIt() = phone {
        assertEquals(LineFailure.Unknown, fails(refused, refused))
        val lost = Reply(0, "", lost = true)
        for (r in listOf(lost, Reply(500, "{}"), Reply(200, "{"))) {
            assertEquals(LineFailure.Unreached, fails(r))
            assertEquals("refused with the stop, then lost", LineFailure.Unreached, fails(refused, r))
        }
        val line = """{"svc": "D2", "stops": [{"code": "COM3", "name": "COM 3", "services": []}], "buses": []}"""
        assertEquals("a line that arrives clears it", null, fails(Reply(200, line)))
    }

    @Test
    fun aLineNotReachedKeepsItsStops() {
        assertEquals(R.string.cant_reach, LineFailure.Unreached.words)
        assertTrue(LineFailure.Unreached.keepsStops)
        assertEquals(R.string.buses_unknown_line, LineFailure.Unknown.words)
        assertFalse(LineFailure.Unknown.keepsStops)
    }
}
