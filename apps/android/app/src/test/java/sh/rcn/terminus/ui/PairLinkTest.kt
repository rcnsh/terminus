package sh.rcn.terminus.ui

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PairLinkTest {
    @Test
    fun aPairingLinkIsTakenUntilSetupIsLeftAndNeverOverASignedInAccount() {
        assertTrue("before Get started, or after its account failed", takesPairLink(paired = false, setup = false))
        assertTrue("its account made, setup still open", takesPairLink(paired = true, setup = true))
        assertFalse(takesPairLink(paired = true, setup = false))
    }
}
