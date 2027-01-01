package sh.rcn.terminus

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlacedAskTest {
    private val here = Fix(1.2949, 103.7749, 10.0)
    private val near = here.copy(lat = here.lat + 0.00036)
    private val far = here.copy(lat = here.lat + 0.0018)
    private val vague = far.copy(accM = 500.0)

    private fun Fix.aged(ms: Long) = copy(ageMs = ms)

    @Test
    fun onlyAFixThatWasGoodWhenTakenWearsOut() {
        fun fix(own: Double, ageS: Int) = Fix(1.0, 103.0, Math.round(own + ageS * 1.3).toDouble(), ageS * 1_000L)
        assertFalse(fix(12.0, 140).wornOut)
        assertTrue(fix(12.0, 180).wornOut)
        assertTrue(fix(200.0, 1).wornOut)
        assertFalse("coarse in itself", fix(2_000.0, 0).wornOut)
        assertFalse("coarse and old", fix(2_000.0, 300).wornOut)
        assertFalse(Fix(1.0, 103.0, null, 300_000).wornOut)
    }

    private class Phone(private val scope: CoroutineScope, var known: Fix?, val allowed: Boolean = true) : Fixes {
        var fix = CompletableDeferred<Fix?>()
        var searches = 0
        val sent = mutableListOf<Fix?>()
        val finding = mutableListOf<Boolean>()
        var settled = 0
        var reply: suspend (Fix?) -> Boolean = { true }
        var requireUsable = false
        val ask =
            PlacedAsk(
                scope,
                this,
                { if (finding.lastOrNull() ?: false != it) finding += it },
                { settled++ },
                graceMs = 60,
                requireUsable = { requireUsable },
            )

        var recent: Fix? = null

        override fun known(): Fix? = known.takeIf { allowed }

        override fun recent(): Fix? = recent.takeIf { allowed }

        override fun fresh(): Deferred<Fix?>? = if (allowed) fix.also { searches++ } else null

        fun start(wait: WaitForFix) =
            ask.start(wait) { place, _ ->
                sent += place
                reply(place)
            }
    }

    private fun on(known: Fix?, allowed: Boolean = true, test: suspend Phone.() -> Unit) = onScope({ Phone(it, known, allowed) }, test)

    private suspend fun rest() = repeat(10) { yield() }

    @Test
    fun visibleNearbyUpgradesTheSharedFixWithoutTwoConcurrentRequests() =
        onScope({ it }) {
            val events = mutableListOf<String>()
            val result = CompletableDeferred<Fix?>()
            val shared =
                SharedFix(this) { precise ->
                    events += "start $precise"
                    try {
                        result.await()
                    } finally {
                        events += "end $precise"
                    }
                }
            val now = shared.request(false)
            rest()
            val nearby = shared.request(true)
            assertTrue(nearby === now)
            assertTrue(shared.request(false) === now)
            rest()
            assertEquals(listOf("start false", "end false", "start true"), events)
            result.complete(here)
            assertEquals(here, now.await())
            assertEquals(here, nearby.await())
            assertEquals(here, shared.request(false).await())
            assertEquals(listOf("start false", "end false"), events.takeLast(2))
        }

    @Test
    fun aRefreshNobodyWaitsForSendsTheAppsOwnPlaceOverABetterOneFromTheSystem() =
        on(here.aged(1_000)) {
            recent = vague.aged(30_000)
            start(WaitForFix.Always)
            rest()
            assertEquals(listOf(vague.aged(30_000)), sent)
            assertEquals(0, searches)
        }

    @Test
    fun openingTheAppStillSendsTheBestPlaceKnown() {
        for (wait in listOf(WaitForFix.Never, WaitForFix.WithNoPlace)) on(here.aged(1_000)) {
            recent = vague.aged(30_000)
            start(wait)
            rest()
            assertEquals(listOf(here.aged(1_000)), sent)
        }
    }

    @Test
    fun nearbyWithPrecisePermissionWaitsForABetterFixThanTheRecentVagueOne() {
        for (wait in listOf(WaitForFix.WithNoPlace, WaitForFix.Always)) on(vague.aged(5_000)) {
            requireUsable = true
            start(wait)
            rest()
            assertEquals(1, searches)
            assertTrue(sent.isEmpty())
            fix.complete(here)
            rest()
            assertEquals(listOf(here), sent)
        }
    }

    @Test
    fun aFirstCoarseFixThatComesLateIsSentByTheNextRefresh() {
        for (precise in listOf(false, true)) on(null) {
            requireUsable = precise
            start(WaitForFix.WithNoPlace)
            rest()
            delay(90)
            known = vague
            fix.complete(vague)
            rest()
            assertEquals("not asked again for it", listOf<Fix?>(null), sent)
            fix = CompletableDeferred()
            start(WaitForFix.Always)
            rest()
            delay(90)
            assertEquals(listOf(null, vague), sent)
        }
    }

    @Test
    fun droppingAFollowUpKeepsTheHomeAnswerFromSuppressingTheNextLoad() =
        on(null) {
            start(WaitForFix.WithNoPlace)
            rest()
            delay(90)
            assertEquals(listOf<Fix?>(null), sent)
            ask.dropSecond()
            known = here
            fix.complete(here)
            rest()
            assertTrue(ask.followUpDropped)
            assertEquals(listOf<Fix?>(null), sent)
            start(WaitForFix.WithNoPlace)
            rest()
            assertFalse(ask.followUpDropped)
            assertEquals(listOf(null, here), sent)
        }

    @Test
    fun aPlaceUnderAMinuteOldIsSentAloneWithNoNewFix() =
        on(here.aged(59_000)) {
            start(WaitForFix.Never)
            rest()
            assertEquals(listOf(here.aged(59_000)), sent)
            assertEquals(0, searches)
            assertFalse(ask.settling)
        }

    @Test
    fun aTripFromAChosenStartAsksOnceAndLooksForNoPlace() =
        on(here.aged(5 * 60_000L)) {
            start(WaitForFix.NotNeeded)
            rest()
            fix.complete(far)
            rest()
            assertEquals(listOf<Fix?>(null), sent)
            assertEquals(0, searches)
            assertTrue(finding.isEmpty())
        }

    @Test
    fun anOlderPlaceGoesAtOnceAndAFixFarFromItAsksOnceMore() =
        on(here.aged(5 * 60_000L)) {
            start(WaitForFix.Never)
            rest()
            assertEquals(listOf(here.aged(5 * 60_000L)), sent)
            assertTrue(ask.settling)
            fix.complete(far)
            rest()
            assertEquals(listOf(here.aged(5 * 60_000L), far), sent)
            assertTrue(finding.isEmpty())
            assertEquals(1, settled)
        }

    @Test
    fun aFixCloseToThePlaceSentAsksNothing() =
        on(here.aged(5 * 60_000L)) {
            start(WaitForFix.Never)
            rest()
            fix.complete(near)
            rest()
            assertEquals(1, sent.size)
            assertEquals(1, settled)
        }

    @Test
    fun aPlaceTheServerWouldDropIsAskedAgainFromAnyUsableFixAndSaysSo() =
        on(here.copy(accM = 390.0, ageMs = 4 * 60_000L)) {
            start(WaitForFix.Never)
            rest()
            assertEquals(listOf(true), finding)
            fix.complete(here)
            rest()
            assertEquals(2, sent.size)
            assertEquals(listOf(true, false), finding)
        }

    @Test
    fun withNoPlaceTheCardIsAskedForAtOnceAndAgainFromTheFix() =
        on(null) {
            start(WaitForFix.Never)
            rest()
            assertEquals(listOf<Fix?>(null), sent)
            assertEquals(listOf(true), finding)
            fix.complete(here)
            rest()
            assertEquals(listOf(null, here), sent)
            assertEquals(listOf(true, false), finding)
        }

    @Test
    fun aFixThatFailsOrIsTooVagueSendsNothingAndTheNoteGoes() {
        for (got in listOf(null, vague)) on(null) {
            start(WaitForFix.Never)
            rest()
            fix.complete(got)
            rest()
            assertEquals(listOf<Fix?>(null), sent)
            assertEquals(listOf(true, false), finding)
            assertEquals(1, settled)
        }
    }

    @Test
    fun withoutPermissionThereIsNoPlaceNoFixAndNoNote() {
        for (wait in WaitForFix.entries) on(here, allowed = false) {
            start(wait)
            rest()
            assertEquals(listOf<Fix?>(null), sent)
            assertEquals(0, searches)
            assertTrue(finding.isEmpty())
        }
    }

    @Test
    fun aSecondRequestNeverLeadsToAThird() =
        on(null) {
            start(WaitForFix.Never)
            rest()
            known = far.aged(2 * 60_000L)
            fix.complete(here)
            rest()
            delay(100)
            assertEquals(listOf(null, here), sent)
            assertEquals(1, searches)
            assertFalse(ask.settling)
        }

    @Test
    fun aDroppedSecondRequestIsNeverSent() =
        on(null) {
            start(WaitForFix.Never)
            rest()
            ask.dropSecond()
            fix.complete(here)
            rest()
            assertEquals(listOf<Fix?>(null), sent)
            assertEquals(listOf(true, false), finding)
            assertEquals(0, settled)
        }

    @Test
    fun aFirstAnswerSlowerThanTheSecondIsDropped() =
        on(null) {
            var firstLanded = false
            reply = { place ->
                if (place == null) {
                    delay(80)
                    firstLanded = true
                }
                true
            }
            start(WaitForFix.Never)
            rest()
            fix.complete(here)
            rest()
            delay(120)
            assertEquals(listOf(null, here), sent)
            assertFalse(firstLanded)
        }

    @Test
    fun aSecondRequestThatFailsLeavesTheFirstToAnswer() =
        on(null) {
            var firstLanded = false
            reply = { place ->
                if (place == null) {
                    delay(80)
                    firstLanded = true
                }
                place == null
            }
            start(WaitForFix.Never)
            rest()
            fix.complete(here)
            ask.answered()
            assertTrue(firstLanded)
        }

    @Test
    fun aPollWaitsForTheFixAndSendsOneRequest() =
        on(here.aged(5 * 60_000L)) {
            start(WaitForFix.Always)
            rest()
            assertTrue(sent.isEmpty())
            assertTrue(ask.holding)
            fix.complete(far)
            rest()
            assertEquals(listOf(far), sent)
            assertFalse(ask.settling)
            assertTrue(finding.isEmpty())
        }

    @Test
    fun aPollWhoseFixIsLateSendsTheOlderPlaceAndNothingAfter() =
        on(here.aged(5 * 60_000L)) {
            start(WaitForFix.Always)
            delay(100)
            assertEquals(listOf(here.aged(5 * 60_000L)), sent)
            fix.complete(far)
            rest()
            assertEquals(1, sent.size)
            assertFalse(ask.holding)
        }

    @Test
    fun nearbyWithAKnownPlaceAsksAtOnce() =
        on(here.aged(5 * 60_000L)) {
            start(WaitForFix.WithNoPlace)
            rest()
            assertEquals(1, sent.size)
            fix.complete(far)
            rest()
            assertEquals(2, sent.size)
        }

    @Test
    fun nearbyWithNoPlaceHoldsForTheFixAndSaysSo() =
        on(null) {
            start(WaitForFix.WithNoPlace)
            rest()
            assertTrue(sent.isEmpty())
            assertEquals(listOf(true), finding)
            fix.complete(here)
            rest()
            assertEquals(listOf(here), sent)
            assertEquals(listOf(true, false), finding)
        }

    @Test
    fun nearbyGivesUpHoldingThenAsksOnceMoreIfTheFixComesLate() =
        on(null) {
            start(WaitForFix.WithNoPlace)
            delay(100)
            assertEquals(listOf<Fix?>(null), sent)
            assertEquals(listOf(true, false), finding)
            fix.complete(here)
            rest()
            assertEquals(listOf(null, here), sent)
        }

    @Test
    fun nearbyWhoseFixFailsAsksWithNoPlaceAtOnceAndOnlyOnce() =
        on(null) {
            fix.complete(null)
            start(WaitForFix.WithNoPlace)
            rest()
            assertEquals(listOf<Fix?>(null), sent)
            assertFalse(ask.settling)
        }

    @Test
    fun startingAgainDropsBothRequestsOfTheLastTime() =
        on(null) {
            start(WaitForFix.Never)
            rest()
            known = here
            start(WaitForFix.Never)
            rest()
            fix.complete(far)
            rest()
            assertEquals(listOf(null, here), sent)
        }
}
