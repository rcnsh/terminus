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
import sh.rcn.terminus.ui.BusChoice
import sh.rcn.terminus.ui.Link
import sh.rcn.terminus.ui.SaidOnce
import sh.rcn.terminus.ui.SavedTimes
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
    @Test
    fun olderCardsPreferTheDetailWithoutAnotherBus() {
        val json = goldenJson("place")
        val detail = json.getString("detail")
        json.getJSONObject("card").put("primaryDetail", detail)
        json.put("detail", "$detail · or D2 in 14 min")
        assertEquals(detail, NextAnswer.parse(json).detail)
    }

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
                            "onFoot" to card.onFoot,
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
        assertThrows(ParseError::class.java) { ImportPreview.parse(JSONObject("{}")) }
        assertThrows(ParseError::class.java) { Applied.parse(JSONObject("{}"), null) }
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
        assertEquals("No campus trips today", a.label)
        assertNull(a.departsAtMs)
        assertEquals("No trips", a.card!!.glance)
        assertNull(a.card.choose)
    }

    @Test
    fun aClassWithNoStopComesWithTheChoiceToOpen() {
        val lesson = Lesson("HSI1000", "E-Hybrid_B", 4, 660, 780)
        val a = golden("needs-stop")
        assertTrue(a.isFree)
        assertEquals(listOf("Thu · 11:00", "HSI1000 needs a stop"), listOf(a.card!!.heading, a.label))
        assertEquals(ChooseStop("Choose a stop", lesson), a.card.choose)
        assertEquals(ChooseStop("选择车站", lesson), golden("zh/needs-stop").card!!.choose)
        val row = DayPlan.parse(goldenJson("day-needs-stop")).items.single { it.kind == "lesson" }
        assertEquals(listOf("HSI1000", "Needs a stop", "later"), listOf(row.title, row.line, row.status))
        assertEquals(lesson, row.choose?.lesson)
        assertFalse(row.removable)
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
        assertNull(Refresher.redrawAt(a, listOfNotNull(card.nextChangeAtMs, card.staleAtMs, a.leaveAtMs, card.journey?.boardAtMs).max()))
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
        json.getJSONObject("card").put("upcoming", JSONObject("""{"when":null,"title":"CS2030 at 13:00","where":null,"off":null}"""))
        val c = NextAnswer.parse(json).card!!
        assertEquals("", c.journey!!.text.title)
        assertEquals("", c.journey.text.place)
        assertEquals("", c.journey.toStop)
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
        assertEquals("Walk 13 min", JourneyText.leaveIn(h, home, ms("2026-08-27T01:00:00Z")))
        assertEquals("Leave now", JourneyText.leaveIn(c, j, c.leaveAtMs!!))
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
        assertNull(j.text.backup)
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
    fun theComparisonListsEveryBusAndSendsEachOneBackAsItCame() {
        val compare = golden("class-bus").card!!.compare!!
        assertEquals("4:600:UTOWN", compare.trip)
        assertEquals("Recommended", compare.shown.label)
        assertNull(compare.shown.to)
        assertNull(compare.choice)
        assertNull(compare.reset)
        assertFalse("nothing to undo", compare.offersReset)
        val same = compare.copy(choice = "Your choice", reset = "Use recommendation")
        assertTrue("the chosen bus is the recommended one", same.offersReset)
        assertTrue("the recommended bus has left", same.chosen().offersReset)
        val another = same.copy(rows = same.rows.map { it.copy(recommended = !it.selected) })
        assertFalse("the recommended row does it", another.offersReset)
        assertEquals(golden("class-bus").card!!.journey, compare.shown.journey)
        val at = compare.rows.indexOf(compare.shown)
        val sent = goldenJson("class-bus").getJSONObject("card").getJSONObject("compare").getJSONArray("rows").getJSONObject(at + 1)
        val later = compare.rows[at + 1]
        assertEquals("Later", later.label)
        assertEquals(sent.getJSONObject("to").toString(), JSONObject(later.to!!.json).toString())
        assertEquals("~09:44", later.journey.leave)
        assertEquals("~09:50", later.journey.bus!!.board)
        assertEquals("1 min early", later.journey.slack)
        assertEquals("较早", golden("zh/class-bus").card!!.compare!!.rows.first().label)
        assertTrue(golden("cross-road").card!!.compare!!.rows.any { it.onward == "off at TCOMS · 4 min walk" })
        assertTrue(golden("zh/cross-road").card!!.compare!!.rows.any { it.onward?.contains("步行") == true })
        assertNull(golden("riding").card!!.compare)
        assertNull(golden("home").card!!.compare)
    }

    @Test
    fun onlyAWalkSaysWhyUnderTheJourney() {
        for (name in listOf("class-bus", "place", "before-first-bus", "home-headway", "walk-level")) {
            assertNull(name, golden(name).card!!.journey!!.text.backup)
        }
        assertNull(golden("home-headway").card!!.compare)
        for (name in listOf("class-bus", "before-first-bus")) assertNull(name, KeptCard.aged(golden(name), 0).card!!.compare)
        for (name in listOf("class-walk", "heat-walk", "after-last-bus")) {
            assertNotNull(name, golden(name).card!!.journey!!.text.backup)
            assertNull(name, golden(name).card!!.compare)
        }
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
    fun aTappedRowIsFoundAgainAfterItsTimesMove() {
        val compare = golden("class-bus").card!!.compare!!
        val tapped = compare.rows.first { !it.selected }
        val choice = BusChoice(Target.Plan, compare.trip!!, tapped.to)
        val moved = compare.copy(rows = compare.rows.map { it.copy(to = it.to?.copy(boardMs = it.to.boardMs + 90_000)) })
        assertEquals(tapped, choice.rowIn(compare))
        assertEquals(0, moved.rows.indexOf(choice.rowIn(moved)))
        assertNull("another bus of the service is not it", choice.rowIn(compare.copy(rows = compare.rows - tapped)))
        assertNull("the recommended row is the selected one", choice.copy(to = null).rowIn(compare))
    }

    private fun close(vararg seconds: Int, selected: Int? = null, recommended: Int? = null): Compare {
        val list = golden("class-bus").card!!.compare!!
        val (d2, r2) = list.rows.first { it.to?.svc == "D2" } to list.rows.first { it.to?.svc == "R2" }
        val rows = seconds.map { s ->
            val boardMs = r2.to!!.boardMs + s * 1_000
            val to = r2.to.copy(boardMs = boardMs).takeIf { s != recommended }
            r2.copy(to = to, selected = s == selected, recommended = s == recommended, journey = r2.journey.copy(boardAtMs = boardMs))
        }
        return list.copy(rows = rows + d2.copy(selected = selected == null))
    }

    @Test
    fun theNoteIsUnderTheBusTappedOrUnderNone() {
        val list = close(60, 180, 300)
        val choice = BusChoice.tapped(Target.Plan, list.trip!!, list.rows[1], list, 1)
        assertEquals(list.rows[1], choice.rowIn(list))
        val later = close(60, 225, 300)
        assertEquals("its time moved", later.rows[1], choice.rowIn(later))
        val best = close(180, 300, recommended = 180)
        assertEquals("it is the recommended one now", best.rows[0], choice.rowIn(best))
        for (left in listOf(close(300), close(60), close(60, 300), close(240, 300))) assertNull(choice.rowIn(left))
    }

    @Test
    fun withTwoBusesCloseTogetherACardWithoutAListIsTheNearerOne() {
        val answer = golden("class-bus")
        val trip = answer.card!!.compare!!.trip!!
        val list = close(180, 300, selected = 300)
        val one = BusChoice.tapped(Target.Plan, trip, list.rows[0], list, 1).copy(state = BusChoice.State.Checking(1))
        val back = BusChoice.tapped(Target.Plan, trip, null, close(180, 300, selected = 300, recommended = 180), 1)
        for ((s, isMine) in listOf(180 to true, 225 to true, 240 to false, 300 to false)) {
            val over = answer.copy(card = answer.card.copy(compare = null), busToCatch = close(s).rows[0].to)
            assertEquals("$s", if (isMine) null else L.s(R.string.compare_failed), one.judged(over).notice)
            assertEquals("$s, the way back", if (s == 300) L.s(R.string.compare_failed) else null, back.judged(over).notice)
        }
    }

    @Test
    fun aFailureEndsWithTheFirstCardThatShowsTheChoice() {
        val answer = golden("class-bus")
        val list = answer.card!!.compare!!
        val (mine, theirs) = list.rows.filter { !it.selected }
        fun shows(to: StepTarget?) = answer.copy(card = answer.card.copy(compare = list.copy(chosen = to)))
        val lost = BusChoice(Target.Plan, list.trip!!, mine.to, state = BusChoice.State.Failed())
        assertNull(lost.heard(Target.Plan, 0, shows(mine.to)).choice)
        assertEquals(lost, lost.heard(Target.Plan, 0, shows(null)).choice)
        assertEquals(lost, lost.heard(Target.Plan, 0, shows(theirs.to)).choice)
        assertEquals(lost, lost.heard(Target.SavedPlace("gym"), 0, shows(mine.to)).choice)
        val refused = lost.copy(state = BusChoice.State.Failed("That bus has gone."))
        assertEquals(refused, refused.heard(Target.Plan, 0, shows(null)).choice)
        assertNull("another choice is in force now", refused.heard(Target.Plan, 0, shows(theirs.to)).choice)
        val after = refused.copy(was = theirs.to)
        assertEquals(after, after.heard(Target.Plan, 0, shows(theirs.to)).choice)
        assertNull(after.heard(Target.Plan, 0, shows(null)).choice)
    }

    @Test
    fun aLostChoiceIsSettledByACardThatShowsItOrOneAskedForLater() {
        val answer = golden("class-bus")
        val list = answer.card!!.compare!!
        val mine = list.rows.first { !it.selected }
        fun shows(to: StepTarget?) = answer.copy(card = answer.card.copy(compare = list.copy(chosen = to)))
        val saving = BusChoice(Target.Plan, list.trip!!, mine.to)
        assertEquals("a choice still being saved is left alone", saving, saving.heard(Target.Plan, 2, shows(mine.to)).choice)
        for (state in listOf(BusChoice.State.Checking(1), BusChoice.State.Unsure(1))) {
            val choice = saving.copy(state = state)
            assertNull(choice.heard(Target.Plan, 0, shows(mine.to)).choice)
            assertEquals("it was asked for before the choice was lost", choice, choice.heard(Target.Plan, 0, shows(null)).choice)
            assertEquals(choice, choice.heard(Target.SavedPlace("gym"), 2, shows(mine.to)).choice)
            assertNull(choice.heard(Target.Plan, 2, shows(mine.to)).choice)
            assertEquals(BusChoice.State.Failed(), choice.heard(Target.Plan, 2, shows(null)).choice?.state)
        }
    }

    @Test
    fun aFailureIsSaidOnceHoweverOftenItsTimeMoves() {
        val once = SaidOnce()
        assertTrue(once.speaks("R2 at 09:42 is selected."))
        assertTrue(once.speaks("R2 at 09:42 is selected."))
        assertFalse(once.speaks("R2 at 09:43 is selected."))
        assertFalse("nor when the time moves back", once.speaks("R2 at 09:42 is selected."))
        assertFalse("nor what the snackbar has said", SaidOnce(over = true).speaks("R2 at 09:42 is selected."))
        val gone = SaidOnce()
        assertTrue(gone.speaks("R2 at 09:42 is selected."))
        gone.end()
        assertFalse(gone.speaks("R2 at 09:42 is selected."))
    }

    @Test
    fun timesAreSavedWhileOfflineAndUntilTheyAreFreshAgain() {
        val fresh = golden("class-bus")
        assertNull(SavedTimes.of(Link.Up, fresh, null, Target.Plan))
        assertEquals(SavedTimes.Offline, SavedTimes.of(Link.Down, fresh, null, Target.Plan))
        assertEquals(SavedTimes.Old, SavedTimes.of(Link.Back, fresh, null, Target.Plan))
        val failed = fresh.copy(refreshFailed = true)
        assertEquals("one failed refresh is not a lost connection", SavedTimes.Old, SavedTimes.of(Link.Up, failed, null, Target.Plan))
        assertEquals(SavedTimes.Offline, SavedTimes.of(Link.Down, failed, null, Target.Plan))
        val unsure = BusChoice(Target.Plan, fresh.card!!.compare!!.trip!!, null, state = BusChoice.State.Unsure(1))
        assertEquals(SavedTimes.Old, SavedTimes.of(Link.Up, fresh, unsure, Target.Plan))
        assertNull(SavedTimes.of(Link.Up, fresh, unsure, Target.SavedPlace("gym")))
        assertNull(SavedTimes.of(Link.Up, fresh, unsure.copy(state = BusChoice.State.Failed()), Target.Plan))
        assertEquals(Link.Down, Link.Down.fresh())
        assertEquals(Link.Up, Link.Back.fresh())
    }

    @Test
    fun rowsExpireOneByOneEvenAfterAFailedRefresh() {
        val compare = golden("class-bus").copy(refreshFailed = true).card!!.compare!!
        val first = compare.rows.first { !it.selected }
        val before = compare.open(first.leaveAtMs!! - 1)!!
        assertEquals(compare.rows, before.rows)
        assertEquals(compare.rows - first, compare.open(first.leaveAtMs)!!.rows)
        val last = compare.rows.mapNotNull { it.leaveAtMs }.max()
        assertNull(compare.open(last))
        assertNotNull("the way back stays", compare.copy(reset = "Use recommendation").open(last))
    }

    @Test
    fun aComparisonThatDoesNotSayWhichBusIsShownIsLeftOut() {
        fun parsed(change: (org.json.JSONArray) -> Unit): Compare? {
            val json = goldenJson("class-bus")
            change(json.getJSONObject("card").getJSONObject("compare").getJSONArray("rows"))
            return NextAnswer.parse(json).card!!.compare
        }
        val all = golden("class-bus").card!!.compare!!.rows
        assertNull(parsed { rows -> repeat(rows.length()) { rows.getJSONObject(it).put("selected", false) } })
        assertEquals("a broken row alone is dropped", all.drop(1), parsed { it.getJSONObject(0).remove("journey") }!!.rows)
        val old = NextAnswer.parse(JSONObject("""{"label":"D2","detail":"","mode":"trip","card":{"kind":"class"}}"""))
        assertNull(old.card!!.compare)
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
