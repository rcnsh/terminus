package sh.rcn.terminus

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DayAskTest {
    private val home = Fix(1.2915, 103.7828, 10.0, ageMs = 5 * 60_000L)
    private val station = Fix(1.2949, 103.7749, 10.0)

    private class Phone(scope: CoroutineScope, private var known: Fix?) : Fixes {
        val fix = CompletableDeferred<Fix?>()
        val nexts = mutableListOf<Fix?>()
        val days = mutableListOf<Fix?>()
        var due = true
        var changed = false
        var answers = true
        var keptAt: Fix? = known
        var dayFails = false
        var clock = 0L
        private val cards: PlacedAsk = PlacedAsk(scope, this, finding = {}, settled = { day.cardSettled() })
        private val day: DayAsk =
            DayAsk({ cards.settling }, { keptAt }, { clock }) {
                days += it
                if (dayFails) return@DayAsk landed(false)
                due = false
                keptAt = it?.takeIf { place -> place.usable }
                landed(true)
            }

        override fun known() = known

        override fun recent(): Fix? = null

        override fun fresh(): Deferred<Fix?> = fix

        fun open() =
            cards.start(WaitForFix.Never) { place, again ->
                nexts += place
                day.cardAsked(place, again, due, waiting = true)
                yield()
                if (answers) day.cardAnswered(place, due || changed)
                answers
            }

        private fun landed(ok: Boolean) = day.landed(ok)

        suspend fun poll(at: Fix?) {
            clock += 30_000
            known = at?.copy(ageMs = 0)
            cards.start(WaitForFix.Always) { place, again ->
                nexts += place
                day.cardAsked(place, again, due, waiting = false)
                day.cardAnswered(place, due)
                true
            }
            rest()
        }

        suspend fun rest() = repeat(20) { yield() }

        fun leave() {
            cards.dropSecond()
            day.drop()
        }
    }

    private fun on(known: Fix?, test: suspend Phone.() -> Unit): Unit = runBlocking {
        val job = Job(coroutineContext[Job])
        Phone(CoroutineScope(coroutineContext + job), known).test()
        job.cancel()
    }

    @Test
    fun withNoPlaceTheDayWaitsForTheFixAndGoesOnceWithTheSecondCard() =
        on(null) {
            open()
            delay(300)
            assertEquals(listOf<Fix?>(null), nexts)
            assertEquals(emptyList<Fix?>(), days)
            fix.complete(station)
            delay(60)
            assertEquals(listOf(null, station), nexts)
            assertEquals(listOf<Fix?>(station), days)
        }

    @Test
    fun aFixFarFromTheKnownPlaceAsksForTheDayAgainFromThere() =
        on(home) {
            open()
            delay(300)
            assertEquals(listOf<Fix?>(home), days)
            fix.complete(station)
            delay(60)
            assertEquals(listOf<Fix?>(home, station), nexts)
            assertEquals(nexts, days)
        }

    @Test
    fun aFixCloseToTheKnownPlaceAsksForNothingMore() =
        on(home) {
            open()
            fix.complete(home.copy(ageMs = 0))
            delay(60)
            assertEquals(listOf<Fix?>(home), nexts)
            assertEquals(listOf<Fix?>(home), days)
        }

    @Test
    fun aFixThatFailsSendsTheDayAloneWithNoPlace() =
        on(null) {
            open()
            delay(60)
            fix.complete(null)
            delay(20)
            assertEquals(listOf<Fix?>(null), nexts)
            assertEquals(listOf<Fix?>(null), days)
        }

    @Test
    fun aSecondCardAsksForTheDayEvenWithARecentOne() =
        on(null) {
            due = false
            open()
            delay(60)
            fix.complete(station)
            delay(60)
            assertEquals(listOf<Fix?>(station), days)
        }

    @Test
    fun aCardThatChangedAsksOnceAndNotBesideADayJustAsked() {
        on(home) {
            changed = true
            open()
            delay(60)
            assertEquals(listOf<Fix?>(home), days)
        }
        on(home) {
            due = false
            changed = true
            open()
            delay(60)
            assertEquals(listOf<Fix?>(home), days)
        }
    }

    @Test
    fun aDayHeldForAFixIsDroppedWithTheSecondRequest() =
        on(null) {
            open()
            rest()
            leave()
            fix.complete(station)
            rest()
            assertEquals(emptyList<Fix?>(), days)
        }

    @Test
    fun aRecentDayIsLeftAlone() =
        on(home.copy(ageMs = 0)) {
            due = false
            open()
            rest()
            assertEquals(emptyList<Fix?>(), days)
        }

    @Test
    fun aFixThatComesAfterTheLimitTakesTheDayWithTheNextRefreshOnce() =
        on(null) {
            open()
            rest()
            fix.complete(null)
            rest()
            assertEquals(listOf<Fix?>(null), days)
            poll(station)
            assertEquals(listOf(null, station), nexts)
            assertEquals(listOf(null, station), days)
            poll(station)
            assertEquals(3, nexts.size)
            assertEquals(2, days.size)
        }

    @Test
    fun aDayThatFailsIsAskedForWithTheNextCardAndThenLeftAlone() =
        on(home.copy(ageMs = 0)) {
            dayFails = true
            open()
            rest()
            assertEquals(1, days.size)
            due = false
            dayFails = false
            poll(station)
            assertEquals(listOf<Fix?>(station), days.drop(1))
            poll(station)
            assertEquals(2, days.size)
        }

    @Test
    fun aPhoneThatNeverHasAPlaceIsNotAskedForTheDayAgain() =
        on(null) {
            fix.complete(null)
            due = false
            keptAt = null
            poll(null)
            poll(null)
            assertEquals(emptyList<Fix?>(), days)
        }

    @Test
    fun aRecentDayFromSomewhereElseIsAskedAgainWithTheCardFromHere() =
        on(station.copy(ageMs = 0)) {
            due = false
            keptAt = home
            open()
            rest()
            assertEquals(nexts, days)
            poll(station.copy(lat = station.lat + 0.0004))
            assertEquals("44 m on is the same place", 1, days.size)
            poll(station.copy(lat = station.lat + 0.0005))
            assertEquals("55 m on is not", nexts.last(), days.last())
            assertEquals(2, days.size)
        }

    @Test
    fun aRoughPlaceNeverMakesARecentDayBehind() =
        on(station.copy(ageMs = 0)) {
            due = false
            keptAt = home
            poll(station.copy(accM = 400.0))
            assertEquals(emptyList<Fix?>(), days)
        }

    @Test
    fun aKeptDayWhosePlaceIsNotKnownIsAskedAgainOnce() =
        on(home.copy(ageMs = 0)) {
            due = false
            keptAt = null
            open()
            rest()
            poll(home)
            assertEquals(1, days.size)
        }

    @Test
    fun aDayThatKeepsFailingIsAskedForLessAndLessByRefreshesNobodyWaitsFor() =
        on(home.copy(ageMs = 0)) {
            dayFails = true
            open()
            rest()
            val asked =
                (1..40).filter {
                    val before = days.size
                    poll(home)
                    days.size > before
                }
            assertEquals(listOf(1, 3, 7, 14, 24, 34), asked)
            val before = days.size
            open()
            rest()
            assertEquals("someone waiting asks at once", before + 1, days.size)
            dayFails = false
            poll(home)
            assertEquals("still resting", before + 1, days.size)
            open()
            rest()
            due = true
            poll(home)
            assertEquals("a day that came ends the rest", before + 3, days.size)
        }

    @Test
    fun aWalkAsksForTheDayOnceForEachFiftyMetresAtMost() =
        on(home.copy(ageMs = 0)) {
            open()
            rest()
            repeat(20) { poll(home.copy(lat = home.lat + (it + 1) * 20 / 111_195.0)) }
            assertEquals(21, nexts.size)
            assertEquals(1 + 6, days.size)
        }

    @Test
    fun aSmallMovementIsTheSamePlaceForADayOnItsWay() {
        assertTrue(DayAsk.samePlace(home, home.copy(lat = home.lat + 0.0004)))
        assertFalse(DayAsk.samePlace(home, home.copy(lat = home.lat + 0.0005)))
        assertTrue(DayAsk.samePlace(null, null))
        assertFalse(DayAsk.samePlace(home, null))
        assertFalse(DayAsk.samePlace(null, home))
    }
}
