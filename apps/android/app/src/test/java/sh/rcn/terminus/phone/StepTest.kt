package sh.rcn.terminus.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import sh.rcn.terminus.Api
import sh.rcn.terminus.Fix

class StepTest {
    @Test
    fun aStepSaysHowFarOffItsPlaceMayBe() = phone {
        opens { Api("A").step("class:1", null, Fix(1.29491, 103.77491, 390.4)) }
        val body = asked("/api/me/step").single().body
        assertEquals("class:1", body.getString("trip"))
        assertFalse(body.has("dir"))
        assertEquals(1.2949, body.getDouble("lat"), 0.0001)
        assertEquals(103.7749, body.getDouble("lon"), 0.0001)
        assertEquals(390, body.getInt("acc"))
    }

    @Test
    fun aStepWithNoPlaceSendsNone() = phone {
        opens { Api("A").step("class:1", null, null) }
        val body = asked("/api/me/step").single().body
        for (key in listOf("lat", "lon", "acc")) assertFalse(key, body.has(key))
    }
}
