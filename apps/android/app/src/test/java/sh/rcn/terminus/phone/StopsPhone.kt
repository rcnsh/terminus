@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.internal.Pump
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.BusesViewModel

internal class StopsPhone {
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

internal fun phone(test: StopsPhone.() -> Unit) {
    val p = StopsPhone()
    try {
        p.test()
    } finally {
        p.close()
    }
}
