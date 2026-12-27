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

    private fun visited(vararg tabs: Tab) = tabs.fold(TabTrail()) { trail, tab -> trail.to(tab) }

    private fun backFrom(trail: TabTrail) =
        generateSequence(trail) { if (it.previous != null) it.back() else null }.drop(1).map { it.tab }.toList()

    @Test
    fun backReturnsThroughTheTabsThenLeavesFromNow() {
        assertEquals(listOf(Tab.Map, Tab.Nearby, Tab.Now), backFrom(visited(Tab.Nearby, Tab.Map, Tab.Settings)))
    }

    @Test
    fun backFromNowReturnsToTheTabItWasOpenedFrom() {
        assertEquals(listOf(Tab.Map, Tab.Now), backFrom(visited(Tab.Map, Tab.Now)))
    }

    @Test
    fun aTabComesBackOnceHoweverOftenItWasOpened() {
        assertEquals(listOf(Tab.Nearby, Tab.Map, Tab.Now), backFrom(visited(Tab.Map, Tab.Nearby, Tab.Map, Tab.Nearby, Tab.Now)))
    }

    @Test
    fun theSelectedTabTappedAgainAddsNothing() {
        assertEquals(visited(Tab.Map), visited(Tab.Map, Tab.Map))
    }

    @Test
    fun backLeavesTheAppFromAFreshNowAndGoesToNowFromALink() {
        assertEquals(emptyList<Tab>(), backFrom(TabTrail()))
        assertEquals(listOf(Tab.Now), backFrom(TabTrail(Tab.Nearby)))
    }

    @Test
    fun theTrailSurvivesBeingSaved() {
        val trail = visited(Tab.Nearby, Tab.Map, Tab.Now)
        assertEquals(trail, TabTrail.of(trail.saved()))
        assertEquals(TabTrail(), TabTrail.of(emptyList()))
    }
}
