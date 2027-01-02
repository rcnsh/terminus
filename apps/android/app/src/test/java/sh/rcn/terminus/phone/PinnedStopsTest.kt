package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Api
import sh.rcn.terminus.ui.BusRoute

class PinnedStopsTest {
    private fun board(code: String, opposite: String) =
        """{"stop": {"code": "$code", "name": "$code", "opposite": "$opposite"}, "board": [{"svc": "D2", "etaS": 120, "quality": "live", "later": []}], "available": true}"""

    private fun signs(vararg codes: String) =
        """{"stops": [${codes.joinToString { """{"stop": {"code": "$it", "name": "$it"}, "available": true, "board": [{"svc": "D2", "etaS": 120, "quality": "live", "later": []}]}""" }}]}"""

    private fun StopsPhone.pins(vararg codes: String, force: Boolean = false) = opens { refreshPinned(codes.toList(), force) }

    private fun StopsPhone.asksAgain() {
        val asked = vm.javaClass.getDeclaredField("asked").apply { isAccessible = true }
        (asked.get(vm) as MutableMap<*, *>).clear()
    }

    private fun StopsPhone.showsPage(code: String, opposite: String) {
        vm.open(BusRoute.Stop(code))
        vm.openStop = code
        opens { refreshPage(code) }
        answer(asked("/api/arrivals").single(), 200, board(code, opposite))
    }

    @Test
    fun aPinnedStopIsAskedForWhileItsPageShowsTheOtherSide() = phone {
        pins("COM3")
        answer(asked("/api/me/stops").single(), 200, signs("COM3"))
        showsPage("COM3", "COM3-OPP")
        asksAgain()
        pins("COM3")
        assertEquals("its page has its times", 0, asked("/api/me/stops").size)
        vm.setAcross("COM3", true)
        Net.settle()
        answer(asked("/api/arrivals").single(), 200, board("COM3-OPP", "COM3"))
        pins("COM3")
        assertEquals("its page has the other side's times", 1, asked("/api/me/stops").size)
    }

    @Test
    fun aPinnedStopsNextUpdateIsThePagesOnlyWhileThePageFetchesIt() = phone {
        showsPage("COM3", "COM3-OPP")
        asksAgain()
        val soon = System.currentTimeMillis() + 60_000
        vm.pageTimedAt = soon
        vm.pinsTimedAt = soon + 5_000
        assertEquals(soon, vm.pinNextAt("COM3"))
        vm.setAcross("COM3", true)
        Net.settle()
        asksAgain()
        assertEquals(soon + 5_000, vm.pinNextAt("COM3"))
        assertEquals(soon, vm.pinNextAt("COM3-OPP"))
    }

    @Test
    fun everyBoardIsAskedForWithTheServicesThatHaveStopped() = phone {
        fun asks(path: String) = asked(path).single().url.query.orEmpty().split("&")
        pins("COM3")
        assertTrue("stopped=1" in asks("/api/me/stops"))
        vm.open(BusRoute.Stop("COM3"))
        opens { refreshPage("COM3") }
        assertTrue("stopped=1" in asks("/api/arrivals"))
        opens { Api("A").nearbyJson(null, null) }
        assertTrue("stopped=1" in asks("/api/me/nearby"))
    }

    @Test
    fun aStopTheServerLeavesOutIsNotAConnectionFailure() = phone {
        pins("COM3", "GONE")
        answer(asked("/api/me/stops").single(), 200, signs("COM3"))
        assertEquals(setOf("GONE"), state.pinMissing)
        assertEquals(emptySet<String>(), state.pinFailed)
        pins("COM3", "GONE", force = true)
        answer(asked("/api/me/stops").single(), 500, "{}")
        assertEquals("the last ask failed", setOf("COM3", "GONE"), state.pinFailed)
        assertEquals(emptySet<String>(), state.pinMissing)
        pins("COM3", "GONE", force = true)
        answer(asked("/api/me/stops").single(), 200, signs("COM3", "GONE"))
        assertEquals(emptySet<String>(), state.pinFailed + state.pinMissing)
    }

    @Test
    fun everyAskWithoutAPlaceLooksForOne() = phone {
        for (n in 1..3) {
            pins("COM3", force = true)
            answer(asked("/api/me/stops").single(), 200, signs("COM3"))
            assertEquals(n, app.fixesAsked)
        }
    }
}
