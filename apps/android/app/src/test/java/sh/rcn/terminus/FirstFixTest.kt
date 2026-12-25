package sh.rcn.terminus

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FirstFixTest {
    private val lat = 1.2949
    private val lon = 103.7749

    @Test
    fun aSentFixTheApiDropsCountsAsNone() {
        assertTrue(FirstFix.reload(lat, lon, lat, lon, 390.0))
        assertFalse(FirstFix.reload(lat, lon, lat, lon, 150.0))
    }

    @Test
    fun onlyAFreshFixOverFiftyMetresAwayAsksAgain() {
        assertFalse(FirstFix.reload(lat, lon, lat, lon))
        assertFalse(FirstFix.reload(lat, lon, lat + 0.00036, lon))
        assertTrue(FirstFix.reload(lat, lon, lat + 0.00054, lon))
    }
}
