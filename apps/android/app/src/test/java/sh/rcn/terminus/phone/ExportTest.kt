@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.OutputStream
import kotlinx.coroutines.test.internal.Pump
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.Store
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.AccountViewModel

class ExportTest {
    private val words = TestStrings.read("values")
    private val notSaved = words.getValue("export_not_saved")

    private class Phone {
        val app = App()
        val vm: AccountViewModel

        val says
            get() = vm.state.value.message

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

        fun exports(open: () -> OutputStream?): FakeConn {
            vm.export(open)
            Net.settle()
            return Net.open().single { it.path == "/api/me/export" }
        }

        fun answer(c: FakeConn, reply: Reply) {
            c.reply.complete(reply)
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

    private val data = Reply(200, """{"devices":["Pixel 9"],"profile":{"walkPace":"normal"}}""")

    @Test
    fun theDataDownloadedIsWrittenToTheFilePicked() = phone {
        val file = ByteArrayOutputStream()
        answer(exports { file }, data)
        assertEquals(words.getValue("export_saved"), says)
        assertEquals("Pixel 9", JSONObject(file.toString()).getJSONArray("devices").getString(0))
    }

    @Test
    fun aFileThatCannotBeOpenedIsNotCalledAConnectionProblem() = phone {
        answer(exports { throw FileNotFoundException("No such document") }, data)
        assertEquals(notSaved, says)
    }

    @Test
    fun aFileThePhoneMayNoLongerWriteIsNotCalledAConnectionProblem() = phone {
        answer(exports { throw SecurityException("Permission Denial") }, data)
        assertEquals(notSaved, says)
    }

    @Test
    fun aFullDiskIsNotCalledAConnectionProblem() = phone {
        val full =
            object : OutputStream() {
                override fun write(b: Int) = throw IOException("write failed: ENOSPC (No space left on device)")
            }
        answer(exports { full }, data)
        assertEquals(notSaved, says)
    }

    @Test
    fun aDownloadThatFailsIsStillAConnectionProblem() = phone {
        answer(exports { ByteArrayOutputStream() }, Reply(0, "", lost = true))
        assertEquals(words.getValue("cant_reach"), says)
    }
}
