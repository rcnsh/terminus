package sh.rcn.terminus

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.ui.Leave
import sh.rcn.terminus.ui.deviceIcon
import sh.rcn.terminus.ui.underPhones

class DevicesTest {
    private fun device(platform: String?, watch: Boolean = false) = Device("a", "Apple Watch", platform, 0, false, watch)

    @Test
    fun aWatchIsNamedAWatch() {
        assertEquals("Apple Watch", device("ios", watch = true).platformName)
        assertEquals("an older server never says watch", "iPhone", device("ios").platformName)
        assertEquals("Android", device("android").platformName)
        assertEquals("Mac", device("mac").platformName)
        assertEquals(null, device(null).platformName)
    }

    @Test
    fun anIPadIsNamedAnIPad() {
        assertEquals("iPad", Device("a", "iPad", "ios", 0, false).platformName)
        assertEquals("iPad", Device("a", "iPad Pro", "ios", 0, false).platformName)
        assertEquals("iPhone", Device("a", "iPhone", "ios", 0, false).platformName)
        assertEquals("Mac", Device("a", "iPad", "mac", 0, false).platformName)
    }

    @Test
    fun aWatchIsDrawnAsAWatch() {
        assertEquals(R.drawable.ic_device_watch, deviceIcon(device("ios", watch = true)))
        assertEquals(R.drawable.ic_device_phone, deviceIcon(device("ios")))
        assertEquals(R.drawable.ic_device_phone, deviceIcon(device("android")))
        assertEquals(R.drawable.ic_device_mac, deviceIcon(device("mac")))
        assertEquals(R.drawable.ic_device_phone, deviceIcon(device(null)))
    }

    @Test
    fun aBrowserIsDrawnAsOneAndNamedOnlyByItsName() {
        assertEquals(R.drawable.ic_globe, deviceIcon(device("web")))
        assertEquals(null, device("web").platformName)
    }

    @Test
    fun aWatchIsListedUnderItsPhone() {
        fun one(id: String, phone: String? = null) = Device(id, id, "ios", 0, false, watch = phone != null, phone = phone)
        val listed = listOf(one("mac"), one("w1", "phone"), one("phone"), one("w2", "phone"), one("lost", "gone")).underPhones()
        assertEquals(listOf("mac", "phone", "w1", "w2", "lost"), listed.map { it.id })
    }

    @Test
    fun aPhoneOnItsOwnCanOnlyDeleteAndOnePairedWithOthersCanUnpairToo() {
        assertEquals(listOf(Leave.Delete), Leave.offered(1))
        assertEquals(listOf(Leave.Unpair, Leave.Delete), Leave.offered(2))
        assertEquals("not known yet", listOf(Leave.Delete), Leave.offered(null))
        assertEquals(R.string.delete_data_text, Leave.deletes(1))
        assertEquals(R.string.delete_data_everywhere, Leave.deletes(2))
        assertEquals("not known yet", R.string.delete_data_everywhere, Leave.deletes(null))
    }
}
