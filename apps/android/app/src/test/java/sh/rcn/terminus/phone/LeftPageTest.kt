@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.internal.Pump
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.BusRoute
import sh.rcn.terminus.ui.BusesViewModel
import sh.rcn.terminus.ui.Tab
import sh.rcn.terminus.ui.TabTrail
import sh.rcn.terminus.ui.lineKey

class LeftPageTest {
    private class Phone {
        val app = App()
        val vm: BusesViewModel
        private var page: CoroutineScope? = null

        val state
            get() = vm.state.value

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            app.prefs.values["crash-reports"] = false
            Store(app).startWith("A")
            Pump.thread = Thread.currentThread()
            vm = BusesViewModel(app)
            Net.settle()
        }

        fun asked(path: String) = Net.open().filter { it.path == path }

        fun opens(refresh: suspend BusesViewModel.() -> Unit) {
            page = CoroutineScope(Job() + Dispatchers.Main).also { it.launch { vm.refresh() } }
            Net.settle()
        }

        fun leaves() {
            page?.cancel()
            page = null
            Net.settle()
        }

        fun answer(c: FakeConn, status: Int, json: String) {
            c.reply.complete(Reply(status, json))
            Net.settle()
        }

        fun close() {
            leaves()
            val clear = ViewModel::class.java.declaredMethods.first { it.name.startsWith("clear") && it.parameterCount == 0 }
            clear.isAccessible = true
            clear.invoke(vm)
            Net.conns.forEach { it.disconnect() }
            Net.settle()
        }
    }

    private fun phone(test: Phone.() -> Unit) {
        val p = Phone()
        try {
            p.test()
        } finally {
            p.close()
        }
    }

    private val board =
        """{"stop": {"code": "COM3", "name": "COM 3"}, "board": [{"svc": "D2", "etaS": 120, "quality": "live", "later": []}], "available": true}"""
    private val line = """{"svc": "D2", "stops": [{"code": "COM3", "name": "COM 3", "services": []}], "buses": []}"""

    @Test
    fun aStopPageLeftBeforeItsAnswerAsksAgainWhenOpenedAgain() = phone {
        opens { refreshPage("COM3") }
        assertEquals(1, asked("/api/arrivals").size)
        leaves()
        assertEquals("the request left with the page", 0, asked("/api/arrivals").size)
        assertNull(state.boards["COM3"])
        opens { refreshPage("COM3") }
        assertEquals("opened again with nothing to show", 1, asked("/api/arrivals").size)
        answer(asked("/api/arrivals").single(), 200, board)
        assertEquals(listOf("D2"), state.boards["COM3"]?.rows?.map { it.svc })
    }

    @Test
    fun aLinePageLeftBeforeItsAnswerAsksAgainWhenOpenedAgain() = phone {
        val key = lineKey("D2", "COM3")
        opens { refreshLine("D2", "COM3") }
        assertEquals(1, asked("/api/line").size)
        leaves()
        assertNull(state.lines[key])
        opens { refreshLine("D2", "COM3") }
        assertEquals("opened again with nothing to show", 1, asked("/api/line").size)
        answer(asked("/api/line").single(), 200, line)
        assertEquals("D2", state.lines[key]?.svc)
    }

    @Test
    fun aLinePageLeftWhileItAsksWithoutTheStopAsksAgainWhenOpenedAgain() = phone {
        opens { refreshLine("D2", "COM3") }
        answer(asked("/api/line").single(), 400, """{"error":"unknown stop"}""")
        assertEquals("asked again without the stop", 1, asked("/api/line").size)
        leaves()
        opens { refreshLine("D2", "COM3") }
        assertEquals("opened again with nothing to show", 1, asked("/api/line").size)
    }

    @Test
    fun aPageAnsweredIsNotAskedForAgainOnComingStraightBack() = phone {
        opens { refreshPage("COM3") }
        answer(asked("/api/arrivals").single(), 200, board)
        leaves()
        opens { refreshPage("COM3") }
        assertEquals(0, asked("/api/arrivals").size)
        opens { refreshLine("D2", "COM3") }
        answer(asked("/api/line").single(), 500, "{}")
        leaves()
        opens { refreshLine("D2", "COM3") }
        assertEquals("a failed answer waits its turn too", 0, asked("/api/line").size)
    }

    private val stop = BusRoute.Stop("COM3")

    @Test
    fun aPageOpenedFromAnotherTabClosesOnceBackHasHiddenIt() = phone {
        vm.openFrom(Tab.Nearby, stop)
        vm.open(BusRoute.Line("D2", "COM3"))
        assertEquals("a page over it goes back to it", false, state.onPageFrom(Tab.Nearby))
        vm.back()
        assertEquals(true, state.onPageFrom(Tab.Nearby))
        vm.backTo(Tab.Nearby)
        assertEquals("still drawn while its tab fades", listOf(stop), state.stack)
        vm.closePageLeft()
        assertEquals(emptyList<BusRoute>(), state.stack)
    }

    @Test
    fun aPageLeftByTappingAnotherTabStaysOpen() = phone {
        vm.openFrom(Tab.Nearby, stop)
        vm.closePageLeft()
        assertEquals(listOf(stop), state.stack)
    }

    @Test
    fun aPageGoesBackToItsListOnceItsTabIsNoLongerTheOneBefore() = phone {
        vm.openFrom(Tab.Nearby, stop)
        val back = TabTrail().to(Tab.Nearby).to(Tab.Buses).to(Tab.Nearby).back()
        assertEquals(Tab.Buses, back.tab)
        assertEquals(false, state.onPageFrom(back.previous))
    }

    @Test
    fun aPageChosenOnTheStopsTabGoesBackToItsList() = phone {
        vm.openFrom(Tab.Nearby, stop)
        vm.back()
        vm.open(BusRoute.Stop("KTR"))
        assertEquals(false, state.onPageFrom(Tab.Nearby))
    }

    @Test
    fun stopsReopenedWhileItsPageFadesForgetsTheClosing() {
        for (reopen in listOf(BusesViewModel::closePageLeft, BusesViewModel::home)) phone {
            vm.openFrom(Tab.Map, stop)
            vm.backTo(Tab.Map)
            reopen(vm)
            assertEquals(emptyList<BusRoute>(), state.stack)
            vm.open(BusRoute.Stop("KTR"))
            vm.closePageLeft()
            assertEquals("a page opened since stays", listOf(BusRoute.Stop("KTR")), state.stack)
        }
    }
}
