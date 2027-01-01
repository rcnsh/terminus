package sh.rcn.terminus.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PermissionAskTest {
    private val before16 = listOf(31, 33, 35)
    private val from16 = listOf(36, 37)

    private fun FakePrompt.askAndClose(times: Int = 1) =
        repeat(times) {
            ask.ask()
            closedWithBack()
        }

    private fun FakePrompt.offers() = ask.blocked to ask.offersSettings

    private val onlyAsks = false to false
    private val asksAndOffersSettings = false to true
    private val onlySettings = true to false

    @Test
    fun before16TheSecondPromptClosedInARowAlsoOffersSettingsAndStillAsks() {
        for (sdk in before16) with(FakePrompt(sdk)) {
            askAndClose()
            assertEquals("$sdk, once", onlyAsks, offers())
            askAndClose()
            assertEquals("$sdk, twice", asksAndOffersSettings, offers())
            askAndClose(3)
            assertEquals("$sdk, five times", asksAndOffersSettings, offers())
            assertEquals(5, launched)
            assertFalse("closing is never kept as a block", knownBlocked)
        }
    }

    @Test
    fun from16ClosingThePromptNeverOffersSettings() {
        for (sdk in from16) with(FakePrompt(sdk)) {
            askAndClose(5)
            assertEquals("$sdk", onlyAsks, offers())
        }
    }

    @Test
    fun aBlockedPromptWithNothingKeptLeavesAWayOutOnEveryVersion() {
        for (sdk in before16) with(FakePrompt(sdk, wontShow = true)) {
            ask.ask()
            assertEquals("$sdk, one tap", onlyAsks, offers())
            ask.ask()
            assertEquals("$sdk, two taps", asksAndOffersSettings, offers())
        }
        for (sdk in from16) with(FakePrompt(sdk, wontShow = true)) {
            ask.ask()
            assertEquals("$sdk, one tap", onlySettings, offers())
        }
    }

    @Test
    fun aPromptRefusedOnceAndThenClosedOnlyAsksAgain() {
        for (sdk in before16 + from16) with(FakePrompt(sdk)) {
            ask.ask()
            refused()
            askAndClose(4)
            assertEquals("$sdk", onlyAsks, offers())
        }
    }

    @Test
    fun aRefusalAndroidExplainsEndsTheOfferAndTheNextOneBlocks() {
        for (sdk in before16) with(FakePrompt(sdk)) {
            askAndClose(2)
            ask.ask()
            refused()
            assertEquals("$sdk, refused once", onlyAsks, offers())
            ask.ask()
            refused()
            assertEquals("$sdk, refused twice", onlySettings, offers())
            assertTrue(knownBlocked)
        }
    }

    @Test
    fun theOfferStaysWhileSettingsIsOpenAndGoesOnceAllowedThere() {
        for (sdk in before16) with(FakePrompt(sdk, wontShow = true)) {
            repeat(2) { ask.ask() }
            ask.recheck()
            assertEquals("$sdk, back with nothing changed", asksAndOffersSettings, offers())
            granted = true
            ask.recheck()
            assertEquals("$sdk, back allowed", onlyAsks, offers())
            granted = false
            ask.recheck()
            assertEquals("$sdk, taken away again", onlyAsks, offers())
        }
    }

    @Test
    fun theOfferGoesWhenAndroidWouldExplainOrThePromptIsAllowed() {
        for (sdk in before16) {
            with(FakePrompt(sdk)) {
                askAndClose(2)
                refusals = 1
                ask.recheck()
                assertEquals("$sdk, would explain", onlyAsks, offers())
            }
            with(FakePrompt(sdk)) {
                askAndClose(2)
                ask.ask()
                given()
                assertEquals("$sdk, allowed", onlyAsks, offers())
            }
        }
    }

    @Test
    fun leavingThePageStartsTheCountAgain() {
        with(FakePrompt(35)) {
            askAndClose(2)
            ask.left()
            assertEquals(onlyAsks, offers())
            askAndClose()
            assertEquals(onlyAsks, offers())
            askAndClose()
            assertEquals(asksAndOffersSettings, offers())
        }
    }
}
