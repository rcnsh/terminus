package sh.rcn.terminus

import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LaunchRequestsTest {
    private val here = Fix(1.2949, 103.7749, 10.0)
    private val old = Fix(1.2915, 103.7828, 10.0, ageMs = 5 * 60_000L)

    private enum class On {
        Now,
        Nearby,
        Settings,
    }

    private class Phone(
        private val scope: CoroutineScope,
        private val known: Fix?,
        private val allowed: Boolean = true,
        private val paired: Boolean = true,
        private val setup: Boolean = false,
    ) : Fixes, AccountPhone {
        val asked = mutableListOf<String>()
        val places = mutableListOf<Fix?>()
        val fix = CompletableDeferred<Fix?>()
        var reply = CompletableDeferred<Unit>()
        private var target = "next"
        private var dayDue = true
        private var profileKnown = false
        private var screen: Job? = null
        private val cards: PlacedAsk = PlacedAsk(scope, this, finding = {}, settled = { day.cardSettled() })
        private val day: DayAsk =
            DayAsk({ cards.settling }, { known }, { 0L }) {
                asked += "day"
                dayDue = false
            }

        override fun known() = known.takeIf { allowed }

        override fun recent(): Fix? = null

        override fun fresh(): Deferred<Fix?>? = fix.takeIf { allowed }

        override suspend fun me(): Me {
            asked += "me"
            return Me(null, true, false)
        }

        override suspend fun profile(): Tagged {
            asked += "profile"
            return Tagged(JSONObject(), null)
        }

        override fun show(me: Me) = Unit

        override fun show(profile: Tagged) {
            profileKnown = true
        }

        override suspend fun signedOut(by: Exception) = false

        override fun noProfile(why: Exception) = Unit

        private fun load(restart: Boolean = false, waiting: Boolean = true) {
            if (!paired || setup || !cards.takes(restart, waiting)) return
            cards.start(if (waiting) WaitForFix.Never else WaitForFix.Always) { place, again ->
                asked += target
                places += place
                if (target == "next") day.cardAsked(place, again, dayDue, waiting)
                reply.await()
                if (target == "next") day.cardAnswered(place, dayDue)
                true
            }
        }

        fun create(link: String? = null) {
            if (link != null) {
                target = link
                load(restart = true)
            }
        }

        fun draw(on: On = On.Now) {
            if (!paired || setup) return
            screen = scope.launch {
                if (!profileKnown) launch { readAccount(this@Phone) }
                when (on) {
                    On.Now -> whileCardShows(load = { waiting -> load(waiting = waiting) }) { 60_000L }
                    On.Nearby -> asked += "nearby"
                    On.Settings -> Unit
                }
            }
        }

        suspend fun rotate(on: On = On.Now) {
            screen?.cancelAndJoin()
            draw(on)
        }

        suspend fun rest() = repeat(20) { yield() }

        suspend fun answer() {
            reply.complete(Unit)
            rest()
        }

        val sorted
            get() = asked.sorted()
    }

    private fun on(phone: (CoroutineScope) -> Phone, test: suspend Phone.() -> Unit): Unit = runBlocking {
        val job = Job(coroutineContext[Job])
        phone(CoroutineScope(coroutineContext + job)).test()
        job.cancel()
    }

    private val once = listOf("day", "me", "next", "profile")

    @Test
    fun aLaunchAsksForTheCardTheDayAndTheAccountOnceEach() =
        on({ Phone(it, here) }) {
            create()
            draw()
            rest()
            answer()
            assertEquals(once, sorted)
            assertEquals("with the place known now", listOf<Fix?>(here), places)
        }

    @Test
    fun aLinkToAPlaceAsksForThatPlacesCardOnce() =
        on({ Phone(it, here) }) {
            create(link = "place")
            draw()
            rest()
            answer()
            assertEquals(listOf("me", "place", "profile"), sorted)
        }

    @Test
    fun aLinkToNearbyAsksForNoCard() =
        on({ Phone(it, here) }) {
            create()
            draw(On.Nearby)
            rest()
            assertEquals(listOf("me", "nearby", "profile"), sorted)
        }

    @Test
    fun aLaunchWithNoAccountOrDuringSetupAsksForNothing() {
        for (phone in listOf({ s: CoroutineScope -> Phone(s, here, paired = false) }, { s -> Phone(s, here, setup = true) })) on(phone) {
            create()
            draw()
            rest()
            assertEquals(emptyList<String>(), asked)
        }
    }

    @Test
    fun turningThePhoneWhileTheCardIsOnItsWayAsksForNoOther() =
        on({ Phone(it, here) }) {
            create()
            draw()
            rest()
            rotate()
            rest()
            answer()
            assertEquals(1, asked.count { it == "next" })
            assertEquals(1, asked.count { it == "day" })
        }

    @Test
    fun anAppRestoredOnAnotherTabAsksForNoCard() =
        on({ Phone(it, here) }) {
            create()
            draw(On.Settings)
            rest()
            assertEquals(listOf("me", "profile"), sorted)
        }

    @Test
    fun withoutLocationTheCardIsAskedForOnceWithNoPlace() =
        on({ Phone(it, here, allowed = false) }) {
            create()
            draw()
            rest()
            answer()
            assertEquals(once, sorted)
            assertEquals(listOf<Fix?>(null), places)
        }

    @Test
    fun aFixThatComesLateAsksOnceMoreAndTheDayOnlyWithIt() =
        on({ Phone(it, null) }) {
            create()
            draw()
            rest()
            answer()
            assertEquals(listOf("me", "next", "profile"), sorted)
            fix.complete(here)
            rest()
            assertEquals(listOf("day", "me", "next", "next", "profile"), sorted)
            assertEquals(listOf(null, here), places)
        }

    @Test
    fun aFixCloseToAnOldPlaceAsksForNothingMore() =
        on({ Phone(it, old) }) {
            create()
            draw()
            rest()
            answer()
            fix.complete(old.copy(ageMs = 0))
            rest()
            assertEquals(once, sorted)
        }

    private fun source(name: String) = File("src/main/java/sh/rcn/terminus/$name.kt").readText()

    @Test
    fun theAppIsWiredAsThisPhoneIs() {
        val screen = source("ui/MainScreen").substringAfter("repeatOnLifecycle(").substringBefore("\n    }\n")
        assertTrue(screen, "whileCardShows(load = " in screen)
        val load = source("ui/MainViewModel").substringAfter("fun load(restart").substringBefore("cards.start(")
        assertTrue(load, "if (store.needsSetup || savesFirst) return" in load && "if (!cards.takes(restart, waiting)) return" in load)
        assertTrue("readAccount(Reading(token))" in source("ui/AccountViewModel").substringAfter("fun refresh()"))
    }
}
