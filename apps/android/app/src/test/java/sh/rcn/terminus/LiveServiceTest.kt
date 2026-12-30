package sh.rcn.terminus

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.widget.isOld

class LiveServiceTest {
    init {
        TestStrings.install()
    }

    @Test
    fun onTheBusItIsGettingOff() {
        val a = golden("riding")
        val ride = a.card?.ride!!
        assertEquals(ride.arriveMs, LiveService.countdownAt(a))
    }

    @Test
    fun forAClassItIsTheLeaveBy() {
        val a = golden("class-bus")
        assertNotNull(a.leaveAtMs)
        assertEquals(a.leaveAtMs, LiveService.countdownAt(a))
    }

    @Test
    fun aSelectedBusCountsDownToItsOwnBoardingTime() {
        val a = golden("place")
        val chosen =
            a.copy(
                card = a.card!!.copy(step = a.card.step!!.copy(moved = true)),
                departsAtMs = a.departsAtMs!! - 120_000,
                detail = "Previous bus",
            )
        val live = words(chosen, parseInstant(a.asOf)!!)
        assertEquals(chosen.card!!.journey!!.boardAtMs, live.countdownAt)
        assertFalse(live.big.contains("Previous bus"))
        assertTrue(live.big.contains("09:09"))
    }

    @Test
    fun otherwiseItIsTheBus() {
        val a = golden("place")
        assertNotNull(a.departsAtMs)
        assertEquals(a.departsAtMs, LiveService.countdownAt(a))
    }

    @Test
    fun atTheStopItIsTheBusNotTheLeaveTime() {
        val json = goldenJson("class-bus")
        json.getJSONObject("card").put("phase", "waiting")
        val a = NextAnswer.parse(json)
        val board = a.card?.journey?.boardAtMs
        assertNotNull(board)
        assertNotEquals(a.leaveAtMs, board)
        assertEquals(board, LiveService.countdownAt(a))
        val t = golden("last-bus-warning")
        assertEquals("waiting", t.card?.phase)
        assertEquals(t.card?.journey?.boardAtMs, LiveService.countdownAt(t))
    }

    @Test
    fun betweenTripsItWakesForTheReminderOrThePlanNotEveryChange() {
        val a = golden("class-bus")
        val now = parseInstant(a.asOf)!!
        val change = a.card?.nextChangeAtMs!!
        val wake = LiveService.betweenTripsWakeAt(a, now)
        assertNotNull(wake)
        assertTrue("not at the card's next change", wake != change)
        assertEquals(listOfNotNull(a.card?.remindAtMs, a.refreshAtMs).filter { it > now }.min(), wake)
        val r =
            NextAnswer.parse(
                JSONObject(
                    """{"label":"x","quality":"ended","mode":"rest","refreshAt":"2026-08-27T01:00:10Z","card":{"kind":"rest","nextChangeAt":"2026-08-27T01:00:05Z"}}"""
                )
            )
        val t = parseInstant("2026-08-27T01:00:00Z")!!
        assertEquals(t + LiveService.MIN_WAKE_MS, LiveService.betweenTripsWakeAt(r, t))
        assertNull(LiveService.betweenTripsWakeAt(null, t))
    }

    @Test
    fun aNotificationThatWentForWantOfAnAnswerWakesForTheNextTrip() {
        val idle = golden("class-bus")
        val now = parseInstant(idle.asOf)!!
        assertEquals(LiveService.betweenTripsWakeAt(idle, now), LiveService.owedWakeAt(idle, now))
        val riding = golden("riding")
        val aboard = parseInstant(riding.asOf)!!
        assertEquals("already on a trip", aboard + LiveService.MIN_WAKE_MS, LiveService.owedWakeAt(riding, aboard))
        assertNull("an old card again", LiveService.owedWakeAt(riding, aboard + 24 * 60 * 60_000L))
    }

    @Test
    fun anUnconfirmedTripGoesOnceItIsOver() {
        val grace = OfflineDay.CLASS_GRACE_MS
        val cls = golden("class-bus")
        val riding = golden("riding")
        val home = golden("evening-home")
        val rideOver = maxOf(riding.card!!.ride!!.arriveMs, riding.classAtMs ?: 0) + grace
        val ends = listOf(cls to cls.classAtMs!! + grace, riding to rideOver, home to home.departsAtMs!! + OfflineDay.HOME_FOR_MS)
        for ((a, over) in ends) {
            assertTrue("${a.label}: unconfirmed before it is over", isOld(a, over - 1))
            assertEquals(a, LiveService.showable(a, over - 1))
            assertNull(a.label, LiveService.showable(a, over))
        }
        val confirmed = cls.copy(card = cls.card!!.copy(staleAtMs = null))
        assertEquals("the server still says so", confirmed, LiveService.showable(confirmed, cls.classAtMs!! + grace))
        assertNull(LiveService.showable(null, 0))
    }

    @Test
    fun aTripFromAnEarlierDayIsNotShown() {
        val cls = golden("class-bus")
        val late = cls.copy(classAtMs = parseInstant("2026-08-27T16:30:00Z"))
        assertEquals(late, LiveService.showable(late, parseInstant("2026-08-27T15:59:59Z")!!))
        assertNull(LiveService.showable(late, parseInstant("2026-08-27T16:00:00Z")!!))
    }

    @Test
    fun aRideAcrossMidnightIsShownUntilItIsOver() {
        val at = { time: String -> parseInstant("2026-08-27T$time:00Z")!! }
        val riding = golden("riding")
        val ride = riding.card!!.ride!!.copy(boardMs = at("15:50"), arriveMs = at("16:10"))
        val card = riding.card.copy(ride = ride, staleAtMs = at("15:58"))
        val late = riding.copy(asOf = "2026-08-27T15:55:00Z", classAtMs = null, card = card)
        val over = ride.arriveMs + OfflineDay.CLASS_GRACE_MS
        for (a in listOf(late, late.copy(card = card.copy(staleAtMs = null)))) {
            assertEquals(a, LiveService.showable(a, at("16:00")))
            assertEquals(a, LiveService.showable(a, over - 1))
            assertNull(LiveService.showable(a, over))
        }
    }

    @Test
    fun aTimeWithNoDataBehindItIsNotCountedDown() {
        val a =
            NextAnswer.parse(
                JSONObject("""{"label":"D2","quality":"unknown","departsAt":"2026-08-27T01:04:00Z","mode":"trip","card":{"kind":"trip"}}""")
            )
        assertNull(LiveService.countdownAt(a))
    }

    private fun words(a: NextAnswer, now: Long): LiveService.Words {
        val standing = KeptCard.standing(a, now)
        return LiveService.words(a, standing, standing.checked(0) { "09:01" }, now) { "09:09" }
    }

    @Test
    fun aFailedRefreshSaysSoAndKeepsWhatIsStillGood() {
        for ((lang, unconfirmed) in listOf("values" to "Not confirmed · last checked 09:01", "values-zh" to "未确认 · 上次查询于 09:01")) {
            TestStrings.install(lang)
            for (name in listOf("class-bus", "place", "bus-gone", "evening-home")) {
                val a = golden(name)
                val old = a.card!!.staleAtMs!!
                val good = words(a, old - 1)
                assertFalse("$name: $good", unconfirmed in good.big)
                val failed = words(a.copy(refreshFailed = true), old - 1)
                assertEquals(name, good.title, failed.title)
                assertEquals(name, good.countdownAt, failed.countdownAt)
                assertEquals(name, "$unconfirmed · ${good.text}", failed.text)
                assertEquals(name, "$unconfirmed\n${good.big}", failed.big)
                val expired = words(a, old)
                assertEquals(name, unconfirmed, expired.text)
                assertNull("$name: an expired time is not counted down", expired.countdownAt)
                assertEquals("$name: expiry says it all", expired, words(a.copy(refreshFailed = true), old))
            }
        }
        TestStrings.install()
    }

    @Test
    fun anUnconfirmedRideStillSaysTheNextStop() {
        val ride = golden("riding").card!!.ride!!
        val now = ride.boardMs + 1
        assertEquals(ride.nextText(now), RideStyle.text(ride, now, null))
        assertEquals("Not confirmed · ${ride.nextText(now)}", RideStyle.text(ride, now, "Not confirmed"))
    }
}
