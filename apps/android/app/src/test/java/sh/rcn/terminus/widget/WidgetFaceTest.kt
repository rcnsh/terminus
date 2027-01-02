package sh.rcn.terminus.widget

import java.io.File
import java.time.Instant
import java.time.ZoneId
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.L
import sh.rcn.terminus.NextAnswer
import sh.rcn.terminus.R
import sh.rcn.terminus.TestStrings
import sh.rcn.terminus.ui.Road

class WidgetFaceTest {
    private val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }

    private val notAnswers =
        setOf("day.json", "day-arrived.json", "day-needs-stop.json", "nearby-home.json", "nearby-list.json", "setup.json")

    private fun answers(sub: String = ""): Map<String, NextAnswer> =
        File(dir, sub)
            .listFiles { f -> f.name.endsWith(".json") && f.name !in notAnswers }!!
            .sortedBy { it.name }
            .associate { it.name to NextAnswer.parse(JSONObject(it.readText())) }

    private fun fresh(a: NextAnswer): Long = a.card?.staleAtMs?.minus(1) ?: Instant.parse("2026-08-27T01:05:00Z").toEpochMilli()

    private fun face(a: NextAnswer, error: String? = null, now: Long = fresh(a)) =
        Face.of(true, Mode.Timetable, a, error, null, now) { "%tR".format(Instant.ofEpochMilli(it).atZone(ZoneId.of("Asia/Singapore"))) }

    private fun asked(a: NextAnswer) = "%tR".format(Instant.parse(a.asOf).atZone(ZoneId.of("Asia/Singapore")))

    @Test
    fun everyAnswerSaysWhenItIsOldOrWasNotRefreshed() {
        for ((words, folder) in listOf("values" to "", "values-zh" to "zh")) {
            TestStrings.install(words)
            val old = L.s(R.string.nearby_old_short)
            val couldnt = L.s(R.string.couldnt_load)
            for ((name, a) in answers(folder)) {
                val good = fresh(a)
                assertEquals("$name: nothing is wrong", emptyList<String>(), face(a).notes)
                assertEquals("$name: the app's own refresh failed", listOf(couldnt), face(a.copy(refreshFailed = true)).notes)
                assertEquals(name, listOf(L.s(R.string.updating)), face(a.copy(refreshFailed = true), error = UPDATING).notes)
                val long = L.s(R.string.unexpected_answer)
                assertEquals(name, listOf(long, couldnt), face(a, error = long).notes)
                val stale = a.card?.staleAtMs ?: continue
                val f = face(a, now = stale)
                assertEquals(name, old, f.notes.last())
                assertTrue("$name: dimmed", f.dim)
                assertFalse("$name: not yet", face(a, now = good).dim)
            }
        }
        TestStrings.install()
    }

    private fun load(name: String, sub: String = "") = NextAnswer.parse(JSONObject(File(File(dir, sub), name).readText()))

    @Test
    fun everyAnswerHasAHeadlineAndItsAccentIsInIt() {
        for (lang in listOf("values" to "", "values-zh" to "zh")) {
            TestStrings.install(lang.first)
            for ((name, a) in answers(lang.second)) {
                val f = face(a)
                assertTrue("$name: headline", f.headline.isNotBlank())
                f.accent?.let { assertTrue("$name: accent '$it' in '${f.headline}'", f.headline.contains(it)) }
                val bus = a.card?.journey?.bus
                if (bus != null && a.card.phase != "riding" && !isOld(a, fresh(a))) {
                    assertEquals("$name: leg", bus.svc, f.leg?.svc)
                    assertNotNull("$name: pill", f.pill)
                    assertTrue("$name: your stop on the road", f.road.stop)
                }
            }
        }
        TestStrings.install()
    }

    @Test
    fun theLeaveTimeIsTheBigPart() {
        TestStrings.install()
        val f = face(load("class-bus.json"))
        assertEquals("~09:36", f.big)
        assertEquals("Leave by", f.bigLabel)
        assertFalse(f.bigFirst)
        assertEquals(false, f.pill?.good)
        assertEquals("R2", f.leg?.svc)
        assertTrue(f.leg!!.text.contains("PGP"))
    }

    @Test
    fun inChineseTheTimeComesFirstAndItsLabelGoesUnder() {
        TestStrings.install("values-zh")
        val f = face(load("class-bus.json", "zh"))
        assertEquals("约 09:36", f.big)
        assertEquals("前出发", f.bigLabel)
        assertTrue(f.bigFirst)
        TestStrings.install()
    }

    @Test
    fun onFootThereIsNoPillAndTheLegIsTheBusItBeats() {
        TestStrings.install()
        val f = face(load("class-walk.json"))
        assertNull(f.pill)
        assertEquals("D1 would be 13 min", f.leg?.text)
        assertNull(f.leg?.svc)
    }

    @Test
    fun ridingShowsWhereYouGetOffAndTheBusNearingIt() {
        TestStrings.install()
        val a = load("assumed-riding.json")
        val f = face(a, now = a.card!!.ride!!.boardMs + 1)
        assertNotNull(f.accent)
        assertTrue(f.headline.contains(f.accent!!))
        assertNotNull(f.leg?.svc)
        val bus = f.road.bus
        assertNotNull(bus)
        assertTrue("just boarded: far from the stop", bus!!.far > 0.9f)
    }

    @Test
    fun aRideIsInItsServicesColour() {
        for ((words, folder) in listOf("values" to "", "values-zh" to "zh")) {
            TestStrings.install(words)
            for ((name, a) in answers(folder).filterValues { it.card?.phase == "riding" }) {
                val ride = a.card!!.ride!!
                val f = face(a)
                assertEquals(name, ride.color, f.leg?.color)
                assertEquals(name, ride.color, f.road.bus?.color)
            }
        }
        TestStrings.install()
        assertEquals(0xFF8E44C9L, load("assumed-riding.json").card!!.ride!!.color)
    }

    @Test
    fun anEstimatedArrivalIsMarkedAndALiveOneIsNot() {
        val ride = JSONObject(File(dir, "assumed-riding.json").readText())
        val card = ride.getJSONObject("card")
        fun said(estimated: Boolean?): Face {
            card.getJSONObject("ride").put("estimated", estimated)
            return face(NextAnswer.parse(ride))
        }
        TestStrings.install()
        assertEquals("Off at UTown ~09:15", said(true).headline)
        assertEquals("~09:15", said(true).big)
        assertEquals("Off at UTown 09:15", said(false).headline)
        assertEquals("an older server sends none", "Off at UTown 09:15", said(null).headline)
        TestStrings.install("values-zh")
        assertEquals("约 09:15 在 UTown 下车", said(true).headline)
        TestStrings.install()
    }

    @Test
    fun anOldRideIsItsTitleDimmedWithNothingThatReadsAsNow() {
        for ((words, folder) in listOf("values" to "", "values-zh" to "zh")) {
            TestStrings.install(words)
            val rides = answers(folder).filterValues { it.card?.phase == "riding" }
            assertEquals("$words: ${rides.keys}", 4, rides.size)
            for ((name, a) in rides) {
                val f = face(a, now = a.card!!.staleAtMs!!)
                assertEquals("$name: headline", a.card.title, f.headline)
                assertTrue("$name: dimmed", f.dim)
                assertEquals("$name: heading", a.card.heading, f.heading)
                assertEquals("$name: under it", listOf(L.s(R.string.nearby_old, asked(a)), L.s(R.string.nearby_old_short)), f.notes)
                assertNull("$name: a time in the accent colour", f.accent)
                assertNull("$name: the next stop", f.leg)
                assertEquals("$name: the bus on the road", Road(), f.road)
            }
        }
        TestStrings.install()
    }

    @Test
    fun aRideIsCurrentUntilTheServersTimeForIt() {
        TestStrings.install()
        val a = load("assumed-riding.json")
        val f = face(a, now = a.card!!.staleAtMs!! - 1)
        assertFalse(f.dim)
        assertEquals("Off at UTown ~09:15", f.headline)
        assertNotNull(f.leg)
    }

    @Test
    fun anOldRideSaysWhyItIsNotRefreshed() {
        TestStrings.install()
        val a = load("assumed-riding.json")
        val old = a.card!!.staleAtMs!!
        assertEquals(listOf("Updating…"), face(a, error = UPDATING, now = old).notes)
        assertEquals(listOf("Offline"), face(a, error = "Offline", now = old).notes)
        assertEquals(listOf("Times may be old · 09:10", "Times may be old"), face(a, now = old).notes)
    }

    @Test
    fun anOldTripSaysWhyItIsNotRefreshed() {
        for ((words, folder) in listOf("values" to "", "values-zh" to "zh")) {
            TestStrings.install(words)
            val offline = L.s(R.string.offline)
            val trips = answers(folder).filterValues { it.card?.phase != "riding" && it.card?.journey != null }
            assertTrue(trips.size > 5 && trips.values.any { it.isClassPlan } && trips.values.any { !it.isClassPlan })
            for ((name, a) in trips) {
                val old = a.card!!.staleAtMs!!
                assertEquals(name, listOf(offline), face(a, error = offline, now = old).notes)
                assertEquals(name, listOf(L.s(R.string.nearby_old, asked(a)), L.s(R.string.nearby_old_short)), face(a, now = old).notes)
                assertEquals(name, listOf(L.s(R.string.updating)), face(a, error = UPDATING, now = old).notes)
                assertEquals("$name: still good", listOf(offline), face(a, error = offline, now = old - 1).notes)
            }
        }
        TestStrings.install()
    }

    @Test
    fun aTripThatCouldNotBeCheckedIsNotMarkedLive() {
        for ((words, folder) in listOf("values" to "", "values-zh" to "zh")) {
            TestStrings.install(words)
            val live = Pill(L.s(R.string.journey_live), true)
            val estimate = Pill(L.s(R.string.buses_scheduled), false)
            val trips = answers(folder).filterValues { it.card?.phase != "riding" && it.card?.journey?.bus != null }
            assertTrue(trips.values.any { it.card!!.journey!!.live } && trips.values.any { !it.card!!.journey!!.live })
            for ((name, a) in trips) {
                val marked = if (a.card!!.journey!!.live) live else estimate
                assertEquals(name, marked, face(a).pill)
                assertEquals("$name: being checked", marked, face(a, error = UPDATING).pill)
                for (error in listOf(L.s(R.string.offline), L.s(R.string.couldnt_load))) {
                    val f = face(a, error = error)
                    assertEquals(name, listOf(error), f.notes)
                    assertEquals("$name: $error", estimate.takeIf { marked == estimate }, f.pill)
                }
            }
        }
        TestStrings.install()
    }

    @Test
    fun aFreeDayShowsTheNextClassInATile() {
        TestStrings.install()
        val a = load("free.json")
        val f = face(a)
        assertEquals(a.card!!.upcoming!!.title, f.tile?.title)
        assertNull(f.sub)
        assertNull(f.leg)
    }

    @Test
    fun signedOutAndNothingYet() {
        TestStrings.install()
        assertEquals("terminus", Face.of(false, Mode.Timetable, null, null, null, 0) { "" }.headline)
        val loading = Face.of(true, Mode.Timetable, null, null, null, 0) { "" }
        assertEquals("Loading…", loading.headline)
        assertEquals("Tap to refresh", loading.sub)
    }

    @Test
    fun shapeFollowsTheSize() {
        assertEquals(WidgetShape.BAR, WidgetShape.of(340f, 100f))
        assertEquals(WidgetShape.BAR, WidgetShape.of(180f, 110f))
        assertEquals(WidgetShape.SQUARE, WidgetShape.of(170f, 170f))
        assertEquals(WidgetShape.TRIP, WidgetShape.of(340f, 210f))
        assertEquals(WidgetShape.DAY, WidgetShape.of(340f, 420f))
        assertEquals(WidgetShape.SQUARE, WidgetShape.of(170f, 420f))
    }

    @Test
    fun theSkyIsRedrawnWhenItsHourChanges() {
        assertEquals(390, minutesToNextPhase(0))
        assertEquals(1, minutesToNextPhase(389))
        assertEquals(120, minutesToNextPhase(390))
        assertEquals(55, minutesToNextPhase(1125))
        assertEquals(24 * 60 - 1180 + 390, minutesToNextPhase(1180))
        val sgt = ZoneId.of("Asia/Singapore")
        val at = Instant.parse("2026-10-08T22:29:30Z").toEpochMilli()
        assertEquals(Instant.parse("2026-10-08T22:30:00Z").toEpochMilli(), nextPhaseAt(at, sgt))
    }

    @Test
    fun aRetryDoesNotBringLiveBackBeforeItIsAnswered() {
        TestStrings.install()
        val place = load("place.json")
        assertEquals(true, face(place).road.bus?.live)
        assertEquals(true, face(place).pill?.good)
        val failed = place.copy(refreshFailed = true)
        for (error in listOf(null, UPDATING, "Offline")) {
            val f = face(failed, error = error)
            assertNull("$error", f.pill)
            assertEquals("$error", false, f.road.bus?.live)
            assertEquals("$error: the times stay", face(place).headline to face(place).leg, f.headline to f.leg)
            assertFalse("$error", f.dim)
        }
        val riding = load("assumed-riding.json")
        assertEquals(true, face(riding).road.bus?.live)
        assertEquals(false, face(riding, error = "Offline").road.bus?.live)
        assertEquals(face(riding).headline, face(riding, error = "Offline").headline)
    }

    @Test
    fun aTripThatIsAllWalkingLeadsWithTheWalk() {
        for ((strings, sub, words) in listOf(Triple("values", "", "Walk 27 min"), Triple("values-zh", "zh", "步行 27 分钟"))) {
            TestStrings.install(strings)
            val f = face(load("after-last-bus.json", sub))
            assertEquals(words, f.headline)
            assertEquals(load("after-last-bus.json", sub).card!!.journey!!.text.arrive, f.sub)
            assertEquals(load("after-last-bus.json", sub).card!!.journey!!.text.backup, f.leg!!.text)
        }
        TestStrings.install()
        val lesson = load("class-walk.json")
        assertEquals("Leave now", face(lesson.copy(card = lesson.card!!.copy(staleAtMs = null)), now = lesson.leaveAtMs!!).headline)
    }
}
