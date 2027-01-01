package sh.rcn.terminus.onlyfakes

import java.net.URL
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.phone.FakeConn

class OnlyFakesTest {
    @Test
    fun noTestCanReachARealServer() {
        for (at in listOf("https://terminus.run/api/me", "http://elsewhere.invalid/")) {
            val conn = URL(at).openConnection()
            assertTrue(at, conn is Refused || conn is FakeConn)
        }
    }
}
