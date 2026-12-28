package sh.rcn.terminus

import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceKindTest {
    private fun tablet(on: Boolean) =
        DeviceKind::class.java.getDeclaredField("tablet").apply { isAccessible = true }.setBoolean(DeviceKind, on)

    @After fun aPhoneAgain() = tablet(false)

    private fun id(name: String) = R.string::class.java.getField(name).getInt(null)

    @Test
    fun aTabletIsCalledATabletWhereverAPhoneIsCalledAPhone() {
        val names = TestStrings.read("values").keys.filter { "${it}_tablet" in TestStrings.read("values") }
        assertTrue("diag_clock" in names)
        tablet(true)
        for (name in names) assertEquals(name, id("${name}_tablet"), DeviceKind.word(id(name)))
        val code = File("src/main/java").walk().filter { it.extension == "kt" && it.name != "DeviceKind.kt" }.map { it.readText() }.toList()
        for (name in names) {
            val bare = Regex("(?<!DeviceKind\\.word\\()R\\.string\\.$name\\b")
            assertFalse(name, code.any { bare.containsMatchIn(it) })
        }
    }

    @Test
    fun aTabletIsWideAtItsNarrowestAndHasNoHinge() {
        assertTrue("a Pixel Tablet, 800 dp at its narrowest", DeviceKind.isTablet(hinge = false, smallestWidthDp = 800))
        assertFalse(
            "a Pixel Fold open, 701 dp at its narrowest, is still a phone",
            DeviceKind.isTablet(hinge = true, smallestWidthDp = 701),
        )
        assertFalse("a phone", DeviceKind.isTablet(hinge = false, smallestWidthDp = 411))
    }
}
