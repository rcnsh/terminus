@file:Suppress("RestrictedApi")

package sh.rcn.terminus.phone

import androidx.lifecycle.ViewModel
import androidx.work.impl.QuietWork
import kotlinx.coroutines.test.internal.Pump
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.LogoutWorker
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountViewModel
import sh.rcn.terminus.ui.SignIn

class SignInTest {
    private class Phone(account: String?) {
        val app = App()
        val vm: AccountViewModel
        var signedIn = 0

        val state
            get() = vm.state.value

        val token
            get() = Store(app).token

        val givenBack
            get() = QuietWork.queued.map { it.workSpec.input.getString(LogoutWorker.TOKEN) }

        init {
            Net.install()
            Net.conns.forEach { it.disconnect() }
            Net.settle()
            forgetStatics()
            Net.onAsk = {}
            QuietWork.queued.clear()
            app.prefs.values["crash-reports"] = false
            if (account != null) Store(app).startWith(account)
            Pump.thread = Thread.currentThread()
            vm = AccountViewModel(app)
            Net.settle()
        }

        fun asked(path: String) = Net.open().single { it.path == path }

        fun answer(c: FakeConn, status: Int, json: String) {
            c.reply.complete(Reply(status, json))
            Net.settle()
        }

        fun sends(): FakeConn {
            vm.beginSignIn()
            vm.sendSignIn(EMAIL) { signedIn++ }
            Net.settle()
            return asked("/api/auth/app/start")
        }

        fun entersCode(): FakeConn {
            answer(sends(), 200, """{"request":"R","poll":"P","match":42}""")
            assertEquals(SignIn.Waiting(EMAIL, 42), state.signIn)
            vm.enterCode("472958") { signedIn++ }
            Net.settle()
            return asked("/api/auth/app/code")
        }

        fun approves(code: FakeConn, outcome: String) =
            answer(code, 200, """{"status":"approved","token":"B","email":"$EMAIL","outcome":"$outcome"}""")

        fun answersTheRest() {
            var n = 0
            while (Net.open().isNotEmpty()) {
                check(n++ < 20) { "requests without end" }
                val c = Net.open().first()
                if (c.path == "/api/me") answer(c, 200, """{"email":"$EMAIL","anonymous":false}""") else answer(c, 404, "{}")
            }
        }

        fun close() {
            val clear = ViewModel::class.java.declaredMethods.first { it.name.startsWith("clear") && it.parameterCount == 0 }
            clear.isAccessible = true
            clear.invoke(vm)
            Net.conns.forEach { it.disconnect() }
            Net.settle()
        }
    }

    private fun phone(account: String?, test: Phone.() -> Unit) {
        val p = Phone(account)
        try {
            p.test()
        } finally {
            p.close()
        }
    }

    @Test
    fun backingOutWhileTheEmailIsAskedForDropsTheRequest() =
        phone(account = null) {
            val start = sends()
            assertTrue(state.busy)
            vm.cancelSignIn()
            Net.settle()
            val givenUp = start.ended
            answer(start, 200, """{"request":"R","poll":"P","match":42}""")
            assertNull("nobody is waiting for the email", state.signIn)
            assertFalse(state.busy)
            assertNull(state.message)
            assertTrue(givenUp)
            vm.beginSignIn()
            vm.enterCode("472958") { signedIn++ }
            Net.settle()
            assertEquals("and there is no request to check a code against", emptyList<FakeConn>(), Net.open())
        }

    @Test
    fun aCodeTakenAfterBackingOutSignsNobodyIn() =
        phone(account = null) {
            val code = entersCode()
            vm.cancelSignIn()
            Net.settle()
            approves(code, "created")
            assertNull(token)
            assertNull(state.email)
            assertNull(state.signIn)
            assertFalse(state.busy)
            assertEquals(0, signedIn)
            assertEquals("the sign-in nobody uses is ended", listOf("B"), givenBack)
        }

    @Test
    fun aCodeTakenAfterBackingOutSignsInWhenItEndedThisPhonesAccount() =
        phone(account = "A") {
            val code = entersCode()
            vm.cancelSignIn()
            Net.settle()
            approves(code, "signed-in")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(EMAIL, state.email)
            assertNull(state.signIn)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }

    @Test
    fun aCodeTakenAfterAskingForADifferentEmailAsksNoQuestion() =
        phone(account = "A") {
            val code = entersCode()
            vm.differentEmail()
            Net.settle()
            approves(code, "choose")
            assertEquals(SignIn.Email, state.signIn)
            assertFalse(state.busy)
            assertEquals("A", token)
            assertEquals(0, signedIn)
            assertEquals(listOf("B"), givenBack)
        }

    @Test
    fun aCodeRefusedAfterBackingOutSaysNothing() =
        phone(account = null) {
            val code = entersCode()
            vm.cancelSignIn()
            Net.settle()
            answer(code, 400, """{"error":"That code is not right."}""")
            assertNull(state.message)
            assertNull(state.signIn)
            assertFalse(state.busy)
        }

    @Test
    fun aCodeTakenWhileWaitingSignsIn() =
        phone(account = null) {
            approves(entersCode(), "created")
            answersTheRest()
            assertEquals("B", token)
            assertEquals(EMAIL, state.email)
            assertEquals(1, signedIn)
            assertEquals(emptyList<String>(), givenBack)
        }

    private companion object {
        const val EMAIL = "e0123456@u.nus.edu"
    }
}
