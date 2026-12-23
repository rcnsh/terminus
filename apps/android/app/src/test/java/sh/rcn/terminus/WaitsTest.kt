package sh.rcn.terminus

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WaitsTest {
    private var now = 1_000L
    private val took = mutableListOf<Took>()
    private val waits = WaitRecorder({ now }) { took += it }

    private fun draw(vararg seen: Seen) = waits.drawn(waits.due(seen.asList()))

    @Test
    fun aWaitEndsWhenItsScreenIsDrawnAndOnlyOnce() {
        waits.begin(Wait.StartTap)
        now += 694
        draw(Seen(Wait.StartTap))
        now += 50
        draw(Seen(Wait.StartTap))
        assertEquals(listOf(Took(Wait.StartTap, 694, warm = false, detail = null)), took)
    }

    @Test
    fun aScreenDrawnWithNoWaitBegunSaysNothing() {
        draw(Seen(Wait.TabSwitch, "Now"))
        assertTrue(took.isEmpty())
    }

    @Test
    fun aCardAskedForBeforeOnboardingEndedIsNotItsFirstCard() {
        val early = now
        now += 9_000
        waits.begin(Wait.OnboardingCard)
        now += 66
        draw(Seen(Wait.OnboardingCard, askedAt = early))
        draw(Seen(Wait.OnboardingCard, askedAt = null))
        assertTrue(took.isEmpty())
        val asked = now + 1_437
        now += 1_561
        draw(Seen(Wait.OnboardingCard, askedAt = asked))
        assertEquals(listOf(1_627L), took.map { it.ms })
    }

    @Test
    fun aFrameOnlyEndsTheWaitItWasDrawnFor() {
        waits.begin(Wait.TabSwitch, "Now")
        val drawing = waits.due(listOf(Seen(Wait.TabSwitch, "Now")))
        waits.begin(Wait.TabSwitch, "Nearby")
        waits.drawn(drawing)
        draw(Seen(Wait.TabSwitch, "Now"))
        assertTrue(took.isEmpty())
        draw(Seen(Wait.TabSwitch, "Nearby"))
        assertEquals("Nearby", took.single().detail)
    }

    @Test
    fun theFirstOpenOfATabIsColdAndLaterOnesWarm() {
        for (tab in listOf("Now", "Nearby", "Now")) {
            waits.begin(Wait.TabSwitch, tab)
            draw(Seen(Wait.TabSwitch, tab))
        }
        assertEquals(listOf(false, false, true), took.map { it.warm })
    }

    @Test
    fun aTabGivenUpBeforeItLoadedIsStillColdNextTime() {
        waits.begin(Wait.TabSwitch, "Nearby")
        waits.left()
        now += 5_000
        waits.begin(Wait.TabSwitch, "Nearby")
        now += 150
        draw(Seen(Wait.TabSwitch, "Nearby"))
        assertEquals(false, took.single().warm)
    }

    @Test
    fun theNowTabShownAtLaunchIsNotColdWhenComeBackTo() {
        waits.launched(createdAt = now, recreated = false, hasCard = true)
        draw(Seen(Wait.FirstCard), Seen(Wait.TabSwitch, "Now"))
        waits.begin(Wait.TabSwitch, "Now")
        draw(Seen(Wait.TabSwitch, "Now"))
        assertEquals(true, took.last().warm)
    }

    @Test
    fun aRetriedStartIsStillTheFirst() {
        waits.begin(Wait.StartTap)
        waits.drop(Seen(Wait.StartTap))
        waits.begin(Wait.StartTap)
        draw(Seen(Wait.StartTap))
        assertEquals(false, took.single().warm)
    }

    @Test
    fun aSaveThatFailedLeavesTheNextOneCold() {
        waits.begin(Wait.ProfileSave)
        waits.drop(Seen(Wait.ProfileSave))
        for (i in 1..2) waits.drawn(listOf(waits.begin(Wait.ProfileSave)))
        assertEquals(listOf(false, true), took.map { it.warm })
    }

    @Test
    fun leavingTheAppEndsNothing() {
        for (wait in Wait.entries) waits.begin(wait)
        waits.leftApp()
        assertFalse(waits.waiting(*Wait.entries.toTypedArray()))
        draw(Seen(Wait.MapFrame))
        assertTrue(took.isEmpty())
    }

    @Test
    fun leavingAScreenDropsItsWaitsButNotTheLaunchFrameNorARequestOnItsWay() {
        for (wait in Wait.entries) waits.begin(wait)
        waits.left()
        assertEquals(listOf(Wait.FirstFrame, Wait.AccountReady, Wait.ProfileSave), Wait.entries.filter { waits.waiting(it) })
    }

    @Test
    fun aFailedRequestDropsOnlyTheWaitsItWasFor() {
        waits.begin(Wait.TabSwitch, "Nearby")
        waits.begin(Wait.FreshCard)
        waits.drop(Seen(Wait.TabSwitch, "Now"), Seen(Wait.FreshCard))
        now += 22_000
        draw(Seen(Wait.FreshCard, askedAt = now), Seen(Wait.TabSwitch, "Nearby"))
        assertEquals(listOf(Wait.TabSwitch), took.map { it.wait })
    }

    @Test
    fun anAnswerAskedForBeforeTheWaitLeavesNothingWaitingForTheNextPoll() {
        val asked = now
        now += 40
        waits.begin(Wait.FreshCard)
        now += 100
        waits.answered(asked, Seen(Wait.FreshCard))
        now += 30_000
        draw(Seen(Wait.FreshCard, askedAt = now))
        assertTrue(took.isEmpty())
    }

    @Test
    fun anAnswerAskedForSinceIsLeftToBeDrawn() {
        waits.begin(Wait.FreshCard)
        val asked = now
        now += 100
        waits.answered(asked, Seen(Wait.FreshCard))
        draw(Seen(Wait.FreshCard, askedAt = asked))
        assertEquals(100L, took.single().ms)
    }

    @Test
    fun aProcessMadeForTheLaunchIsTimedFromItsStart() {
        now = 5_030
        waits.processReady(startedAt = 5_000)
        waits.launched(createdAt = 5_060, recreated = false, hasCard = true)
        now = 5_348
        draw(Seen(Wait.FirstFrame), Seen(Wait.FirstCard), Seen(Wait.FreshCard, askedAt = null))
        now = 5_900
        draw(Seen(Wait.FreshCard, askedAt = 5_276))
        assertEquals(listOf(348L, 348L, 900L), took.map { it.ms })
        assertTrue(took.none { it.warm })
    }

    @Test
    fun aProcessAWidgetStartedEarlierIsAWarmLaunch() {
        now = 5_030
        waits.processReady(startedAt = 5_000)
        waits.launched(createdAt = 65_000, recreated = false, hasCard = false)
        now = 65_100
        draw(Seen(Wait.FirstFrame), Seen(Wait.FirstCard))
        assertEquals(listOf(Took(Wait.FirstFrame, 100, warm = true, detail = null)), took)
    }

    @Test
    fun comingBackIsWarmAndARedrawnActivityIsNoLaunch() {
        waits.processReady(startedAt = 900)
        waits.launched(createdAt = 1_010, recreated = false, hasCard = false)
        waits.leftApp()
        now = 9_000
        waits.launched(createdAt = 9_000, recreated = true, hasCard = true)
        assertFalse(waits.waiting(Wait.FirstFrame))
        waits.launched(createdAt = null, recreated = false, hasCard = true)
        now = 9_040
        draw(Seen(Wait.FirstCard))
        assertEquals(listOf(Took(Wait.FirstCard, 40, warm = true, detail = null)), took)
    }

    @Test
    fun anAlarmThatHadToStartTheProcessIsColdAndTimedFromThatStart() {
        waits.processReady(startedAt = now - 80)
        now += 5
        val first = waits.woken(Wait.WidgetRefresh)
        now += 40
        waits.ended(first)
        now += 60_000
        val later = waits.woken(Wait.WidgetRefresh)
        now += 50
        waits.ended(later)
        assertEquals(
            listOf(
                Took(Wait.WidgetRefresh, 125, warm = false, detail = null),
                Took(Wait.WidgetRefresh, 50, warm = true, detail = null),
            ),
            took,
        )
    }

    @Test
    fun aLogLineNamesTheWaitItsTimeAndWhetherItWasCold() {
        assertEquals("perf tab_switch 94 warm Now", waitLine(Took(Wait.TabSwitch, 94, warm = true, detail = "Now")))
        assertEquals("perf launch_first_card 348 cold", waitLine(Took(Wait.FirstCard, 348, warm = false, detail = null)))
    }
}
