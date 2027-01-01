import Foundation
import Testing

@testable import Terminus

private func list(_ keys: String, removed: String = "", on date: String = "2026-08-27") throws -> DayPlan {
    let hours: [Character: Int] = ["a": 1, "b": 2, "c": 3, "d": 4]
    func row(_ key: Character, _ more: String = "") throws -> String {
        let hour = try #require(hours[key])
        return """
            {"kind":"class","key":"\(key)","label":"\(key)","title":"\(key)","status":"later",
            "startsAt":"\(date)T0\(hour):00:00Z","removable":true\(more)}
            """
    }
    let items = try keys.map { try row($0) }.joined(separator: ",")
    let gone = try removed.map { try row($0, #","until":"2026-08-27T09:00:00Z""#) }.joined(separator: ",")
    return try JSONDecoder().decode(
        DayPlan.self, from: Data(#"{"date":"\#(date)","items":[\#(items)],"removed":[\#(gone)]}"#.utf8))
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

    fileprivate mutating func undo(_ key: String = "b") throws -> Undo {
        let undo = undoRemoval(key)
        return try #require(undo)
    }

    fileprivate mutating func removeForGood(_ key: String) throws {
        let removal = try remove(key)
        removalTaken(removal)
    }

    fileprivate mutating func fail(_ removal: Removal) throws -> FailedRemoval {
        let failed = removalFailed(removal)
        return try #require(failed)
    }
}

private func orders(_ count: Int) -> [[Int]] {
    guard count > 1 else { return [[0]] }
    return orders(count - 1).flatMap { order in (0..<count).map { at in Array(order[..<at]) + [count - 1] + Array(order[at...]) } }
}

private enum Tap { case remove, undo, notGoing, cardUndo }

private enum Start: CaseIterable {
    case listed, removedThenListed, putBackAfterASkip

    var others: String { self == .putBackAfterASkip ? "" : "ac" }
}

extension TodayState {
    fileprivate mutating func begin(_ start: Start) throws -> [Tap] {
        show(try list("abc"), asked: ask())
        guard start != .listed else { return [.remove, .undo, .remove, .undo] }
        try removeForGood("b")
        guard start == .putBackAfterASkip else {
            show(try list("ac", removed: "b"), asked: ask())
            return [.undo, .remove, .undo]
        }
        skipDay(on: today, press: press())
        undoTaken(try undo())
        return [.remove, .undo, .remove]
    }

    fileprivate mutating func tap(_ tap: Tap) throws -> (inout TodayState, Bool) -> Void {
        switch tap {
        case .remove:
            let removal = try remove("b")
            return { state, isTaken in if isTaken { state.removalTaken(removal) } else { _ = state.removalFailed(removal) } }
        case .undo:
            let undo = try undo()
            return { state, isTaken in if isTaken { state.undoTaken(undo) } else { _ = state.undoFailed(undo) } }
        case .notGoing:
            let mine = press()
            return { state, isTaken in if isTaken { state.leaveOut("b", on: today, press: mine) } }
        case .cardUndo:
            let mine = press()
            return { state, isTaken in if isTaken { state.putBack("b", on: today, press: mine) } }
        }
    }
}

@Suite struct TodayStateTests {
    private func opened(_ keys: String = "abc") throws -> TodayState {
        var state = TodayState(unansweredUndo: .stands)
        state.show(try list(keys), asked: state.ask())
        return state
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
            }
        }
    }

    @Test func aFailedRemovalComesBackFromTheNewestList() throws {
        var state = try opened()
        let late = state.ask()
        let removal = try state.remove("b")
        state.show(try list("abcd"), asked: late)
        #expect(state.shown == "acd")
        let failed = try state.fail(removal)
        #expect(failed.isShown && state.shown == "abcd")
    }

    @Test(arguments: [true, false]) func anUnansweredUndoStandsThroughANewerList(taken: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        let undo = try state.undo()
        state.show(try list("acd"), asked: state.ask())
        #expect(state.shown == "abcd")
        if taken { state.undoTaken(undo) } else { _ = state.undoFailed(undo) }
        #expect(state.shown == (taken ? "abcd" : "acd"))
        state.show(try list("ac", removed: "b"), asked: state.ask())
        #expect(state.shown == "ac", "a list asked for after the answer decides")
    }

    @Test func anUndoThatFailsTakesOutItsOwnClassAlone() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        let first = try state.undo()
        _ = try state.remove("c")
        _ = try state.undo("c")
        #expect(state.shown == "abc")
        _ = state.undoFailed(first)
        #expect(state.shown == "ac")
    }

    @Test(arguments: [true, false]) func aClassPutBackAfterASkipIsAloneUntilBackOnCampus(taken: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        state.skipDay(on: today, press: state.press())
        #expect(state.shown == "")
        let undo = try state.undo()
        #expect(state.shown == "b")
        if taken { state.undoTaken(undo) } else { _ = state.undoFailed(undo) }
        #expect(state.shown == (taken ? "b" : ""))
        state.unskipDay()
        #expect(state.shown == (taken ? "abc" : "ac"))
    }

    @Test(arguments: [true, false]) func aSkipPressedAfterAnUndoTakesItsClassToo(undoTakenFirst: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        let undo = try state.undo()
        let skip = state.press()
        if undoTakenFirst { state.undoTaken(undo) }
        state.skipDay(on: today, press: skip)
        state.show(try list(""), asked: state.ask())
        if !undoTakenFirst { state.undoTaken(undo) }
        #expect(state.shown == "")
    }

    @Test func aRemovalThatFailsAfterASkipSaysTheDayWasSkipped() throws {
        var state = try opened()
        let removal = try state.remove("b")
        state.skipDay(on: today, press: state.press())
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
        #expect(state.shown == "ac")
        _ = try state.undo()
        #expect(state.shown == "abc")
        let failed = try state.fail(removal)
        #expect(failed.wasPutBack && state.shown == "abc")
    }

    @Test func yesterdaysPressesLeaveTodaysListAlone() throws {
        var state = try opened()
        let removal = try state.remove("b")
        state.skipDay(on: today, press: state.press())
        state.show(try list("abc", on: "2026-08-28"), asked: state.listsAsked)
        #expect(state.shown == "abc")
        _ = state.removalFailed(removal)
        #expect(state.shown == "abc")
    }

    @Test(arguments: Start.allCases, [[], [.notGoing], [.cardUndo], [.notGoing, .cardUndo]] as [[Tap]])
    fileprivate func theLastPressTakenDecidesWhateverOrderTheRepliesComeIn(start: Start, pressed: [Tap]) throws {
        var first = TodayState(unansweredUndo: .stands)
        var taps = try first.begin(start)
        taps.insert(contentsOf: pressed, at: 1)
        for order in orders(taps.count) {
            for outcomes in 0..<(1 << taps.count) {
                var state = first
                let replies = try taps.map { try state.tap($0) }
                for n in order { replies[n](&state, outcomes & (1 << n) != 0) }
                let last = taps.indices.last { outcomes & (1 << $0) != 0 }.map { taps[$0] }
                let isBack = last.map { $0 == .undo || $0 == .cardUndo } ?? (start != .removedThenListed)
                let expected = start.others.isEmpty ? (isBack ? "b" : "") : (isBack ? "abc" : "ac")
                #expect(state.shown == expected, "\(start), \(taps), replies \(order), taken \(String(outcomes, radix: 2))")
            }
        }
    }

    @Test func aFailedRemovalDoesNotKeepARowOnlyItsUndoneUndoShowed() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        let first = try state.undo()
        let removal = try state.remove("b")
        let second = try state.undo()
        _ = state.undoFailed(first)
        _ = state.removalFailed(removal)
        #expect(state.shown == "abc", "the second undo is unanswered")
        _ = state.undoFailed(second)
        #expect(state.shown == "ac")
    }

    @Test func notGoingOutlivesAnEarlierRemovalThatFails() throws {
        var state = try opened()
        let removal = try state.remove("b")
        state.leaveOut("b", on: today, press: state.press())
        let failed = try state.fail(removal)
        #expect(state.shown == "ac" && !failed.isShown)
    }

    @Test func notGoingAnsweredAfterALaterUndoWasPressedLeavesTheClassIn() throws {
        var state = try opened()
        _ = try state.remove("b")
        let notGoing = state.press()
        let undo = try state.undo()
        state.leaveOut("b", on: today, press: notGoing)
        #expect(state.shown == "abc")
        state.undoTaken(undo)
        #expect(state.shown == "abc")
    }

    @Test func aClassPutBackAfterASkipSurvivesALaterRemovalAndUndoThatFail() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.skipDay(on: today, press: state.press())
        state.undoTaken(try state.undo())
        let removal = try state.remove("b")
        let undo = try state.undo()
        _ = state.removalFailed(removal)
        _ = state.undoFailed(undo)
        #expect(state.shown == "b")
    }

    @Test func aRemovalThatFailsLeavesOutWhatANotGoingTookBeforeIt() throws {
        var state = try opened()
        let notGoing = state.press()
        let removal = try state.remove("b")
        state.leaveOut("b", on: today, press: notGoing)
        state.show(try list("ac", removed: "b"), asked: state.ask())
        _ = state.removalFailed(removal)
        #expect(state.shown == "ac")
    }

    @Test(arguments: [true, false]) func theCardsUndoPutsAClassBackWhereItWas(theListLostIt: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        if theListLostIt { state.show(try list("ac", removed: "b"), asked: state.ask()) }
        let late = state.ask()
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "abc" && state.keptMark("b", on: today) == .back(untilList: late + 1, outlivesSkip: true))
        state.show(try list("ac", removed: "b"), asked: late)
        #expect(state.shown == "abc", "asked for before the Undo was taken")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        #expect(state.shown == "ac", "removed on another device since")
    }

    @Test func theCardsUndoPutsBackAClassWhoseRemovalFailedBeforeNotGoing() throws {
        var state = try opened()
        let removal = try state.remove("b")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        _ = state.removalFailed(removal)
        state.leaveOut("b", on: today, press: state.press())
        #expect(state.shown == "ac")
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "abc")
    }

    @Test func theCardsUndoOfANotGoingWithNoRowLetsTheNextListShowIt() throws {
        var state = try opened("ac")
        state.leaveOut("b", on: today, press: state.press())
        let late = state.ask()
        state.leaveOut("b", on: today, press: state.press())
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "ac")
        state.show(try list("abc"), asked: late)
        #expect(state.shown == "abc")
        state.show(try list("ac", removed: "b"), asked: late)
        #expect(state.shown == "ac", "never held")
    }

    @Test func theCardsUndoAndASkipGoByWhichWasPressedLast() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.skipDay(on: today, press: state.press())
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "b" && state.keysOutlivingSkip(on: today) == ["b"])
        state.skipDay(on: today, press: state.press())
        #expect(state.shown == "" && state.keysOutlivingSkip(on: today).isEmpty)
        state.unskipDay()
        #expect(state.shown == "abc")
    }

    @Test func theCardsUndoGivesWayToALaterRemoval() throws {
        var state = try opened()
        try state.removeForGood("b")
        let undo = state.press()
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "abc")
        try state.removeForGood("b")
        state.putBack("b", on: today, press: undo)
        #expect(state.shown == "ac")
    }

    @Test(arguments: [true, false]) func aRemovalThatFailsAfterTheCardsUndoWasPutBackByHand(undoing: Bool) throws {
        var state = try opened()
        let removal = try state.remove("b")
        let undo = undoing ? try state.undo() : nil
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "abc")
        let failed = try state.fail(removal)
        #expect(failed.wasPutBack && state.shown == "abc")
        if let undo { state.undoTaken(undo) }
        #expect(state.undoing.isEmpty && state.shown == "abc")
    }

    @Test func theCardsUndoIsForItsOwnDay() throws {
        var state = try opened()
        let late = state.ask()
        try state.removeForGood("b")
        state.show(try list("ac", on: "2026-08-28"), asked: state.ask())
        state.putBack("b", on: "2026-08-28", press: state.press())
        #expect(state.shown == "ac", "yesterday's row")
        state.show(try list("abc"), asked: late)
        #expect(state.shown == "ac", "yesterday's removal")
        state.putBack("b", on: today, press: state.press())
        #expect(state.shown == "abc")
    }

    @Test func theCardsUndoPutsBackTheRowTheNewestListHas() throws {
        func titled(_ title: String) throws -> DayPlan {
            let row = """
                {"kind":"class","key":"b","label":"b","title":"\(title)","status":"later","startsAt":"\(today)T02:00:00Z","removable":true}
                """
            return try JSONDecoder().decode(DayPlan.self, from: Data(#"{"date":"\#(today)","items":[\#(row)]}"#.utf8))
        }
        var state = TodayState(unansweredUndo: .givesWayToNewerLists)
        state.show(try titled("old"), asked: state.ask())
        let removal = try state.remove("b")
        state.removalTaken(removal)
        state.undoTaken(try state.undo())
        state.show(try titled("new"), asked: state.ask())
        state.leaveOut("b", on: today, press: state.press())
        let late = state.ask()
        state.putBack("b", on: today, press: state.press())
        #expect(state.day?.items.map(\.title) == ["new"])
        state.show(try list(""), asked: late)
        #expect(state.day?.items.map(\.title) == ["new"], "after a list asked for before the Undo")
    }
}
