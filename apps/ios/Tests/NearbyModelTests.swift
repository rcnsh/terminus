import CoreLocation
import Foundation
import Testing

@testable import Terminus

private let fetched = Date(timeIntervalSince1970: 1_800_000_000)
private let running = #"[{"svc":"D2","etaS":600,"quality":"live"}]"#

private func at(_ s: TimeInterval) -> Date { fetched.addingTimeInterval(s) }

private func stop(_ code: String, opposite: String? = nil, board: String = "[]") throws -> NearbyStop {
    let opp = opposite.map { #","opposite":"\#($0)""# } ?? ""
    return try JSONDecoder().decode(
        NearbyStop.self,
        from: Data(#"{"stop":{"code":"\#(code)","name":"\#(code)"},"walkS":60,"available":true\#(opp),"board":\#(board)}"#.utf8))
}

private func model(
    _ stops: [NearbyStop], at now: Date, error: String? = nil, swap: WidgetSwap.Swap? = nil, hasButton: Bool = true
) -> NearbyModel {
    NearbyModel(
        paired: true, all: stops, swap: swap, fetchedAt: fetched, error: error, now: now, skew: 0, slot: nil, refresh: true,
        hasButton: hasButton)
}

@Test func anOldBoardWhoseBusesHaveGoneAsksForARefresh() throws {
    let stops = [try stop("A", board: running)]
    let gone = model(stops, at: at(700))
    #expect(gone.buses.isEmpty)
    #expect(gone.old)
    #expect(gone.problem == L("Tap ↻ to refresh"))
    #expect(gone.spoken.contains(L("These times are old")))
    #expect(!gone.spoken.contains(L("No buses due")))
    #expect(model(stops, at: at(700), hasButton: false).problem == L("Open terminus to refresh"))
    #expect(model(stops, at: at(700), error: "Offline").problem == "Offline")
}

@Test func aBusThatEndsHereIsSpokenSo() throws {
    let rows = #"[{"svc":"K","etaS":600,"quality":"live","later":[1200],"ends":true},{"svc":"D2","etaS":660,"quality":"live"}]"#
    let said = model([try stop("A", board: rows)], at: at(60)).spoken
    #expect(said.components(separatedBy: L("Ends here")).count == 2)
    let ends = try #require(said.range(of: L("Ends here")))
    let (k, d2) = (try #require(said.range(of: "K ")), try #require(said.range(of: "D2 ")))
    #expect(k.lowerBound < ends.lowerBound && ends.upperBound < d2.lowerBound)
}

@Test func anOldBoardHasAShorterWarningForNarrowWidgets() throws {
    let stops = [try stop("A", board: running)]
    #expect(model(stops, at: at(60)).notes == [])
    #expect(model(stops, at: at(200)).notes == ["Times may be old · \(shortCampusTime(fetched))", "Times may be old"])
    #expect(model(stops, at: at(60), error: "Offline").notes == ["Offline"])
    #expect(model(stops, at: at(60), error: WidgetFace.updating).notes == [L("Updating…")])
}

@Test func aBoardWithNothingDueSaysWhenTheNewestRefreshFailed() throws {
    let stops = [try stop("A")]
    let failed = model(stops, at: at(60), error: "Offline")
    #expect(failed.problem == L("No buses due"))
    #expect(failed.notes == ["Offline"])
    #expect(failed.spoken.contains("Offline"))
    let old = model(stops, at: at(700), error: "Offline")
    #expect(old.problem == "Offline")
    #expect(!old.notes.contains("Offline"), "said once")
    #expect(model(stops, at: at(60)).notes == [])
}

@Test func aWidgetWithNoButtonSaysToOpenTheApp() {
    func problem(_ hasButton: Bool) -> String? {
        NearbyModel(
            paired: true, all: nil, swap: nil, fetchedAt: nil, error: nil, now: fetched, skew: 0, slot: nil, refresh: true,
            hasButton: hasButton
        ).problem
    }
    #expect(problem(true) == L("Tap ↻ to see the buses near you"))
    #expect(problem(false) == L("Open terminus to see the buses near you"))
}

@Test func aFreshBoardWithNothingDueSaysSo() throws {
    let fresh = model([try stop("A")], at: at(60))
    #expect(!fresh.old)
    #expect(fresh.problem == L("No buses due"))
}

@Test func busesAreMarkedLiveOnlyWhileTheBoardIsCurrent() throws {
    let stops = [try stop("A", board: running)]
    #expect(model(stops, at: at(60)).buses.map(\.liveNow) == [true])
    #expect(model(stops, at: at(60), error: WidgetFace.updating).buses.map(\.liveNow) == [true])
    #expect(model(stops, at: at(60), error: "Offline").buses.map(\.liveNow) == [false])
    #expect(model(stops, at: at(60), error: "Offline").buses.map(\.live) == [true])
    #expect(model(stops, at: at(200)).buses.map(\.liveNow) == [false])
}

@Test func aFirstBusStaysCurrentUntilItHasGone() throws {
    let resumes = ISO8601DateFormatter().string(from: at(3_600))
    let night = [try stop("A", board: #"[{"svc":"K","etaS":null,"quality":"","running":false,"resumesAt":"\#(resumes)"}]"#)]
    #expect(!model(night, at: at(1_000)).old)
    #expect(model(night, at: at(1_000)).problem == nil)
    #expect(model(night, at: at(3_700)).old)
}

@Test func runningBusesAcrossTheRoadAloneCanGoOld() throws {
    let across = try stop("B", board: running)
    let v = model([try stop("A", opposite: "B"), across], at: at(200)).with(beside: across)
    let bus = try #require(v.busesAt(across).first)
    #expect(v.old)
    #expect(v.minutes(bus) == nil)
    #expect(v.empty(try #require(v.first)) == L("Tap ↻ to refresh"))
}

@Test(arguments: [2, 3]) func theStopAcrossTheRoadIsRedrawnWhereverItIsListed(index: Int) throws {
    var stops = [try stop("A", opposite: "B"), try stop("C"), try stop("D")]
    stops.insert(try stop("B", board: running), at: index)
    let v = model(stops, at: fetched)
    #expect(v.drawn(both: true, at: fetched).map(\.stop.code) == ["A", "B"])
    #expect(v.redraws(both: true, until: at(3_600)).contains(at(600 + NearbyBoard.gone)))
    #expect(v.redraws(both: false, until: at(3_600)).isEmpty)
    let swapped = model(stops, at: fetched, swap: .init(from: "A", to: "B", at: fetched))
    #expect(swapped.redraws(both: false, until: at(3_600)).contains(at(600 + NearbyBoard.gone)))
}

@Test func aStopThatIsNotDrawnCausesNoRedraw() throws {
    let stops = [try stop("A", opposite: "B"), try stop("C", board: running), try stop("B")]
    #expect(model(stops, at: fetched).redraws(both: true, until: at(3_600)).isEmpty)
}

@Test(arguments: [0, 20.4, -75.5]) func nowIsRedrawnEachMinuteUntilTheAnswerIsOld(skew: TimeInterval) throws {
    let asked = at(25)
    var v = NearbyModel(
        paired: true, all: [try stop("A", board: running)], swap: nil, fetchedAt: asked, error: nil, now: asked, skew: skew, slot: nil,
        refresh: true)
    let moments = v.moments(both: true, until: at(3_600))
    for second in 0...180 {
        let seen = asked.addingTimeInterval(Double(second))
        v.now = moments.filter { $0 <= seen }.max() ?? asked
        #expect(v.nowText == shortCampusTime(seen.addingTimeInterval(skew)), "\(second) s after it was asked")
    }
    v.now = asked.addingTimeInterval(181)
    #expect(moments.contains(v.now))
    #expect(v.nowText == nil)
}

@Test func nowGoesFromANightBoardThatStaysCurrent() throws {
    let resumes = ISO8601DateFormatter().string(from: at(3_600))
    let night = [try stop("A", board: #"[{"svc":"K","etaS":null,"quality":"","running":false,"resumesAt":"\#(resumes)"}]"#)]
    #expect(model(night, at: at(100)).nowText != nil)
    #expect(model(night, at: at(1_000)).warning == nil)
    #expect(model(night, at: at(1_000)).nowText == nil)
}

@Test(arguments: 1...3) func busesAtTheStopsDrawnKeepTheWidgetRefreshing(index: Int) throws {
    let empty = [try stop("A", opposite: "B"), try stop("C"), try stop("D")]
    var across = empty
    across.insert(try stop("B", board: running), at: index)
    #expect(model(across, at: fetched).running(both: true))
    #expect(!model(across, at: fetched).running(both: false))
    var elsewhere = empty + [try stop("B")]
    elsewhere.insert(try stop("E", board: running), at: index)
    #expect(!model(elsewhere, at: fetched).running(both: true))
    #expect(model([try stop("A", board: running)] + empty.dropFirst(), at: fetched).running(both: false))
    #expect(!model(empty, at: fetched).running(both: true))
}

@Test(arguments: [false, true]) func knowingTheHoursDoesNotChangeWhenTheWidgetAsksNext(hasFailed: Bool) throws {
    func iso(_ s: TimeInterval) -> String { ISO8601DateFormatter().string(from: at(s)) }
    let start = iso(30_000)
    let hours = #","offHours":[{"from":"\#(iso(900))","until":"\#(start)"}]"#
    let stopped = #"{"svc":"R1","etaS":null,"quality":"ended","running":false,"resumesAt":"\#(start)"}"#
    func stops(_ hours: String) throws -> [NearbyStop] {
        let waiting = #"[{"svc":"D1","etaS":null,"quality":"unknown"\#(hours)},\#(stopped)]"#
        let due = #"[{"svc":"K","etaS":600,"quality":"live"\#(hours)}]"#
        return [try stop("A", board: "[\(stopped)]"), try stop("B", board: waiting), try stop("C", board: due)]
    }
    for now in [0, 200, 1_000, 29_000, 31_000] as [TimeInterval] {
        let error = hasFailed ? "Offline" : nil
        for both in [false, true] {
            let (known, unknown) = (model(try stops(hours), at: at(now), error: error), model(try stops(""), at: at(now), error: error))
            #expect(known.running(both: both) == unknown.running(both: both), "\(now) s, both \(both)")
            let next = WidgetReload.nearbyTurn(keeping: nil, isRunning: known.running(both: both), now: at(now))
            #expect(next == at(now + 30 * 60), "\(now) s, both \(both)")
        }
    }
}

@Test func aSwapIsUndoneOnlyWhileItHolds() {
    let kept = WidgetSwap.Swap(from: "A", to: "B", at: fetched)
    #expect(WidgetSwap.pressed(kept, from: "A", to: "B", now: at(60)) == nil)
    #expect(WidgetSwap.pressed(kept, from: "A", to: "A", now: at(60)) == nil)
    let expired = at(WidgetSwap.keep + 1)
    #expect(WidgetSwap.pressed(kept, from: "A", to: "B", now: expired) == .init(from: "A", to: "B", at: expired))
    #expect(WidgetSwap.pressed(nil, from: "A", to: "B", now: fetched) == kept)
}

@Test func oldTimesAndAFailedRefreshWarnOverTheBuses() throws {
    let long = [try stop("A", board: #"[{"svc":"D2","etaS":1200,"quality":"live"}]"#)]
    let warned = L("Times may be old · %@", shortCampusTime(fetched))
    #expect(model(long, at: at(60)).warning == nil)
    let old = model(long, at: at(200))
    #expect(old.problem == nil)
    #expect(old.warning == warned)
    #expect(old.spoken.contains(Spoken.sentences(warned)))
    #expect(model(long, at: at(200), error: WidgetFace.updating).warning == warned)
    let failed = model(long, at: at(60), error: "Offline")
    #expect(failed.problem == nil)
    #expect(failed.warning == "Offline")
    #expect(failed.spoken.contains("Offline"))
}

@Test(
    arguments: [
        (NearbyShared.Origin.here, nil, "here", "Buses near you"),
        (.home(NearHome(label: "Near home", text: "Near home · A", why: "Location unavailable")), "Near home · A", nil, "Buses near home"),
        (.lastPlace, "Last location · A", nil, "Buses near your last location"),
    ] as [(NearbyShared.Origin, String?, String?, String)])
func aBoardSaysHereOnlyWhenItIsFromWhereTheRiderIs(origin: NearbyShared.Origin, title: String?, walk: String?, near: String) throws {
    let stop = try JSONDecoder().decode(
        NearbyStop.self,
        from: Data(#"{"stop":{"code":"A","name":"A"},"walkS":0,"available":true,"board":\#(running)}"#.utf8))
    var v = model([stop], at: at(60))
    v.origin = origin
    #expect(v.originTitle == title)
    #expect(v.walk(stop) == walk)
    #expect(v.spoken.hasPrefix(near + ". "))
    #expect(!v.buses.isEmpty)
}

@Test func aHomeReplyNamesItsOriginAndGivesNoWalk() throws {
    let read = { (name: String) in
        try JSONDecoder().decode(NearbyReply.self, from: Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json")))
    }
    let home = try read("nearby-home")
    #expect(home.home?.text == "Near home · PGP")
    #expect(home.home?.spoken == "Near home, PGP. Location unavailable")
    #expect(home.stops.map(\.walkS) == [nil, nil])
    let here = try read("nearby-list")
    #expect(here.home == nil)
    #expect(here.stops.map(\.walkS) == [235, 300])
}

@MainActor @Test func approximateAccessIsAllowedButNotExact() {
    let gps = FakeManager()
    gps.accuracy = .reducedAccuracy
    let locator = Locator(manager: gps)
    #expect(locator.allowed && locator.approximate)
    gps.permission = .denied
    #expect(!Locator(manager: gps).approximate)
    #expect(!Locator(manager: FakeManager()).approximate)
}

@Test func aWarningOnPairedTilesGivesUpItsTimeThenTheStop() throws {
    let stops = [try stop("A", board: running)]
    var v = model(stops, at: at(200))
    let old = "Times may be old · \(v.clock(fetched))"
    func tries(_ v: NearbyModel) -> [String] {
        v.notedBuses.map { [$0, $1].compactMap { $0 }.joined(separator: " | ") }
    }
    let named = ["Next buses · A", "Next buses · A", "A"]
    #expect(v.nextBuses == named)
    #expect(tries(v) == [old, "Times may be old"].flatMap { note in named.map { "\($0) | \(note)" } } + [old, "Times may be old"])
    v.origin = .lastPlace
    #expect(
        tries(v) == [
            "Last location · A | \(old)", "Last location · A | Times may be old", "Last location | \(old)",
            "Last location | Times may be old",
        ])
    let long = "Unexpected response from terminus"
    v = model(stops, at: at(60), error: long)
    #expect(tries(v) == [long, "Couldn't load"].flatMap { note in named.map { "\($0) | \(note)" } } + [long])
    #expect(tries(model(stops, at: at(60), error: "Offline")) == named.map { "\($0) | Offline" } + ["Offline"])
}

@Test func aWarningGivesUpTheWalkOnlyWhereItDoesNotFit() throws {
    let v = model([try stop("A", board: running)], at: at(60), error: "Offline")
    #expect(v.noted(["Nearby · 1 min walk"], orJust: "Nearby").map(\.head) == ["Nearby · 1 min walk", "Nearby"])
}
