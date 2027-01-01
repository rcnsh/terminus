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
    fun onlyARefusalCountsAsRefusedAndClosingThePromptNever() {
        for (sdk in before16 + from16) with(FakePrompt(sdk)) {
            askAndClose(5)
            assertFalse("$sdk, closed", ask.refused)
            ask.ask()
            refused()
            assertTrue("$sdk, refused once", ask.refused)
            askAndClose(3)
            assertTrue("$sdk, refused once and then closed", ask.refused)
            ask.ask()
            refused()
            assertTrue("$sdk, refused twice", ask.refused)
            granted = true
            ask.recheck()
            assertFalse("$sdk, allowed in Settings", ask.refused)
        }
    }

    @Test
    fun aPromptThatOnlyMayBeBlockedIsNotRefused() {
        for (sdk in before16) with(FakePrompt(sdk, wontShow = true)) {
            repeat(3) { ask.ask() }
            assertEquals("$sdk", asksAndOffersSettings, offers())
            assertFalse("$sdk", ask.refused)
        }
    }

    @Test
    fun aRefusalIsKnownBeforeTheFirstLook() {
        assertTrue(FakePrompt(35).apply { refusals = 1 }.let { PermissionAsk(it) }.refused)
        assertFalse(PermissionAsk(FakePrompt(35)).refused)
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

    private val everyVersion = before16 + from16

    private fun FakePrompt.tappedTwice() {
        repeat(2) { ask.ask() }
        shows()
    }

    @Test
    fun aSecondTapBeforeTheQuestionShowsAsksOnceAndOnlyTheRidersAnswerCounts() {
        for (sdk in everyVersion) {
            with(FakePrompt(sdk, showsAtOnce = false)) {
                tappedTwice()
                assertEquals("$sdk", 1, launched)
                assertTrue("$sdk, still waiting", ask.asking)
                closedWithBack()
                assertEquals("$sdk, Back", onlyAsks, offers())
                assertFalse("$sdk, Back", knownBlocked)
                tappedTwice()
                closedWithBack()
                assertEquals("$sdk, the second question", if (sdk < 36) asksAndOffersSettings else onlyAsks, offers())
            }
            with(FakePrompt(sdk, showsAtOnce = false)) {
                tappedTwice()
                refused()
                assertEquals("$sdk, refused once", onlyAsks, offers())
                tappedTwice()
                refused()
                assertEquals("$sdk, refused twice", onlySettings, offers())
            }
        }
    }

    @Test
    fun aQuestionAskedWhileAnotherIsOpenIsNotAnswered() {
        for (sdk in everyVersion) {
            val activity = FakeActivity()
            val notifications = FakePrompt(sdk, showsAtOnce = false, activity = activity)
            val location = FakePrompt(sdk, showsAtOnce = false, activity = activity)
            notifications.ask.ask()
            location.ask.ask()
            assertEquals("$sdk", onlyAsks, location.offers())
            assertFalse("$sdk, nothing kept", location.knownBlocked)
            assertFalse("$sdk, it can ask again", location.ask.asking)
            notifications.shows()
            notifications.closedWithBack()
            assertEquals("$sdk", onlyAsks, notifications.offers())
            location.ask.ask()
            assertTrue("$sdk, its own question", location.ask.asking)
        }
    }

    @Test
    fun aCancelledQuestionIsNoAnswer() {
        for (sdk in everyVersion) with(FakePrompt(sdk)) {
            askAndClose()
            repeat(3) {
                ask.ask()
                cancelled()
            }
            assertEquals("$sdk, not counted", onlyAsks, offers())
            assertFalse("$sdk, not kept", knownBlocked)
            askAndClose()
            assertEquals("$sdk, the count is where it was", if (sdk < 36) asksAndOffersSettings else onlyAsks, offers())
        }
    }

    @Test
    fun aQuestionThatEndsWithoutAnyReplyCanBeAskedAgain() {
        for (sdk in everyVersion) with(FakePrompt(sdk)) {
            ask.ask()
            goneWithoutAnswer()
            ask.resumed()
            assertEquals("$sdk", onlyAsks, offers())
            ask.ask()
            assertEquals("$sdk, asked again", 2, launched)
            closedWithBack()
            assertEquals("$sdk", onlyAsks, offers())
        }
    }

    @Test
    fun anAnswerThatComesAfterTheAppIsBackIsStillTheRiders() {
        for (sdk in everyVersion) with(FakePrompt(sdk)) {
            ask.ask()
            ask.resumed()
            closedWithBack()
            assertEquals("$sdk, Back is not a block", onlyAsks, offers())
        }
    }
}
