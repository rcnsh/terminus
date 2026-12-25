package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TabsTest {
    @Test
    fun theNearbyLinkOpensItsTab() {
        assertEquals(Tab.Nearby, Tab.ofLink("nearby"))
    }

    @Test
    fun theCardsLinksOpenNow() {
        for (host in listOf("plan", "place", "to")) assertEquals(host, Tab.Now, Tab.ofLink(host))
    }

    @Test
    fun anyOtherLinkLeavesTheTab() {
        for (host in listOf(null, "", "map", "Nearby")) assertNull(host, Tab.ofLink(host))
    }
}
