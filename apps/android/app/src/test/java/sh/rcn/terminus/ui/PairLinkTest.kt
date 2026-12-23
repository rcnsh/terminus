package sh.rcn.terminus.ui

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.ProfileDoc

class PairLinkTest {
    @Test
    fun aPairingLinkIsTakenUntilSetupIsLeftAndNeverOverASignedInAccount() {
        assertTrue("before Get started, or after its account failed", takesPairLink(paired = false, setup = false))
        assertTrue("its account made, setup still open", takesPairLink(paired = true, setup = true))
        assertFalse(takesPairLink(paired = true, setup = false))
    }

    @Test
    fun pairingKeepsATimetableSharedToTheAppToAskAboutAndNothingSetupHeld() {
        val link = "https://nusmods.com/timetable/sem-1/share?CS2030S=LEC:1"
        val setup =
            AccountState(
                email = "someone@example.com",
                profile = ProfileDoc(JSONObject("""{"homeWalkMin":9}""")),
                importing = true,
                sharedLink = link,
                setupDue = true,
                accountLate = true,
                busy = true,
            )
        assertEquals(AccountState(sharedLink = link, setupDone = true), setup.paired())
    }
}
