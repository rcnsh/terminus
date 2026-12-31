package sh.rcn.terminus

import android.content.ContextWrapper
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.widget.NearbyView
import sh.rcn.terminus.widget.UPDATING
import sh.rcn.terminus.widget.nearbySpoken

class SpokenTest {
    init {
        TestStrings.install()
    }

    private val hhmm = DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.of("Asia/Singapore"))
    private val clock = { ms: Long -> hhmm.format(Instant.ofEpochMilli(ms)) }

    private fun otherBus(a: NextAnswer) = a.detail.removePrefix(a.card!!.primaryDetail!!).also { assertTrue(it.isNotBlank()) }

    private fun before(a: NextAnswer) = minOf((a.leaveAtMs ?: a.departsAtMs!!) - 6 * 60_000, (a.card?.staleAtMs ?: Long.MAX_VALUE) - 60_000)

    @Test
    fun aTripIsSentencesOfTheServersWords() {
        val a = golden("place")
        val said = Spoken.summary(true, a, null, before(a), clock = clock)
        assertTrue(said, said.startsWith("To KR MRT. A1, leaves 09:09. "))
        assertTrue(said, said.contains("Leave by 09:03"))
        assertFalse(said, said.contains(" · "))
    }

    @Test
    fun selectingAnotherBusSpeaksTheChosenJourneyWithoutThePreviousRecommendation() {
        val a = golden("place")
        val chosen = a.copy(card = a.card!!.copy(compare = a.card.compare!!.chosen(), title = "D2 · 09:14"), detail = "D2 at 09:14")
        val said = Spoken.summary(true, chosen, null, before(chosen), withComparison = true, clock = clock)
        assertFalse(said, said.contains("D2"))
        assertTrue(said, said.contains("09:09 A1") && said.contains("PGP") && said.contains("09:10"))
    }

    @Test
    fun theComparisonKeepsAnExpiredBackupOutOfTheSpokenCard() {
        val a = golden("room").copy(refreshFailed = true)
        val now = a.card!!.compare!!.rows.first { it.journey.bus!!.svc == "A1" }.leaveAtMs!!
        val said = Spoken.summary(true, a, null, now, withComparison = true, clock = clock)
        assertFalse(said, said.contains("A1"))
        assertTrue(said, said.contains("PGP") && said.contains("LT3"))
        assertTrue(Spoken.summary(true, a, null, now, clock = clock).contains("A1"))
    }

    @Test
    fun theDistinctGoNowBusIsOnlySpokenInCompareBusesOnThePhone() {
        for (name in listOf("class-bus", "zh/class-bus")) {
            val a = golden(name)
            assertTrue(Spoken.summary(true, a, null, before(a), clock = clock).contains("09:06"))
            val said = Spoken.summary(true, a, null, before(a), withComparison = true, clock = clock)
            assertFalse(said, said.contains("09:06"))
            assertTrue(said, said.contains("09:42"))
        }
    }

    @Test
    fun spokenTripsKeepTheirDirectionsAndLeaveTheOtherBusForTheSheet() {
        for (name in listOf("landmark", "zh/landmark", "heat-bus", "public-level")) {
            val a = golden(name)
            val said = Spoken.summary(true, a, null, before(a), withComparison = true, clock = clock)
            assertFalse(said, said.contains(otherBus(a)))
            if (name == "heat-bus") assertTrue(said, said.contains("walking 13 min"))
        }
    }

    @Test
    fun thePhoneSpeaksTheStaleBadgeEvenWhenTheFeedIsLive() {
        val a = golden("plan-kept")
        for (answer in listOf(a, a.copy(card = a.card!!.copy(kind = "trip")))) {
            assertTrue(Spoken.summary(true, answer, null, before(answer), withComparison = true, clock = clock).contains("Stale"))
        }
    }

    @Test
    fun comparingTheBackupKeepsTheCrossingDirections() {
        for ((name, word) in
            listOf(
                "cross-road" to "cross the road",
                "zh/cross-road" to "过马路",
                "public-wins" to "public bus",
                "evening-home" to "walking 15 min",
            )) {
            val a = golden(name)
            val said = Spoken.summary(true, a, null, before(a), withComparison = true, clock = clock)
            assertTrue(said, said.contains(word))
            assertFalse(said, said.contains(otherBus(a)))
        }
    }

    private fun nearby(phone: ContextWrapper, stops: List<NearbyStop>?, error: String?) =
        nearbySpoken(phone, NearbyView(true, stops, stops, null, null, error), 0)

    @Test
    fun anAnswerWithNoBusTimeIsNotSpokenAsADeparture() {
        val said = { name: String -> Spoken.summary(true, golden(name), null, 0, withHead = false, clock = clock) }
        assertTrue(said("heat-walk"), said("heat-walk").startsWith("Walk, 13 min. "))
        assertTrue(said("after-last-bus"), said("after-last-bus").startsWith("No bus, walk 27 min. "))
        assertTrue(said("feed-down"), said("feed-down").startsWith("D2, no times. "))
        val walk = golden("class-walk")
        val old = Spoken.summary(true, walk, null, walk.card!!.staleAtMs!!, withHead = false, clock = clock)
        assertTrue(old, old.startsWith("Walk, 3 min. "))
        val stale = golden("stale")
        val aged = Spoken.summary(true, stale, null, stale.card!!.staleAtMs!!, withHead = false, clock = clock)
        assertTrue(aged, aged.startsWith("A1, leaves about 09:06. "))
    }

    @Test
    fun aOneOffTripIsSpokenAsArriveByNotStarts() {
        val a = golden("once-from-home")
        val said = Spoken.summary(true, a, null, before(a), clock = clock)
        assertTrue(said, said.contains("COM 3, arrive by 12:00"))
        assertFalse(said, said.contains("starts"))
    }

    @Test
    fun underItsOwnHeadingTheCardDoesNotSayWhereToAgain() {
        val a = golden("place")
        val said = Spoken.summary(true, a, null, before(a), withHead = false, clock = clock)
        assertTrue(said, said.startsWith("A1, leaves 09:09. "))
        assertFalse(said, said.contains("To KR MRT"))
    }

    @Test
    fun aTimetableGuessSaysAboutAndHowSure() {
        val a = golden("scheduled")
        val said = Spoken.summary(true, a, null, before(a), clock = clock)
        assertTrue(said, said.contains("A1, leaves about 09:11"))
        assertTrue(said, said.contains("Estimated time"))
        assertFalse(said, said.contains("~"))
    }

    @Test
    fun aClassSaysItsQualityToo() {
        val a = golden("class-bus")
        val said = Spoken.summary(true, a, null, before(a), clock = clock)
        assertTrue(said, said.contains("Leave by about 09:36"))
        assertTrue(said, said.contains("R2"))
    }

    @Test
    fun onTheBusItSaysWhereToGetOff() {
        val a = golden("riding")
        val said = Spoken.summary(true, a, null, a.card!!.staleAtMs!! - 60_000, clock = clock)
        assertTrue(said, said.startsWith("On the R2, to "))
        assertTrue(said, said.contains("Off at UTown"))
        assertTrue(said, said.contains("Estimated time"))
    }

    @Test
    fun anEstimatedTimeToGetOffIsSpokenAsAbout() {
        val a = golden("riding")
        val at = clock(a.card!!.ride!!.arriveMs)
        val said = { estimated: Boolean ->
            val card = a.card.copy(ride = a.card.ride!!.copy(estimated = estimated))
            Spoken.summary(true, a.copy(card = card), null, card.staleAtMs!! - 60_000, clock = clock)
        }
        assertTrue(said(true), said(true).contains("Off at UTown at about $at"))
        assertTrue(said(false), said(false).contains("Off at UTown at $at"))
    }

    @Test
    fun anOldRideIsSpokenAsOldAndNamesNoStopToGetOffAt() {
        val a = golden("riding")
        val said = Spoken.summary(true, a, null, a.card!!.staleAtMs!!, clock = clock)
        assertTrue(said, said.contains(L.s(R.string.a11y_old).trimEnd('.')))
        assertTrue(said, said.contains(a.card.title!!))
        assertFalse(said, said.contains(clock(a.card.ride!!.arriveMs)))
        assertFalse(said, said.contains(a.phaseText!!))
    }

    @Test
    fun noInstructionsInTheSentence() {
        assertEquals("terminus. This phone isn't paired yet.", Spoken.summary(false, null, null, 0, clock = clock))
        assertEquals(
            "one full stop, not two",
            "terminus. Can't reach terminus.",
            Spoken.summary(true, null, "Can't reach terminus.", 0, clock = clock),
        )
        assertFalse(Spoken.summary(true, golden("place"), null, 0, clock = clock).contains("Double tap"))
    }

    @Test
    fun afterLeavingTheCountdownUsesTheSelectedBoardingTime() {
        val a = golden("place")
        val chosen = a.copy(card = a.card!!.copy(compare = a.card.compare!!.chosen()), departsAtMs = a.departsAtMs!! - 120_000)
        assertEquals("Leaves in 5 minutes", Spoken.countdown(chosen, a.card.journey!!.boardAtMs!! - 300_000))
    }

    @Test
    fun theCountdownIsInWholeMinutes() {
        val a = golden("place")
        assertEquals("Leave in 6 minutes", Spoken.countdown(a, a.leaveAtMs!! - 6 * 60_000))
        assertEquals("Leave in 1 minute", Spoken.countdown(a, a.leaveAtMs!! - 65_000))
        assertEquals("Leave in under a minute", Spoken.countdown(a, a.leaveAtMs!! - 20_000))
    }

    @Test
    fun theAnnouncementDoesNotTick() {
        val a = golden("class-bus")
        val said = Spoken.announcement(a)
        assertNotNull(said)
        assertTrue(said!!, said.contains("R2"))
        assertFalse(said, Regex("\\d+ min").containsMatchIn(said))
    }

    @Test
    fun aBusTimeSaysWhetherItsLive() {
        assertEquals("about 6 minutes, estimated", Spoken.eta(360, "scheduled"))
        assertEquals("about 6 minutes", Spoken.eta(360, "scheduled", withQuality = false))
        assertEquals("6 minutes, live", Spoken.eta(360, "live"))
        assertEquals("1 minute, live", Spoken.eta(60, "live"))
        assertEquals("Arriving", Spoken.eta(20, "live"))
        assertEquals(null, Spoken.eta(null, "unknown"))
        assertEquals("about 6 minutes", Spoken.eta(360, "stale"))
    }

    @Test
    fun anEstimateIsNeverArriving() {
        assertEquals("about 1 minute, estimated", Spoken.eta(20, "scheduled"))
        assertEquals("about 1 minute", Spoken.eta(20, "scheduled", withQuality = false))
        assertEquals("about 1 minute", Spoken.eta(0, "stale"))
    }

    @Test
    fun aWidgetStillLoadingIsSpokenInTheAppsLanguageNotAsTheWordKeptWhileItUpdates() {
        val phone = ContextWrapper(null)
        for (lang in listOf("values-zh", "values")) {
            TestStrings.install(lang)
            try {
                val place = Spoken.summary(true, null, UPDATING, 0, clock = clock)
                assertEquals(lang, Spoken.summary(true, null, null, 0, clock = clock), place)
                assertEquals(lang, L.s(R.string.a11y_loading, L.s(R.string.a11y_loading_word)), place)
                val said = nearby(phone, null, UPDATING)
                assertEquals(lang, nearby(phone, emptyList(), null), said)
                assertEquals(lang, L.s(R.string.a11y_nearby_none, L.s(R.string.a11y_checking)), said)
                for (words in listOf(place, said)) assertFalse("$lang: $words", UPDATING.trimEnd('…') in words)
            } finally {
                TestStrings.install()
            }
        }
        assertEquals("a real problem is still said", "terminus, buses near you. Offline.", nearby(phone, null, "Offline"))
    }

    @Test
    fun inChinese() {
        TestStrings.install("values-zh")
        try {
            assertEquals("约 6 分钟，估计", Spoken.eta(360, "scheduled"))
            assertEquals("6 分钟后出发", L.s(R.string.a11y_leave_in, Spoken.minutes(360)))
            assertEquals("约 09:11", Spoken.spell("~09:11"))
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun aRefreshThatFailedIsSaidWithTheTimesStillGood() {
        for (name in listOf("class-bus", "riding", "place")) {
            val a = golden(name)
            val now = a.card!!.staleAtMs!! - 1
            val good = Spoken.summary(true, a, null, now, clock = clock)
            assertEquals(name, "$good Offline.", Spoken.summary(true, a, "Offline", now, clock = clock))
            assertEquals("$name: being checked", good, Spoken.summary(true, a, UPDATING, now, clock = clock))
        }
    }

    @Test
    fun timesNotConfirmedAreSaidToBeSoOnNowAndThroughAWidgetsRetry() {
        fun count(said: String, word: String) = said.split(word).size - 1
        for ((lang, word) in listOf("values" to "Not confirmed", "values-zh" to "未确认")) {
            TestStrings.install(lang)
            try {
                for (name in listOf("class-bus", "riding", "place", "rest")) {
                    val a = golden(name)
                    val failed = a.copy(refreshFailed = true)
                    val old = a.card!!.staleAtMs!!
                    for (withHead in listOf(true, false)) {
                        fun said(a: NextAnswer, error: String?, now: Long) = Spoken.summary(true, a, error, now, withHead, clock = clock)
                        val good = said(a, null, old - 1)
                        assertEquals(name, 0, count(good, word))
                        for (error in listOf(null, UPDATING)) {
                            val current = said(failed, error, old - 1)
                            assertTrue("$name: the times stay: $current", current.startsWith(good.trimEnd('.', '。')))
                            assertEquals("$name: $current", 1, count(current, word))
                            val aged = said(failed, error, old)
                            assertEquals("$name: $aged", 1, count(aged, L.s(R.string.a11y_old)))
                            assertEquals("$name: old says enough: $aged", 0, count(aged, word))
                        }
                        val offline = L.s(R.string.offline)
                        val problem = said(failed, offline, old - 1)
                        assertEquals("$name: $problem", 1, count(problem, offline))
                        assertEquals("$name: the reason says enough: $problem", 0, count(problem, word))
                    }
                }
            } finally {
                TestStrings.install()
            }
        }
    }
}
