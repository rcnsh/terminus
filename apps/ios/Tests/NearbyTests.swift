import Foundation
import SwiftUI
import Testing

@testable import Terminus

private let fetched = Date(timeIntervalSince1970: 1_800_000_000)

private func at(_ s: TimeInterval) -> Date { fetched.addingTimeInterval(s) }

private func stops(_ json: String) -> [NearbyStop] {
    struct R: Decodable { let stops: [NearbyStop] }
    return (try? JSONDecoder().decode(R.self, from: Data(json.utf8)))?.stops ?? []
}

private func stop(_ code: String, opposite: String? = nil, board: String = "[]") -> NearbyStop {
    let opp = opposite.map { #","opposite":"\#($0)""# } ?? ""
    return stops(#"{"stops":[{"stop":{"code":"\#(code)","name":"\#(code)"},"walkS":60\#(opp),"board":\#(board)}]}"#)[0]
}

private let utown = stop(
    "UTOWN",
    board: """
        [{"svc":"D2","etaS":370,"quality":"live","color":"#8e44c9","towards":["University Health Centre","COM 3"],"crowd":"medium",
          "later":[{"etaS":960,"quality":"live"}]},
         {"svc":"D1","etaS":190,"quality":"live","color":"#ec4fa0","towards":["Yusof Ishak House","COM 3"],"crowd":"low",
          "later":[{"etaS":660,"quality":"scheduled"},{"etaS":1140,"quality":"live"}]},
         {"svc":"R1","etaS":540,"quality":"scheduled","towards":["Yusof Ishak House","Prince George's Park"]},
         {"svc":"E","etaS":null,"quality":"ended"}]
        """)

@Test func nearbySoonestFirstWithTheirClockTimes() {
    let buses = NearbyBoard.buses(utown, fetchedAt: fetched, now: fetched)
    #expect(buses.map(\.svc) == ["D1", "D2", "R1"])
    #expect(buses[0].at == at(190))
    #expect(buses[0].later == [at(660), at(1140)])
    #expect(buses[0].next == "Yusof Ishak House")
    #expect(buses[0].end == "COM 3")
    #expect(buses[0].color == "#ec4fa0")
}

@Test func nearbyBusStaysAMinuteAfterItsDueThenTheNextTakesItsPlace() throws {
    let due = at(190)
    #expect(NearbyBoard.buses(utown, fetchedAt: fetched, now: due.addingTimeInterval(59)).first { $0.svc == "D1" }?.at == due)
    let d1 = try #require(NearbyBoard.buses(utown, fetchedAt: fetched, now: due.addingTimeInterval(61)).first { $0.svc == "D1" })
    #expect(d1.at == at(660))
    #expect(d1.later == [at(1140)])
    #expect(!d1.live)
    #expect(d1.crowd == nil)
}

@Test func nearbyServiceWithEveryBusGoneIsDropped() {
    #expect(NearbyBoard.buses(utown, fetchedAt: fetched, now: at(600)).map(\.svc) == ["D1", "D2"])
}

@Test func nearbyEndIsNamedOnlyWhenTwoBusesShownStopNextAtTheSamePlace() throws {
    let buses = NearbyBoard.buses(utown, fetchedAt: fetched, now: fetched)
    let d1 = try #require(buses.first { $0.svc == "D1" })
    let r1 = try #require(buses.first { $0.svc == "R1" })
    let d2 = try #require(buses.first { $0.svc == "D2" })
    #expect(NearbyBoard.endIfNeeded(d1, shown: buses) == "COM 3")
    #expect(NearbyBoard.endIfNeeded(r1, shown: buses) == "Prince George's Park")
    #expect(NearbyBoard.endIfNeeded(d2, shown: buses) == nil)
    #expect(NearbyBoard.endIfNeeded(d1, shown: [d1, d2]) == nil)
}

@Test func nearbySameNextStopAndEndNeedsNoEnd() {
    let a = StopBus(
        svc: "A1", color: nil, paid: false, at: fetched, live: true, crowd: nil, next: "LT27", end: "Kent Ridge Bus Terminal",
        endsHere: false, later: [])
    let k = StopBus(
        svc: "K", color: nil, paid: false, at: fetched, live: true, crowd: nil, next: "LT27", end: "Kent Ridge Bus Terminal",
        endsHere: false, later: [])
    #expect(NearbyBoard.endIfNeeded(a, shown: [a, k]) == nil)
}

@Test func nearbyRedrawnAsEachMinuteGoesUntilTheTimesAreOld() {
    let buses = NearbyBoard.buses(utown, fetchedAt: fetched, now: fetched)
    let old = at(180)
    var moments: [Date] = []
    var t = fetched
    while moments.count < 6, let next = NearbyBoard.redrawAt(buses, now: t, minutesUntil: old) {
        moments.append(next)
        t = next
    }
    #expect(moments == [10, 60, 70, 120, 130, 250].map { at(TimeInterval($0)) })
}

@Test func nearbyTimelineWorksTheBusesOutAgainAtEachMoment() {
    let moments = NearbyBoard.redraws({ _ in [utown] }, fetchedAt: fetched, now: at(200), until: at(800), minutesUntil: nil)
    #expect(moments == [250, 430, 600, 720].map { at(TimeInterval($0)) })
    #expect(NearbyBoard.redraws({ _ in [utown] }, fetchedAt: fetched, now: fetched, until: at(3600), minutesUntil: nil, max: 2).count == 2)
}

@Test func nearbyMinutesRoundDownAndStopFarOff() {
    let due = at(3600)
    func left(_ before: TimeInterval) -> Int? { NearbyBoard.minutesLeft(due, now: due.addingTimeInterval(-before)) }
    #expect(left(6 * 60 + 59) == 6)
    #expect(left(6 * 60) == 6)
    #expect(left(6 * 60 - 0.001) == 5)
    #expect(left(59.999) == 0)
    #expect(left(-10) == 0)
    #expect(left(NearbyBoard.minutesUnder - 0.001) == 14)
    #expect(left(NearbyBoard.minutesUnder) == nil)
}

@Test func nearbyMinutesAreWorded() {
    #expect(NearbyBoard.minutesText(0, live: true) == L("now"))
    #expect(NearbyBoard.minutesText(0, live: false) == L("~%@ min", "1"))
    #expect(NearbyBoard.minutesText(6, live: true) == L("%@ min", "6"))
    #expect(NearbyBoard.minutesText(6, live: false) == L("~%@ min", "6"))
}

private func isoAt(_ s: TimeInterval) -> String { ISO8601DateFormatter().string(from: at(s)) }

private let night = stop(
    "PGPF",
    board: """
        [{"svc":"A2","etaS":null,"quality":"","towards":["TCOMS","Kent Ridge Bus Terminal"],"running":false,"stopped":"notYet",
          "resumesAt":"\(isoAt(20_000))"},
         {"svc":"K","etaS":null,"quality":"","towards":[],"running":false,"stopped":"notYet","resumesAt":"\(isoAt(19_000))"},
         {"svc":"E","etaS":null,"quality":"","running":false,"stopped":"noService"}]
        """)

@Test func nearbyWithNothingRunningEachServicesFirstBusSoonestFirst() {
    let buses = NearbyBoard.buses(night, fetchedAt: fetched, now: fetched, skew: 2)
    #expect(buses.map(\.svc) == ["K", "A2"])
    #expect(buses.allSatisfy { $0.first && !$0.live })
    #expect(buses[0].at == at(19_000 - 2))
    #expect(buses[0].endsHere)
    #expect(buses[1].next == "TCOMS")
    #expect(NearbyBoard.redrawAt(buses, now: fetched, minutesUntil: at(30_000)) == at(19_000 - 2 + NearbyBoard.gone))
}

@Test func nearbyRunningBusHidesTheFirstBuses() {
    let mixed = stop(
        "PGPF",
        board: """
            [{"svc":"D2","etaS":300,"quality":"live","towards":["TCOMS","COM 3"]},
             {"svc":"K","etaS":null,"quality":"","running":false,"stopped":"notYet","resumesAt":"\(isoAt(19_000))"}]
            """)
    #expect(NearbyBoard.buses(mixed, fetchedAt: fetched, now: fetched).map(\.svc) == ["D2"])
}

@Test func nearbyFirstBusPastIsntShown() {
    #expect(NearbyBoard.buses(night, fetchedAt: fetched, now: at(19_500)).map(\.svc) == ["A2"])
}

@Test func nearbyFirstBusSaysWhichDay() {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .campus
    let wed = cal.date(from: DateComponents(year: 2026, month: 10, day: 7, hour: 22))!
    #expect(NearbyBoard.firstLabels(wed.addingTimeInterval(1800), now: wed) == [L("Starts today"), L("Today")])
    #expect(Array(NearbyBoard.firstLabels(wed.addingTimeInterval(9 * 3600), now: wed).prefix(2)) == [L("Starts tomorrow"), L("Tomorrow")])
    let f = DateFormatter()
    f.locale = Lang.locale
    f.timeZone = .campus
    f.setLocalizedDateFormatFromTemplate("EEEE")
    let fri = wed.addingTimeInterval(86400 + 9 * 3600)
    #expect(Array(NearbyBoard.firstLabels(fri, now: wed).prefix(2)) == [L("Starts %@", f.string(from: fri)), f.string(from: fri)])
}

@Test func nearbyBesideIsTheOppositeStopAcrossTheRoad() {
    let bus = #"[{"svc":"A1","etaS":120,"quality":"live"}]"#
    let list = [stop("YIH", opposite: "YIH-OPP"), stop("CLB", board: bus), stop("YIH-OPP")]
    #expect(NearbyBoard.beside(list) { NearbyBoard.buses($0, fetchedAt: fetched, now: fetched) }?.stop.code == "YIH-OPP")
}

@Test func nearbyWithNoOppositeStopBesideIsTheNextStopWithABus() {
    let bus = #"[{"svc":"D2","etaS":120,"quality":"live"}]"#
    let list = [stop("COM3"), stop("TCOMS"), stop("BIZ2", board: bus)]
    #expect(NearbyBoard.beside(list) { NearbyBoard.buses($0, fetchedAt: fetched, now: fetched) }?.stop.code == "BIZ2")
    #expect(NearbyBoard.beside(Array(list.prefix(2))) { NearbyBoard.buses($0, fetchedAt: fetched, now: fetched) } == nil)
}

@Test func nearbyBusKeepsThePlacesItPassesAndTheStopItsHeading() {
    let list = stops(
        #"{"stops":[{"stop":{"code":"YIH-OPP","name":"YIH"},"walkS":60,"viaText":"to Science, Kent Ridge MRT","board":[{"svc":"A2","etaS":120,"quality":"live","via":["Science","Kent Ridge MRT"," ","PGP"]}]},{"stop":{"code":"LT27","name":"LT 27"},"walkS":90,"board":[{"svc":"D2","etaS":60,"quality":"live"}]}]}"#
    )
    #expect(list[0].viaText == "to Science, Kent Ridge MRT")
    #expect(NearbyBoard.buses(list[0], fetchedAt: fetched, now: fetched).first?.via == ["Science", "Kent Ridge MRT", "PGP"])
    #expect(list[1].viaText == nil)
    #expect(list[1].board[0].via.isEmpty)
}

@Test func shortClockHasNoAmOrPm() {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .campus
    let d = cal.date(from: DateComponents(year: 2026, month: 10, day: 7, hour: 21, minute: 5))!
    #expect(shortCampusTime(d) == (Clock.hour12 ? "9:05" : "21:05"))
}

@Test func nearbyFitOneRowTall() {
    #expect(NearbyFit.of(width: 186, height: 100, sky: 72).kind == .mini)
    #expect(NearbyFit.of(width: 387, height: 100, sky: 72) == NearbyFit(kind: .bar, cols: 2))
}

@Test func nearbyFitNarrowIsRows() {
    #expect(NearbyFit.of(width: 186, height: 212, sky: 72) == NearbyFit(kind: .rows, rows: 3))
    #expect(NearbyFit.of(width: 170, height: 170, sky: 72) == NearbyFit(kind: .rows, rows: 2))
}

@Test func nearbyFitMediumIsTwoTiles() {
    #expect(NearbyFit.of(width: 364, height: 170, sky: 72) == NearbyFit(kind: .tiles, cols: 2, rows: 1))
    #expect(NearbyFit.of(width: 338, height: 158, sky: 72).kind == .rows)
}

@Test func nearbyFitTallerTakesMoreRowsWithTheRestUnderThem() {
    #expect(NearbyFit.of(width: 387, height: 324, sky: 72) == NearbyFit(kind: .tiles, cols: 3, rows: 2, footer: true))
    #expect(NearbyFit.of(width: 387, height: 436, sky: 72) == NearbyFit(kind: .tiles, cols: 3, rows: 3, footer: true))
    #expect(NearbyFit.of(width: 364, height: 382, sky: 72) == NearbyFit(kind: .tiles, cols: 2, rows: 3))
}

@Test func nearbyFitBothSides() {
    let sky = NearbyFit.sidesSky
    #expect(NearbyFit.sides(width: 387, height: 212, sky: sky, newcomer: false) == NearbyFit(kind: .sides, cols: 2, rows: 4))
    #expect(NearbyFit.sides(width: 387, height: 212, sky: sky, newcomer: true) == NearbyFit(kind: .sides, cols: 2, rows: 3))
    #expect(NearbyFit.sides(width: 364, height: 170, sky: sky, newcomer: false)?.rows == 3)
    #expect(NearbyFit.sides(width: 364, height: 170, sky: sky, newcomer: true)?.rows == 2)
}

@Test func nearbyFitBothSidesNeedTheWidthAndTwoRows() {
    let sky = NearbyFit.sidesSky
    #expect(NearbyFit.sides(width: 286, height: 212, sky: sky, newcomer: false) == nil)
    #expect(NearbyFit.sides(width: 387, height: 100, sky: sky, newcomer: false) == nil)
    #expect(NearbyFit.sides(width: 387, height: 130, sky: sky, newcomer: true) == nil)
    #expect(NearbyFit.sides(width: 387, height: 312, sky: sky, newcomer: false)?.rows == 7)
    #expect(NearbyFit.sides(width: 364, height: 382, sky: sky, newcomer: false)?.rows == 8)
}

private func nearbyList() throws -> [NearbyStop] {
    struct R: Decodable { let stops: [NearbyStop] }
    return try JSONDecoder().decode(R.self, from: Data(contentsOf: fixtures.appendingPathComponent("answers/nearby-list.json"))).stops
}

private func row(_ json: String) -> BoardRow { stop("X", board: "[\(json)]").board[0] }

private let noon = row(
    #"{"svc":"D1","etaS":120,"quality":"live","eta":"2 min","at":"2026-11-04T03:57:00Z","dest":"via UTown","destPlace":"UTown","later":[{"etaS":840,"quality":"live","eta":"14 min","at":"2026-11-04T04:09:00Z"},{"etaS":1560,"quality":"scheduled","eta":"~26 min","at":"2026-11-04T04:21:00Z"}]}"#
)

@Test func nearbyRowsCarryWhereTheyreGoing() throws {
    let pgp = try #require(try nearbyList().first { $0.stop.code == "PGP" })
    let d2 = try #require(pgp.board.first { $0.svc == "D2" })
    #expect(d2.dest == "via KR\u{00A0}MRT")
    #expect(d2.destPlace == "KR\u{00A0}MRT")
    #expect(NearbyCells.dest(d2) == ("via ", "KR\u{00A0}MRT", ""))
    let r1 = try #require(pgp.board.first { $0.svc == "R1" })
    #expect(r1.destPlace == nil)
    #expect(NearbyCells.dest(r1) == ("Ends here", nil, ""))
}

@Test func nearbyDestinationNeedsItsNarrowestTwoLines() {
    func dest(_ d: String, _ p: String?) -> BoardRow {
        row(#"{"svc":"A1","etaS":60,"quality":"live","dest":"\#(d)","destPlace":\#(p.map { "\"\($0)\"" } ?? "null")}"#)
    }
    #expect(NearbyCells.lines(dest("to KR\u{00A0}Bus\u{00A0}Ter", "KR\u{00A0}Bus\u{00A0}Ter")) == ["to KR", "Bus Ter"])
    #expect(NearbyCells.lines(dest("via Kent Ridge MRT", "Kent Ridge MRT")) == ["via Kent", "Ridge MRT"])
    #expect(NearbyCells.lines(dest("Ends here", nil)) == ["Ends", "here"])
    #expect(NearbyCells.lines(dest("UTown", "UTown")) == ["UTown"])
    #expect(NearbyCells.wholeLines(dest("via Kent Ridge MRT", "Kent Ridge MRT")) == ["via", "Kent Ridge MRT"])
    #expect(NearbyCells.wholeLines(dest("UTown", "UTown")) == ["UTown"])
    #expect(NearbyCells.wholeLines(dest("Ends here", nil)) == ["Ends", "here"])
}

@Test func nearbyMinutesTheUnitOnlyInNextAndNextIsLarge() throws {
    let pgp = try #require(try nearbyList().first { $0.stop.code == "PGP" })
    let d2 = try #require(pgp.board.first { $0.svc == "D2" })
    let c = NearbyCells.cells(d2)
    #expect(c[0] == NearbyCell(figure: "4", trail: " min", pick: true, spoken: c[0].spoken))
    #expect(c[0].text == "4 min")
    #expect(c[1] == NearbyCell(figure: "14", spoken: c[1].spoken))
    #expect(c[2] == NearbyCell(mark: "~", figure: "26", spoken: c[2].spoken))
    let r2 = try #require(pgp.board.first { $0.svc == "R2" })
    #expect(NearbyCells.cells(r2).map(\.pick) == [true, false, false])
}

@Test func nearbyNoBusIsADashAndNeverThePick() throws {
    let k = try #require(try nearbyList().first { $0.stop.code == "PGP" }?.board.first { $0.svc == "K" })
    let c = NearbyCells.cells(k)
    #expect(c.map(\.text) == ["–", "–", "–"])
    #expect(!c.contains { $0.pick || $0.hasBus })
    let one = row(#"{"svc":"A1","etaS":60,"quality":"live","eta":"1 min"}"#)
    #expect(NearbyCells.cells(one).map(\.pick) == [true, false, false])
    #expect(NearbyCells.cells(one).map(\.text) == ["1 min", "–", "–"])
    let none = row(#"{"svc":"A1","quality":"live","later":[{"etaS":600,"quality":"live","eta":"10 min"}]}"#)
    #expect(NearbyCells.cells(none).map(\.pick) == [false, false, false])
}

@Test func nearbyServersWordsGiveTheNumberAndUnitWithAGuessMarkedTheSameInChinese() {
    let zh = row(#"{"svc":"D1","etaS":360,"quality":"scheduled","eta":"约 6 分钟"}"#)
    #expect(
        NearbyCells.cells(zh)[0]
            == NearbyCell(mark: "~", figure: "6", trail: " 分钟", pick: true, spoken: NearbyCells.cells(zh)[0].spoken))
    let now = row(#"{"svc":"D1","etaS":20,"quality":"live","eta":"now"}"#)
    #expect(NearbyCells.cells(now)[0].text == "now")
}

@Test func nearbyRowIsReadBusByBus() {
    let c = NearbyCells.cells(noon)
    let said = NearbyCells.spoken(noon, cells: c)
    let next = Spoken.eta(120, quality: "live")!
    let then = L("then %@", Spoken.eta(840, quality: "live", withQuality: false)!)
    let after = L("then %@", Spoken.eta(1560, quality: "scheduled", withQuality: false)!)
    #expect(said == [L("Bus %@", "D1"), "via UTown", next, then, after].joined(separator: Lang.zh ? "，" : ", "))
    if !Lang.zh { #expect(said == "Bus D1, via UTown, 2 minutes, live, then 14 minutes, then about 26 minutes") }
}

@Test func nearbyFootExplainsOnlyWhatsShowing() {
    let guess = L("~ is an estimate, not a live time.")
    #expect(NearbyCells.foot([NearbyCells.cells(noon)]) == guess)
    let plain = row(#"{"svc":"A1","etaS":300,"quality":"live","eta":"5 min","later":[{"etaS":1020,"quality":"live","eta":"17 min"}]}"#)
    #expect(NearbyCells.foot([NearbyCells.cells(plain)]) == nil)
    #expect(NearbyCells.foot([]) == nil)
}

@Test func nearbyColumnsGiveWayInOrderForEveryRowAtOnce() {
    let t: [CGFloat] = [60, 50, 40]
    let h: [CGFloat] = [30, 30, 30]
    func at(_ room: CGFloat) -> NearbyCells.Layout { NearbyCells.layout(times: t, heads: h, need: 50, room: room, line: room + 60) }
    #expect(at(228) == .init(between: 14, zoom: 1, widths: t, stacked: false))
    #expect(at(216) == .init(between: 8, zoom: 1, widths: t, stacked: false))
    #expect(at(200) == .init(between: 8, zoom: 0.88, widths: [53, 44, 36], stacked: false))
    #expect(at(190) == .init(between: 14, zoom: 1, widths: t, stacked: true))
    #expect(NearbyCells.layout(times: t, heads: h, need: 50, room: 100, line: 170).between == 8)
    #expect(NearbyCells.layout(times: [20, 20, 20], heads: h, need: 10, room: 300, line: 360).widths == [30, 30, 30])
    func keeping(_ whole: CGFloat, _ room: CGFloat) -> NearbyCells.Layout {
        NearbyCells.layout(times: t, heads: h, whole: whole, need: 50, room: room, line: room + 60)
    }
    #expect(keeping(80, 258) == .init(between: 14, zoom: 1, widths: t, stacked: false))
    #expect(keeping(80, 230) == .init(between: 8, zoom: 0.88, widths: [53, 44, 36], stacked: false))
    #expect(keeping(80, 216) == at(216))
    #expect(keeping(80, 190) == at(190))
}

@Test func nearbyEstimateUnderAMinuteIsAboutAMinute() {
    #expect(BusTimes.words(20, quality: "scheduled") == L("~%@ min", "1"))
    #expect(BusTimes.words(20, quality: "stale") == L("~%@ min", "1"))
    #expect(BusTimes.words(20, quality: "live") == L("Arriving"))
    #expect(Spoken.eta(20, quality: "scheduled") == L("about %@, estimated", L("1 minute")))
    #expect(Spoken.eta(20, quality: "live") == L("Arriving"))
    let soon = row(#"{"svc":"D1","etaS":20,"quality":"scheduled"}"#)
    #expect(
        NearbyCells.cells(soon)[0]
            == NearbyCell(
                mark: "~", figure: "1", trail: L("~%@ min", "1").replacingOccurrences(of: "~1", with: ""), pick: true,
                spoken: L("about %@, estimated", L("1 minute"))))
    let live = row(#"{"svc":"D1","etaS":90,"quality":"live","eta":"2 min"}"#)
    let aged = BusTimes.aged(live, got: fetched, now: at(60))
    #expect(aged.etaText == L("~%@ min", "1"))
}

@MainActor @Test func nearbyCountsDownFromHalfAMinuteAndIsOldAfterTwoMissedRefreshes() throws {
    let json = """
        {"stop":{"code":"YIH","name":"YIH"},"board":[{"svc":"D2","etaS":80,"quality":"live"},{"svc":"D1","etaS":50,"quality":"live"},
        {"svc":"R1","etaS":50,"quality":"live","later":[{"etaS":400,"quality":"live"}]},{"svc":"K","etaS":null,"quality":"scheduled"}]}
        """
    let stop = try JSONDecoder().decode(NearbyStop.self, from: Data(json.utf8))
    func at(_ s: TimeInterval) -> [String] {
        stop.aged(got: fetched, now: fetched.addingTimeInterval(s), old: NearbyTabModel.oldS).board.map {
            "\($0.svc) \($0.etaS ?? -1) \($0.quality)"
        }
    }
    #expect(at(29) == ["D2 80 live", "D1 50 live", "R1 50 live", "K -1 scheduled"])
    #expect(at(31) == ["D2 49 live", "D1 19 live", "R1 19 live", "K -1 scheduled"])
    #expect(at(59) == ["D2 21 live", "D1 -1 scheduled", "R1 341 live", "K -1 scheduled"], "gone while the answer is still good")
    #expect(at(61) == ["D2 19 stale", "D1 -1 unknown", "R1 339 stale", "K -1 unknown"])
    #expect(at(74) == ["D2 6 stale", "D1 -1 unknown", "R1 326 stale", "K -1 unknown"])
    #expect(at(76) == ["D2 4 stale", "D1 -1 unknown", "R1 324 stale", "K -1 unknown"])
    #expect(at(140) == ["D2 -1 unknown", "D1 -1 unknown", "R1 260 stale", "K -1 unknown"])
}

@Test func theRoadLineSaysArrivingOnlyForALiveBus() {
    #expect(RoadLine.words(stop: "COM3", left: 20, live: true) == L("arriving at %@", "COM3"))
    #expect(RoadLine.words(stop: "COM3", left: 20, live: false) == L("reaches %@ in about %@ min", "COM3", "1"))
    #expect(RoadLine.words(stop: "COM3", left: 300, live: true) == L("reaches %@ in %@ min", "COM3", "5"))
    #expect(RoadLine.words(stop: "COM3", left: 300, live: false) == L("reaches %@ in about %@ min", "COM3", "5"))
    #expect(RoadLine.words(stop: "COM3", left: 0, live: false) == L("from %@", "COM3"))
}

private let answers = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../fixtures/answers").standardizedFileURL

private func golden(_ name: String) throws -> NearbyReply {
    try JSONDecoder().decode(NearbyReply.self, from: Data(contentsOf: answers.appending(path: "\(name).json")))
}

private let evening = parseISODate("2026-08-27T12:00:00Z")!
private let lateNight = parseISODate("2026-08-27T15:50:00Z")!
private let midnight = parseISODate("2026-08-27T16:00:00Z")!

@Test(arguments: [("", "3 services finished for today"), ("zh/", "3 条线路今天已停运")])
func anEveningStopKeepsItsRunningRowsAndCountsTheRest(lang: String, title: String) throws {
    let stop = try golden(lang + "nearby-evening").stops[0]
    let (running, stopped) = stop.board.split(at: evening)
    #expect(running.map(\.svc).sorted() == ["D1", "D2"])
    #expect(stopped.map(\.svc) == ["R1", "P", "R2"])
    #expect(stop.starts?.at(evening)?.title == title)
}

@Test func atMidnightTomorrowBecomesTodayAndEachServiceReturnsAtItsStart() throws {
    let stop = try golden("nearby-night").stops[0]
    let starts = try #require(stop.starts)
    func labels(_ now: Date) -> [String?] { stop.board.split(at: now).stopped.map { starts.at(now)?.day(of: $0)?.label } }
    #expect(labels(lateNight) == Array(repeating: "Tomorrow", count: 5))
    #expect(labels(midnight) == Array(repeating: "Today", count: 5))
    let first = try #require(stop.board.compactMap(\.resumes).min())
    let (running, stopped) = stop.board.split(at: first)
    #expect(Set(running.map(\.svc)) == ["D1", "D2"] && stopped.count == 3)
    #expect(running.allSatisfy { $0.running && $0.etaS == nil })
    #expect(NearbyCells.noTime(running[0]) == L("No time yet"))
}

@Test func missingLiveDataForAStoppedServiceIsSaidInTheServersWords() throws {
    #expect(try golden("nearby-evening-unread").stops[0].starts?.note == "No live data for some services")
    #expect(try golden("zh/nearby-evening-unread").stops[0].starts?.note == "部分线路没有实时数据")
    #expect(try golden("nearby-evening").stops[0].starts?.note == nil)
    #expect(try golden("nearby-night-down").stops[0].starts?.note == nil)
}

@Test func aWidgetOfStartTimesSaysWhenLiveDataIsMissingForSomeServices() throws {
    func widget(_ stop: NearbyStop) -> NearbyModel {
        NearbyModel(
            paired: true, all: [stop], swap: nil, fetchedAt: lateNight, error: nil, now: lateNight, skew: 0, slot: nil, refresh: false)
    }
    var stop = try golden("nearby-night").stops[0]
    #expect(widget(stop).notes == [])
    stop.starts?.note = "No live data for some services"
    #expect(widget(stop).notes == ["No live data for some services", L("No live data")])
    #expect(widget(stop).spoken.contains("No live data for some services"))
    #expect(widget(try golden("nearby-night-down").stops[0]).notes == [L("No live data")])
}

@Test(arguments: [0, 90, -90] as [TimeInterval])
func widgetsTurnTomorrowIntoTodayAtSingaporesMidnight(skew: TimeInterval) throws {
    let stops = try golden("nearby-night").stops
    let now = lateNight.addingTimeInterval(-skew)
    let model = NearbyModel(
        paired: true, all: stops, swap: nil, fetchedAt: now, error: nil, now: now, skew: skew, slot: nil, refresh: false)
    let turns = try #require(model.redraws(both: false, until: now.addingTimeInterval(3 * 3600)).first)
    #expect(turns == midnight.addingTimeInterval(1 - skew))
    func label(_ t: Date) throws -> String {
        var then = model
        then.now = t
        return then.firstLabels(try #require(then.busesAt(stops[0]).first))[0]
    }
    #expect(try label(turns.addingTimeInterval(-2)) == L("Starts tomorrow"))
    #expect(try label(turns) == L("Starts today"))
}

@Test func aWidgetWithNoStartTimesHasNothingToTurnAtMidnight() throws {
    let stop = try golden("nearby-evening").stops[0]
    let buses = NearbyBoard.buses(stop, fetchedAt: evening, now: evening)
    #expect(!buses.isEmpty && NearbyBoard.dayTurnsAt(buses, now: evening) == nil)
}

@Test func aRunningServiceWithNoTimesIsNeverListedAsStopped() throws {
    let stop = try golden("nearby-night-down").stops[0]
    #expect(!stop.available)
    #expect(stop.starts?.at(lateNight)?.title.contains("finished") == false)
    let unknown = row(#"{"svc":"D1","etaS":null,"quality":"unknown"}"#)
    #expect([unknown].split(at: lateNight).running == [unknown])
    #expect(NearbyCells.spoken(unknown, cells: NearbyCells.cells(unknown)).hasSuffix(L("No live times")))
}

@Test func aStartIsSpokenWithItsHeadingDayAndTime() throws {
    let d1 = try #require(try golden("nearby-night").stops[0].board.first { $0.svc == "D1" })
    let said = NearbyCells.spokenStart(d1, heading: "Service starts", day: "Tomorrow")
    let parts = [L("Bus %@", "D1"), NearbyCells.destText(d1), "Service starts", "Tomorrow", campusTime(d1.resumes!)]
    #expect(said == parts.joined(separator: Lang.zh ? "，" : ", "))
}

@Test func aBusEndingHereSaysSoUntilItHasGone() {
    var ending = row(
        #"{"svc":"D2","etaS":60,"quality":"live","towards":["COM 3","UTown"],"dest":"to UTown","destPlace":"UTown","ends":true}"#)
    #expect(NearbyCells.destText(ending) == L("Ends here"))
    #expect(BusWords.destination(ending) == L("Ends here") && BusWords.nextStop(ending) == nil)
    ending.etaS = nil
    #expect(NearbyCells.destText(ending) == "to UTown")
}

@Test func aFeedThatIsDownDoesNotCloseTheStopInTheWidget() {
    let down = stop(
        "PGPF",
        board: """
            [{"svc":"D2","etaS":null,"quality":"unknown"},
             {"svc":"K","etaS":null,"quality":"","running":false,"stopped":"ended","resumesAt":"\(isoAt(19_000))"}]
            """)
    #expect(NearbyBoard.buses(down, fetchedAt: fetched, now: fetched).isEmpty)
}

@MainActor @Test func bothStoppedRowsOfOneServiceAreDrawn() throws {
    func image(_ destinations: [String]) throws -> Data {
        let rows = destinations.map { #"{"svc":"151","etaS":null,"quality":"ended","running":false,"dest":"\#($0)","towards":["\#($0)"]}"# }
        var both = stop("16009", board: "[\(rows.joined(separator: ","))]")
        both.starts = Starts(heading: "Service starts", words: [.init(from: fetched, title: "", days: [.init(label: "Today", until: nil)])])
        let sign = StopSign(
            stop: both, now: fetched,
            cols: NearbyColumns(badge: 40, layout: .init(between: 8, zoom: 1, widths: [40, 40, 40], stacked: false)), onStop: {},
            onRow: { _ in })
        return try #require(ImageRenderer(content: sign.frame(width: 360)).uiImage?.pngData())
    }
    #expect(try image(["Hougang", "Bukit Merah"]) != image(["Hougang", "Hougang"]))
}

@Test func withNoNewerAnswerAServiceThatHasClosedIsListedWithItsNextStart() throws {
    let stop = try golden("nearby-evening").stops[0]
    let starts = try #require(stop.starts)
    func said(_ time: String) -> (running: [String], stopped: [String]) {
        let now = parseISODate(time)!
        let (running, stopped) = stop.aged(got: evening, now: now).board.split(at: now)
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
    let closed = try #require(stop.board.split(at: parseISODate("2026-08-27T15:00:00Z")!).stopped.first)
    #expect(closed.quality == "unknown" && closed.etaS == nil, "nothing read since says it has finished")
}

@Test func onTheSecondDayAServiceRunsUntilThatDaysClosing() throws {
    let d1 = try #require(try golden("nearby-evening").stops[0].board.first { $0.svc == "D1" })
    let now = parseISODate("2026-08-28T13:30:00Z")!
    let row = BusTimes.aged(d1, got: evening, now: now)
    #expect(BusWords.endingSoon([row], now: now).map(\.at) == [parseISODate("2026-08-28T15:00:00Z")!])
}

@Test(arguments: [0, 90, -90] as [TimeInterval])
func onceEveryServiceHasClosedTheWidgetTurnsToItsFirstBuses(skew: TimeInterval) throws {
    let stops = Array(try golden("nearby-evening").stops.prefix(1))
    let now = evening.addingTimeInterval(-skew)
    let model = NearbyModel(
        paired: true, all: stops, swap: nil, fetchedAt: now, error: nil, now: now, skew: skew, slot: nil, refresh: false)
    let closes = parseISODate("2026-08-27T15:00:00Z")!.addingTimeInterval(1 - skew)
    #expect(model.redraws(both: false, until: now.addingTimeInterval(4 * 3600)).contains(closes))
    func shown(_ t: Date) -> [String] {
        var then = model
        then.now = t
        return then.buses.map { "\($0.svc) \($0.first)" }
    }
    #expect(shown(closes.addingTimeInterval(-2)) == [])
    #expect(shown(closes) == ["D2 true", "D1 true", "R1 true", "P true", "R2 true"])
    #expect(shown(closes.addingTimeInterval(8.5 * 3600)) == ["R1 true", "P true", "R2 true"])
}
