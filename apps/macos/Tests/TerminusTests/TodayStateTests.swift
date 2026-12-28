import Foundation
import Testing

@testable import Terminus

private func list(_ keys: String, on date: String = "2026-08-27") throws -> DayPlan {
    let hours: [Character: Int] = ["a": 1, "b": 2, "c": 3, "d": 4]
    let items = try keys.map { key in
        let hour = try #require(hours[key])
        return """
            {"kind":"class","key":"\(key)","label":"\(key)","title":"\(key)","status":"later",
            "startsAt":"\(date)T0\(hour):00:00Z","removable":true}
            """
    }
    return try JSONDecoder().decode(DayPlan.self, from: Data(#"{"date":"\#(date)","items":[\#(items.joined(separator: ","))]}"#.utf8))
}

private let today = "2026-08-27"

extension TodayState {
    fileprivate var shown: String { day?.items.map(\.key).joined() ?? "" }

    fileprivate mutating func ask() -> Int {
        listsAsked += 1
        return listsAsked
    }

    fileprivate mutating func remove(_ key: String) throws -> Removal {
        let item = try #require(day?.items.first { $0.key == key })
        let removal = remove(item)
        return try #require(removal)
    }

    fileprivate mutating func undo() throws -> Undo {
        let undo = undoRemoval()
        return try #require(undo)
    }

    fileprivate mutating func removeForGood(_ key: String) throws {
        let removal = try remove(key)
        let isOut = removalTaken(removal)
        #expect(isOut)
    }

    fileprivate mutating func fail(_ removal: Removal) throws -> FailedRemoval {
        let failed = removalFailed(removal)
        return try #require(failed)
    }
}

@Suite struct TodayStateTests {
    private func opened(_ keys: String = "abc") throws -> TodayState {
        var state = TodayState(unansweredUndo: .stands)
        state.show(try list(keys), asked: state.ask())
        return state
    }

    private func kept(_ state: TodayState) -> String {
        state.known.filter { !state.isOut($0.key, removable: true) }.map(\.key).joined()
    }

    @Test(arguments: ["ab", "ba", "ac", "abc", "cba"]) func removalsThatFailComeBackInTheirOrder(removed: String) throws {
        for failing in Set([removed, String(removed.reversed()), String(removed.sorted())]) {
            var state = try opened("abcd")
            var out: [Character: TodayState.Removal] = [:]
            for key in removed { out[key] = try state.remove(String(key)) }
            for key in failing {
                let removal = try #require(out[key])
                out[key] = nil
                _ = try state.fail(removal)
                #expect(state.shown == "abcd".filter { out[$0] == nil }, "removed \(removed), failing \(failing)")
                #expect(kept(state) == state.shown)
            }
        }
    }

    @Test func aFailedRemovalComesBackFromTheNewestList() throws {
        var state = try opened()
        let late = state.ask()
        let removal = try state.remove("b")
        state.show(try list("abcd"), asked: late)
        #expect(state.shown == "acd" && kept(state) == "acd")
        let failed = try state.fail(removal)
        #expect(failed.isShown && state.shown == "abcd" && kept(state) == "abcd")
    }

    @Test(arguments: [true, false]) func anUnansweredUndoStandsThroughANewerList(taken: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac"), asked: state.ask())
        let undo = try state.undo()
        state.show(try list("acd"), asked: state.ask())
        #expect(state.shown == "abcd" && kept(state) == "abcd")
        if taken { _ = state.undoTaken(undo) } else { _ = state.undoFailed(undo) }
        #expect(state.shown == (taken ? "abcd" : "acd") && kept(state) == state.shown)
        state.show(try list("ac"), asked: state.ask())
        #expect(state.shown == "ac", "a list asked for after the answer decides")
    }

    @Test func anUndoThatFailsTakesOutItsOwnClassAlone() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac"), asked: state.ask())
        let first = try state.undo()
        _ = try state.remove("c")
        _ = try state.undo()
        #expect(state.shown == "abc")
        _ = state.undoFailed(first)
        #expect(state.shown == "ac" && kept(state) == "ac")
    }

    @Test(arguments: [true, false]) func aClassPutBackAfterASkipIsAloneUntilBackOnCampus(taken: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        let putBack = state.skipDay(on: today, press: state.press())
        #expect(putBack.isEmpty && state.shown == "" && kept(state) == "")
        let undo = try state.undo()
        #expect(state.shown == "b" && kept(state) == "b")
        if taken { _ = state.undoTaken(undo) } else { _ = state.undoFailed(undo) }
        #expect(state.shown == (taken ? "b" : "") && kept(state) == state.shown)
        state.unskipDay()
        #expect(state.shown == (taken ? "abc" : "ac") && kept(state) == state.shown)
    }

    @Test(arguments: [true, false]) func aSkipPressedAfterAnUndoTakesItsClassToo(undoTakenFirst: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac"), asked: state.ask())
        let undo = try state.undo()
        let skip = state.press()
        var isBack = undoTakenFirst && state.undoTaken(undo)
        #expect(isBack == undoTakenFirst)
        let putBack = state.skipDay(on: today, press: skip)
        #expect(putBack.isEmpty)
        state.show(try list(""), asked: state.ask())
        isBack = !undoTakenFirst && state.undoTaken(undo)
        #expect(!isBack && state.shown == "" && kept(state) == "")
    }

    @Test func aRemovalThatFailsAfterASkipSaysTheDayWasSkipped() throws {
        var state = try opened()
        let removal = try state.remove("b")
        _ = state.skipDay(on: today, press: state.press())
        state.show(try list(""), asked: state.ask())
        let failed = try state.fail(removal)
        #expect(failed.wasSkippedSince && state.shown == "")
        state.show(try list("abc"), asked: state.ask())
        let later = try state.remove("b")
        let laterFailed = try state.fail(later)
        #expect(!laterFailed.wasSkippedSince && state.shown == "abc")
    }

    @Test func aKeptListIsReconciledLikeOneFromTheServer() throws {
        var state = TodayState(unansweredUndo: .stands)
        state.start(with: try list("abc"))
        let removal = try state.remove("b")
        #expect(state.shown == "ac" && kept(state) == "ac")
        _ = try state.undo()
        #expect(kept(state) == "abc")
        let failed = try state.fail(removal)
        #expect(failed.wasPutBack && state.shown == "abc" && kept(state) == "abc")
    }

    @Test func yesterdaysPressesLeaveTodaysListAlone() throws {
        var state = try opened()
        let removal = try state.remove("b")
        _ = state.skipDay(on: today, press: state.press())
        state.show(try list("abc", on: "2026-08-28"), asked: state.listsAsked)
        #expect(state.shown == "abc" && kept(state) == "abc")
        _ = state.removalFailed(removal)
        #expect(state.shown == "abc" && kept(state) == "abc")
    }
}
