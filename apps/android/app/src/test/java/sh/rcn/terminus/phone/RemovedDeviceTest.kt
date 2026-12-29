package sh.rcn.terminus.phone

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.DeviceKind
import sh.rcn.terminus.R
import sh.rcn.terminus.Store
import sh.rcn.terminus.ui.AccountState
import sh.rcn.terminus.ui.AccountViewModel

class RemovedDeviceTest {
    private val p = RealPhone()
    private val store = Store(p.app)
    private val account = AccountViewModel(p.app).also { Net.settle() }

    @After
    fun over() {
        close(account)
        close(p.vm)
    }

    private fun answer(path: String, status: Int, json: String): FakeConn {
        val c = Net.open().single { it.path == path }
        c.reply.complete(Reply(status, json))
        Net.settle()
        return c
    }

    @Test
    fun aPhoneRemovedElsewhereForgetsWhatItKeptAndSaysWhy() {
        store.keepTicket("T1", givenTo = "A")
        assertTrue("answer" in p.prefs.values)
        account.loadDevices()
        Net.settle()
        answer("/api/me/devices", 401, """{"error":"sign in first"}""")
        assertNull(store.token)
        assertFalse("answer" in p.prefs.values)
        assertFalse(p.vm.state.value.paired)
        assertNull(p.vm.state.value.answer)
        assertEquals(DeviceKind.word(R.string.signed_out_removed), p.vm.state.value.signedOut)
        assertEquals(AccountState(), account.state.value)
        assertNull(store.ticketToTrade)
    }

    @Test
    fun aPhoneRemovedWhileClosedSaysSoOnceOpened() {
        store.signOutIf("A")
        close(p.vm)
        p.start()
        assertEquals(DeviceKind.word(R.string.signed_out_removed), p.vm.state.value.signedOut)
        assertNull(p.vm.state.value.restore)
    }

    @Test
    fun theDevicesLeftAreCountedWithoutTheirWatches() {
        account.loadDevices()
        Net.settle()
        answer("/api/me/devices", 200, """{"devices":[${device("a")},${device("w", watch = "a")},${device("c", current = true)}]}""")
        assertEquals(2, account.state.value.deviceCount)
        account.removeDevice(account.state.value.devices!!.first())
        Net.settle()
        assertEquals("DELETE", answer("/api/me/devices/a", 200, """{"ok":true}""").requestMethod)
        answer("/api/me/devices", 200, """{"devices":[${device("c", current = true)}]}""")
        assertEquals(1, account.state.value.deviceCount)
    }

    @Test
    fun openingSettingsWithNoConnectionKeepsTheLastCountAndSaysNothing() {
        account.countDevices()
        Net.settle()
        answer("/api/me/devices", 200, """{"devices":[${device("a")},${device("c", current = true)}]}""")
        account.countDevices()
        Net.settle()
        answer("/api/me/devices", 0, "")
        assertNull(account.state.value.message)
        assertEquals(2, account.state.value.deviceCount)
        account.loadDevices()
        Net.settle()
        answer("/api/me/devices", 0, "")
        assertNotNull("the Devices page says so", account.state.value.message)
        assertEquals(2, account.state.value.deviceCount)
        account.countDevices()
        Net.settle()
        answer("/api/me/devices", 401, """{"error":"sign in first"}""")
        assertNull("a removed phone is still told", store.token)
    }

    @Test
    fun aDeviceAlreadyGoneIsTakenOffTheListWithoutAnError() {
        account.loadDevices()
        Net.settle()
        answer("/api/me/devices", 200, """{"devices":[${device("a")},${device("c", current = true)}]}""")
        account.removeDevice(account.state.value.devices!!.first())
        Net.settle()
        answer("/api/me/devices/a", 404, """{"error":"no such device"}""")
        answer("/api/me/devices", 200, """{"devices":[${device("c", current = true)}]}""")
        assertNull(account.state.value.message)
        assertEquals(1, account.state.value.devices?.size)
    }

    private fun device(id: String, watch: String? = null, current: Boolean = false) =
        """{"id":"$id","name":"$id","platform":"ios","watch":${watch != null},"phone":${watch?.let { "\"$it\"" }},"lastSeen":1,"current":$current}"""
}
