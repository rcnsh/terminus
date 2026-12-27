package sh.rcn.terminus

import org.junit.Assert.assertEquals
import org.junit.Test
import sh.rcn.terminus.ui.deviceIcon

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
}
