package sh.rcn.terminus

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import sh.rcn.terminus.ui.NEARBY_OLD_MS
import sh.rcn.terminus.ui.NearbyText
import sh.rcn.terminus.ui.roadWords

class BusesTest {
    init {
        TestStrings.install()
    }

    private val arrivals =
        JSONObject(
            """
        {"stop": {"code": "YIH", "name": "Yusof Ishak House", "opposite": "YIH-OPP"},
         "board": [
          {"svc": "K", "etaS": 40, "quality": "live", "ambiguousBerth": false, "later": [{"etaS": 560, "quality": "live"}, {"etaS": 1260, "quality": "scheduled"}],
           "color": "#1e88e5", "towards": ["Central Library", "Kent Vale"], "crowd": "low", "endsAt": "2026-10-07T15:15:00.000Z"},
          {"svc": "R1", "etaS": null, "quality": "scheduled", "ambiguousBerth": false, "later": [],
           "color": null, "towards": [], "crowd": null, "endsAt": null},
          {"svc": "151", "etaS": 300, "quality": "scheduled", "ambiguousBerth": false, "paid": true, "later": [],
           "color": null, "towards": ["Kent Ridge Ter"], "crowd": "nope", "endsAt": "not a time"}
         ],
         "asOf": "2026-10-07T02:42:00.000Z", "available": true}
        """
        )

    @Test
    fun anArrivalsBoardParsesEveryNewField() {
        val b = Board.parse(arrivals)
        assertEquals("YIH", b.code)
        assertEquals("Yusof Ishak House", b.name)
        assertEquals("YIH-OPP", b.opposite)
        assertEquals("every row, not only the ones with a time", listOf("K", "R1", "151"), b.rows.map { it.svc })
        val k = b.rows[0]
        assertEquals(listOf("Central Library", "Kent Vale"), k.towards)
        assertEquals("low", k.crowd)
        assertEquals(java.time.Instant.parse("2026-10-07T15:15:00Z").toEpochMilli(), k.endsAtMs)
        assertEquals("#1e88e5", k.color)
        assertEquals(java.time.Instant.parse("2026-10-07T02:42:00Z").toEpochMilli(), b.asOfMs)
        val bus151 = b.rows[2]
        assertTrue(bus151.paid)
        assertNull("an unknown crowd word is no crowd", bus151.crowd)
        assertNull("a time it can't read is no time", bus151.endsAtMs)
    }

    @Test
    fun anOlderServersBoardStillParses() {
        val b =
            Board.parse(
                JSONObject(
                    """{"stop": {"code": "COM3", "name": "COM 3"}, "board": [{"svc": "D2", "etaS": 120, "quality": "live", "later": []}], "available": true}"""
                )
            )
        assertNull(b.opposite)
        val r = b.rows.single()
        assertEquals(emptyList<String>(), r.towards)
        assertNull(r.crowd)
        assertNull(r.endsAtMs)
        assertNull(r.color)
        assertNull(b.asOfMs)
    }

    @Test
    fun nearbyRowsCarryTheNewFields() {
        val json =
            JSONObject(
                """
            {"stops": [{"stop": {"code": "YIH", "name": "Yusof Ishak House"}, "opposite": "YIH-OPP", "distM": 40, "walkS": 35, "available": true,
              "board": [{"svc": "A1", "etaS": 240, "quality": "live", "later": [{"etaS": 720, "quality": "live"}], "color": "#e53935", "towards": ["Central Library"], "crowd": "high", "endsAt": null}]}],
             "asOf": "2026-10-07T02:42:00.000Z"}
            """
            )
        val s = parseNearby(json).single()
        val board = Board.of(s, 5L)
        assertEquals("YIH-OPP", board.opposite)
        assertEquals("high", board.rows.single().crowd)
        assertEquals(listOf("Central Library"), board.rows.single().towards)
    }

    @Test
    fun aFreshBoardIsShownAsItCame() {
        val got = 1_000_000L
        val b = Board.parse(arrivals).copy(gotMs = got)
        assertEquals(b, b.aged(got + BusTimes.OLD_MS))
        assertEquals("live", b.aged(got + 20_000).rows[0].quality)
        val unknown = Board.parse(arrivals)
        assertEquals(unknown, unknown.aged(got + 600_000))
    }

    @Test
    fun anOldBoardIsCountedDownAndNotLive() {
        val got = 1_000_000L
        val b = Board.parse(arrivals).copy(gotMs = got).aged(got + 40_000)
        val k = b.rows[0]
        assertEquals(0, k.etaS)
        assertEquals("stale", k.quality)
        assertNull("the server's words from then", k.eta)
        assertNull(k.laterText)
        assertEquals(listOf(520, 1220), k.later.map { it.etaS })
        assertEquals(listOf("stale", "scheduled"), k.later.map { it.quality })
        val p = b.rows[2]
        assertEquals(260, p.etaS)
        assertEquals("scheduled", p.quality)
        assertNull(b.rows[1].etaS)
        assertEquals("no time was given and none has come since", "unknown", b.rows[1].quality)
        assertEquals("scheduled", Board.parse(arrivals).copy(gotMs = got).aged(got + 20_000).rows[1].quality)
    }

    @Test
    fun aBusLongPastGivesWayToTheNextAndThenToNone() {
        val got = 1_000_000L
        fun k(s: Int) = Board.parse(arrivals).copy(gotMs = got).aged(got + s * 1_000L).rows[0]
        assertEquals(0, k(99).etaS)
        assertEquals(
            listOf(459, "stale", null, listOf(1159)),
            k(101).let { listOf(it.etaS, it.quality, it.crowd, it.later.map { b -> b.etaS }) },
        )
        assertEquals(listOf(660, "scheduled", 0), k(600).let { listOf(it.etaS, it.quality, it.later.size) })
        assertEquals(listOf(null, "unknown", null), k(1_300).let { listOf(it.etaS, it.quality, BusTimes.thenText(it)) })
    }

    @Test
    fun nearbyCountsDownFromHalfAMinuteAndIsOldAfterTwoMissedRefreshes() {
        val got = 1_000_000L
        val next = LaterBus(400, "live")
        val gone = BoardRow("K", 50, "live", eta = "1 min")
        val rows =
            listOf(BoardRow("D2", 80, "live", eta = "1 min"), gone, gone.copy(later = listOf(next)), BoardRow("E", null, "scheduled"))
        val stop = NearbyStop("YIH", "YIH", 60, true, rows)
        fun at(s: Int) = stop.aged(got, got + s * 1_000, NEARBY_OLD_MS).board.map { it.etaS to it.quality }
        val none = null to "scheduled"
        val unknown = null to "unknown"
        assertEquals(listOf(80 to "live", 50 to "live", 50 to "live", none), at(29))
        assertEquals(listOf(49 to "live", 19 to "live", 19 to "live", none), at(31))
        assertEquals("gone while the answer is still good", listOf(21 to "live", none, 341 to "live", none), at(59))
        assertEquals(listOf(19 to "stale", unknown, 339 to "stale", unknown), at(61))
        assertEquals(listOf(6 to "stale", unknown, 326 to "stale", unknown), at(74))
        assertEquals(listOf(4 to "stale", unknown, 324 to "stale", unknown), at(76))
        assertEquals(listOf(0 to "stale", unknown, 261 to "stale", unknown), at(139))
        assertEquals(listOf(unknown, unknown, 260 to "stale", unknown), at(140))
    }

    @Test
    fun aStoppedRowTurnsWithTheClock() {
        val got = at("2026-10-07T15:05:00Z")
        val row = BoardRow("D1", null, "ended", running = false, stopped = "ended", resumesAtMs = at("2026-10-07T23:15:00Z"))
        fun said(r: BoardRow, iso: String) = BusTimes.aged(r, got, at(iso)).let { listOf(it.running, it.stopped, it.quality) }
        assertEquals(listOf(false, "ended", "ended"), said(row, "2026-10-07T15:59:00Z"))
        assertEquals(listOf(false, "notYet", "ended"), said(row, "2026-10-07T16:01:00Z"))
        assertEquals(listOf(false, "noService", "ended"), said(row.copy(resumesAtMs = null), "2026-10-07T16:01:00Z"))
        assertEquals(listOf(true, "ended", "unknown"), said(row, "2026-10-07T23:15:00Z"))
        val due = BusTimes.aged(row, at("2026-10-07T23:14:50Z"), at("2026-10-07T23:15:00Z"))
        assertEquals("read moments before it starts", listOf(true, "scheduled"), listOf(due.running, due.quality))
    }

    @Test
    fun aServicePageLeftOpenOfflineNeverSaysMoreThanItKnows() {
        TestStrings.install()
        val got = at("2026-10-07T15:05:00Z")
        val last = BoardRow("D1", 240, "live", eta = "4 min", resumesAtMs = null)
        val none = LineOut(0, "None out", false)
        val closed =
            Line(
                "D1",
                0,
                null,
                listOf(LineStop("YIH", "YIH", emptyList())),
                emptyList(),
                LineHere("YIH", 0, last),
                available = true,
                asOfMs = got,
                running = false,
                stopped = "ended",
                resumesAtMs = at("2026-10-07T23:15:00Z"),
                quality = "live",
                gotMs = got,
                out = none,
            )
        fun Line.said(s: Long) =
            aged(got + s * 1_000).let {
                listOf(it.whyStopped(got + s * 1_000)?.lines(false), it.placesBuses, it.hasStopped, it.here?.row?.etaS)
            }
        val inDoubt = "No live times" to "Back tomorrow at 07:15"
        assertEquals(listOf(null, false, false, 240), closed.said(20))
        assertEquals(listOf(null, false, false, 0), closed.said(299))
        assertEquals("its last bus ran out of time", listOf(inDoubt, false, true, null), closed.said(301))
        val gone = closed.copy(quality = "ended", here = null)
        assertEquals(listOf("Stopped for today" to "Back tomorrow at 07:15", true, true, null), gone.said(1_800))
        assertEquals("past midnight", "Not running yet" to "Starts at 07:15", gone.said(3_600)[0])
        assertEquals("the first bus is due", listOf(null, false, false, null), gone.said(8 * 3_600 + 601))

        val running = closed.copy(running = true, stopped = null, resumesAtMs = null, quality = null, endsAtMs = got + 60_000)
        assertEquals(listOf(null, true, false, 181), running.said(59))
        assertEquals("closing, a bus still due here", listOf(null, false, false, 150), running.said(90))
        val empty = running.copy(here = LineHere("YIH", 0, last.copy(etaS = null, eta = null, quality = "scheduled")))
        assertEquals("closing, none out when last read", listOf("No live times" to null, false, true, null), empty.said(90))
        val out = empty.copy(buses = listOf(LineBus("PD1", null, 0, 0)))
        assertEquals("closing, a bus was out when last read", listOf(null, true, false, null), out.said(90))
        assertEquals(1, out.aged(got + 300_000).buses.size)
        assertEquals("five minutes on, it could be anywhere", 0, out.aged(got + 301_000).buses.size)
        assertEquals(listOf("No live times" to null, false, true, null), out.said(301))

        val soon = empty.copy(endsAtMs = got + 10_000)
        for (row in listOf(soon.here!!.row!!, last.copy(etaS = 400, eta = "~7 min", quality = "scheduled"))) {
            val closing = soon.copy(here = LineHere("YIH", 0, row)).aged(got + 12_000)
            assertEquals("No live times", closing.whyStopped(got + 12_000)?.lines(false)?.first)
            assertEquals("the stop says what the page does", "No live times", closing.here?.row?.let(NearbyText::noTime))
            assertNull(closing.here?.row?.etaS)
        }
        val (close, next) = listOf(got + 60_000 to at("2026-10-07T23:15:00Z"), at("2026-10-08T15:00:00Z") to at("2026-10-08T23:15:00Z"))
        val hours = listOf(close, next).map { (from, until) -> OffHours(from, until) }
        val known = empty.copy(offHours = hours)
        assertEquals("closing, and it knows the next start", listOf(inDoubt, false, true, null), known.said(90))
        assertEquals("past midnight", "No live times" to "Starts at 07:15", known.said(3_600)[0])
        val noon = at("2026-10-08T04:00:00Z")
        assertEquals(
            "the next day it runs until that day's closing",
            listOf(true, next.first),
            known.aged(noon).let { listOf(it.running, it.endsAtMs) },
        )
        val nextNight = (at("2026-10-08T15:10:00Z") - got) / 1_000
        assertEquals(inDoubt, known.said(nextNight)[0])
        assertEquals(
            "finished was last night",
            inDoubt,
            gone.copy(offHours = listOf(hours[0].copy(fromMs = got)) + hours[1]).said(nextNight)[0],
        )
        val late = out.copy(endsAtMs = null, offHours = listOf(hours[0].copy(fromMs = got)) + hours[1])
        assertEquals("a late bus out", listOf(null, true, false, null), late.said(299))
        assertEquals("the late bus lost", listOf(inDoubt, false, true, null), late.said(301))

        val midnight = at("2026-10-07T16:00:00Z")
        val why = BusTimes.whyStopped("notYet", at("2026-10-07T23:15:00Z"), gotMs = midnight + 500, nowMs = midnight - 500)
        assertEquals("a reply newer than the page's clock", "notYet", why)
    }

    @Test
    fun aLineCountsYourStopsTimeDownToo() {
        val got = 1_000_000L
        val here = Board.parse(arrivals).rows[0]
        val line =
            Line("K", 0, null, listOf(LineStop("YIH", "YIH", emptyList())), emptyList(), LineHere("YIH", 0, here), true, null, gotMs = got)
        assertEquals(line, line.aged(got + 30_000))
        val row = line.aged(got + 45_000).here?.row
        assertEquals(0, row?.etaS)
        assertEquals("stale", row?.quality)
        assertEquals(listOf(515, 1215), row?.later?.map { it.etaS })
    }

    @Test
    fun timesComeOnlyFromTheApi() {
        val k = Board.parse(arrivals).rows[0]
        assertEquals("a timetabled later bus is marked", "then 9, ~21 min", BusTimes.thenText(k))
        val r1 = Board.parse(arrivals).rows[1]
        assertNull("no later buses given: none shown", BusTimes.thenText(r1))
        assertEquals(1, BusTimes.minutes(50))
        assertEquals(4, BusTimes.minutes(240))
        assertEquals(5, BusTimes.minutes(270))
    }

    @Test
    fun onlyServicesEndingWithinTwoHoursSayWhen() {
        val now = java.time.Instant.parse("2026-10-07T14:00:00Z").toEpochMilli()
        val rows =
            listOf(
                BoardRow("D1", 60, "live", endsAtMs = now + 80 * 60_000),
                BoardRow("D1", 600, "live", endsAtMs = now + 75 * 60_000),
                BoardRow("R1", 60, "live", endsAtMs = now + 30 * 60_000),
                BoardRow("A1", 60, "live", endsAtMs = now + 3 * 3_600_000),
                BoardRow("K", 60, "live", endsAtMs = now - 60_000),
                BoardRow("D2", 60, "live"),
            )
        assertEquals(listOf("R1", "D1"), BusTimes.endingSoon(rows, now).map { it.first })
        assertEquals(now + 75 * 60_000, BusTimes.endingSoon(rows, now).last().second)
    }

    @Test
    fun aStopsPageLeftOpenSaysWhenItsServicesEndByTheClock() {
        val (close, start, next) = listOf("2026-10-07T15:00:00Z", "2026-10-07T23:15:00Z", "2026-10-08T15:00:00Z").map(::at)
        val row =
            BoardRow("D1", 60, "live", endsAtMs = close, offHours = listOf(OffHours(close, start), OffHours(next, start + 86_400_000)))
        val board = Board("YIH", "YIH", null, true, listOf(row), null, gotMs = close - 600_000)
        assertEquals(listOf("D1" to close), board.endingSoon(close - 300_000))
        assertEquals(emptyList<Pair<String, Long>>(), board.endingSoon(close + 1_000))
        assertEquals("that day's closing", listOf("D1" to next), board.endingSoon(next - 3_600_000))
    }

    @Test
    fun anOpenPinnedCardTakesTheHoursOfTheBoard() {
        val (older, newer) = listOf(OffHours(1_000, 2_000)) to listOf(OffHours(900_000, 1_800_000))
        val card = PinnedStop(NearbyStop("COM3", "COM 3", null, true, listOf(BoardRow("D1", 30, "live", offHours = older))), gotMs = 0L)
        val board = Board("COM3", "Computing 3", null, true, listOf(BoardRow("D1", 40, "live", offHours = newer)), null, gotMs = 15_000L)
        assertEquals(newer, card.withBoard(board).stop.board.single().offHours)
    }

    @Test
    fun campusTimeIsSingapores() {
        assertEquals(23 * 60 + 15, BusTimes.campusMinute(java.time.Instant.parse("2026-10-07T15:15:00Z").toEpochMilli()))
    }

    private val line =
        JSONObject(
            """
        {"svc": "D1", "color": "#ec4fa0", "endsAt": "2026-10-07T15:15:00.000Z",
         "stops": [
          {"code": "COM3", "name": "COM 3", "services": ["D2"]},
          {"code": "IT", "name": "Information Technology", "services": []},
          {"code": "YIH-OPP", "name": "Opp Yusof Ishak House", "services": ["A2"]},
          {"code": "UTOWN", "name": "University Town", "services": ["C", "D2"]}
         ],
         "buses": [
          {"id": "a", "plate": "PD427L", "crowd": "low", "at": null, "after": 0},
          {"id": "b", "plate": "PD418C", "crowd": "high", "at": 2, "after": null},
          {"id": "c", "plate": null, "crowd": null, "at": null, "after": 3},
          {"id": "d", "plate": "PD1", "crowd": "low", "at": 9, "after": null}
         ],
         "stop": {"code": "YIH-OPP", "index": 2, "row": {"svc": "D1", "etaS": 420, "quality": "live", "later": [{"etaS": 1020, "quality": "live"}], "color": "#ec4fa0", "towards": ["UTown"], "crowd": "low", "endsAt": null}},
         "available": true, "asOf": "2026-10-07T02:42:00.000Z"}
        """
        )

    @Test
    fun aLineParsesWithItsBusesPlaced() {
        val l = Line.parse(line)
        assertEquals("D1", l.svc)
        assertEquals(0xFFEC4FA0L, l.color)
        assertEquals(4, l.stops.size)
        assertEquals(listOf("C", "D2"), l.stops[3].services)
        assertEquals("a bus placed off the list isn't drawn", 3, l.buses.count { it.at != null || it.after != null })
        assertEquals(2, l.here?.index)
        assertEquals(420, l.here?.row?.etaS)
    }

    @Test
    fun aServicesPageTakesItsHoursFromTheAnswer() {
        val hours = """[{"from": "2026-10-07T15:00:00.000Z", "until": "2026-10-07T23:15:00.000Z"}, {"from": "2026-10-08T15:00:00.000Z"}]"""
        val parsed = Line.parse(JSONObject(line.toString()).put("offHours", JSONArray(hours))).offHours
        val (close, start, next) = listOf("2026-10-07T15:00:00Z", "2026-10-07T23:15:00Z", "2026-10-08T15:00:00Z").map(::at)
        assertEquals(listOf(OffHours(close, start), OffHours(next, null)), parsed)
    }

    @Test
    fun theLineIsDrawnStopsWithBusesBetween() {
        val items = Line.parse(line).items()
        val shape = items.map {
            when (it) {
                is LineItem.Stop -> "${it.stop.code}${if (it.buses.isNotEmpty()) "*" else ""}${if (it.here) "!" else ""}"
                is LineItem.Between -> "~${it.after}"
            }
        }
        assertEquals(listOf("COM3", "~0", "IT", "YIH-OPP*!", "UTOWN", "~3"), shape)
    }

    @Test
    fun aLineWithoutTheStopOrBusesStillParses() {
        val l =
            Line.parse(
                JSONObject(
                    """{"svc": "A1", "color": null, "endsAt": null, "stops": [{"code": "PGP", "name": "PGP", "services": []}], "buses": [], "available": false}"""
                )
            )
        assertNull(l.here)
        assertFalse(l.available)
        assertEquals(0xFF8A939CL, l.color)
        assertEquals(1, l.items().size)
    }

    @Test
    fun pinsStopAtEight() {
        assertEquals(listOf("A", "B"), Pins.set(listOf("A"), "B", on = true))
        val full = (1..8).map { "S$it" }
        assertEquals("a ninth isn't added", full, Pins.set(full, "S9", on = true))
        assertEquals(full - "S3", Pins.set(full, "S3", on = false))
        assertEquals(listOf("A", "B"), Pins.set(listOf("A", "B"), "B", on = true))
        assertEquals(listOf("A"), Pins.set(listOf("A"), "B", on = false))
    }

    @Test
    fun theHomeShowsEachPinnedStopOnceUpToTheLimit() {
        assertEquals(listOf("CLB", "YIH", "COM3"), Pins.shown(listOf("CLB", "YIH", "CLB", "COM3")))
        val many = (1..10).map { "S$it" }
        assertEquals(many.take(8), Pins.shown(many))
        assertEquals(many.take(2), Pins.shown(many, max = 2))
        assertEquals(emptyList<String>(), Pins.shown(emptyList()))
    }

    @Test
    fun thePinnedCardKeepsTheStopShowingWhenThePinsChange() {
        val pins = listOf("UTOWN", "KR-MRT", "COM3")
        assertEquals("unpinned, the next one takes its place", "COM3", PinPages.kept(pins, listOf("UTOWN", "COM3"), "KR-MRT"))
        assertEquals("the last one unpinned: the one before it", "KR-MRT", PinPages.kept(pins, listOf("UTOWN", "KR-MRT"), "COM3"))
        assertEquals("another unpinned: it stays", "COM3", PinPages.kept(pins, listOf("KR-MRT", "COM3"), "COM3"))
        assertEquals("pinned since: it stays", "KR-MRT", PinPages.kept(pins, pins + "PGP", "KR-MRT"))
        assertNull("the only one unpinned: nothing", PinPages.kept(listOf("UTOWN"), emptyList(), "UTOWN"))
        assertEquals("two gone at once: the next still pinned", "UTOWN", PinPages.kept(pins, listOf("UTOWN"), "KR-MRT"))
        assertEquals("the last page stays the last page", PinPages.ADD, PinPages.kept(pins, listOf("UTOWN"), PinPages.ADD))
        assertNull("nothing chosen: the first", PinPages.kept(pins, listOf("COM3"), null))
        assertEquals("one never seen (the profile came): the first", "COM3", PinPages.kept(emptyList(), listOf("COM3", "PGP"), "UTOWN"))
    }

    @Test
    fun eachPinnedStopIsAPageAndTheLastSaysHowToPinAnother() {
        val pins = listOf("UTOWN", "KR-MRT", "COM3")
        assertEquals(1, PinPages.index(pins, "KR-MRT"))
        assertEquals(3, PinPages.index(pins, PinPages.ADD))
        assertEquals("nothing chosen, or one not pinned: the first", 0, PinPages.index(pins, null))
        assertEquals(0, PinPages.index(pins, "PGP"))
        assertEquals("COM3", PinPages.at(pins, 2))
        assertEquals(PinPages.ADD, PinPages.at(pins, 3))
    }

    @Test
    fun theStopShowingIsAskedForWithItsNeighbours() {
        val pins = listOf("A", "B", "C", "D")
        assertEquals(listOf("A", "B"), PinPages.around(pins, 0))
        assertEquals(listOf("B", "C", "D"), PinPages.around(pins, 2))
        assertEquals("on the last page, the last stop", listOf("D"), PinPages.around(pins, 4))
        assertEquals(emptyList<String>(), PinPages.around(emptyList(), 0))
        val asked = mapOf("A" to 96_000L, "B" to 88_000L)
        assertEquals(listOf("B", "C"), PinPages.due(listOf("A", "B", "C", "C"), { asked[it] }, 100_000L, 10_000L))
    }

    @Test
    fun theStopOpenBesideTheHomeIsLeftToItsPage() {
        assertEquals(listOf("A", "C"), PinPages.due(listOf("A", "B", "C"), { null }, 100_000L, 10_000L, open = "B"))
        assertEquals(listOf("A", "B", "C"), PinPages.due(listOf("A", "B", "C"), { null }, 100_000L, 10_000L, open = null))
    }

    @Test
    fun laterBusesThatAreNotLiveAreEachMarked() {
        val live = BoardRow("D2", 120, "live", later = listOf(LaterBus(540, "live"), LaterBus(1_020, "live")))
        assertEquals("then 9, 17 min", BusTimes.thenText(live))
        val old = BusTimes.aged(live, 0L, 60_000L)
        assertEquals("then ~8, ~16 min", BusTimes.thenText(old))
        assertEquals("then about 8, about 16 min", Spoken.spell(BusTimes.thenText(old)!!))
        val guessed = live.copy(quality = "scheduled", later = live.later.map { it.copy(quality = "scheduled") })
        assertEquals("after a scheduled first bus too", "then ~9, ~17 min", BusTimes.thenText(guessed))
        assertEquals("the server's words as they came", "then 15, ~25 min", BusTimes.thenText(live.copy(laterText = "then 15, ~25 min")))
        TestStrings.install("values-zh")
        assertEquals("之后 9、17 分钟", BusTimes.thenText(live))
        assertEquals("之后约 8、约 16 分钟", BusTimes.thenText(old))
        TestStrings.install()
    }

    @Test
    fun aBoardIsLiveOnlyWhileItsTimesAre() {
        val got = 1_000_000L
        val b = Board.parse(arrivals).copy(gotMs = got)
        assertTrue(b.live(got + BusTimes.OLD_MS))
        assertFalse(b.live(got + BusTimes.OLD_MS + 1))
        assertFalse(b.copy(available = false).live(got))
        assertFalse("a stopped service", b.copy(rows = b.rows.map { it.copy(running = false) }).live(got))
        assertFalse("only timetabled", b.copy(rows = b.rows.drop(1)).live(got))
    }

    @Test
    fun aPublicBusOnThePinnedCardTakesItsOpenPagesTimes() {
        val card =
            PinnedStop(
                NearbyStop("COM3", "COM 3", null, true, listOf(BoardRow("D1", 600, "live"), BoardRow("95", 500, "live", paid = true))),
                gotMs = 0L,
            )
        val rows = listOf(BoardRow("95", 300, "live", paid = true), BoardRow("151", 60, "live", paid = true), BoardRow("D1", 400, "live"))
        val now = card.withBoard(Board("COM3", "Computing 3", null, true, rows, null, gotMs = 100_000L)).stop.board
        assertEquals("151 does not join", listOf("D1", "95"), now.map { it.svc })
        assertEquals(listOf(400, 300), now.map { it.etaS })
        assertEquals(listOf("live", "live"), now.map { it.quality })
    }

    @Test
    fun aPinnedCardTakesItsOpenPagesTimes() {
        val guess = LaterBus(2_400, "scheduled")
        val old =
            PinnedStop(
                NearbyStop(
                    "COM3",
                    "COM 3",
                    null,
                    true,
                    listOf(
                        BoardRow("D1", 600, "live", later = listOf(LaterBus(900, "live"), guess), dest = "via UTown"),
                        BoardRow("D2", 700, "live", dest = "to PGP"),
                    ),
                ),
                1_000L,
            )
        val board =
            Board(
                "COM3",
                "Computing 3",
                null,
                true,
                listOf(BoardRow("D1", 120, "live", later = listOf(LaterBus(800, "live"))), BoardRow("95", 300, "live", paid = true)),
                null,
                gotMs = 50_000L,
            )
        val now = old.withBoard(board)
        val d1 = now.stop.board[0]
        assertEquals("the page's time", 120, d1.etaS)
        assertEquals(
            "the page's next bus, then the card's own guess after it, counted down the 49 s since the card's times",
            listOf(LaterBus(800, "live"), LaterBus(2_351, "scheduled")),
            d1.later,
        )
        assertEquals("the card's words", "via UTown", d1.dest)
        assertEquals("a service the page doesn't have keeps its row; no paid bus joins", listOf("D1", "D2"), now.stop.board.map { it.svc })
        assertEquals(50_000L, now.gotMs)
        assertEquals("the walk and name are the card's own", "COM 3", now.stop.name)
    }

    @Test
    fun anOpenPinnedCardsGuessesCountDownAndNeverPassAnOldLiveTimeOff() {
        val card =
            PinnedStop(
                NearbyStop(
                    "COM3",
                    "COM 3",
                    null,
                    true,
                    listOf(BoardRow("D1", 300, "live", later = listOf(LaterBus(900, "live"), LaterBus(1_500, "scheduled")))),
                ),
                gotMs = 0L,
            )
        fun board(atMs: Long, etaS: Int, laterS: Int) =
            Board(
                "COM3",
                "Computing 3",
                null,
                true,
                listOf(BoardRow("D1", etaS, "live", later = listOf(LaterBus(laterS, "live")))),
                null,
                gotMs = atMs,
            )
        val one = card.withBoard(board(60_000L, 240, 840))
        assertEquals(listOf(LaterBus(840, "live"), LaterBus(1_440, "scheduled")), one.stop.board[0].later)
        assertEquals("its own answer is still when it was got", 0L, one.answeredMs)
        val two = one.withBoard(board(75_000L, 225, 825))
        assertEquals(listOf(LaterBus(825, "live"), LaterBus(1_425, "scheduled")), two.stop.board[0].later)
        val three =
            two.withBoard(
                Board(
                    "COM3",
                    "Computing 3",
                    null,
                    true,
                    listOf(BoardRow("D1", 210, "live", later = listOf(LaterBus(810, "live"), LaterBus(1_380, "live")))),
                    null,
                    gotMs = 90_000L,
                )
            )
        assertEquals(listOf(LaterBus(810, "live"), LaterBus(1_380, "live")), three.stop.board[0].later)
        assertEquals(emptyList<LaterBus>(), PinnedStop.guessesAfter(listOf(LaterBus(30, "scheduled")), 60, 0))
        assertEquals("live", three.stop.board[0].quality)
        assertEquals(90_000L, three.gotMs)
    }

    @Test
    fun anOpenPinnedCardDoesNotKeepItsGuessForABusTheBoardShowsAhead() {
        val card =
            PinnedStop(
                NearbyStop(
                    "COM3",
                    "COM 3",
                    null,
                    true,
                    listOf(BoardRow("D1", 100, "live", later = listOf(LaterBus(700, "live"), LaterBus(1_300, "scheduled")))),
                ),
                gotMs = 0L,
            )
        val board =
            Board(
                "COM3",
                "Computing 3",
                null,
                true,
                listOf(BoardRow("D1", 600, "live", later = listOf(LaterBus(1_150, "live")))),
                null,
                gotMs = 100_000L,
            )
        assertEquals(
            "the third bus once, not also as the guess at 1200 s",
            listOf(LaterBus(1_150, "live")),
            card.withBoard(board).stop.board[0].later,
        )
    }

    @Test
    fun aWayTheBoardLacksDoesNotTakeTheOtherWaysBus() {
        val card =
            PinnedStop(
                NearbyStop(
                    "COM3",
                    "COM 3",
                    null,
                    true,
                    listOf(
                        BoardRow("D1", 200, "live", later = listOf(LaterBus(1_000, "scheduled")), towards = listOf("B")),
                        BoardRow("D1", 100, "live", later = listOf(LaterBus(700, "scheduled")), towards = listOf("A")),
                    ),
                ),
                gotMs = 0L,
            )
        val board =
            Board("COM3", "Computing 3", null, true, listOf(BoardRow("D1", 30, "live", towards = listOf("A"))), null, gotMs = 60_000L)
        val (b, a) = card.withBoard(board).stop.board
        assertEquals("towards B: its own countdown, a minute on, stale", listOf(140, "stale"), listOf(b.etaS, b.quality))
        assertEquals("towards A: the board's bus", listOf(30, "live"), listOf(a.etaS, a.quality))
    }

    @Test
    fun anOpenPinnedCardsMissingServiceCountsDownFromItsOwnAnswer() {
        val card = PinnedStop(NearbyStop("COM3", "COM 3", null, true, listOf(BoardRow("D2", 300, "live"))), gotMs = 0L)
        val empty = { atMs: Long -> Board("COM3", "Computing 3", null, true, emptyList(), null, gotMs = atMs) }
        val row = card.withBoard(empty(60_000L)).withBoard(empty(75_000L)).stop.board[0]
        assertEquals("75 s since the card's answer, not frozen by each merge", 225, row.etaS)
        assertEquals("its live time is old now", "stale", row.quality)
    }

    @Test
    fun anOpenPinnedCardTakesItsStartsAndWhereItsBusEndsFromTheBoard() {
        val starts = Starts("Service starts", listOf(StartWords(0, "1 service finished for today", listOf(StartDay("Tomorrow", null)))))
        val card =
            PinnedStop(NearbyStop("COM3", "COM 3", null, true, listOf(BoardRow("D1", 30, "live"), BoardRow("D2", 60, "live"))), gotMs = 0L)
        val rows = listOf(BoardRow("D1", null, "ended", running = false, resumesAtMs = 900_000), BoardRow("D2", 40, "live", ends = true))
        val stop = card.withBoard(Board("COM3", "Computing 3", null, true, rows, null, gotMs = 15_000L, starts = starts)).stop
        assertEquals(starts, stop.starts)
        assertEquals(listOf("D1"), splitBoard(stop.board, 15_000L).stopped.map { it.svc })
        assertEquals(listOf(false, true), stop.board.map { it.endsNow })
    }

    @Test
    fun anOpenPinnedCardAsksAgainWhenItsOwnAnswerIsOld() {
        val card = PinnedStop(NearbyStop("COM3", "COM 3", null, true, emptyList()), gotMs = 0L)
        assertTrue(card.answerFresh(PinnedStop.ANSWER_MS - 1))
        assertFalse("then once more, for fresh guesses", card.answerFresh(PinnedStop.ANSWER_MS))
        assertFalse(PinnedStop(card.stop, null).answerFresh(0L))
    }

    @Test
    fun theLinesAreAskedForAtMostOnceAMinute() {
        assertEquals("never asked: now", 0L, LinesPoll.waitMs(null, 1_000_000L))
        assertEquals(40_000L, LinesPoll.waitMs(1_000_000L, 1_020_000L))
        assertEquals("a minute on: now", 0L, LinesPoll.waitMs(1_000_000L, 1_060_000L))
        assertEquals("the clock put back: no more than a minute", 60_000L, LinesPoll.waitMs(1_000_000L, 900_000L))
        assertEquals(40_000L, LinesPoll.nextMs(1_000_000L, 1_020_000L))
        assertEquals(60_000L, LinesPoll.nextMs(null, 1_020_000L))
    }

    @Test
    fun theLinesCountsParseAndAnUnreachableOneIsNull() {
        val out =
            LineOut.parse(
                JSONObject(
                    """{"lines": {"A1": {"out": 3, "outText": "3 out", "stale": false}, "K": {"out": 0, "outText": "None out", "stale": true}, "P": null},
                    "asOf": "2026-08-27T01:00:00.000Z"}"""
                )
            )
        assertEquals(LineOut(3, "3 out", false), out["A1"])
        assertEquals(LineOut(0, "None out", true), out["K"])
        assertTrue("P is there, unknown", out.containsKey("P"))
        assertNull(out["P"])
        assertEquals(emptyMap<String, LineOut?>(), LineOut.parse(JSONObject("{}")))
    }

    @Test
    fun aServicesPageBringsTheListItsNewerCountAndAnOlderListKeepsIt() {
        val one = LineOut(1, "1 out", false)
        val none = LineOut(0, "None out", false)
        val line =
            Line.parse(JSONObject("""{"svc": "K", "stops": [], "buses": [], "out": {"out": 0, "outText": "None out", "stale": false}}"""))
        assertEquals(none, line.out)
        assertNull(Line.parse(JSONObject("""{"svc": "K", "stops": [], "buses": []}""")).out)
        var outs = Outs().listed(mapOf("K" to one, "D1" to one), 1_000L)
        outs = outs.paged("K", line.out, 31_000L)
        assertEquals(mapOf("K" to none, "D1" to one), outs.shown)
        assertEquals(mapOf("K" to none, "D1" to one), outs.listed(mapOf("K" to one, "D1" to one), 11_000L).shown)
        assertEquals(mapOf("K" to one, "D1" to none), outs.listed(mapOf("K" to one, "D1" to none), 51_000L).shown)
        assertEquals(outs, outs.paged("K", one, 21_000L))
        assertEquals(outs, outs.paged("K", null, 41_000L))
        assertEquals(emptyMap<String, LineOut?>(), outs.listed(emptyMap(), 0).shown)
    }

    @Test
    fun aLineIsNamedAndSaidAsTheServerWordsIt() {
        val routes =
            CampusMap.serviceRoutes(
                JSONObject(
                    """{"A1": {"seq": ["KR-BT", "AS5"], "loop": true, "name": "Loop from KR Bus Ter", "via": "via AS 5, PGP, KR MRT"},
                    "R2": {"seq": ["PGP", "KV"], "loop": false, "name": "PGP to Kent Vale", "via": null},
                    "D1": {"seq": ["COM3", "UTOWN"], "loop": true}}"""
                )
            )
        assertEquals(ServiceRoute("A1", listOf("KR-BT", "AS5"), true, "Loop from KR Bus Ter", "via AS 5, PGP, KR MRT"), routes[0])
        TestStrings.install()
        try {
            val a1 = LineRow.of(routes[0], LineOut(3, "3 out", false))
            assertTrue(a1.live)
            assertEquals("Bus A1, Loop from KR Bus Ter, via AS 5, PGP, KR MRT, 3 out", a1.said())
            val r2 = LineRow.of(routes[1], LineOut(0, "None out", false))
            assertNull(r2.via)
            assertFalse("none out: the words without the dot", r2.live)
            assertFalse("a count from last time isn't live: no dot", LineRow("K", "K", null, LineOut(2, "2 out", true)).live)
            assertEquals("Bus R2, PGP to Kent Vale, None out", r2.said())
            assertEquals("Bus A1, Loop from KR Bus Ter, via AS 5, PGP, KR MRT", LineRow.of(routes[0], null).said())
            assertEquals("Bus D1", LineRow.of(routes[2], null).said())
            TestStrings.install("values-zh")
            val zh = LineRow("A1", "KR Bus Ter 环线", "经 AS 5、PGP、KR MRT", LineOut(3, "3 辆在路上", false))
            assertEquals("A1 巴士，KR Bus Ter 环线，经 AS 5、PGP、KR MRT，3 辆在路上", zh.said())
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun aPinnedStopWithoutALocationHasNoWalk() {
        TestStrings.install()
        val stops =
            parseNearby(
                JSONObject(
                    """{"stops": [{"stop": {"code": "UTOWN", "name": "UTown"}, "walkS": null, "available": true, "board": []},
                    {"stop": {"code": "COM3", "name": "COM 3"}, "walkS": 540, "available": true, "board": []},
                    {"stop": {"code": "PGP", "name": "PGP"}, "walkS": 20, "available": true, "board": []}], "asOf": "2026-08-27T01:00:00.000Z"}"""
                )
            )
        assertNull(stops[0].walkS)
        assertNull(stops[0].walkWords)
        assertEquals("9 min walk", stops[1].walkWords)
        assertEquals("here", stops[2].walkWords)
    }

    @Test
    fun aPinnedStopsTimesAreCountedDownOnceOld() {
        val row = BoardRow("D2", etaS = 600, quality = "live")
        val stop = NearbyStop("COM3", "COM 3", null, true, listOf(row))
        val pinned = PinnedStop(stop, gotMs = 1_000_000L)
        assertEquals("fresh: as it came", stop, pinned.aged(1_010_000L))
        val old = pinned.aged(1_000_000L + 120_000L).board.single()
        assertEquals(480, old.etaS)
        assertEquals("not passed off as live", "stale", old.quality)
        assertEquals("no time to count from: as it came", stop, PinnedStop(stop, null).aged(9_999_999L))
    }

    @Test
    fun pinnedStopsLiveInTheProfile() {
        val p = ProfileDoc(JSONObject("""{"lang": "auto", "future": 1}"""))
        assertEquals(emptyList<String>(), p.pinnedStops)
        p.pinnedStops = listOf("YIH", "CLB", "YIH")
        assertEquals(listOf("YIH", "CLB"), p.pinnedStops)
        assertEquals("fields this version doesn't know survive", 1, p.json.getInt("future"))
    }

    @Test
    fun theSearchFindsServicesAndStops() {
        val stops =
            listOf(
                MapStop("COM3", "COM 3", 0.0, 0.0, listOf("D1", "D2")),
                MapStop("KR-MRT", "KR MRT", 0.0, 0.0, listOf("A1", "D2"), longName = "Kent Ridge MRT"),
                MapStop("KV", "Kent Vale", 0.0, 0.0, listOf("K")),
                MapStop("YIH", "YIH", 0.0, 0.0, listOf("A1", "D1", "K"), longName = "Yusof Ishak House"),
            )
        val index = busesTabIndex(stops, listOf("K", "D2", "A1", "D1", "A2"), mapOf("KR-MRT" to listOf("mrt")))
        fun names(q: String) = searchBuses(q, index).map { if (it is BusHit.Service) it.svc else (it as BusHit.Stop).code }
        assertEquals("the service first, then stops starting with it", listOf("K", "KV", "KR-MRT", "YIH"), names("k"))
        assertEquals(listOf("D1"), names("d1"))
        assertEquals(listOf("D1", "D2", "KR-MRT"), names("d"))
        assertEquals(listOf("YIH"), names("ishak"))
        assertEquals(listOf("YIH"), names("yih"))
        assertEquals("a nickname", listOf("KR-MRT"), names("mrt"))
        assertEquals("nothing typed: every service", listOf("A1", "A2", "D1", "D2", "K"), names("  "))
    }

    @Test
    fun theFullNameIsShownWhereTheServerGivesOne() {
        val b =
            Board.parse(
                JSONObject("""{"stop": {"code": "YIH", "name": "YIH", "longName": "Yusof Ishak House", "opposite": null}, "board": []}""")
            )
        assertEquals("Yusof Ishak House", b.name)
        val l =
            Line.parse(
                JSONObject(
                    """{"svc": "D1", "stops": [{"code": "CLB", "name": "CLB", "longName": "Central Library", "services": []}], "buses": []}"""
                )
            )
        assertEquals("Central Library", l.stops.single().name)
        val near =
            parseNearby(
                    JSONObject("""{"stops": [{"stop": {"code": "YIH", "name": "YIH", "longName": "Yusof Ishak House"}, "board": []}]}""")
                )
                .single()
        assertEquals("the widget keeps the short name", "YIH", near.name)
        assertEquals("Yusof Ishak House", Board.of(near, null).name)
        val stops = listOf(MapStop("CLB", "CLB", 0.0, 0.0, listOf("A1"), longName = "Central Library"))
        val hit = searchBuses("library", busesTabIndex(stops, emptyList(), emptyMap())).single() as BusHit.Stop
        assertEquals("Central Library", hit.name)
    }

    @Test
    fun anEmptyTowardsIsTheEndOfTheLine() {
        val b =
            Board.parse(
                JSONObject(
                    """{"stop": {"code": "PGPR"}, "board": [{"svc": "K", "etaS": 600, "quality": "live", "towards": []}, {"svc": "A1", "etaS": 60, "quality": "live", "towards": ["LT 27"]}]}"""
                )
            )
        assertTrue(b.rows[0].endsHere)
        assertFalse(b.rows[1].endsHere)
        val old = Board.parse(JSONObject("""{"stop": {"code": "PGPR"}, "board": [{"svc": "K", "etaS": 600, "quality": "live"}]}"""))
        assertFalse("an older server says nothing of where it goes", old.rows[0].endsHere)
    }

    @Test
    fun anOppositeOnlyNearByIsNotAcrossTheRoad() {
        val b =
            Board.parse(
                JSONObject(
                    """{"stop": {"code": "PGPR", "opposite": "PGP", "oppositeAcross": false, "oppositeName": "Prince George's Park"}, "board": []}"""
                )
            )
        assertFalse(b.oppositeAcross)
        assertEquals("Prince George's Park", b.oppositeName)
        assertTrue("an older server: across the road, as before", Board.parse(arrivals).oppositeAcross)
        val near =
            parseNearby(
                    JSONObject(
                        """{"stops": [{"stop": {"code": "PGP", "name": "PGP"}, "opposite": "PGPR", "oppositeAcross": false, "oppositeName": "Prince George's Park Foyer", "board": []}]}"""
                    )
                )
                .single()
        val nb = Board.of(near, null)
        assertFalse(nb.oppositeAcross)
        assertEquals("Prince George's Park Foyer", nb.oppositeName)
    }

    private fun at(iso: String) = java.time.Instant.parse(iso).toEpochMilli()

    @Test
    fun aStoppedRowParsesAndAnOlderOneRuns() {
        val b =
            Board.parse(
                JSONObject(
                    """{"stop": {"code": "PGP"}, "board": [
          {"svc": "R1", "etaS": null, "quality": "ended", "later": [], "towards": ["Kent Ridge MRT"], "running": false, "stopped": "ended", "resumesAt": "2026-10-07T23:40:00.000Z"},
          {"svc": "A1", "etaS": 60, "quality": "live", "later": []}]}"""
                )
            )
        val r1 = b.rows[0]
        assertFalse(r1.running)
        assertEquals("ended", r1.stopped)
        assertEquals(at("2026-10-07T23:40:00Z"), r1.resumesAtMs)
        assertTrue("no `running` from an older server: running", b.rows[1].running)
        assertNull(b.rows[1].stopped)
        val l =
            Line.parse(
                JSONObject("""{"svc": "R1", "stops": [], "buses": [], "running": false, "stopped": "noService", "resumesAt": null}""")
            )
        assertFalse(l.running)
        assertEquals("noService", l.stopped)
        assertTrue(Line.parse(JSONObject("""{"svc": "R1", "stops": [], "buses": []}""")).running)
    }

    @Test
    fun aServicePageSaysStoppedOnlyWhenLiveDataDoes() {
        TestStrings.install()
        val now = at("2026-10-07T15:05:00Z")
        val none = """{"out": 0, "outText": "None out", "stale": false}"""
        fun page(quality: String?, out: String = none, why: String = "ended", available: Boolean = true) =
            Line.parse(
                JSONObject(
                    """{"svc": "D1", "stops": [], "buses": [], "running": false, "stopped": "$why", "resumesAt": "2026-10-07T23:15:00.000Z",
                    ${quality?.let { """"quality": "$it",""" }.orEmpty()} "out": $out, "available": $available}"""
                )
            )
        fun said(l: Line) = l.whyStopped(now)?.lines(false) to l.placesBuses
        val back = "Back tomorrow at 07:15"
        assertEquals(("Stopped for today" to back) to true, said(page("ended")))
        assertEquals("an older server", ("Stopped for today" to back) to true, said(page(null)))
        assertEquals("read just before it closed", ("No live times" to back) to true, said(page("unknown")))
        assertEquals("an old copy", ("No live times" to back) to false, said(page("unknown", out = "null")))
        assertEquals("nothing at all", ("No live times" to back) to false, said(page("unknown", out = "null", available = false)))
        for (why in listOf("notYet", "noService")) assertEquals(why, "No live times" to back, said(page("unknown", why = why)).first)
        assertEquals("Not running yet" to back, said(page("ended", why = "notYet")).first)
        for (q in listOf("live", "stale")) {
            assertEquals("a bus is still due at the stop", null to false, said(page(q)))
            assertFalse("the page stays at the stop, as for a running service", page(q).hasStopped)
        }
        for (q in listOf("ended", "unknown", null)) assertTrue(page(q).hasStopped)
        val runs = Line.parse(JSONObject("""{"svc": "D1", "stops": [], "buses": [], "running": true, "quality": null, "out": null}"""))
        assertEquals(null to true, said(runs))
        assertFalse(runs.hasStopped)
        try {
            TestStrings.install("values-zh")
            assertEquals("暂无实时时间" to "明天 07:15 恢复", said(page("unknown")).first)
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun aStoppedServiceSaysWhenItsBackInSingaporeDays() {
        TestStrings.install()
        val now = at("2026-10-07T13:30:00Z")
        assertNull(Stopped.of(true, null, null, now))
        assertEquals(
            "Stopped for today" to "Back tomorrow at 7:40 AM",
            Stopped.of(false, "ended", at("2026-10-07T23:40:00Z"), now)!!.lines(true),
        )
        assertEquals(
            "Stopped for today" to "Back tomorrow at 07:40",
            Stopped.of(false, "ended", at("2026-10-07T23:40:00Z"), now)!!.lines(false),
        )
        val sat = at("2026-10-10T02:00:00Z")
        assertEquals(
            "No service today" to "Back Monday at 7:40 AM",
            Stopped.of(false, "noService", at("2026-10-11T23:40:00Z"), sat)!!.lines(true),
        )
        val early = at("2026-10-07T22:00:00Z")
        assertEquals("Not running yet" to "Starts at 7:04 AM", Stopped.of(false, "notYet", at("2026-10-07T23:04:00Z"), early)!!.lines(true))
        assertEquals("No time found: the first line only", "Stopped for today" to null, Stopped.of(false, "ended", null, now)!!.lines(true))
    }

    @Test
    fun aStoppedServiceInChinese() {
        TestStrings.install("values-zh")
        try {
            val now = at("2026-10-07T13:30:00Z")
            assertEquals("今天已停运" to "明天 07:40 恢复", Stopped.of(false, "ended", at("2026-10-07T23:40:00Z"), now)!!.lines(false))
            assertEquals(
                "今天不运行" to "星期一 07:40 恢复",
                Stopped.of(false, "noService", at("2026-10-11T23:40:00Z"), at("2026-10-10T02:00:00Z"))!!.lines(false),
            )
        } finally {
            TestStrings.install()
        }
    }

    @Test
    fun onlyABusSeenIsArriving() {
        assertTrue(BusTimes.arriving(30, "live"))
        assertFalse(BusTimes.arriving(45, "live"))
        assertFalse(BusTimes.arriving(30, "scheduled"))
        assertFalse(BusTimes.arriving(0, "stale"))
        assertFalse(BusTimes.arriving(null, "live"))
    }

    @Test
    fun theRoadSaysAnEstimateIsAboutAMinuteNeverArriving() {
        TestStrings.install()
        assertEquals("arriving at COM3", roadWords("COM3", 30, live = true))
        assertEquals("reaches COM3 in about 1 min", roadWords("COM3", 30, live = false))
        assertEquals("reaches COM3 in about 6 min", roadWords("COM3", 360, live = false))
        assertEquals("from COM3", roadWords("COM3", 0, live = false))
    }
}
