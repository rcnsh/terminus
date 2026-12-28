package sh.rcn.terminus

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FirstLaunchTest {
    @Test
    fun itPlaysOnlyTheFirstTimeTheAppOpens() {
        val prefs = FakePrefs()
        assertTrue(FirstLaunch.opens(prefs, onWelcome = true))
        assertFalse(FirstLaunch.opens(prefs, onWelcome = true))
    }

    @Test
    fun openingOnAnotherScreenUsesItUp() {
        val prefs = FakePrefs()
        assertFalse(FirstLaunch.opens(prefs, onWelcome = false))
        assertFalse(FirstLaunch.opens(prefs, onWelcome = true))
    }

    @Test
    fun signingOutDoesNotBringItBack() {
        val prefs = FakePrefs()
        assertTrue(FirstLaunch.opens(prefs, onWelcome = true))
        prefs.forgetSession()
        assertFalse(FirstLaunch.opens(prefs, onWelcome = true))
    }
}
