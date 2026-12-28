@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.test.internal.Pump
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.Store
import sh.rcn.terminus.TripChoice
import sh.rcn.terminus.ui.AccountViewModel

class ChoicesOrderTest {
    private val first = """{"trip":"1:600:COM3","pref":"earlier","label":"CS2030"}"""
    private val second = """{"trip":"2:600:COM3","pref":"mute","label":"CS2040"}"""

    private class Phone {
        val app = App()
        val vm: AccountViewModel

        val shown
            get() = vm.state.value.choices.map { it.label }

        val history
            get() = vm.state.value.history

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            app.prefs.values["crash-reports"] = false
            Store(app).startWith("A")
            Pump.thread = Thread.currentThread()
            vm = AccountViewModel(app)
            Net.settle()
        }

        private fun asks(method: String, path: String, act: () -> Unit): FakeConn {
            val before = Net.open()
            act()
            Net.settle()
            return Net.open().single { it !in before && it.path == path && it.requestMethod == method }
        }

        fun open(path: String) = Net.open().filter { it.path == path }

        fun loads() = asks("GET", "/api/me/choices") { vm.loadChoices() }

        fun undoes(label: String): FakeConn {
            val c: TripChoice = vm.state.value.choices.first { it.label == label }
            return asks("POST", "/api/me/choice") { vm.undoChoice(c) }
        }

        fun clears() = asks("DELETE", "/api/me/history") { vm.clearHistory() }

        fun answer(c: FakeConn, vararg choices: String, history: Int = 3, status: Int = 200) {
            c.reply.complete(Reply(status, """{"choices":[${choices.joinToString(",")}],"history":$history}"""))
            Net.settle()
        }

        fun close() {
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

    @Test
    fun anOlderListDoesNotBringBackAnUndoneChoice() = phone {
        answer(loads(), first, second)
        val old = loads()
        answer(undoes("CS2030"), second)
        assertEquals(listOf("CS2040"), shown)
        answer(old, first, second, history = 5)
        assertEquals(listOf("CS2040"), shown)
        assertEquals("the count is not what was undone", 5, history)
        answer(loads(), first)
        assertEquals("a newer list is shown", listOf("CS2030"), shown)
    }

    @Test
    fun aListAskedForDuringAnUndoDoesNotBringTheChoiceBack() {
        for (listFirst in listOf(true, false)) phone {
            answer(loads(), first, second)
            val undo = undoes("CS2030")
            val list = loads()
            if (listFirst) answer(list, first, second)
            answer(undo, second)
            if (!listFirst) answer(list, first, second)
            assertEquals("list first: $listFirst", listOf("CS2040"), shown)
            assertEquals("asked again if it was not shown", if (listFirst) 0 else 1, open("/api/me/choices").size)
        }
    }

    @Test
    fun theFirstOfTwoUndosDoesNotBringBackTheSecond() = phone {
        answer(loads(), first, second)
        val one = undoes("CS2030")
        val two = undoes("CS2040")
        answer(two)
        answer(one, second)
        assertTrue("$shown", shown.isEmpty())
        val again = open("/api/me/choices").single()
        val three = """{"trip":"3:600:COM3","pref":"mute","label":"CS3230"}"""
        answer(again, three)
        assertEquals("the list that knows of both", listOf("CS3230"), shown)
    }

    @Test
    fun anUndoThatFailsLeavesTheListThatWasAskedFor() = phone {
        answer(loads(), first)
        val list = loads()
        answer(undoes("CS2030"), status = 500)
        answer(list, first, second)
        assertEquals(listOf("CS2030", "CS2040"), shown)
    }

    @Test
    fun anOlderCountDoesNotComeBackAfterClearHistory() = phone {
        answer(loads(), first)
        assertEquals(3, history)
        val old = loads()
        answer(clears())
        assertEquals(0, history)
        answer(old, first, second)
        assertEquals(0, history)
        assertEquals("the choices are still read", listOf("CS2030", "CS2040"), shown)
    }

    @Test
    fun theOlderOfTwoListsIsNotShownOverTheNewer() = phone {
        val old = loads()
        val new = loads()
        answer(new, second, history = 4)
        answer(old, first, history = 3)
        assertEquals(listOf("CS2040"), shown)
        assertEquals(4, history)
    }
}
