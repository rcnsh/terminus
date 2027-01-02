import Foundation
import Testing

@testable import Terminus

private let goldensFrom = parseISODate("2026-08-27T01:00:00Z")!
private let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")
    .standardized

private func golden(_ name: String) throws -> NextAnswer {
    let data = try Data(contentsOf: dir.appendingPathComponent("\(name).json"))
    return try JSONDecoder().decode(NextAnswer.self, from: data)
}

func goldenNames() -> [String] {
    let names = { (sub: String) in
        ((try? FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent(sub).path)) ?? [])
            .filter { $0.hasSuffix(".json") }
            .map { (sub.isEmpty ? "" : "\(sub)/") + String($0.dropLast(5)) }
    }
    return (names("") + names("zh")).sorted()
}

@Test func theGoldensAreFound() {
    #expect(goldenNames().count >= 40)
}

@Test(arguments: goldenNames())
func everyGoldenAnswerDecodes(name: String) throws {
    let data = try Data(contentsOf: dir.appendingPathComponent("\(name).json"))
    let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    if json["stops"] != nil {
        struct R: Decodable { let stops: [NearbyStop] }
        #expect(try !JSONDecoder().decode(R.self, from: data).stops.isEmpty)
        return
    }
    if json["items"] != nil {
        #expect(try !JSONDecoder().decode(DayPlan.self, from: data).items.isEmpty)
        return
    }
    let a = try JSONDecoder().decode(NextAnswer.self, from: data)
    let card = try #require(a.card, "\(name) has a card")
    let sent = try #require(json["card"] as? [String: Any])
    let present = { (key: String) in sent[key] != nil && !(sent[key] is NSNull) }
    if present("journey") { #expect(card.journey != nil, "card.journey") }
    if present("ride") { #expect(card.ride != nil, "card.ride") }
    if present("upcoming") { #expect(card.upcoming != nil, "card.upcoming") }
    if present("compare") { #expect(card.compare != nil, "card.compare") }
    if (sent["journey"] as? [String: Any])?["change"] is [String: Any] { #expect(card.journey?.change != nil, "journey.change") }
    if (sent["ride"] as? [String: Any])?["change"] is [String: Any] { #expect(card.ride?.change != nil, "ride.change") }
    #expect(card.actions?.count ?? 0 == (sent["actions"] as? [Any])?.count ?? 0, "card.actions")
}

@MainActor @Test func switchingToACachedTripRetiresMissedBuses() throws {
    let model = AppModel(snapshot: true)
    let trip = Target.place(key: "campus")
    let now = ServerClock.now
    let answer = try goldenEdited("place") { json in
        editCard(&json) { card in
            var compare = card["compare"] as! [String: Any]
            var rows = Array((compare["rows"] as! [[String: Any]]).prefix(2))
            rows[1]["leaveAt"] = ISO8601DateFormatter().string(from: now.addingTimeInterval(-10))
            compare["rows"] = rows
            card["compare"] = compare
        }
    }
    model.answers = [trip: answer]
    model.clock = now.addingTimeInterval(-20)
    #expect(answer.card?.compare?.open(at: model.clock)?.rows.count == 2)
    model.target = trip
    #expect(model.shown?.card?.compare?.open(at: model.clock) == nil)
}

@Test func theComparisonListsEveryBusAndSendsEachOneBackAsItCame() throws {
    let data = try Data(contentsOf: dir.appendingPathComponent("class-bus.json"))
    let compare = try #require(try JSONDecoder().decode(NextAnswer.self, from: data).card?.compare)
    let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    let sent = try #require(((json["card"] as? [String: Any])?["compare"] as? [String: Any])?["rows"] as? [[String: Any]])
    #expect(compare.trip == "4:600:UTOWN")
    #expect(compare.rows.count == sent.count)
    #expect(compare.rows.map(\.to?.fields) == sent.map { $0["to"] as? [String: String] })
    let index = compare.rows.firstIndex { $0.selected }
    let at = try #require(index)
    #expect(compare.rows[at].label == "Recommended" && compare.rows[at].recommended && compare.rows[at].to == nil)
    let later = compare.rows[at + 1]
    #expect(later.label == "Later" && later.leave == "~09:44" && later.bus.board == "~09:50" && later.slack == "1 min early")
    #expect(Set(compare.rows.map(\.id)).count == compare.rows.count)
    let onward = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: dir.appendingPathComponent("cross-road.json")))
    #expect(onward.card?.compare?.rows.contains { $0.onward == "off at TCOMS · 4 min walk" } == true)
    #expect(compare.stop == "PGP" && compare.walk == "5 min walk")
    #expect(onward.card?.compare?.stop == "Opp KR MRT")
    let zh = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: dir.appendingPathComponent("zh/class-bus.json")))
    #expect(zh.card?.compare?.rows.first?.label == "较早")
}

@Test func busesLeaveTheComparisonOneByOneEvenAfterAFailedRefresh() throws {
    var answer = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: dir.appendingPathComponent("class-bus.json")))
    answer.refreshFailed = true
    let compare = try #require(answer.card?.compare)
    let first = try #require(compare.rows.first?.leaveAt)
    #expect(compare.open(at: first.addingTimeInterval(-1))?.rows == compare.rows)
    #expect(compare.nextChange(after: first.addingTimeInterval(-1)) == first)
    #expect(compare.open(at: first)?.rows == Array(compare.rows.dropFirst()))
    let selected = compare.rows.first { $0.selected }
    let shown = try #require(selected)
    #expect(shown.leaveText(at: first) == "~09:36")
    let leaves = try #require(shown.leaveAt)
    #expect(shown.leaveText(at: leaves) == L("Now"))
    #expect(compare.open(at: .distantFuture) == nil)
    let alone = try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: dir.appendingPathComponent("home-headway.json")))
    #expect(alone.card?.compare == nil, "one bus and nothing to undo is no comparison")
}

@Test func aJourneyByBusShowsNoOtherBusLineFromAnOlderServer() throws {
    let old = try goldenEdited("class-bus") { o in
        editCard(&o) { c in
            var j = c["journey"] as! [String: Any]
            j["backupText"] = "Or go now: R2 at 09:06 from PGP"
            c["journey"] = j
        }
    }
    let byBus = AnswerDetail.JourneyRows.steps(try #require(old.card?.journey))
    #expect(!byBus.contains { $0.text.hasPrefix("Or go now") })
    let onFoot = AnswerDetail.JourneyRows.steps(try #require(try golden("class-walk").card?.journey))
    #expect(onFoot.contains { $0.text == "D1 would be 13 min" })
}

@Test func aChoiceCanBeUndoneUnlessAnotherVisibleRowDoesIt() throws {
    let chosen = { (own: Bool, other: Bool) in
        try goldenEdited("class-bus") { json in
            editCard(&json) { card in
                var compare = card["compare"] as! [String: Any]
                compare["rows"] = (compare["rows"] as! [[String: Any]]).map { row in
                    row.merging(["recommended": row["selected"] as! Bool ? own : other]) { $1 }
                }
                compare["choice"] = "Your choice"
                compare["reset"] = "Use recommendation"
                card["compare"] = compare
            }
        }.card?.compare
    }
    #expect(try golden("class-bus").card?.compare?.choice == nil)
    #expect(try chosen(true, false)?.choice == "Your choice")
    #expect(try chosen(true, false)?.offeredReset == "Use recommendation")
    #expect(try chosen(false, false)?.offeredReset == "Use recommendation")
    #expect(try chosen(false, true)?.offeredReset == nil)
}

@MainActor @Test func theHeaderCountsDownToTheChosenBus() throws {
    let now = try #require(parseISODate("2026-08-27T01:00:00Z"))
    let choose = { (json: inout [String: Any]) in
        editCard(&json) { card in
            var compare = card["compare"] as! [String: Any]
            var rows = compare["rows"] as! [[String: Any]]
            rows[0]["recommended"] = false
            compare["rows"] = rows
            card["compare"] = compare
        }
        json["leave"] = ["at": "2026-08-27T01:20:00Z", "svc": "D2", "board": "2026-08-27T01:25:00Z"]
    }
    let chosen = try goldenEdited("place", choose)
    let recommended = try golden("place")
    #expect(recommended.shownDeparture == recommended.departure && recommended.departure != nil)
    #expect(chosen.shownDeparture == parseISODate("2026-08-27T01:25:00Z"))
    let model = AppModel(snapshot: true)
    model.clock = now
    let walkIsBest = try goldenEdited("place") { json in
        choose(&json)
        json["departsAt"] = NSNull()
    }
    #expect(walkIsBest.departure == nil)
    for answer in [chosen, walkIsBest] {
        #expect(Header(model: model).lines(answer, resting: false, offline: nil, now: now).status?.spoken.contains("25") == true)
    }
    let guessed = try goldenEdited("place") { json in
        choose(&json)
        editCard(&json) { card in
            var journey = card["journey"] as! [String: Any]
            journey["live"] = false
            card["journey"] = journey
        }
    }
    let status = { Header(model: model).lines($0, resting: false, offline: nil, now: now).status }
    #expect(status(chosen)?.text.contains(L("Leaves in %@ min %@ s", "25", "0")) == true && status(chosen)?.color == .green)
    #expect(status(guessed)?.text.contains(L("Leaves in %@ min", "25")) == true && status(guessed)?.color == .orange)
    #expect(status(guessed)?.text == status(guessed)?.spoken)
}

@Test func aComparisonThatDoesNotSayWhichBusIsShownIsLeftOut() throws {
    func rows(_ selected: [Bool]) throws -> Compare {
        let rows = selected.map {
            #"{"label":"Later","selected":\#($0),"to":{"svc":"D2","stop":"PGP","board":"b"},"journey":{"bus":{"svc":"D2"}}}"#
        }
        return try JSONDecoder().decode(
            Compare.self, from: Data(#"{"trip":"t","rows":[\#(rows.joined(separator: ",")),{"label":5}]}"#.utf8))
    }
    #expect(try rows([true, false]).rows.count == 2)
    #expect(throws: DecodingError.self) { try rows([false, false]) }
    #expect(throws: DecodingError.self) { try rows([true, true]) }
}

@Test func crowdIsShownOnceWhenTheDetailSaysIt() throws {
    let a = try golden("place")
    #expect(a.detail.contains("crowding: high"))
    #expect(a.crowdText == nil)
}

@Test func classCardLinesComeFromTheServer() throws {
    let a = try golden("class-bus")
    #expect(a.isClassPlan)
    #expect(a.card?.catch == "Catch the ~09:42 R2 at PGP")
    #expect(a.card?.arrive == "Arrive ~09:51 · 9 min early")
    #expect(a.card?.crowd == "Crowding: medium")
    let at = try #require(a.leaveAt)
    #expect(a.leaveHeadline(now: at.addingTimeInterval(-1)) == "Leave by ~09:36")
    #expect(a.leaveHeadline(now: at) == "Leave now")
}

@Test func otherKindsAreNotClassCards() throws {
    for name in ["place", "free", "rest", "arrived", "home", "setup"] { #expect(try !golden(name).isClassPlan, "\(name)") }
    #expect(try golden("class-late").leaveLate)
}

@Test func versionsCompareNumerically() {
    #expect(isNewer("1.0.10", than: "1.0.9"))
    #expect(!isNewer("1.3.5", than: "1.3.5"))
    #expect(isNewer("2.0.0-beta", than: "1.3.10"))
    #expect(isNewer("2.0.0", than: "2.0.0-beta"))
    #expect(isNewer("2.0.0-beta.2", than: "2.0.0-beta"))
    #expect(!isNewer("2.0.0-beta", than: "2.0.0"))
    #expect(!isNewer("2.0.0-beta", than: "2.0.0-beta"))
    #expect(!isNewer("", than: "2.1.0"))
    #expect(isNewer("2.1.0", than: ""))
}

@Test func theServersErrorsAreShownAsSentences() {
    #expect(sentence("not a valid NUSMods share link") == "Not a valid NUSMods share link.")
    #expect(
        sentence("Nothing imported: no stop. Your timetable was not changed.")
            == "Nothing imported: no stop. Your timetable was not changed.")
}

@Test(arguments: ["free", "rest", "home"])
func theNextClassComesWithTheCard(name: String) throws {
    let u = try #require(golden(name).card?.upcoming)
    #expect(u.title.hasPrefix("CS2030 at "))
    #expect(u.where.hasPrefix("At "))
    #expect(!u.when.isEmpty)
}

@Test func waitingForABusWithNoTimeToLeaveByNamesTheBus() throws {
    let a = try golden("home-headway")
    #expect(a.leaveAt == nil)
    #expect(a.leaveHeadline() == "R1 at ~09:06")
}

private func nearbyFixture() throws -> [NearbyStop] {
    struct R: Decodable { let stops: [NearbyStop] }
    return try JSONDecoder().decode(R.self, from: Data(contentsOf: dir.appendingPathComponent("nearby-list.json"))).stops
}

private func nearby(_ json: String) throws -> [NearbyStop] {
    try JSONDecoder().decode([NearbyStop].self, from: Data(json.utf8))
}

@Test func nearbyWritesTheNextThreeBuses() throws {
    let stops = try nearbyFixture()
    let d2 = try #require(stops.first?.board.first { $0.svc == "D2" })
    #expect(NearbyBoard.eta(d2) == "4 min", "the server's words")
    let d = NearbyBoard.dest(d2)
    #expect(d.lead == "via " && d.place == "COM\u{a0}3" && d.trail == "")
    let buses = d2.buses
    #expect(buses.count == 3)
    #expect(buses.map { $0?.etaS } == [240, 840, 1560])
    #expect(NearbyBoard.pick(buses) == 0)
    #expect(NearbyBoard.cell(buses[0], first: true) == .init(figure: "4", trail: " min"))
    #expect(NearbyBoard.cell(buses[1], first: false) == .init(figure: "14"))
    #expect(NearbyBoard.cell(buses[2], first: false) == .init(mark: "~", figure: "26"))
    #expect(
        NearbyBoard.spoken(d2)
            == "Bus D2, via COM\u{a0}3, 4 minutes, live, then 14 minutes, then about 26 minutes")
    let a2 = try #require(stops.first?.board.first { $0.svc == "A2" })
    #expect(a2.buses.map { NearbyBoard.cell($0, first: false).whole } == ["–", "–", "–"])
    #expect(NearbyBoard.pick(a2.buses) == nil)
    #expect(NearbyBoard.dest(a2).place == "KR\u{a0}Bus\u{a0}Ter")
    #expect(NearbyBoard.spoken(a2) == "Bus A2, to KR\u{a0}Bus\u{a0}Ter, No time yet")
    let k = try #require(stops.first?.board.first { $0.svc == "K" })
    #expect(NearbyBoard.dest(k) == ("Ends here", nil, ""), "no place: all of it muted")
    let older = try #require(stops.dropFirst().first?.board.first { $0.svc == "D2" })
    #expect(NearbyBoard.pick(older.buses) == 0)
    #expect(NearbyBoard.cell(older.buses[0], first: true) == .init(figure: "4", trail: " min"))
    #expect(
        NearbyBoard.spoken(older) == "Bus D2, via KR\u{a0}MRT, 4 minutes, live, then 14 minutes, then about 26 minutes")
}

@Test func withNoNewerAnswerAServiceThatHasClosedIsListedWithItsNextStart() throws {
    struct R: Decodable { let stops: [NearbyStop] }
    let data = try Data(contentsOf: dir.appendingPathComponent("nearby-evening.json"))
    let stop = try JSONDecoder().decode(R.self, from: data).stops[0]
    let starts = try #require(stop.starts)
    let got = try #require(parseISODate("2026-08-27T12:00:00Z"))
    func said(_ time: String) -> (running: [String], stopped: [String]) {
        let now = parseISODate(time)!
        let (running, stopped) = stop.aged(got: got, now: now, old: 60).board.split(at: now)
        return (
            running.map { "\($0.svc) \($0.quality)" }.sorted(),
            stopped.map { "\($0.svc) \(starts.at(now)?.day(of: $0)?.label ?? "-")" }
        )
    }
    let rest = ["R1", "P", "R2"]
    #expect(said("2026-08-27T14:59:59Z").stopped == rest.map { "\($0) Tomorrow" })
    for (time, day) in [("2026-08-27T15:00:00Z", "Tomorrow"), ("2026-08-27T16:00:00Z", "Today")] {
        #expect(said(time) == ([], (["D2", "D1"] + rest).map { "\($0) \(day)" }), "\(time)")
    }
    #expect(said("2026-08-27T23:20:00Z") == (["D1 unknown", "D2 unknown"], rest.map { "\($0) Today" }))
    #expect(said("2026-08-28T15:10:00Z") == ([], ["D2 Tomorrow", "D1 Tomorrow"] + rest.map { "\($0) Monday" }), "the next closing too")
}

@Test func stoppedServicesAreListedByDayUntilEachStarts() throws {
    struct R: Decodable { let stops: [NearbyStop] }
    let stop = try JSONDecoder().decode(R.self, from: Data(contentsOf: dir.appendingPathComponent("nearby-night.json"))).stops[0]
    let starts = try #require(stop.starts)
    let (night, midnight) = (try #require(parseISODate("2026-08-27T15:50:00Z")), try #require(parseISODate("2026-08-27T16:00:00Z")))
    for (now, day) in [(night, "Tomorrow"), (midnight, "Today")] {
        let (running, stopped) = stop.board.split(at: now)
        #expect(running.isEmpty)
        #expect(stopped.compactMap { starts.at(now)?.day(of: $0)?.label } == Array(repeating: day, count: 5))
    }
    let first = try #require(stop.board.compactMap(\.resumes).min())
    #expect(Set(stop.board.split(at: first).running.map(\.svc)) == ["D1", "D2"])
    let d1 = try #require(stop.board.first { $0.svc == "D1" })
    #expect(
        NearbyBoard.spokenStart(d1, heading: starts.heading, day: "Tomorrow").hasSuffix("Service starts, Tomorrow, \(campusTime(first))"))
}

@Test func aBusEndingHereSaysSo() {
    #expect(NearbyBoard.dest(BoardRow(svc: "D2", etaS: 60, quality: "live", dest: "to UTown", ends: true)) == ("Ends here", nil, ""))
    #expect(NearbyBoard.dest(BoardRow(svc: "D2", etaS: nil, quality: "live", dest: "to UTown", ends: true)) == ("to UTown", nil, ""))
}

@Test func aDestinationWithoutItsPlaceIsAllMuted() {
    #expect(NearbyBoard.dest(BoardRow(svc: "K", etaS: nil, quality: "live", dest: "Ends here", destPlace: "PGP")) == ("Ends here", nil, ""))
}

@Test func theLargeTimeIsTheNextBus() {
    let live = NearbyBus(etaS: 780, quality: "live")
    #expect(NearbyBoard.pick([NearbyBus(etaS: 60, quality: "live"), live, live]) == 0)
    #expect(NearbyBoard.pick([NearbyBus(etaS: 60, quality: "scheduled"), nil, nil]) == 0)
    #expect(NearbyBoard.pick([NearbyBus(etaS: nil, quality: "ended"), live, nil]) == nil)
    #expect(NearbyBoard.pick([nil, nil, nil]) == nil)
}

@Test func nearbyCellsTakeTheirFiguresFromTheServersWords() {
    #expect(
        NearbyBoard.cell(NearbyBus(etaS: 360, quality: "scheduled", eta: "约 6 分钟"), first: true)
            == .init(mark: "~", figure: "6", trail: " 分钟"))
    #expect(
        NearbyBoard.cell(NearbyBus(etaS: 360, quality: "stale", eta: "6 min"), first: false)
            == .init(mark: "~", figure: "6"))
    #expect(
        NearbyBoard.cell(NearbyBus(etaS: 20, quality: "live", eta: "now"), first: true) == .init(figure: "now"))
    #expect(NearbyBoard.cell(NearbyBus(etaS: 660, quality: "live", eta: "11 min"), first: false).whole == "11")
}

@Test func nearbysFootSaysWhatATildeMeans() throws {
    let stops = try nearbyFixture()
    #expect(NearbyBoard.foot(stops) == ["~ is an estimate, not a live time."])
    let plain = try nearby(#"[{"stop":{"code":"A","name":"A"},"walkS":60,"board":[{"svc":"D1","etaS":240,"quality":"live"}]}]"#)
    #expect(NearbyBoard.foot(plain) == [])
    let now = { (q: String) in
        try nearby(
            #"[{"stop":{"code":"A","name":"A"},"walkS":60,"board":[{"svc":"D1","etaS":20,"eta":"\#(q == "live" ? "now" : "~1 min")","quality":"\#(q)"}]}]"#
        )
    }
    #expect(NearbyBoard.foot(try now("scheduled")) == ["~ is an estimate, not a live time."])
    #expect(NearbyBoard.foot(try now("live")) == [])
    let off = try nearby(
        #"[{"stop":{"code":"A","name":"A"},"walkS":60,"available":false,"board":[{"svc":"D1","etaS":240,"quality":"scheduled"}]}]"#)
    #expect(NearbyBoard.foot(off) == [])
}

@Test func nearbysColumnsAreAsWideAsTheirWidest() throws {
    let stops = try nearbyFixture()
    let l = NearbyLayout(stops, rowWidth: nil)
    #expect(l.scale == 1)
    #expect(l.badge >= NearbyLayout.badgeMin)
    let short = NearbyLayout(
        try nearby(#"[{"stop":{"code":"A","name":"A"},"walkS":60,"board":[{"svc":"K","etaS":240,"quality":"live"}]}]"#), rowWidth: nil)
    #expect(short.badge == NearbyLayout.badgeMin)
    #expect(NearbyLayout.badgeMin < 40)
    let rows = stops.flatMap(\.board)
    for i in 0..<3 {
        let widest =
            rows.map { r in
                NearbyLayout.width(
                    NearbyBoard.cell(r.buses[i], first: i == 0),
                    pick: i == NearbyBoard.pick(r.buses))
            }.max() ?? 0
        #expect(l.columns[i] >= widest)
    }
    let wide = NearbyLayout(
        try nearby(
            #"[{"stop":{"code":"A","name":"A"},"walkS":60,"board":[{"svc":"K","etaS":240,"quality":"live"},{"svc":"188e","paid":true,"etaS":240,"quality":"live"}]}]"#
        ), rowWidth: nil)
    #expect(wide.badge >= NearbyLayout.width("188e $", NearbyLayout.badgeFont()) + 2 * NearbyLayout.badgePadding)
    #expect(wide.badge > l.badge, "a public bus's $ widens every badge")
}

@Test func nearbyGivesWayInOrder() throws {
    let stops = try nearbyFixture()
    let rows = stops.flatMap(\.board)
    let full = NearbyLayout(stops, rowWidth: nil).columns
    var phase = 0
    for w in stride(from: 420, through: 120, by: -2).map(CGFloat.init) {
        let l = NearbyLayout(stops, rowWidth: w)
        let now = l.stacks ? 3 : l.scale < 1 ? 2 : l.gap == NearbyLayout.tightGap ? 1 : 0
        #expect(now >= phase, "at \(w): \(now) after \(phase)")
        phase = now
        #expect(l.scale >= NearbyLayout.minScale)
        if l.stacks {
            #expect(l.scale == 1 && l.columns == full, "stacked times at full size")
        } else {
            for r in rows { #expect(NearbyLayout.fits(r, width: l.destWidth(stacked: false)), "at \(w): \(r.svc)") }
        }
    }
    #expect(phase == 3, "narrow enough, every row stacks")
    #expect(!NearbyLayout(stops, rowWidth: 420).stacks)
}

@Test func nearbysPlacesStayWholeWhereTheyFit() {
    let w = NearbyLayout.width("Buona Vista Int", NearbyLayout.place())
    #expect(NearbyBoard.keptWhole("Buona Vista Int", width: w) == "Buona\u{a0}Vista\u{a0}Int")
    #expect(NearbyBoard.keptWhole("Buona Vista Int", width: w - 10) == "Buona Vista Int")
    #expect(NearbyBoard.keptWhole("KR\u{a0}Bus\u{a0}Ter", width: 30) == "KR Bus Ter")
    let r = BoardRow(svc: "151", etaS: 240, quality: "live", dest: "to Hougang Central Int", destPlace: "Hougang Central Int")
    let place = NearbyLayout.width("Hougang Central Int", NearbyLayout.place())
    #expect(NearbyLayout.lines(r, width: 1000) == 1)
    #expect(NearbyLayout.lines(r, width: place) == 2, "to / Hougang Central Int")
    let broken = NearbyLayout.width("to Hougang", NearbyLayout.place()) + 2
    #expect(broken < place)
    #expect(NearbyLayout.fits(r, width: broken), "to Hougang / Central Int")
    #expect(!NearbyLayout.fits(r, width: 60), "three lines don't fit")
    #expect(NearbyLayout.longestWord(r) == NearbyLayout.width("Hougang", NearbyLayout.place()))
}

@Test func aTimetableGuessInNearbyIsNeverShownAsLive() throws {
    let said = { (b: NearbyBus, first: Bool) in NearbyBoard.said(b, first: first) }
    #expect(said(NearbyBus(etaS: 60, quality: "live", eta: "1 min"), true) == "1 minute, live")
    #expect(said(NearbyBus(etaS: 60, quality: "live", eta: "1 min"), false) == "1 minute")
    #expect(said(NearbyBus(etaS: 360, quality: "scheduled"), true) == "about 6 minutes, estimated")
    #expect(said(NearbyBus(etaS: 360, quality: "stale"), true) == "about 6 minutes")
    #expect(said(NearbyBus(etaS: 30, quality: "live", eta: "now"), true) == "Arriving")
    #expect(said(NearbyBus(etaS: 30, quality: "scheduled", eta: "~1 min"), true) == "about 1 minute, estimated")
    #expect(said(NearbyBus(etaS: nil, quality: "ended"), true) == nil)
    #expect(
        NearbyBoard.cell(NearbyBus(etaS: 30, quality: "scheduled", eta: "~1 min"), first: true)
            == .init(mark: "~", figure: "1", trail: " min"))
    let row = BoardRow(
        svc: "D2", etaS: 240, quality: "live",
        later: [.init(etaS: 900, quality: "scheduled"), .init(etaS: 1500, quality: "live")], dest: "to UTown")
    #expect(
        NearbyBoard.spoken(row)
            == "Bus D2, to UTown, 4 minutes, live, then about 15 minutes, then 25 minutes")
}

@Test func theTwoWaysOfNotGoingShareOneMenu() {
    let skip = CardAction(id: "skipped", label: "Not going", trip: "t")
    let away = CardAction(id: "away", label: "Not on campus today", trip: "t")
    let undo = CardAction(id: "reset", label: "Undo", trip: "u")
    #expect(AnswerDetail.grouped([skip, away, undo]) == [[skip, away], [undo]])
    #expect(AnswerDetail.grouped([skip, undo]) == [[skip], [undo]])
}

private func goldenEdited(_ name: String, _ edit: (inout [String: Any]) -> Void) throws -> NextAnswer {
    var o = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("\(name).json"))) as? [String: Any])
    edit(&o)
    return try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: o))
}

private func editCard(_ o: inout [String: Any], _ edit: (inout [String: Any]) -> Void) {
    var card = o["card"] as? [String: Any] ?? [:]
    edit(&card)
    o["card"] = card
}

@Test func oneBrokenActionLeavesTheCard() throws {
    let a = try goldenEdited("class-late") { o in
        editCard(&o) { c in c["actions"] = (c["actions"] as? [Any] ?? []) + [["id": 5, "label": NSNull()]] }
    }
    let card = try #require(a.card, "the card survives")
    #expect(card.actions?.map(\.id) == ["skipped"], "only the broken action is left out")
    #expect(card.glance == "R2 09:06")
}

@Test func brokenNestedPartsOfTheCardAreLeftOut() throws {
    let a = try goldenEdited("free") { o in
        editCard(&o) { c in
            c["upcoming"] = "tomorrow"
            c["actions"] = "none"
            c["late"] = "no"
        }
    }
    let card = try #require(a.card)
    #expect(card.upcoming == nil)
    #expect(card.actions == nil)
    #expect(card.late == nil)
    #expect(card.kind == "free")
    #expect(card.glance == "No trips")
}

@Test(arguments: ["teleport", "nearby"]) func aMissingOrUnknownKindIsATrip(_ other: String) throws {
    let missing = try goldenEdited("place") { o in editCard(&o) { $0.removeValue(forKey: "kind") } }
    #expect(missing.card?.kind == "trip")
    let unknown = try goldenEdited("class-bus") { o in editCard(&o) { $0["kind"] = other } }
    #expect(unknown.card?.kind == "trip")
    #expect(unknown.card?.leaveBy == "Leave by ~09:36")
    let number = try goldenEdited("place") { o in editCard(&o) { $0["kind"] = 3 } }
    #expect(number.card?.kind == "trip")
}

@Test func anUnknownPhaseAndQualityAreNeitherATripNorLive() throws {
    let a = try goldenEdited("class-bus") { o in
        o["quality"] = "predicted"
        editCard(&o) { $0["phase"] = "boarding" }
    }
    #expect(a.card?.phase == "boarding")
    #expect(a.quality == "predicted")
    #expect(a.leaveHeadline(now: .distantPast) == "Leave by ~09:36")
    #expect(Header.dotColor(a.quality, error: false, nearby: false) == .gray)
    #expect(Header.dotColor("live", error: false, nearby: false) == .green)
}

@Test func theDestinationNeedsNoCode() throws {
    let a = try goldenEdited("class-bus") { o in
        var d = o["dest"] as? [String: Any] ?? [:]
        d.removeValue(forKey: "to")
        o["dest"] = d
    }
    #expect(a.dest?.label != nil)
    #expect(a.dest?.to == nil)
}

@MainActor @Test func theMenuBarShowsTheServersGlance() throws {
    let m = AppModel(snapshot: true)
    for name in ["class-bus", "place", "free", "home", "setup"] {
        m.answers[.plan] = try golden(name)
        #expect(m.menuTitle(at: goldensFrom) == m.plan?.card?.glance && m.plan?.card?.glance != nil, "\(name)")
    }
}

@MainActor @Test func theMenuBarDropsTheTextOfAnOldCardOfflineOrNot() throws {
    let m = AppModel(snapshot: true)
    m.answers[.plan] = try golden("class-bus")
    let stale = try #require(m.plan?.card?.staleAt.flatMap(parseISODate))
    for error in [nil, "Offline"] {
        m.error = error
        #expect(m.menuTitle(at: stale.addingTimeInterval(-1)) == "Leave ~09:36")
        #expect(m.menuTitle(at: stale) == nil)
    }
}

@MainActor @Test func onlyAnAnswerWithoutACardIsOldWithoutStaleAt() throws {
    let m = AppModel(snapshot: true)
    let now = try #require(parseISODate("2026-08-27T15:59:59Z"))
    for name in ["class-bus", "setup", "rest", "free"] {
        let a = try goldenEdited(name) { o in editCard(&o) { $0["staleAt"] = NSNull() } }
        #expect(!m.isOld(a, at: now), "\(name)")
        #expect(m.isOld(a, at: now.addingTimeInterval(1)), "\(name) is from the day before")
    }
    let noCard = try goldenEdited("place") { $0.removeValue(forKey: "card") }
    #expect(m.isOld(noCard, at: now))
    #expect(!m.isOld(nil, at: now))
}

@MainActor @Test func offThePlansTabTheMenuBarsPlanIsReused() throws {
    let m = AppModel(snapshot: true)
    let a = try golden("class-bus")
    let staleAt = try #require(a.staleAt)
    let fetched = staleAt.addingTimeInterval(-120)
    #expect(m.planDue(at: fetched), "no plan yet")
    m.answers[.plan] = a
    #expect(m.planDue(at: fetched), "never fetched here")
    m.planFetched = fetched
    #expect(!m.planDue(at: fetched.addingTimeInterval(60), local: fetched.addingTimeInterval(60)), "a minute old, nothing passed")
    #expect(m.planDue(at: fetched.addingTimeInterval(60), local: fetched.addingTimeInterval(301)), "over 5 minutes old")
    #expect(m.planDue(at: staleAt, local: fetched.addingTimeInterval(120)), "one of its own times has passed")
}

@Test func theServersClockComesFromItsDateHeader() throws {
    let local = try #require(ServerClock.parseHTTPDate("Wed, 07 Oct 2026 01:14:02 GMT"))
    #expect(local == parseISODate("2026-10-07T01:14:02Z"))
    #expect(ServerClock.parseHTTPDate("yesterday") == nil)
    #expect(ServerClock.skew(server: local.addingTimeInterval(2.9), local: local) == 0)
    #expect(ServerClock.skew(server: local.addingTimeInterval(-2.9), local: local) == 0)
    #expect(ServerClock.skew(server: local.addingTimeInterval(90), local: local) == 90, "this Mac is 90 s slow")
    #expect(ServerClock.skew(server: local.addingTimeInterval(-45), local: local) == -45, "this Mac is 45 s fast")
    let url = URL(string: "https://terminus.run/me/next")!
    let fresh = try #require(
        HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: nil,
            headerFields: ["Date": "Wed, 07 Oct 2026 01:15:32 GMT", "Cache-Control": "no-store"]))
    #expect(ServerClock.skew(from: fresh, at: local) == 90)
    let cached = try #require(
        HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: nil,
            headerFields: ["Date": "Wed, 07 Oct 2026 01:15:32 GMT", "Cache-Control": "private, max-age=5"]))
    #expect(ServerClock.skew(from: cached, at: local) == nil, "a cached answer was dated when it was first sent")
    #expect(ServerClock.now(local: local, skew: 90) == local.addingTimeInterval(90))
}

@Test func theCardSaysItsTitleAndHeading() throws {
    let bus = try golden("class-bus")
    #expect(bus.card?.title == "R2 · 09:06")
    #expect(bus.card?.heading == "Next class · GEA1000 @ UTown")
    #expect(try golden("scheduled").card?.title == "A1 · ~09:11", "an estimate keeps its ~")
    #expect(try golden("free").card?.heading == nil)
    #expect(try golden("riding").card?.phaseText == "On the bus")
}

@Test func theReminderGoesWhenTheServerSays() throws {
    let bus = try golden("class-bus")
    let at = try #require(bus.card?.remindAt.flatMap(parseISODate))
    let leave = try #require(bus.leaveAt)
    #expect(at < leave)
    #expect(try golden("place").card?.remindAt == nil, "no reminder for this trip")
}

@Test func theJourneyComesAsSteps() throws {
    let j = try #require(try golden("class-bus").card?.journey)
    #expect(j.title == "To GEA1000 @ UTown · starts 10:00")
    #expect(j.walkText == "5 min walk")
    #expect(j.rideText == "10 min ride")
    #expect(j.arriveText == "Arrive ~09:51 · 9 min early")
    #expect(j.backupText == nil)
    #expect(j.bus?.svc == "R2")
    let odd = try goldenEdited("class-bus") { o in
        editCard(&o) { c in
            var j = c["journey"] as? [String: Any] ?? [:]
            j["walkText"] = 5
            c["journey"] = j
        }
    }
    #expect(odd.card?.journey?.walkText == nil)
    #expect(odd.card?.journey?.title == j.title)
}

@Test func aTripThatChangesBusesCarriesTheSecondBus() throws {
    let j = try #require(try golden("change-class").card?.journey)
    #expect(j.bus?.svc == "K")
    #expect(j.rideText == "14 min ride · change at Kent Vale to the 09:42 P · 14 min ride")
    let c = try #require(j.change)
    #expect(c.bus.svc == "P")
    #expect(c.firstRideText == "14 min ride · off at Kent Vale")
    #expect(c.changeText == "Change at Kent Vale · 5 min wait")
    #expect(try golden("class-bus").card?.journey?.change == nil)
    let r = try #require(try golden("change-riding").card?.ride)
    #expect(r.stops.last?.name == "Kent Vale")
    #expect(r.change?.text == "Then P at 09:42 from Kent Vale")
}

private func busRows(_ a: NextAnswer) throws -> [String] {
    AnswerDetail.JourneyRows.steps(try #require(a.card?.journey)).filter { $0.icon == "bus.fill" }.map(\.text)
}

@Test func theJourneySaysWhereToBoard() throws {
    #expect(try busRows(golden("place")) == ["A1 from PGP · 2 min ride"])
    #expect(try busRows(golden("cross-road")) == ["D2 from Opp KR MRT · 5 min ride"])
    #expect(
        try busRows(golden("change-class")) == ["K from PGP · 14 min ride · off at Kent Vale", "P from Kent Vale · 14 min ride"])
    let bare = try goldenEdited("place") { o in
        editCard(&o) { c in
            var j = c["journey"] as? [String: Any] ?? [:]
            j["bus"] = ["svc": "A1", "stop": 7, "paid": "yes"] as [String: Any]
            c["journey"] = j
        }
    }
    #expect(try busRows(bare) == ["A1 · 2 min ride"])
}

@Test func aBusWithAFareIsMarkedInTheJourney() throws {
    #expect(try busRows(golden("public-wins")) == ["95 ($) from IT · 5 min ride"])
    let change = try goldenEdited("change-class") { o in
        editCard(&o) { c in
            var j = c["journey"] as? [String: Any] ?? [:]
            var second = j["change"] as? [String: Any] ?? [:]
            var bus = second["bus"] as? [String: Any] ?? [:]
            bus["paid"] = true
            second["bus"] = bus
            j["change"] = second
            c["journey"] = j
        }
    }
    #expect(try busRows(change).last == "P ($) from Kent Vale · 14 min ride")
}

@Test func theRideGoesFromBoardingToGettingOff() throws {
    let r = try #require(try golden("riding").card?.ride)
    #expect(r.svc == "R2")
    #expect(r.stops.first?.name == "PGP")
    #expect(r.stops.last?.name == "UTown")
    let board = try #require(parseISODate(r.board))
    let arrive = try #require(parseISODate(r.arrive))
    #expect(r.progress(at: board.addingTimeInterval(-60)) == 0)
    #expect(r.passed(at: board) == 0)
    #expect(r.passed(at: board.addingTimeInterval(arrive.timeIntervalSince(board) / 2)) == 3, "halfway: three of six stops passed")
    #expect(r.passed(at: arrive) == r.stops.count - 1)
    let short = try goldenEdited("riding") { o in
        editCard(&o) { c in
            var ride = c["ride"] as? [String: Any] ?? [:]
            ride["stops"] = [["code": "PGP", "name": "PGP"]]
            c["ride"] = ride
        }
    }
    #expect(short.card != nil && short.card?.ride == nil, "one stop is no ride")
}

@MainActor @Test(arguments: ["riding", "assumed-riding", "change-riding", "change-riding-second"])
func theRideIsDrawnInItsServicesColour(_ name: String) throws {
    var color: String?
    let ride = try goldenEdited(name) { o in editCard(&o) { c in color = (c["ride"] as? [String: Any])?["color"] as? String } }.card?.ride
    let line = AnswerDetail.RideLine(ride: try #require(ride))
    #expect(color != nil && line.color == color)
    let older = try goldenEdited(name) { o in
        editCard(&o) { c in
            var ride = c["ride"] as? [String: Any] ?? [:]
            ride["color"] = nil
            c["ride"] = ride
        }
    }
    #expect(older.card?.ride != nil && older.card?.ride?.color == nil)
}

extension TokenStoreTests {
    @MainActor @Test func aSetupCardAsksForSetup() throws {
        let m = AppModel(snapshot: true)
        m.paired = true
        m.answers[.plan] = try golden("setup")
        #expect(m.plan?.card?.kind == "setup")
        #expect(m.wantsSetup)
        #expect(m.menuTitle(at: goldensFrom) == "Set up")
        m.answers[.plan] = try golden("no-timetable")
        #expect(!m.wantsSetup, "no timetable yet is a free day, not setup")
    }
}

@Test func todaysLinesComeFromTheServer() throws {
    let day = try JSONDecoder().decode(DayPlan.self, from: Data(contentsOf: dir.appendingPathComponent("day.json")))
    #expect(day.items[0].line == "Leave by ~09:36 · R2 from PGP")
    #expect(day.items.count == 2)
    #expect(day.items[1].title == "CS2030 @ COM4")
    #expect(day.items[1].line == "Leave by ~13:40 · D1 from UTown")
}

@Test func theSearchFollowsTheSharedCases() throws {
    struct Fixture: Decodable {
        struct Section: Decodable {
            struct Query: Decodable {
                let q: String
                let expect: [String]
                let why: String?
            }
            let limit: Int
            let index: [Destination]
            let queries: [Query]
        }
        let destinations: Section
    }
    let f = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: dir.appendingPathComponent("../search.json"))).destinations
    #expect(!f.queries.isEmpty)
    for c in f.queries {
        let got = rankDestinations(f.index, c.q, max: f.limit).map { "\($0.kind):\($0.code)" }
        #expect(got == c.expect, "\(c.q.debugDescription): \(c.why ?? "")")
    }
    #expect(rankDestinations(f.index, "a").count <= 8, "8 by default")
}

@Test func aResidencesWalkIsTheServers() throws {
    let json =
        #"{"stops": [], "residences": [{"code": "PGPR", "name": "PGP Residences", "stops": ["PGP"], "walkM": 300, "walkMin": 6}]}"#
    let c = try JSONDecoder().decode(Campus.self, from: Data(json.utf8))
    let pgp = try #require(c.residences.first { $0.code == "PGPR" })
    var profile = ProfileDoc([:])
    profile.setResidence(pgp)
    #expect(profile.homeWalkMin == 6, "not 300 m at 1.3 m/s (4 min)")
    var limited = ProfileDoc(["limits": ["homeWalkMin": ["min": 0, "max": 3]]])
    limited.setResidence(pgp)
    #expect(limited.homeWalkMin == 3, "held to the account's limit")
}

@Test func theProfileSaysItsLimits() {
    let l = ProfileDoc(["limits": ["homeStops": 4, "places": 20, "placeLabel": 30, "homeWalkMin": ["min": 1, "max": 45]]]).limits
    #expect(l.homeStops == 4)
    #expect(l.places == 20)
    #expect(l.placeLabel == 30)
    #expect(l.homeWalkMin == 1...45)
    let old = ProfileDoc([:]).limits
    #expect(old.homeStops == 3 && old.places == 12 && old.placeLabel == 24 && old.homeWalkMin == 0...30, "today's values without them")
}

@Test func theRideIsSpokenAsTheNextStopAndWhatsLeft() {
    let stops = ["PGP", "Kent Ridge MRT", "LT27", "UTown"]
    #expect(AnswerDetail.RideLine.spoken(stops, passed: 0) == "Next stop: Kent Ridge MRT. 3 stops to go, getting off at UTown.")
    #expect(AnswerDetail.RideLine.spoken(stops, passed: 2) == "Next stop: UTown, where you get off.")
    #expect(AnswerDetail.RideLine.spoken(stops, passed: 3) == "Next stop: UTown, where you get off.")
}

@MainActor @Test func restingTheMacIsLocatedOnlyOnceTheRestEnds() throws {
    let m = AppModel(snapshot: true)
    let a = try golden("rest")
    let ends = try #require(a.planChanges)
    #expect(m.wantsFix(at: ends), "no plan yet")
    m.answers[.plan] = a
    #expect(!m.wantsFix(at: ends.addingTimeInterval(-60)), "resting, popover closed")
    #expect(m.wantsFix(at: ends), "the rest's end has come")
}

@Test func atTheStopTheCountdownIsToTheBus() throws {
    let idle = try goldenEdited("class-bus") { _ in }
    #expect(idle.countdownAt == idle.leaveAt)
    let a = try goldenEdited("class-bus") { o in editCard(&o) { $0["phase"] = "waiting" } }
    let board = try #require(a.leave?.board.flatMap(parseISODate))
    #expect(a.countdownAt == board)
    #expect(board > a.leaveAt!)
}

@Test func theReportSheetKnowsWhenTimesAreNUSs() throws {
    #expect(try golden("class-late").card?.fromNus == true)
    #expect(try golden("public-wins").card?.fromNus == nil, "a public bus's times are LTA's")
    #expect(try golden("scheduled").card?.fromNus == nil, "an estimate is ours")
}

@MainActor @Test func theReportSheetOffersTheReasonsThatFit() throws {
    let ids = { (name: String) in ReportForm.offered(try golden(name).card?.reasons).map(\.id) }
    #expect(try ids("class-bus") == ["never-came", "times-off", "wrong-stop", "walk-longer", "wrong-class"])
    #expect(try ids("riding") == ["times-off", "wrong-stop", "walk-longer", "wrong-class"], "on the bus, it did come")
    #expect(try ids("rest") == [], "a day that's done has no bus or trip")
    #expect(ReportForm.offered(nil).count == 5, "a server that doesn't say offers them all")
}

@Test func nearbyCountsDownFromHalfAMinuteAndIsOldOnceTheNextAnswerIsLate() {
    let later = [BoardRow.Later(etaS: 400, quality: "live", eta: "7 min")]
    let leaves = BoardRow(svc: "D2", etaS: 80, quality: "live", eta: "1 min")
    let gone = BoardRow(svc: "D1", etaS: 50, quality: "live", eta: "1 min")
    let followed = BoardRow(svc: "R1", etaS: 50, quality: "live", later: later, eta: "1 min")
    func said(_ r: BoardRow, lowPower: Bool) -> [String] {
        [29, 31, 59, 61, 74, 76].map {
            let row = r.aged(got: .distantPast, now: .distantPast.addingTimeInterval($0), old: AppModel.nearbyOldS(lowPower: lowPower))
            return "\(row.etaS ?? -1) \(row.quality)"
        }
    }
    #expect(said(leaves, lowPower: false) == ["80 live", "49 live", "21 live", "19 stale", "6 stale", "4 stale"])
    #expect(said(leaves, lowPower: true) == ["80 live", "49 live", "21 live", "19 live", "6 live", "4 stale"])
    #expect(said(gone, lowPower: false) == ["50 live", "19 live", "-1 scheduled", "-1 unknown", "-1 unknown", "-1 unknown"])
    #expect(said(gone, lowPower: true) == ["50 live", "19 live", "-1 scheduled", "-1 scheduled", "-1 scheduled", "-1 unknown"])
    #expect(said(followed, lowPower: true) == ["50 live", "19 live", "341 live", "339 live", "326 live", "324 stale"])
}
