package sh.rcn.terminus

import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.ui.previewing
import sh.rcn.terminus.ui.reportReasons
import sh.rcn.terminus.ui.withoutLocalUndo
import sh.rcn.terminus.widget.Refresher
import sh.rcn.terminus.widget.isOld

internal fun goldenJson(name: String): JSONObject {
    val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }
    return JSONObject(File(dir, "$name.json").readText())
}

internal fun golden(name: String): NextAnswer = NextAnswer.parse(goldenJson(name))

class AnswerTest {
    init {
        TestStrings.install()
    }

    private fun ms(iso: String) = Instant.parse(iso).toEpochMilli()

    private fun everyGolden(): List<Pair<String, JSONObject>> {
        val dir = listOf("../../../fixtures/answers", "../../fixtures/answers").map(::File).first { it.isDirectory }
        return listOf(dir, File(dir, "zh")).flatMap { d ->
            d.listFiles { f -> f.extension == "json" }
                .orEmpty()
                .sortedBy { it.name }
                .map { f ->
                    (if (d == dir) f.nameWithoutExtension else "zh/${f.nameWithoutExtension}") to JSONObject(f.readText())
                }
        }
    }

    private fun hasCjk(s: String) = s.any { Character.UnicodeScript.of(it.code) == Character.UnicodeScript.HAN }

    @Test
    fun everyGoldenAnswerParses() {
        val all = everyGolden()
        assertTrue("found the goldens", all.size >= 40)
        for ((name, json) in all) {
            val zh = name.startsWith("zh/")
            when {
                json.has("stops") -> assertTrue(name, parseNearby(json).isNotEmpty())
                json.has("items") -> assertTrue(name, DayPlan.parse(json).items.isNotEmpty())
                else -> {
                    val a = NextAnswer.parse(json)
                    assertNotNull("$name has a card", a.card)
                    val card = a.card!!
                    val sent = json.getJSONObject("card")
                    for ((key, got) in
                        listOf(
                            "journey" to card.journey,
                            "ride" to card.ride,
                            "upcoming" to card.upcoming,
                            "walkTo" to card.walkTo,
                        )) {
                        if (sent.has(key) && !sent.isNull(key)) assertNotNull("$name: card.$key", got)
                    }
                    sent.optJSONObject("journey")?.optJSONObject("change")?.let {
                        assertNotNull("$name: journey.change", card.journey?.change)
                    }
                    sent.optJSONObject("ride")?.optJSONObject("change")?.let { assertNotNull("$name: ride.change", card.ride?.change) }
                    assertEquals("$name: card.actions", sent.optJSONArray("actions")?.length() ?: 0, card.actions.size)
                    if (zh) assertTrue("$name is in Chinese: ${a.label}", hasCjk(a.label) || hasCjk(a.detail))
                }
            }
        }
    }

    @Test
    fun aReplyOfTheWrongShapeIsAParseErrorNotOffline() {
        assertThrows(ParseError::class.java) { parseNearby(JSONObject("""{"stops":[{"board":[]}]}""")) }
        assertThrows(ParseError::class.java) { Campus.parse(JSONObject("{}")) }
        assertThrows(ParseError::class.java) { DayPlan.parse(JSONObject("""{"items":[1]}""")) }
        assertThrows(ParseError::class.java) { ImportResult.parse(JSONObject("{}")) }
        assertThrows(ParseError::class.java) { NextAnswer.parse(JSONObject("""{"detail":"no label"}""")) }
    }

    @Test
    fun waitingForABusWithNoTimeToLeaveByNamesTheBus() {
        val a = golden("home-headway")
        assertNull(a.leaveAtMs)
        assertEquals("R1 at ~09:06", a.leaveHeadline(0))
        assertEquals("R1 at ~09:06", JourneyText.leaveIn(a, a.card!!.journey!!, 0))
    }

    @Test
    fun classCardLinesComeFromTheServer() {
        val a = golden("class-bus")
        assertTrue(a.isClassPlan)
        assertEquals("Catch the ~09:42 R2 at PGP", a.catchHow)
        assertEquals("Arrive ~09:51 · 9 min early", a.catchArrive)
        assertEquals("Or go now: R2 at 09:06 · arrive 09:15", a.goNowLine)
        assertEquals("Crowding: medium", a.card?.crowd)
        val at = a.leaveAtMs!!
        assertEquals("Leave by ~09:36", a.leaveHeadline(at - 1))
        assertEquals("Leave now", a.leaveHeadline(at))
    }

    @Test
    fun crowdIsShownOnceWhenTheDetailSaysIt() {
        val a = golden("place")
        assertTrue(a.detail.contains("crowding: high"))
        assertEquals(null, a.crowdText)
    }

    @Test
    fun lateClassIsLate() {
        val a = golden("class-late")
        assertTrue(a.leaveLate)
        assertEquals("Arrive 09:15 · ~11 min late", a.catchArrive)
    }

    @Test
    fun aDayWithoutClassesIsFreeWithNoBus() {
        val a = golden("free")
        assertTrue(a.isFree)
        assertEquals("No classes today", a.label)
        assertNull(a.departsAtMs)
        assertEquals("No classes", a.card!!.glance)
    }

    @Test
    fun theNextClassComesWithItsOwnCard() {
        val u = golden("rest").card?.upcoming
        assertEquals(Upcoming("Today", "CS2030 at 13:00", "At COM 3", null), u)
        assertEquals("CS2030，10:00 开始", golden("zh/free").card?.upcoming?.title)
        assertNull(golden("class-bus").card?.upcoming)
    }

    @Test
    fun aBusGoneWithNothingKnownSaysSoNotLeaveNow() {
        val card = golden("bus-gone").card!!
        assertTrue(card.gone)
        assertTrue(card.line!!.startsWith("The 09:06 has left"))
        assertFalse(golden("class-late").card!!.gone)
    }

    @Test
    fun staleFollowsTheServer() {
        val a = golden("class-bus")
        val at = a.card!!.staleAtMs!!
        assertFalse(isOld(a, at - 1))
        assertTrue(isOld(a, at))
    }

    @Test
    fun onlyAnAnswerWithNoCardIsOldWithoutStaleAt() {
        val old = NextAnswer.parse(JSONObject("""{"label":"D2 · 4 min","departsAt":"2026-08-27T01:04:00Z","mode":"trip"}"""))
        assertNull(old.card)
        assertTrue(isOld(old, ms("2026-08-27T01:00:00Z")))
        for (kind in listOf("setup", "rest", "free", "trip")) {
            val a = NextAnswer.parse(JSONObject("""{"label":"x","mode":"free","card":{"kind":"$kind","staleAt":null}}"""))
            assertFalse(kind, isOld(a, ms("2030-01-01T00:00:00Z")))
        }
    }

    @Test
    fun aModeAndCardKindTheAppDoesNotKnowAreStillRead() {
        val a = NextAnswer.parse(JSONObject("""{"label":"D2 · 4 min","mode":"nearby","card":{"kind":"nearby","staleAt":null}}"""))
        assertEquals("D2 · 4 min", a.label)
        assertEquals("nearby", a.card?.kind)
        assertNull(a.destLabel)
        assertFalse(isOld(a, ms("2030-01-01T00:00:00Z")))
    }

    @Test
    fun anOfflineRedrawKeepsTheAnswersOwnMoments() {
        val a = golden("class-bus")
        val fetched = ms(a.asOf)
        val card = a.card!!
        val first = listOfNotNull(card.nextChangeAtMs, card.staleAtMs, a.leaveAtMs).filter { it > fetched }.min()
        assertEquals(first, Refresher.redrawAt(a, fetched))
        a.leaveAtMs?.let { leave -> assertTrue(Refresher.redrawAt(a, leave - 1)!! <= leave) }
        assertNull(Refresher.redrawAt(a, listOfNotNull(card.nextChangeAtMs, card.staleAtMs, a.leaveAtMs).max()))
        val r = golden("riding")
        val ride = r.card!!.ride!!
        assertTrue(Refresher.redrawAt(r, ride.boardMs)!! <= RideStyle.nextRedrawAt(ride, ride.boardMs)!!)
    }

    @Test
    fun refreshWaitsForTheNextChangeButNotTooSoon() {
        val a = golden("class-bus")
        val fetched = ms(a.asOf)
        assertEquals(a.card!!.nextChangeAtMs, Refresher.nextRefreshAt(a, fetched, fetched))
        val change = a.card.nextChangeAtMs!!
        assertEquals(change - 5_000 + 15_000, Refresher.nextRefreshAt(a, fetched, change - 5_000))
        assertEquals(a.refreshAtMs, Refresher.nextRefreshAt(a, fetched, fetched, widget = false))
    }

    @Test
    fun onlyTheServersMomentsWakeThePhone() {
        val a = golden("class-bus")
        val fetched = ms(a.asOf)
        val change = a.card!!.nextChangeAtMs!!
        val plan = a.refreshAtMs!!
        assertTrue("the card changes before the plan does", change < plan)
        assertEquals(change to null, Refresher.refreshAlarms(a, fetched, fetched, widget = true, notifying = false))
        assertEquals(null to plan, Refresher.refreshAlarms(a, fetched, fetched, widget = false, notifying = true))
        assertEquals(change to plan, Refresher.refreshAlarms(a, fetched, fetched, widget = true, notifying = true))
        assertEquals(null to plan, Refresher.refreshAlarms(a, fetched, change + 1, widget = true, notifying = true))
    }

    @Test
    fun theFallbackCountsFromWhenTheAnswerCameNotItsAsOf() {
        val a = golden("class-bus")
        val card = a.card!!
        val fetched = listOfNotNull(a.refreshAtMs, card.nextChangeAtMs, card.staleAtMs).max() + 60_000
        assertTrue(fetched > ms(a.asOf))
        assertEquals(fetched + 15 * 60_000L, Refresher.nextRefreshAt(a, fetched, fetched))
        assertEquals(fetched + 15 * 60_000L, Refresher.nextRefreshAt(a, fetched, fetched, widget = false))
    }

    @Test
    fun refreshDoesNotChaseTheLeaveTimeOrTheRidesStops() {
        val a = golden("class-bus")
        val now = ms("2026-08-27T01:10:00Z")
        assertEquals(a.refreshAtMs, Refresher.nextRefreshAt(a, ms(a.asOf), now))
        assertEquals(a.leaveAtMs, Refresher.redrawAt(a, now))
        val r = golden("riding")
        val ride = r.card!!.ride!!
        assertEquals(r.refreshAtMs, Refresher.nextRefreshAt(r, ms(r.asOf), ride.boardMs))
        assertEquals(RideStyle.nextRedrawAt(ride, ride.boardMs), Refresher.redrawAt(r, ride.boardMs))
    }

    @Test
    fun theFloorLeavesTheNetworkAloneWhileOnTrack() {
        val a = golden("rest")
        val now = ms(a.asOf)
        val alarm = a.card!!.nextChangeAtMs!!
        assertTrue(Refresher.onTrack(a, null, alarm, now))
        assertFalse(Refresher.onTrack(a, "Offline", alarm, now))
        assertFalse(Refresher.onTrack(a, null, now - 1, now))
        assertFalse(Refresher.onTrack(a, null, alarm + 60_000, a.card.staleAtMs!!))
        assertFalse(Refresher.onTrack(null, null, alarm, now))
    }

    @Test
    fun aBrokenPartOfTheCardIsLeftOutAndTheRestStands() {
        val json = goldenJson("class-room")
        val card = json.getJSONObject("card")
        card.getJSONArray("actions").getJSONObject(0).remove("label")
        card.getJSONArray("actions").put("not an action")
        card.getJSONObject("walkTo").put("lat", "north")
        card.put(
            "ride",
            JSONObject("""{"svc":"R2","stops":[{"name":"PGP"},7],"board":"2026-08-27T01:42:00Z","arrive":"2026-08-27T01:53:00Z"}"""),
        )
        card.put("upcoming", JSONObject().put("when", "Today"))
        card.getJSONObject("journey").put("bus", JSONObject().put("color", "#34a853"))
        json.put("detail", JSONObject.NULL).put("asOf", JSONObject.NULL)
        val a = NextAnswer.parse(json)
        val c = a.card!!
        assertEquals(listOf("away"), c.actions.map { it.id })
        assertNull(c.walkTo)
        assertNull(c.ride)
        assertNull(c.upcoming)
        assertNull(c.journey)
        assertEquals("", a.detail)
        assertEquals("", a.asOf)
        val whole = golden("class-room")
        assertNotNull(c.leaveBy)
        assertEquals(whole.card!!.leaveBy, c.leaveBy)
        assertEquals(whole.catchHow, a.catchHow)
        assertEquals(whole.card.staleAtMs, c.staleAtMs)
        assertEquals(whole.destLabel, a.destLabel)
        assertEquals(whole.leaveAtMs, a.leaveAtMs)
    }

    @Test
    fun nullTextInTheJourneyIsNotTheWordNull() {
        val json = goldenJson("class-bus")
        val journey = json.getJSONObject("card").getJSONObject("journey")
        journey.put("title", JSONObject.NULL).put("place", JSONObject.NULL).put("toStop", JSONObject.NULL)
        journey.getJSONObject("backup").put("stop", JSONObject.NULL).put("board", JSONObject.NULL)
        json.getJSONObject("card").put("upcoming", JSONObject("""{"when":null,"title":"CS2030 at 13:00","where":null,"off":null}"""))
        val c = NextAnswer.parse(json).card!!
        assertEquals("", c.journey!!.text.title)
        assertEquals("", c.journey.text.place)
        assertEquals("", c.journey.toStop)
        assertEquals("", c.journey.backup!!.stop)
        assertEquals("", c.journey.backup.board)
        assertEquals(Upcoming("", "CS2030 at 13:00", "", null), c.upcoming)
    }

    @Test
    fun theHeadlineAndHeadingAreTheServers() {
        val bus = golden("class-bus")
        assertEquals("R2 · 09:06", bus.title)
        assertEquals("Next class · GEA1000 @ UTown", bus.card!!.heading)
        val scheduled = golden("scheduled")
        assertEquals("A1 · ~09:11", scheduled.title)
        assertEquals("Going to KR MRT", scheduled.card!!.heading)
        assertEquals("A1 · 约 09:11", golden("zh/scheduled").title)
        val none = golden("no-timetable")
        assertEquals("No timetable yet", none.title)
        assertNull(none.card!!.heading)
    }

    @Test
    fun theReminderIsWhenTheServerSays() {
        val a = golden("class-bus")
        assertEquals(a.leaveAtMs!! - 5 * 60_000, a.card!!.remindAtMs)
        assertNull(golden("class-late").card!!.remindAtMs)
        assertNull(golden("riding").card!!.remindAtMs)
        assertNull(golden("place").card!!.remindAtMs)
    }

    @Test
    fun theJourneyIsWordedByTheServer() {
        val j = golden("class-bus").card!!.journey!!
        assertEquals("To GEA1000 @ UTown · starts 10:00", j.text.title)
        assertEquals("by ~09:36", j.text.by)
        assertEquals("5 min walk", j.text.walk)
        assertEquals("Arrive ~09:51 · 9 min early", j.text.arrive)
    }

    @Test
    fun onTheBusTheRideComesWithIt() {
        val a = golden("riding")
        val c = a.card!!
        assertEquals("riding", c.phase)
        assertEquals("On the R2", c.title)
        assertNull(c.journey)
        val ride = c.ride!!
        assertEquals("R2", ride.svc)
        assertEquals("PGP", ride.stops.first())
        assertEquals("UTown", ride.stops.last())
        assertTrue(ride.arriveMs > ride.boardMs)
        assertEquals("Next: Opp HSSML · 6 stops to go", ride.nextText(ride.boardMs))
    }

    @Test
    fun aTripThatChangesBusesCarriesTheSecondBus() {
        val j = golden("change-class").card!!.journey!!
        assertEquals("K", j.bus!!.svc)
        assertEquals("14 min ride · change at Kent Vale to the 09:42 P · 14 min ride", j.text.ride)
        val c = j.change!!
        assertEquals("Kent Vale", c.from)
        assertEquals("P", c.bus.svc)
        assertEquals(ms("2026-08-27T01:42:00Z"), c.boardAtMs)
        assertEquals("14 min ride · off at Kent Vale", c.firstRideText)
        assertEquals("Change at Kent Vale · 5 min wait", c.changeText)
        assertNull(golden("class-bus").card!!.journey!!.change)
    }

    @Test
    fun onTheFirstBusTheSecondIsSaidNearTheChange() {
        val ride = golden("change-riding").card!!.ride!!
        assertEquals("R2", ride.svc)
        assertEquals("Kent Vale", ride.stops.last())
        val change = ride.change!!
        assertEquals("P", change.svc)
        assertEquals("Then P at 09:42 from Kent Vale", change.text)
        assertFalse(ride.nextText(ride.boardMs).contains("Then P"))
        assertEquals("Getting off at Kent Vale · Then P at 09:42 from Kent Vale", ride.nextText(ride.arriveMs))
        assertEquals("Getting off at Kent Vale", ride.nextText(ride.arriveMs, withChange = false))
    }

    @Test
    fun aClassToARoomWalksOnFromItsStop() {
        val a = golden("class-room")
        assertTrue(a.isClassPlan)
        val j = a.card!!.journey!!
        assertEquals("2 min", j.walkEnd)
        assertEquals("~09:51", j.arriveStop)
        assertEquals("~09:53", j.arrive)
        assertEquals(listOf("skipped", "away"), a.card.actions.map { it.id })
        assertEquals("PGP", a.card.walkTo!!.name)
    }

    @Test
    fun versionsCompareNumerically() {
        assertTrue(isNewer("1.0.10", "1.0.9"))
        assertFalse(isNewer("1.3.5", "1.3.5"))
        assertFalse(isNewer("1.2", "1.10"))
        assertTrue(isNewer("2.0.0-beta", "1.3.10"))
        assertTrue(isNewer("2.0.0", "2.0.0-beta"))
        assertTrue(isNewer("2.0.0-beta.2", "2.0.0-beta"))
        assertFalse(isNewer("2.0.0-beta", "2.0.0"))
        assertFalse(isNewer("2.0.0-beta", "2.0.0-beta"))
    }

    @Test
    fun `the server's errors are shown as sentences`() {
        assertEquals("Not a valid NUSMods share link.", ApiError(400, "not a valid NUSMods share link").message)
        assertEquals(
            "Nothing imported: no stop. Your timetable was not changed.",
            sentence("Nothing imported: no stop. Your timetable was not changed."),
        )
        assertEquals("terminus is busy, try again in a minute.", sentence("terminus is busy, try again in a minute"))
    }

    @Test
    fun theJourneyComesFromTheServer() {
        val j = golden("class-bus").card!!.journey!!
        assertEquals("R2", j.bus!!.svc)
        assertEquals(0xFF34A853, j.bus.color)
        assertEquals("PGP", j.bus.stop)
        assertEquals("~09:36", j.leave)
        assertEquals("5 min", j.walk)
        assertEquals("UTown", j.toStop)
        assertEquals("9 min early", j.slack)
        assertEquals(ms("2026-08-27T01:42:00Z"), j.boardAtMs)
        assertEquals("09:06", j.backup?.board)
    }

    @Test
    fun onFootTheJourneyIsTheWalkAlone() {
        val c = golden("class-walk")
        val j = c.card!!.journey!!
        assertNull(j.bus)
        assertNull(j.boardAtMs)
        assertNull(j.text.ride)
        assertEquals("09:53", j.leave)
        assertEquals("3 min", j.walk)
        assertEquals("09:57", j.arrive)
        assertEquals("3 min early", j.slack)
        assertEquals("CS2030", j.text.place)
        assertNull(JourneyText.busIn(j, 0))
        assertEquals("D1 would be 13 min", j.text.backup)
        val h = golden("heat-walk")
        val home = h.card!!.journey!!
        assertNull(home.leave)
        assertEquals("13 min", home.walk)
        assertEquals("Leave now", JourneyText.leaveIn(h, home, ms("2026-08-27T01:00:00Z")))
        assertEquals("D2 would be 16 min", home.text.backup)
    }

    @Test
    fun theJourneyCountsDownToLeaving() {
        val a = golden("place")
        val j = a.card!!.journey!!
        val at = a.leaveAtMs!!
        assertEquals("Leave in 5 min", JourneyText.leaveIn(a, j, at - 5 * 60_000 + 10_000))
        assertEquals("Leave in 1 min 5 s", JourneyText.leaveIn(a, j, at - 65_000))
        assertEquals("Leave in 45 s", JourneyText.leaveIn(a, j, at - 45_000))
        assertEquals("Leave now", JourneyText.leaveIn(a, j, at))
        assertEquals("5 min", JourneyText.leaveTime(a, j, at - 5 * 60_000 + 10_000))
        assertEquals("1 min 5 s", JourneyText.leaveTime(a, j, at - 65_000))
        assertEquals("45 s", JourneyText.leaveTime(a, j, at - 45_000))
        assertNull(JourneyText.leaveTime(a, j, at))
        assertEquals("by 09:03", JourneyText.by(a, j, at - 45_000))
        assertNull(JourneyText.by(a, j, at))
        assertEquals("Or D2 at 09:14 from PGP", j.text.backup)
        assertEquals("Arrive 09:10", j.text.arrive)
    }

    @Test
    fun aRoomJourneyWalksOnFromItsStop() {
        val j = golden("room").card!!.journey!!
        assertEquals("IT", j.toStop)
        assertEquals("LT3", j.text.place)
        assertEquals("1 min", j.walkEnd)
        assertEquals("09:12", j.arriveStop)
        assertEquals("09:13", j.arrive)
        val p = golden("place").card!!.journey!!
        assertNull(p.walkEnd)
        assertEquals(p.arrive, p.arriveStop)
    }

    @Test
    fun anUnknownPhaseAndQualityAreNeitherATripNorLive() {
        val json = goldenJson("class-bus").put("quality", "predicted")
        json.getJSONObject("card").put("phase", "boarding")
        val a = NextAnswer.parse(json)
        assertEquals("boarding", a.card?.phase)
        assertEquals("predicted", a.quality)
        assertEquals("Leave by ~09:36", a.leaveHeadline(0))
        assertFalse(a.card?.phase in LiveService.TRIP_PHASES)
        val utown = sh.rcn.terminus.widget.Mode.To(Destinations.Dest("place:utown", "UTown"))
        val now = a.leaveAtMs!!
        assertEquals(utown, sh.rcn.terminus.widget.WidgetModes.effective(utown, now - 10 * 60_000, a, rowShown = true, now = now))
        assertEquals(Spoken.eta(300, "unknown"), Spoken.eta(300, a.quality))
        assertFalse(Spoken.eta(300, a.quality)!!.contains("live"))
    }

    @Test
    fun theCardsUndoHidesOnlyForTheTripInTheUndoBar() {
        val a = golden("skipped-undo")
        val trip = a.card!!.actions.single { it.id == "reset" }.trip
        assertEquals(listOf("reset"), withoutLocalUndo(a, emptySet())!!.card!!.actions.map { it.id })
        assertEquals(listOf("reset"), withoutLocalUndo(a, setOf("another:trip"))!!.card!!.actions.map { it.id })
        assertTrue(withoutLocalUndo(a, setOf(trip))!!.card!!.actions.isEmpty())
        assertNull(withoutLocalUndo(null, setOf(trip)))
    }

    @Test
    fun theComparisonKeepsTheDistinctGoNowBusAndDoesNotRepeatTheSameBackup() {
        val place = golden("place")
        assertNotNull(place.card!!.journey!!.text.backup)
        assertNull(KeptCard.comparisonBackup(place))
        assertNull(KeptCard.comparisonBackup(golden("before-first-bus")))
        val lesson = golden("class-bus")
        assertEquals("Or go now: R2 at 09:06 from PGP", KeptCard.comparisonBackup(lesson))
        val first = lesson.card!!.alternatives.first().times!!
        assertTrue(first.earlier)
        assertEquals("~09:32", first.leave)
        assertEquals("~09:38", first.bus.board)
        assertEquals("~09:47", first.arrive)
        assertEquals("13 min early", first.slack)
        assertEquals("off at TCOMS · 4 min walk", golden("cross-road").card!!.alternatives.single().times!!.onward)
        assertTrue(golden("zh/cross-road").card!!.alternatives.single().times!!.onward!!.contains("步行"))
    }

    @Test
    fun theJourneyBadgeDescribesTheSelectedBus() {
        for (lang in listOf("", "zh/")) {
            assertEquals(R.string.journey_live, golden(lang + "place").journeyStatus())
            assertEquals(R.string.journey_estimated, golden(lang + "class-bus").journeyStatus())
            assertEquals(R.string.journey_estimated, golden(lang + "scheduled").journeyStatus())
            assertEquals(R.string.journey_stale, golden(lang + "stale").journeyStatus())
            assertEquals(R.string.journey_stale, golden(lang + "plan-kept").journeyStatus())
            assertEquals(R.string.journey_stale, golden(lang + "place").copy(refreshFailed = true).journeyStatus())
            assertEquals(R.string.no_live_data, golden(lang + "feed-down").journeyStatus())
            assertNull(golden(lang + "class-walk").journeyStatus())
        }
    }

    @Test
    fun aBackupWithoutRowsIsAvailableOnlyWhileTheCardIsCurrent() {
        val waiting = golden("home-headway")
        assertEquals("Or D2 at ~09:06 from UTown", KeptCard.comparisonBackup(waiting))
        for (name in listOf("class-bus", "before-first-bus", "home-headway")) assertNull(
            name,
            KeptCard.comparisonBackup(KeptCard.aged(golden(name))),
        )
    }

    @Test
    fun walkingExplanationsAreNotBusChoices() {
        for (name in listOf("class-walk", "heat-walk", "after-last-bus")) {
            val a = golden(name)
            assertNotNull(a.card!!.journey!!.text.backup)
            assertNull(KeptCard.comparisonBackup(a))
        }
    }

    @Test
    fun theSameBusDoesNotComeBackAsABackupWhenItsLeaveTimePasses() {
        val answer = golden("room").copy(refreshFailed = true)
        val at = answer.card!!.alternatives.single().leaveAtMs
        assertFalse(KeptCard.old(answer, at))
        assertTrue(KeptCard.alternatives(answer, at).isEmpty())
        assertNull(KeptCard.comparisonBackup(answer))
    }

    @Test
    fun aPreparedJourneyIsOnlyShownForItsOwnChoiceBeforeLeaveTime() {
        val json = goldenJson("class-bus")
        val card = json.getJSONObject("card")
        val step = card.getJSONObject("step")
        val row = card.getJSONArray("alternatives").getJSONObject(1)
        val journey = JSONObject(card.getJSONObject("journey").toString())
        val times = row.getJSONObject("times")
        journey.put("bus", times.getJSONObject("bus")).put("boardAt", step.getJSONObject("later").getString("board"))
        journey.put("leave", times.getString("leave")).put("arrive", times.getString("arrive"))
        val preview = JSONObject().put("leaveAt", row.getString("leaveAt")).put("late", true).put("journey", journey).put("stale", true)
        step.put("previews", JSONObject().put("later", preview).put("earlier", JSONObject()).put("recommended", preview))
        val answer = NextAnswer.parse(json)
        val choices = answer.card!!.step!!
        val at = ms(row.getString("leaveAt"))
        assertNull(choices.previewFor(choices.earlier, at - 1))
        assertNull(choices.previewFor(null, at - 1))
        assertNull(choices.previewFor(choices.later, at))
        val chosen = choices.previewFor(choices.later, at - 1)!!
        assertEquals(chosen, choices.copy(moved = true).previewFor(null, at - 1))
        val displayed = answer.previewing(chosen)
        assertEquals(at, displayed.leaveAtMs)
        assertTrue(displayed.leaveLate)
        assertEquals(R.string.journey_stale, displayed.journeyStatus())
        assertEquals("D2", displayed.card!!.journey!!.bus!!.svc)
        assertEquals("R2", answer.card.journey!!.bus!!.svc)
        assertFalse(answer.leaveLate)
        assertNull(golden("class-bus").card!!.step!!.laterPreview)
    }

    @Test
    fun theStableListReplacesAdjacentDeparturesAndKeepsItsOwnTargetsAndDeadlines() {
        val json = goldenJson("class-bus")
        val card = json.getJSONObject("card")
        val step = card.getJSONObject("step")
        val rows = card.getJSONArray("alternatives")
        val row = rows.getJSONObject(1)
        val journey = JSONObject(card.getJSONObject("journey").toString())
        val times = row.getJSONObject("times")
        val target = step.remove("later") as JSONObject
        journey.put("bus", times.getJSONObject("bus")).put("boardAt", target.getString("board"))
        journey.put("leave", times.getString("leave")).put("arrive", times.getString("arrive"))
        val preview = JSONObject().put("leaveAt", row.getString("leaveAt")).put("late", true).put("journey", journey)
        card.put("alternatives", org.json.JSONArray().put(rows.getJSONObject(0)))
        step.put("options", org.json.JSONArray().put(row.put("target", target).put("preview", preview)).put(JSONObject()))
        val answer = NextAnswer.parse(json)
        val choices = answer.card!!.step!!
        val at = ms(row.getString("leaveAt"))
        val extra = KeptCard.alternatives(answer, at - 1).single()
        val to = choices.targetFor(extra)
        assertEquals(StepTarget.parse(target), to)
        assertEquals(at, choices.previewFor(to, at - 1)!!.leaveAtMs)
        assertNull(choices.previewFor(to, at))
        assertTrue(KeptCard.alternatives(answer, at).isEmpty())
        assertEquals(listOf(extra), answer.card.alternatives)
    }

    @Test
    fun aCachedAlternativeWithoutColumnsStillHasItsDescription() {
        val json = goldenJson("place")
        val row = json.getJSONObject("card").getJSONArray("alternatives").getJSONObject(0)
        row.remove("times")
        val answer = NextAnswer.parse(json)
        assertNull(answer.card!!.alternatives.single().times)
        assertEquals("D2 09:14 at PGP", answer.card.alternatives.single().route)
        assertNotNull(KeptCard.comparisonBackup(answer))
    }

    @Test
    fun comparisonRowsExpireIndependentlyEvenAfterAFailedRefresh() {
        val answer = golden("class-bus").copy(refreshFailed = true)
        val first = parseInstant("2026-08-27T01:32:40Z")!!
        assertEquals(2, KeptCard.alternatives(answer, first - 1).size)
        assertEquals(listOf("Leave later · ~09:44"), KeptCard.alternatives(answer, first).map { it.leave })
        assertTrue(KeptCard.alternatives(answer, first + 720_000).isEmpty())
        assertEquals(2, answer.card!!.alternatives.size)
    }

    @Test
    fun comparisonTargetsFollowDirectionAndResetAtTheRecommendation() {
        val json = goldenJson("class-bus")
        val card = json.getJSONObject("card")
        val rows = card.getJSONArray("alternatives")
        val step = card.getJSONObject("step")
        step.put("moved", true)
        rows.getJSONObject(0).getJSONObject("times").put("recommended", true)
        val parsed = NextAnswer.parse(json).card!!
        val choice = parsed.step!!
        assertTrue(parsed.alternatives.first().times!!.recommended)
        assertFalse(parsed.alternatives.last().times!!.recommended)
        assertEquals(choice.earlier, choice.targetFor(parsed.alternatives.first()))
        assertEquals(choice.later, choice.targetFor(parsed.alternatives.last()))
        assertNull(choice.targetFor(parsed.alternatives.first().copy(times = null)))
        assertNull(choice.copy(later = null).targetFor(parsed.alternatives.last()))
    }

    @Test
    fun comparesBusesWithoutChangingTheCard() {
        val rows = golden("class-bus").card!!.alternatives
        assertEquals(listOf("Leave earlier · ~09:32", "Leave later · ~09:44"), rows.map { it.leave })
        assertEquals("Arrive ~09:59 · 1 min early", rows.last().arrive)
        assertEquals("早点出发 · 约 09:32", golden("zh/class-bus").card!!.alternatives.first().leave)
        assertTrue(golden("riding").card!!.alternatives.isEmpty())
        val old = NextAnswer.parse(JSONObject("""{"label":"D2","detail":"","mode":"trip","card":{"step":{"trip":"4:600:UTOWN"}}}"""))
        assertTrue(old.card!!.alternatives.isEmpty())
    }

    @Test
    fun theReportSheetKnowsWhenTimesAreNUSs() {
        assertTrue(golden("class-late").card!!.fromNus)
        assertFalse("a public bus's times are LTA's", golden("public-wins").card!!.fromNus)
        assertFalse("an estimate is ours", golden("scheduled").card!!.fromNus)
    }

    private fun offered(card: Card?) = reportReasons(card?.reasons).map { it.first }

    @Test
    fun `the report sheet offers the reasons that fit the card`() {
        val all = listOf("never-came", "times-off", "wrong-stop", "walk-longer", "wrong-class")
        assertEquals(all, offered(golden("class-bus").card))
        assertEquals(all - "never-came", offered(golden("riding").card))
        assertEquals(emptyList<String>(), offered(golden("rest").card))
    }

    @Test
    fun `a card from a server without reasons offers them all`() {
        val json = goldenJson("class-bus")
        json.getJSONObject("card").remove("reasons")
        val card = NextAnswer.parse(json).card
        assertNull(card?.reasons)
        assertEquals(5, offered(card).size)
    }
}
