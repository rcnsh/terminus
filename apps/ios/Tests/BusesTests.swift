import SwiftUI
import XCTest

@testable import Terminus

final class BusesTests: XCTestCase {
    private func row(_ json: String) throws -> BoardRow {
        try JSONDecoder().decode(BoardRow.self, from: Data(json.utf8))
    }

    func testPinsToggle() {
        XCTAssertEqual(BusPins.set([], "COM3", on: true), ["COM3"])
        XCTAssertEqual(BusPins.set(["COM3", "UTOWN"], "COM3", on: false), ["UTOWN"])
        XCTAssertEqual(BusPins.set(["A", "B"], "C", on: true, max: 2), ["A", "B"])
        XCTAssertEqual(BusPins.set(["A", "B"], "A", on: false, max: 2), ["B"])
        XCTAssertEqual(BusPins.set(["A", "B"], "A", on: true, max: 2), ["A", "B"], "pinned already")
        XCTAssertEqual(BusPins.set(["B"], "A", on: false), ["B"], "unpinned already")
    }

    func testAFailedPinIsUndoneAmongThePinsShownNow() {
        XCTAssertEqual(BusPins.untoggled(["X", "A", "B"], "A", before: ["X"]), ["X", "B"])
        XCTAssertEqual(BusPins.untoggled(["X", "B"], "A", before: ["X"]), ["X", "B"])
        XCTAssertEqual(BusPins.untoggled(["X", "B"], "A", before: ["A", "X"]), ["A", "X", "B"])
        XCTAssertEqual(BusPins.untoggled([], "A", before: ["X", "A"]), ["A"])
        XCTAssertEqual(BusPins.untoggled(["A", "X", "B"], "A", before: ["A", "X"]), ["A", "X", "B"])
    }

    func testTheHomeShowsEachPinOnceUpToTheLimit() {
        XCTAssertEqual(BusPins.shown([]), [])
        XCTAssertEqual(BusPins.shown(["COM3", "PGP", "COM3"]), ["COM3", "PGP"])
        XCTAssertEqual(BusPins.shown(["A", "B", "C"], max: 2), ["A", "B"])
    }

    func testThePageShowingIsTheChosenOneWhileItsPinnedElseTheFirst() {
        XCTAssertNil(BusPinned.page([], selected: "COM3"))
        XCTAssertEqual(BusPinned.page(["COM3", "UTOWN"], selected: nil), "COM3")
        XCTAssertEqual(BusPinned.page(["COM3", "UTOWN"], selected: "UTOWN"), "UTOWN")
        XCTAssertEqual(BusPinned.page(["COM3", "UTOWN"], selected: "KV"), "COM3")
        XCTAssertEqual(BusPinned.page(["COM3", "UTOWN"], selected: BusPinned.addPage), BusPinned.addPage)
    }

    func testACardFilledFromItsBoardKeepsOnlyItsGuessesNeverAnOldLiveTime() throws {
        let card = [
            try row(
                #"{"svc":"D2","etaS":120,"quality":"live","dest":"via UTown","later":[{"etaS":600,"quality":"live","eta":"10 min"},{"etaS":1500,"quality":"scheduled","eta":"~25 min"}]}"#
            )
        ]
        let both = BusPinned.filled(
            card, from: [try row(#"{"svc":"D2","etaS":60,"quality":"live","later":[{"etaS":540,"quality":"live"}]}"#)], since: 60)
        XCTAssertEqual(both[0].later.map(\.etaS), [540, 1440])
        XCTAssertEqual(both[0].later.map(\.quality), ["live", "scheduled"])
        XCTAssertEqual(both[0].etaS, 60)
        XCTAssertEqual(both[0].dest, "via UTown")
        let last = BusPinned.filled(card, from: [try row(#"{"svc":"D2","etaS":60,"quality":"live","later":[]}"#)], since: 60)
        XCTAssertEqual(last[0].later.map(\.etaS), [1440])
        XCTAssertEqual(last[0].later.map(\.quality), ["scheduled"])
        let later = BusPinned.filled(
            card, from: [try row(#"{"svc":"D2","etaS":60,"quality":"live","eta":"1 min","later":[]}"#)], since: 240)
        XCTAssertEqual(NearbyCells.cells(later[0]).map(\.text), ["1 min", "~21", "–"])
        let ended = BusPinned.filled(
            card, from: [try row(#"{"svc":"D2","quality":"ended","running":false,"stopped":"ended","crowd":"low","later":[]}"#)], since: 60)
        XCTAssertFalse(ended[0].running)
        XCTAssertEqual(ended[0].stopped, "ended")
        XCTAssertEqual(ended[0].crowd, "low")
        XCTAssertEqual(ended[0].dest, "via UTown")
    }

    func testACardFilledFromItsBoardTakesItsStartTimesAsServicesStopAndStart() throws {
        let running = #"{"svc":"D1","etaS":60,"quality":"live","running":true,"later":[]}"#
        let stopped =
            #"{"svc":"D1","quality":"ended","running":false,"stopped":"ended","resumesAt":"2026-10-07T23:15:00.000Z","later":[]}"#
        func words(_ title: String) -> String {
            #","starts":{"heading":"Service starts","words":[{"from":"2026-10-07T15:00:00.000Z","title":"\#(title)","days":[]}]}"#
        }
        func card(_ row: String, _ starts: String = "") throws -> NearbyStop {
            try JSONDecoder().decode(
                NearbyStop.self, from: Data(#"{"stop":{"code":"UTOWN","name":"UTown"},"available":true,"board":[\#(row)]\#(starts)}"#.utf8))
        }
        func board(_ row: String, _ starts: String = "", isUp: Bool = true) throws -> Board {
            try JSONDecoder().decode(
                Board.self, from: Data(#"{"stop":{"code":"UTOWN"},"available":\#(isUp),"board":[\#(row)]\#(starts)}"#.utf8))
        }

        let closed = BusPinned.filled(try card(running), from: try board(stopped, words("1 service finished for today")), since: 60)
        XCTAssertEqual(closed.board.map(\.running), [false])
        XCTAssertEqual(closed.board[0].resumesAt, "2026-10-07T23:15:00.000Z")
        XCTAssertEqual(closed.starts?.words.map(\.title), ["1 service finished for today"])

        let recounted = BusPinned.filled(
            try card(stopped, words("3 services finished for today")), from: try board(stopped, words("4 services finished for today")),
            since: 60)
        XCTAssertEqual(recounted.starts?.words.map(\.title), ["4 services finished for today"])

        let back = BusPinned.filled(
            try card(stopped, words("1 service starts later")), from: try board(running, isUp: false), since: 60)
        XCTAssertEqual(back.board.map(\.running), [true])
        XCTAssertEqual(back.board[0].etaS, 60)
        XCTAssertNil(back.board[0].stopped)
        XCTAssertNil(back.board[0].resumesAt)
        XCTAssertNil(back.starts)
        XCTAssertFalse(back.available)
    }

    func testABusRunningAheadOfItsGuessIsNotShownTwice() throws {
        let card = [
            try row(
                #"{"svc":"D1","etaS":100,"quality":"live","later":[{"etaS":700,"quality":"live"},{"etaS":1300,"quality":"scheduled"}]}"#)
        ]
        let filled = BusPinned.filled(
            card, from: [try row(#"{"svc":"D1","etaS":600,"quality":"live","later":[{"etaS":1150,"quality":"live"}]}"#)], since: 100)
        XCTAssertEqual(filled[0].later.map(\.etaS), [1150])
        XCTAssertEqual(filled[0].later.map(\.quality), ["live"])
    }

    func testAGuessOnlyTheBoardHadDoesNotComeBack() throws {
        let card = [try row(#"{"svc":"D1","etaS":300,"quality":"live","later":[]}"#)]
        let withGuess = BusPinned.filled(
            card, from: [try row(#"{"svc":"D1","etaS":225,"quality":"live","later":[{"etaS":880,"quality":"scheduled"}]}"#)], since: 75)
        XCTAssertEqual(withGuess[0].later.map(\.etaS), [880])
        let without = BusPinned.filled(card, from: [try row(#"{"svc":"D1","etaS":210,"quality":"live","later":[]}"#)], since: 90)
        XCTAssertEqual(without[0].later.map(\.etaS), [])
    }

    func testAServiceTheBoardDoesNotHaveStaysCountedDown() throws {
        let card = [
            try row(#"{"svc":"D1","etaS":100,"quality":"live","later":[{"etaS":700,"quality":"scheduled"}]}"#),
            try row(#"{"svc":"D2","etaS":200,"quality":"live","later":[{"etaS":900,"quality":"scheduled"}]}"#),
        ]
        let s = BusPinned.filled(
            card, from: [try row(#"{"svc":"D1","etaS":40,"quality":"live","later":[{"etaS":640,"quality":"live"}]}"#)], since: 60)
        XCTAssertEqual(s.map(\.svc), ["D1", "D2"])
        XCTAssertEqual(s[0].later.map(\.etaS), [640])
        XCTAssertEqual(s[1].etaS, 140)
        XCTAssertEqual(s[1].quality, "stale")
        XCTAssertEqual(s[1].later.map(\.etaS), [840])
    }

    func testOneServiceBothWaysKeepsEachWaysOwnRowInTheCardsOrder() throws {
        let card = [
            try row(
                #"{"svc":"D1","towards":["A"],"dest":"to A","etaS":100,"quality":"live","later":[{"etaS":700,"quality":"scheduled"}]}"#),
            try row(
                #"{"svc":"D1","towards":["B"],"dest":"to B","etaS":200,"quality":"live","later":[{"etaS":1000,"quality":"scheduled"}]}"#),
        ]
        let s = BusPinned.filled(
            card,
            from: [
                try row(#"{"svc":"D1","towards":["B"],"etaS":130,"quality":"live","later":[]}"#),
                try row(#"{"svc":"D1","towards":["A"],"etaS":50,"quality":"live","later":[]}"#),
            ], since: 60)
        XCTAssertEqual(
            s.map { "\($0.towards[0]) \($0.etaS ?? -1) \($0.later.map(\.etaS)) \($0.dest ?? "")" }, ["A 50 [640] to A", "B 130 [940] to B"])
    }

    func testAWayTheBoardLacksDoesNotTakeTheOtherWaysRow() throws {
        let card = [
            try row(#"{"svc":"D1","towards":["A"],"dest":"to A","etaS":100,"quality":"live","later":[]}"#),
            try row(#"{"svc":"D1","towards":["B"],"dest":"to B","etaS":200,"quality":"live","later":[]}"#),
        ]
        let s = BusPinned.filled(card, from: [try row(#"{"svc":"D1","towards":["B"],"etaS":130,"quality":"live","later":[]}"#)], since: 60)
        XCTAssertEqual(s.map { "\($0.towards[0]) \($0.etaS ?? -1) \($0.quality)" }, ["A 40 stale", "B 130 live"])
    }

    func testARowMatchedByServiceAloneKeepsItsOwnWay() throws {
        let card = [try row(#"{"svc":"D1","towards":["A"],"toText":"to A","dest":"to A","etaS":100,"quality":"live","later":[]}"#)]
        let board = [try row(#"{"svc":"D1","towards":["B"],"toText":"to B","etaS":40,"quality":"live","later":[]}"#)]
        let s = BusPinned.filled(card, from: board, since: 60)
        XCTAssertEqual(s.map { "\($0.towards[0]) \($0.toText ?? "-") \($0.etaS ?? -1) \($0.quality)" }, ["A to A 40 live"])
    }

    func testPublicBusesStayOffThePinnedCard() throws {
        let card = [try row(#"{"svc":"D1","etaS":100,"quality":"live","later":[]}"#)]
        let s = BusPinned.filled(
            card,
            from: [
                try row(#"{"svc":"95","paid":true,"etaS":30,"quality":"live","later":[]}"#),
                try row(#"{"svc":"D1","etaS":40,"quality":"live","later":[]}"#),
            ], since: 60)
        XCTAssertEqual(s.map(\.svc), ["D1"])
    }

    func testAPublicBusOnTheCardTakesItsOwnTimes() throws {
        let card = [
            try row(#"{"svc":"95","paid":true,"towards":["A"],"etaS":100,"quality":"live","later":[]}"#),
            try row(#"{"svc":"D1","etaS":100,"quality":"live","later":[]}"#),
        ]
        let s = BusPinned.filled(
            card,
            from: [
                try row(#"{"svc":"D1","etaS":40,"quality":"live","later":[]}"#),
                try row(#"{"svc":"95","paid":true,"towards":["A"],"etaS":30,"quality":"live","later":[]}"#),
            ], since: 60)
        XCTAssertEqual(s.map { "\($0.svc) \($0.etaS ?? -1) \($0.quality)" }, ["95 30 live", "D1 40 live"])
    }

    func testACancelledAskIsNotAFailure() {
        XCTAssertTrue(BusAsk.cancelled(CancellationError()))
        XCTAssertTrue(BusAsk.cancelled(URLError(.cancelled)))
        XCTAssertFalse(BusAsk.cancelled(URLError(.timedOut)))
        XCTAssertFalse(BusAsk.cancelled(URLError(.notConnectedToInternet)))
        XCTAssertFalse(BusAsk.cancelled(ApiError(status: 503, message: "down")))
    }

    func testUnpinningTheStopShowingShowsTheOneThatTookItsPlace() {
        XCTAssertEqual(BusPinned.selection(old: ["A", "B", "C"], new: ["A", "C"], selected: "C"), "C")
        XCTAssertEqual(BusPinned.selection(old: ["A", "B", "C"], new: ["A", "C"], selected: "B"), "C")
        XCTAssertEqual(BusPinned.selection(old: ["A", "B", "C"], new: ["A", "B"], selected: "C"), "B")
        XCTAssertEqual(BusPinned.selection(old: ["A", "B", "C", "D"], new: ["A", "D"], selected: "B"), "D")
        XCTAssertNil(BusPinned.selection(old: ["A"], new: [], selected: "A"))
        XCTAssertEqual(BusPinned.selection(old: ["A", "B"], new: ["A", "B", "C"], selected: "B"), "B")
        XCTAssertEqual(BusPinned.selection(old: ["A", "B"], new: ["A"], selected: BusPinned.addPage), BusPinned.addPage)
        XCTAssertNil(BusPinned.selection(old: ["A", "B"], new: ["B"], selected: nil))
        XCTAssertEqual(BusPinned.selection(old: ["A"], new: ["A", "B"], selected: "Z"), "A")
    }

    func testTheStopShowingIsAskedForWithItsNeighbours() {
        let pins = ["A", "B", "C", "D"]
        XCTAssertEqual(BusPinned.window(pins, selected: nil), ["A", "B"])
        XCTAssertEqual(BusPinned.window(pins, selected: "C"), ["B", "C", "D"])
        XCTAssertEqual(BusPinned.window(pins, selected: "D"), ["C", "D"])
        XCTAssertEqual(BusPinned.window(pins, selected: BusPinned.addPage), ["C", "D"])
        XCTAssertEqual(BusPinned.focus(pins, selected: BusPinned.addPage), "D")
        XCTAssertEqual(BusPinned.window(["A"], selected: "A"), ["A"])
        XCTAssertEqual(BusPinned.window([], selected: nil), [])
    }

    func testAStopAskedForMomentsAgoIsntAskedAgainUnlessPulled() {
        let now = Date()
        let asked = ["A": now.addingTimeInterval(-3), "B": now.addingTimeInterval(-12)]
        XCTAssertEqual(BusPinned.toFetch(["A", "B", "C"], now: now, gap: 10) { asked[$0] }, ["B", "C"])
        XCTAssertEqual(BusPinned.toFetch(["A", "B", "C"], now: now, gap: 10, force: true) { asked[$0] }, ["A", "B", "C"])
        XCTAssertEqual(BusPinned.toFetch(["A"], now: now, gap: 10) { asked[$0] }, [])
    }

    func testAPinnedRequestSettlesEachStopItAskedFor() {
        XCTAssertEqual(
            BusPinnedResult.of(asked: ["A", "B", "C"], returned: ["A", "C"], cancelled: false),
            BusPinnedResult(answered: ["A", "C"], missing: ["B"]))
        XCTAssertEqual(BusPinnedResult.of(asked: ["kv"], returned: ["KV"], cancelled: false), BusPinnedResult(answered: ["kv"]))
        XCTAssertEqual(BusPinnedResult.of(asked: ["A", "B"], returned: nil, cancelled: false), BusPinnedResult(failed: ["A", "B"]))
        XCTAssertEqual(BusPinnedResult.of(asked: ["A", "B"], returned: nil, cancelled: true), BusPinnedResult(askAgain: ["A", "B"]))
    }

    func testAPinnedStopsTimesCountDownOnceItsOld() throws {
        let json =
            #"{"stop":{"code":"COM3","name":"COM 3"},"walkS":60,"board":[{"svc":"D1","etaS":240,"quality":"live","eta":"4 min","later":[{"etaS":900,"quality":"live"}]}]}"#
        let stop = try JSONDecoder().decode(NearbyStop.self, from: Data(json.utf8))
        let got = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertEqual(stop.aged(got: got, now: got.addingTimeInterval(10)).board[0].etaS, 240)
        XCTAssertEqual(stop.aged(got: got, now: got.addingTimeInterval(10)).board[0].quality, "live")
        let old = stop.aged(got: got, now: got.addingTimeInterval(120)).board[0]
        XCTAssertEqual(old.etaS, 120)
        XCTAssertEqual(old.quality, "stale")
        XCTAssertNil(old.eta)
        XCTAssertEqual(old.later.map(\.etaS), [780])
        XCTAssertEqual(NearbyCells.cells(old)[0].mark, "~")
        XCTAssertEqual(stop.aged(got: nil, now: got.addingTimeInterval(600)).board[0].etaS, 240)
    }

    func testAServicesPageBringsTheListItsNewerCountAndAnOlderListKeepsIt() throws {
        let one = LineCount(out: 1, outText: "1 out")
        let none = LineCount(out: 0, outText: "None out")
        let page = #"{"svc": "K", "stops": [], "buses": [], "out": {"out": 0, "outText": "None out", "stale": false}}"#
        let line = try JSONDecoder().decode(Line.self, from: Data(page.utf8))
        XCTAssertEqual(line.out, none)
        XCTAssertNil(try JSONDecoder().decode(Line.self, from: Data(#"{"svc": "K", "stops": [], "buses": []}"#.utf8)).out)
        let t = { (s: TimeInterval) in Date(timeIntervalSince1970: 1_000_000 + s) }
        let outs = BusOuts().listed(["K": one, "D1": one], asOf: t(0)).paged("K", line.out, at: t(30))
        XCTAssertEqual(outs.shown, ["K": none, "D1": one])
        XCTAssertEqual(outs.listed(["K": one, "D1": one], asOf: t(10)).shown, ["K": none, "D1": one])
        XCTAssertEqual(outs.listed(["K": one, "D1": none], asOf: t(50)).shown, ["K": one, "D1": none])
        XCTAssertEqual(outs.paged("K", one, at: t(20)), outs)
        XCTAssertEqual(outs.paged("K", nil, at: t(40)), outs)
        XCTAssertEqual(outs.listed([:], asOf: .distantPast).shown, [:])
    }

    func testAServicePageSaysStoppedOnlyWhenLiveDataDoes() throws {
        let now = try XCTUnwrap(parseISODate("2026-10-07T15:05:00Z"))
        let none = #"{"out": 0, "outText": "None out", "stale": false}"#
        func page(_ quality: String?, out: String? = nil, why: String = "ended", available: Bool = true) throws -> Line {
            let said = quality.map { #""quality": "\#($0)","# } ?? ""
            let json = """
                {"svc": "D1", "stops": [], "buses": [], "running": false, "stopped": "\(why)", "resumesAt": "2026-10-07T23:15:00.000Z",
                \(said) "out": \(out ?? none), "available": \(available)}
                """
            return try JSONDecoder().decode(Line.self, from: Data(json.utf8))
        }
        let back = L("Back tomorrow at %@", campusTime(try XCTUnwrap(parseISODate("2026-10-07T23:15:00Z"))))
        let unplaced = L("Live buses aren't available right now.")
        func check(_ line: Line, _ first: String?, _ heading: String, _ why: String = "", at line_: UInt = #line) {
            let said = line.whyStopped(now: now)?.lines
            XCTAssertEqual(said?.0, first, why, line: line_)
            XCTAssertEqual(said?.1, first == nil ? nil : back, why, line: line_)
            XCTAssertEqual(BusWords.running(line), heading, why, line: line_)
        }
        check(try page("ended"), "Stopped for today", "No buses running")
        check(try page(nil), "Stopped for today", "No buses running", "an older server")
        check(try page("unknown"), "No live times", "No buses running", "read just before it closed")
        check(try page("unknown", out: "null"), "No live times", unplaced, "an old copy")
        check(try page("unknown", out: "null", available: false), "No live times", unplaced, "nothing at all")
        check(try page("unknown", why: "notYet"), "No live times", "No buses running")
        check(try page("unknown", why: "noService"), "No live times", "No buses running")
        check(try page("ended", why: "notYet"), "Not running yet", "No buses running")
        for q in ["live", "stale"] { check(try page(q), nil, unplaced, "a bus is still due at the stop") }
    }

    func testTheLiveDotIsOnlyForAFreshCountOfBusesOut() {
        XCTAssertTrue(BusLines.showsDot(LineCount(out: 3, outText: "3 out")))
        XCTAssertFalse(BusLines.showsDot(LineCount(out: 3, outText: "3 out", stale: true)))
        XCTAssertFalse(BusLines.showsDot(LineCount(out: 0, outText: "None out")))
    }

    func testTheLinesCountsAreAskedAtMostOnceAMinute() {
        let now = Date()
        XCTAssertEqual(BusLines.wait(last: nil, now: now), 0)
        XCTAssertEqual(BusLines.wait(last: now.addingTimeInterval(-20), now: now), 40, accuracy: 0.001)
        XCTAssertEqual(BusLines.wait(last: now.addingTimeInterval(-60), now: now), 0)
        XCTAssertEqual(BusLines.wait(last: now.addingTimeInterval(-300), now: now), 0)
        XCTAssertEqual(BusLines.wait(last: now.addingTimeInterval(30), now: now), 60, accuracy: 0.001)
    }

    func testALineRowIsReadAsOne() {
        Lang.pref = "en"
        let count = LineCount(out: 3, outText: "3 out")
        XCTAssertEqual(
            BusLines.spoken(svc: "D2", name: "Loop from COM 3", via: "via PGP, KR MRT, UTown", count: count),
            "Bus D2, Loop from COM 3, via PGP, KR MRT, UTown, 3 out")
        XCTAssertEqual(BusLines.spoken(svc: "K", name: "PGP to PGP Foyer", via: nil, count: nil), "Bus K, PGP to PGP Foyer")
        Lang.pref = "zh"
        defer { Lang.pref = "en" }
        XCTAssertEqual(
            BusLines.spoken(svc: "R1", name: "Kent Vale 至 PGP", via: "经 UTown", count: LineCount(out: 2, outText: "2 辆在路上")),
            "R1 巴士，Kent Vale 至 PGP，经 UTown，2 辆在路上")
    }

    func testTheLinesAndTheirCountsAsTheServerWordsThem() throws {
        Lang.pref = "en"
        let json = #"""
            {"stops":[{"code":"COM3","name":"COM 3"},{"code":"PGP","name":"PGP"}],
             "routes":{"D1":{"seq":["COM3","PGP"],"loop":true,"name":"Loop from COM 3","via":"via UTown, CLB, AS 5"},
               "K":{"seq":["PGP","COM3"],"loop":false,"via":null}}}
            """#
        let campus = try JSONDecoder().decode(BusCampus.self, from: Data(json.utf8))
        XCTAssertEqual(campus.routes["D1"]?.name, "Loop from COM 3")
        XCTAssertEqual(campus.routes["D1"]?.via, "via UTown, CLB, AS 5")
        XCTAssertNil(campus.routes["K"]?.name)
        XCTAssertNil(campus.routes["K"]?.via)
        struct R: Decodable { let lines: [String: Lossy<LineCount>] }
        let lines = try JSONDecoder().decode(
            R.self,
            from: Data(
                #"{"lines":{"A1":{"out":3,"outText":"3 out","stale":false},"A2":{"out":0,"outText":"None out"},"K":null},"asOf":"x"}"#.utf8)
        ).lines.compactMapValues(\.value)
        XCTAssertEqual(lines, ["A1": LineCount(out: 3, outText: "3 out"), "A2": LineCount(out: 0, outText: "None out")])
    }

    func testAPinnedStopWithoutALocationHasNoWalk() throws {
        let json =
            #"{"stops":[{"stop":{"code":"COM3","name":"COM 3"},"walkS":null,"available":true,"board":[]},{"stop":{"code":"KV","name":"Kent Vale"},"walkS":240,"board":[]}],"asOf":"x"}"#
        struct R: Decodable { let stops: [NearbyStop] }
        let stops = try JSONDecoder().decode(R.self, from: Data(json.utf8)).stops
        XCTAssertNil(stops[0].walkS)
        XCTAssertEqual(stops[1].walkS, 240)
    }

    func testTheCampusListsItsServicesAndTheirColours() throws {
        let json = #"""
            {"stops":[{"code":"COM3","name":"COM 3"},{"code":"PGP","name":"PGP"}],
             "routes":{"D1":{"seq":["COM3","PGP"],"loop":true,"color":"#c1a6ff"},"K":{"seq":["PGP","COM3"],"loop":false},"X":{}}}
            """#
        let campus = try JSONDecoder().decode(BusCampus.self, from: Data(json.utf8))
        XCTAssertEqual(campus.services, ["D1", "K", "X"])
        XCTAssertEqual(campus.color("D1"), "#c1a6ff")
    }

    func testSearchMatchesTheSharedCases() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../fixtures/search.json")
        let all = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let tab = all["busesTab"] as! [String: Any]
        let campusJSON = try JSONSerialization.data(withJSONObject: tab["campus"]!)
        let campus = try JSONDecoder().decode(BusCampus.self, from: campusJSON)
        let index = BusSearch.index(campus)
        XCTAssertEqual(index.map(\.id), tab["index"] as! [String])
        let limit = tab["limit"] as! Int
        for q in tab["queries"] as! [[String: Any]] {
            let query = q["q"] as! String
            XCTAssertEqual(
                BusSearch.search(query, in: index, max: limit).map(\.id), q["expect"] as! [String], "\(query): \(q["why"] ?? "")")
        }
    }

    func testDestinationSearchMatchesTheSharedCasesAndHeadings() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../fixtures/search.json")
        let all = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let search = all["destinations"] as! [String: Any]
        let index = try JSONDecoder().decode([Destination].self, from: JSONSerialization.data(withJSONObject: search["index"]!))
        for q in search["queries"] as! [[String: Any]] {
            let query = q["q"] as! String
            XCTAssertEqual(rankDestinations(index, query).map(\.kindCode), q["expect"] as! [String], "\(query): \(q["why"] ?? "")")
        }
        for q in (all["headings"] as! [String: Any])["queries"] as! [[String: Any]] {
            let query = q["q"] as! String
            let got = SearchRank.headed(rankDestinations(index, query), kind: \.kind).map {
                [$0.heading, $0.rows.map(\.kindCode)] as NSArray
            }
            XCTAssertEqual(got as NSArray, q["expect"] as! NSArray, "\(query): \(q["why"] ?? "")")
        }
    }

    func testAPlaceSavedUnderItsOtherCodeIsNotListedTwice() throws {
        let json = #"[{"code":"LT50","label":"Lecture Theatre 50","stopCode":"UTOWN","kind":"building","codes":["UTSRC-LT50"]}]"#
        let index = try JSONDecoder().decode([Destination].self, from: Data(json.utf8))
        let others = index.otherCodes(of: "LT50")
        XCTAssertEqual(others, ["UTSRC-LT50"])
        XCTAssertEqual(index.otherCodes(of: "UTSRC-LT50"), [])
        let com3 = AppModel.Added(code: "COM3", label: "COM3")
        let old = AppModel.Added(code: "UTSRC-LT50", label: "UTSRC-LT50")
        let lt50 = AppModel.Added(code: "LT50", label: "LT50")
        XCTAssertEqual(lt50.joining([com3, old], replacing: others), [lt50, com3])
        XCTAssertEqual(lt50.joining([com3, lt50, old], replacing: others), [com3, lt50])
        XCTAssertEqual(old.joining([com3, old], replacing: []), [com3, old])
        let favourites = [Place(key: "a", label: "Gym"), Place(key: "b", label: "utsrc-lt50")]
        XCTAssertNil(favourites.named("LT50"))
        XCTAssertEqual(favourites.named("UTSRC-LT50")?.key, "b")
    }

    func testLineItemsPutBusesAtAndBetweenStops() throws {
        let json = """
            {"svc":"D2","stops":[{"code":"A","name":"A"},{"code":"B","name":"B"},{"code":"C","name":"C"}],
             "buses":[{"id":"1","at":1},{"id":"2","after":0},{"id":"3","after":9}],
             "stop":{"code":"B","index":1}}
            """
        let line = try JSONDecoder().decode(Line.self, from: Data(json.utf8))
        let items = BusLineItem.of(line)
        XCTAssertEqual(items.map(\.id), ["s0", "b0", "s1", "s2"])
        if case .stop(_, _, let buses, let here) = items[2] {
            XCTAssertEqual(buses.map(\.id), ["1"])
            XCTAssertTrue(here)
        } else {
            XCTFail()
        }
        if case .between(_, let buses) = items[1] { XCTAssertEqual(buses.map(\.id), ["2"]) } else { XCTFail() }
    }

    func testAMoveBetweenTwoGapsThatKeepABusChangesTheirPlaces() throws {
        func places(_ buses: String) throws -> [[String]] {
            let json =
                #"{"svc":"D2","stops":[{"code":"A","name":"A"},{"code":"B","name":"B"},{"code":"C","name":"C"}],"buses":[\#(buses)]}"#
            return BusLineItem.of(try JSONDecoder().decode(Line.self, from: Data(json.utf8))).map(\.place)
        }
        let before = try places(#"{"id":"1","after":0},{"id":"2","after":0,"crowd":"low"},{"id":"3","after":1}"#)
        let moved = try places(#"{"id":"1","after":0},{"id":"2","after":1,"crowd":"low"},{"id":"3","after":1}"#)
        let fuller = try places(#"{"id":"1","after":0},{"id":"2","after":0,"crowd":"high"},{"id":"3","after":1}"#)
        XCTAssertNotEqual(before, moved)
        XCTAssertEqual(before, fuller)
    }

    func testThenIsTheServersElseWorkedOut() throws {
        Lang.pref = "en"
        defer { Lang.pref = "en" }
        XCTAssertEqual(try row(#"{"svc":"A1","etaS":60,"laterText":"then 9 min","later":[{"etaS":600}]}"#).thenText, "then 9 min")
        XCTAssertEqual(
            try row(#"{"svc":"A1","etaS":60,"quality":"live","later":[{"etaS":1200,"quality":"live"},{"etaS":600,"quality":"live"}]}"#)
                .thenText, "then 10, 20 min")
        XCTAssertNil(try row(#"{"svc":"A1","etaS":60}"#).thenText)
        XCTAssertEqual(
            try row(#"{"svc":"A1","etaS":60,"later":[{"etaS":600},{"etaS":1200},{"etaS":1800}]}"#).thenText, "then 10, 20 min")
        let rough = try row(
            #"{"svc":"A1","etaS":60,"quality":"scheduled","later":[{"etaS":600,"quality":"stale"},{"etaS":1200,"quality":"scheduled"}]}"#)
        XCTAssertEqual(rough.thenText, "then ~10, ~20 min")
        XCTAssertEqual(rough.thenText.map(spokenTimes), "then about 10, about 20 min")
        XCTAssertEqual(
            try row(#"{"svc":"A1","etaS":60,"quality":"live","later":[{"etaS":600,"quality":"live"},{"etaS":1200,"quality":"scheduled"}]}"#)
                .thenText, "then 10, ~20 min")
        Lang.pref = "zh"
        XCTAssertEqual(rough.thenText, "之后 约 10、约 20 分钟")
    }

    func testDestinationIsTheEndOfTheLineWithTheNextStopUnder() throws {
        Lang.pref = "en"
        let two = try row(
            #"{"svc":"A1","etaS":60,"towards":["AS 5","Kent Ridge Bus Terminal"],"toText":"to AS 5, Kent Ridge Bus Terminal"}"#)
        XCTAssertEqual(BusWords.destination(two), "Kent Ridge Bus Terminal")
        XCTAssertEqual(BusWords.nextStop(two), "Next stop AS 5")
        let one = try row(#"{"svc":"A1","etaS":60,"towards":["Kent Ridge Bus Terminal"]}"#)
        XCTAssertEqual(BusWords.destination(one), "Kent Ridge Bus Terminal")
        XCTAssertNil(BusWords.nextStop(one))
        let end = try row(#"{"svc":"A1","etaS":60,"towards":[],"toText":"Ends here"}"#)
        XCTAssertEqual(BusWords.destination(end), "Ends here")
        XCTAssertNil(BusWords.nextStop(end))
        XCTAssertEqual(BusWords.destination(try row(#"{"svc":"A1","etaS":60,"toText":"to Central Library"}"#)), "to Central Library")
    }

    func testLiveOnlyWithATime() throws {
        XCTAssertTrue(BusWords.isLive(try row(#"{"svc":"A1","etaS":60,"quality":"live"}"#)))
        XCTAssertFalse(BusWords.isLive(try row(#"{"svc":"A1","etaS":60,"quality":"scheduled"}"#)))
        XCTAssertFalse(BusWords.isLive(try row(#"{"svc":"A1","quality":"live"}"#)))
    }

    func testRunningAndStoppedApart() throws {
        let rows = [try row(#"{"svc":"R1","running":false}"#), try row(#"{"svc":"A1","etaS":60}"#)]
        let (running, stopped) = rows.split(at: Date())
        XCTAssertEqual(running.map(\.svc), ["A1"])
        XCTAssertEqual(stopped.map(\.svc), ["R1"])
    }

    func testEndingSoonOnlyWithinTwoHoursOnceEach() throws {
        let now = parseISODate("2026-10-07T13:30:00Z")!
        let rows = [
            try row(#"{"svc":"K","endsAt":"2026-10-07T15:04:00Z"}"#),
            try row(#"{"svc":"A2","endsAt":"2026-10-07T15:00:00Z"}"#),
            try row(#"{"svc":"A2","endsAt":"2026-10-07T15:00:00Z"}"#),
            try row(#"{"svc":"D1","endsAt":"2026-10-07T16:00:00Z"}"#),
            try row(#"{"svc":"BTC","endsAt":"2026-10-07T13:00:00Z"}"#),
        ]
        XCTAssertEqual(BusWords.endingSoon(rows, now: now).map(\.svc), ["A2", "K"])
    }

    private let nights =
        #""offHours":[{"from":"2026-10-07T15:00:00.000Z","until":"2026-10-07T23:15:00.000Z"},"#
        + #"{"from":"2026-10-08T15:00:00.000Z","until":"2026-10-08T23:15:00.000Z"}]"#

    func testAStopsPageLeftOpenSaysWhenItsServicesEndByTheClock() throws {
        let d1 = #"{"svc":"D1","etaS":60,"quality":"live","running":true,"endsAt":"2026-10-07T15:00:00.000Z",\#(nights)}"#
        var board = try JSONDecoder().decode(Board.self, from: Data(#"{"stop":{"code":"YIH"},"available":true,"board":[\#(d1)]}"#.utf8))
        board.got = parseISODate("2026-10-07T14:50:00Z")
        for (now, ends) in [
            ("2026-10-07T14:55:00Z", ["2026-10-07T15:00:00Z"]), ("2026-10-07T15:00:01Z", []),
            ("2026-10-08T14:00:00Z", ["2026-10-08T15:00:00Z"]),
        ] {
            XCTAssertEqual(board.endingSoon(try XCTUnwrap(parseISODate(now))).map(\.at), ends.compactMap(parseISODate), now)
        }
    }

    func testACardFilledFromItsBoardTakesItsHours() throws {
        let older = #""offHours":[{"from":"2026-10-06T15:00:00.000Z","until":"2026-10-06T23:15:00.000Z"}]"#
        let board = try row(#"{"svc":"D1","etaS":60,"quality":"live",\#(nights)}"#)
        let card = BusPinned.filled([try row(#"{"svc":"D1","etaS":90,"quality":"live",\#(older)}"#)], from: [board], since: 60)
        XCTAssertEqual(card[0].offHours, board.offHours)
        XCTAssertEqual(card[0].offHours.count, 2)
    }

    func testAServiceReadAsStoppedKeepsSayingWhatWasReadUntilItStarts() throws {
        let read = try row(#"{"svc":"D1","quality":"ended","running":false,"resumesAt":"2026-10-07T23:15:00.000Z",\#(nights)}"#)
        let now = try XCTUnwrap(parseISODate("2026-10-07T15:10:00Z"))
        XCTAssertEqual([read].split(at: now).stopped.map(\.quality), ["ended"])
    }

    func testUpdated() {
        Lang.pref = "en"
        let t = Date()
        XCTAssertEqual(BusWords.updated(t, now: t.addingTimeInterval(3)), "Updated just now")
        XCTAssertEqual(BusWords.updated(t, now: t.addingTimeInterval(42)), "Updated 42 s ago")
        XCTAssertEqual(BusWords.updated(t, now: t.addingTimeInterval(130)), "Updated 2 min ago")
        XCTAssertEqual(BusWords.updated(t, now: t.addingTimeInterval(-2)), "Updated just now")
    }

    func testSpokenTimes() {
        Lang.pref = "en"
        XCTAssertEqual(BusWords.spoken(30, quality: "live"), "Arriving")
        XCTAssertEqual(BusWords.spoken(70, quality: "live"), "1 minute")
        XCTAssertEqual(BusWords.spoken(360, quality: "scheduled"), "about 6 minutes")
        XCTAssertNil(BusWords.spoken(nil, quality: "live"))
    }

    func testAgedTimesAreCountedDownAndNotLive() throws {
        let r = try row(
            #"{"svc":"A1","etaS":300,"quality":"live","eta":"5 min","later":[{"etaS":900,"quality":"live"},{"etaS":1800,"quality":"scheduled"}]}"#
        )
        let got = Date()
        XCTAssertEqual(BusTimes.aged(r, got: got, now: got.addingTimeInterval(20)).etaS, 300)
        let old = BusTimes.aged(r, got: got, now: got.addingTimeInterval(60))
        XCTAssertEqual(old.etaS, 240)
        XCTAssertEqual(old.quality, "stale")
        XCTAssertNil(old.eta)
        XCTAssertEqual(old.later.map(\.etaS), [840, 1740])
        XCTAssertEqual(old.later.map(\.quality), ["stale", "scheduled"])
    }

    func testABusLongPastGivesWayToTheNextAndThenToNone() throws {
        let r = try row(
            #"{"svc":"A1","etaS":60,"quality":"live","crowd":"high","ends":true,"later":[{"etaS":600,"quality":"live"},{"etaS":1200,"quality":"scheduled"}]}"#
        )
        let got = Date(timeIntervalSince1970: 1_000_000)
        func at(_ s: TimeInterval) -> BoardRow { BusTimes.aged(r, got: got, now: got.addingTimeInterval(s)) }
        XCTAssertEqual([at(119).etaS, at(121).etaS, at(700).etaS, at(1_201).etaS], [0, 479, 500, nil])
        XCTAssertEqual([at(119).quality, at(121).quality, at(700).quality, at(1_201).quality], ["stale", "stale", "scheduled", "unknown"])
        XCTAssertEqual(at(121).later.map(\.etaS), [1_079])
        XCTAssertNil(at(121).crowd)
        XCTAssertFalse(at(121).endsNow)
        XCTAssertNil(at(1_201).thenText)
        let none = try row(#"{"svc":"R1","etaS":null,"quality":"scheduled","running":true}"#)
        XCTAssertEqual(
            [20, 40].map { BusTimes.aged(none, got: got, now: got.addingTimeInterval($0)).quality }, ["scheduled", "unknown"])
    }

    func testAsAServiceClosesThePageAndYourStopSayTheSame() throws {
        Lang.pref = "en"
        let got = try XCTUnwrap(parseISODate("2026-10-07T15:00:00Z"))
        let now = got.addingTimeInterval(12)
        for etaS in ["null", "400"] {
            let row = #"{"svc":"D1","etaS":\#(etaS),"eta":"~7 min","quality":"scheduled","running":true}"#
            let json = #"{"svc":"D1","stops":[{"code":"YIH","name":"YIH"}],"stop":{"code":"YIH","index":0,"row":\#(row)},"#
            let hours = #""out":{"out":0,"outText":"None out"},"running":true,"endsAt":"2026-10-07T15:00:10.000Z","buses":[]}"#
            var line = try JSONDecoder().decode(Line.self, from: Data((json + hours).utf8))
            line.got = got
            let closed = line.aged(now)
            XCTAssertEqual(closed.whyStopped(now: now)?.lines.0, "No live times")
            XCTAssertEqual(closed.here?.row.map(NearbyCells.noTime), "No live times")
            XCTAssertNil(closed.here?.row?.etaS)
        }
        let midnight = try XCTUnwrap(parseISODate("2026-10-07T16:00:00Z"))
        let why = BusTimes.whyStopped(
            "notYet", resumes: parseISODate("2026-10-07T23:15:00Z"), got: midnight.addingTimeInterval(0.5),
            now: midnight.addingTimeInterval(-0.5))
        XCTAssertEqual(why, "notYet", "a reply newer than the page's clock")
    }

    func testAServicePageLeftOpenOfflineNeverSaysMoreThanItKnows() throws {
        Lang.pref = "en"
        let got = try XCTUnwrap(parseISODate("2026-10-07T15:05:00Z"))
        func page(_ more: String, row: String = #"{"svc":"D1","etaS":240,"quality":"live","running":true}"#) throws -> Line {
            let json =
                #"{"svc":"D1","stops":[{"code":"YIH","name":"YIH"}],"stop":{"code":"YIH","index":0,"row":\#(row)},"out":{"out":0,"outText":"None out"},\#(more)}"#
            var line = try JSONDecoder().decode(Line.self, from: Data(json.utf8))
            line.got = got
            return line
        }
        func check(
            _ line: Line, _ s: TimeInterval, _ words: [String?]?, places: Bool, etaS: Int?, _ why: String = "", at line_: UInt = #line
        ) {
            let now = got.addingTimeInterval(s)
            let l = line.aged(now)
            let said = l.whyStopped(now: now)?.lines
            XCTAssertEqual(said.map { [$0.0, $0.1] }, words, why, line: line_)
            XCTAssertEqual(l.placesBuses, places, why, line: line_)
            XCTAssertEqual(l.hasStopped, words != nil, why, line: line_)
            XCTAssertEqual(l.here?.row?.etaS, etaS, why, line: line_)
        }
        let tomorrow = L("Back tomorrow at %@", campusTime(try XCTUnwrap(parseISODate("2026-10-07T23:15:00Z"))))
        let today = L("Starts at %@", campusTime(try XCTUnwrap(parseISODate("2026-10-07T23:15:00Z"))))
        let closed = #""buses":[],"running":false,"stopped":"ended","resumesAt":"2026-10-07T23:15:00.000Z","quality":"#
        let due = try page(closed + #""live""#)
        check(due, 20, nil, places: false, etaS: 240)
        check(due, 299, nil, places: false, etaS: 0)
        check(due, 301, ["No live times", tomorrow], places: false, etaS: nil, "its last bus ran out of time")
        let gone = try page(closed + #""ended""#, row: "null")
        check(gone, 1_800, ["Stopped for today", tomorrow], places: true, etaS: nil)
        check(gone, 3_600, ["Not running yet", today], places: true, etaS: nil, "past midnight")
        check(gone, 8 * 3_600 + 601, nil, places: false, etaS: nil, "the first bus is due")

        let open = #""running":true,"endsAt":"2026-10-07T15:06:00.000Z","buses":"#
        let running = try page(open + "[]")
        check(running, 59, nil, places: true, etaS: 181)
        check(running, 90, nil, places: false, etaS: 150, "closing, a bus still due here")
        let waiting = #"{"svc":"D1","etaS":null,"quality":"scheduled","running":true}"#
        check(
            try page(open + "[]", row: waiting), 90, ["No live times", nil], places: false, etaS: nil, "closing, none out when last read")
        let out = try page(open + #"[{"id":"b1","plate":"PD1","at":0}]"#, row: waiting)
        check(out, 90, nil, places: true, etaS: nil, "closing, a bus was out when last read")
        check(out, 301, ["No live times", nil], places: false, etaS: nil, "five minutes on, it could be anywhere")
        XCTAssertEqual([300, 301].map { out.aged(got.addingTimeInterval($0)).buses.count }, [1, 0])

        func hours(_ close: String) -> String {
            #","offHours":[{"from":"\#(close)","until":"2026-10-07T23:15:00.000Z"},"#
                + #"{"from":"2026-10-08T15:00:00.000Z","until":"2026-10-08T23:15:00.000Z"}]"#
        }
        let known = try page(open + "[]" + hours("2026-10-07T15:06:00.000Z"), row: waiting)
        check(known, 90, ["No live times", tomorrow], places: false, etaS: nil, "closing, and it knows the next start")
        check(known, 3_600, ["No live times", today], places: false, etaS: nil, "past midnight")
        let noon = known.aged(try XCTUnwrap(parseISODate("2026-10-08T04:00:00Z")))
        XCTAssertTrue(noon.running)
        XCTAssertEqual(noon.endsAt, "2026-10-08T15:00:00.000Z", "the next day it runs until that day's closing")
        let nextNight = try XCTUnwrap(parseISODate("2026-10-08T15:10:00Z")).timeIntervalSince(got)
        check(known, nextNight, ["No live times", tomorrow], places: false, etaS: nil)
        let finished = try page(closed + #""ended""# + hours("2026-10-07T15:00:00.000Z"), row: "null")
        check(finished, 1_800, ["Stopped for today", tomorrow], places: true, etaS: nil)
        check(finished, nextNight, ["No live times", tomorrow], places: false, etaS: nil, "finished was last night")
        let late = try page(
            #""running":true,"endsAt":null,"buses":[{"id":"b1","plate":"PD1","at":0}]"# + hours("2026-10-07T15:00:00.000Z"), row: waiting)
        check(late, 299, nil, places: true, etaS: nil, "a late bus out")
        check(late, 301, ["No live times", tomorrow], places: false, etaS: nil, "the late bus lost")
    }

    @MainActor func testTheMapsChipIsTheStopsTabsOneSizeDown() {
        func size(_ chip: BusChip) -> CGSize {
            let host = UIHostingController(rootView: chip.environment(\.dynamicTypeSize, .large))
            return host.sizeThatFits(in: CGSize(width: 400, height: 400))
        }
        XCTAssertEqual(size(BusChip(svc: "D1", color: "#c800a1", size: .small)), CGSize(width: 42, height: 28))
        XCTAssertEqual(size(BusChip(svc: "D1", color: "#c800a1", size: .small, faded: true)), CGSize(width: 42, height: 28))
        XCTAssertEqual(size(BusChip(svc: "D1", color: "#c800a1")), CGSize(width: 46, height: 32))
        XCTAssertEqual(size(BusChip(svc: "D1", color: "#c800a1", size: .big)), CGSize(width: 64, height: 44))
        XCTAssertEqual(size(BusChip(svc: "D1", color: "#c800a1", width: 60)), CGSize(width: 60, height: 32))
    }
}
