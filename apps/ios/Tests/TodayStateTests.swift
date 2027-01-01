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

    fileprivate mutating func undo() throws -> Undo {
        let undo = undoRemoval("b")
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

struct TodayStateTests {
    private func opened(_ keys: String = "abc") throws -> TodayState {
        var state = TodayState(unansweredUndo: .givesWayToNewerLists)
        state.show(try list(keys), asked: state.ask())
        return state
    }

    @Test(arguments: [true, false]) func aListAskedForBeforeARemovalLeavesTheClassOut(takenFirst: Bool) throws {
        var state = try opened()
        let late = state.ask()
        let removal = try state.remove("b")
        if takenFirst { state.removalTaken(removal) }
        state.show(try list("abc"), asked: late)
        #expect(state.shown == "ac")
        if !takenFirst { state.removalTaken(removal) }
        #expect(state.shown == "ac" && state.removed.map(\.id) == ["b"])
        state.show(try list("abc"), asked: state.ask())
        #expect(state.shown == "abc", "put back on another device since")
    }

    @Test(arguments: [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]], [true, false])
    func removedUndoneAndRemovedAgainStaysOutWhicheverReplyIsLast(order: [Int], firstFails: Bool) throws {
        var state = try opened()
        let first = try state.remove("b")
        let undo = try state.undo()
        let second = try state.remove("b")
        for reply in order {
            switch reply {
            case 0 where firstFails:
                let failed = state.removalFailed(first)
                #expect(failed == nil, "a newer removal is out")
            case 0: state.removalTaken(first)
            case 1: state.undoTaken(undo)
            default: state.removalTaken(second)
            }
            #expect(state.shown == "ac" && state.removed.map(\.id) == ["b"])
        }
    }

    @Test func theNewestRemovalFailingBringsTheClassBackAndSaysSo() throws {
        var state = try opened()
        let removal = try state.remove("b")
        let failed = try state.fail(removal)
        #expect(state.shown == "abc" && failed.isShown && !failed.wasPutBack && state.removed.isEmpty)
        let undo = state.undoRemoval("b")
        #expect(undo == nil)
    }

    @Test func aRemovalThatFailsAfterItsUndoWasPutBackByHand() throws {
        var state = try opened()
        let removal = try state.remove("b")
        let undo = try state.undo()
        _ = state.undoFailed(undo)
        #expect(state.keptMark("b", on: today) == nil && state.shown == "ac", "the removal may still be taken")
        let failed = try state.fail(removal)
        #expect(failed.wasPutBack && state.shown == "abc")
    }

    @Test func anUnansweredUndoGivesWayToANewerListUntilItIsTaken() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac", removed: "b"), asked: state.ask())
        let undo = try state.undo()
        #expect(state.shown == "abc" && state.undoing == ["b"])
        state.show(try list("ac", removed: "b"), asked: state.ask())
        #expect(state.shown == "ac")
        state.undoTaken(undo)
        #expect(state.shown == "abc" && state.undoing.isEmpty)
        state.show(try list("ac", removed: "b"), asked: state.ask())
        #expect(state.shown == "ac", "a list asked for after the answer decides")
    }

    @Test func anUndoThatFailsSaysWhichListsKnowOfTheRemoval() throws {
        var state = try opened()
        try state.removeForGood("b")
        let next = state.listsAsked + 1
        let undo = try state.undo()
        let isSaid = state.undoFailed(undo)
        #expect(isSaid && state.keptMark("b", on: today) == .out(untilList: next) && state.shown == "ac")
        state.show(try list("abc"), asked: state.ask())
        #expect(state.shown == "abc")
    }

    @Test(arguments: [true, false]) func anOlderUndoLeavesANotGoingPressedSinceAlone(fails: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        let undo = try state.undo()
        let next = state.listsAsked + 1
        state.leaveOut("b", on: today, press: state.press())
        if fails { _ = state.undoFailed(undo) } else { state.undoTaken(undo) }
        #expect(state.keptMark("b", on: today) == .out(untilList: next) && state.shown == "ac")
        state.show(try list("abc"), asked: state.listsAsked)
        #expect(state.shown == "ac")
    }

    @Test(arguments: [true, false]) func thePressesDecideWhichClassesASkippedDayLeavesOut(undoneFirst: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        var skip = 0
        if !undoneFirst { skip = state.press() }
        let undo = try state.undo()
        if undoneFirst { skip = state.press() }
        state.skipDay(on: today, press: skip)
        state.undoTaken(undo)
        #expect(state.keysOutlivingSkip(on: today) == (undoneFirst ? [] : ["b"]))
        #expect(state.shown == (undoneFirst ? "" : "b"))
    }

    @Test func anUndoThatFailedBeforeTheSkipIsTakenKeepsNothingInTheDay() throws {
        var state = try opened()
        let skip = state.press()
        let removal = try state.remove("b")
        let undo = try state.undo()
        _ = state.undoFailed(undo)
        _ = state.removalFailed(removal)
        #expect(state.shown == "abc")
        state.skipDay(on: today, press: skip)
        #expect(state.keysOutlivingSkip(on: today).isEmpty && state.shown == "")
    }

    @Test(arguments: [true, false]) func aRemovalThatFailsAfterASkipIsShownOnlyInANewerList(newer: Bool) throws {
        var state = try opened()
        let removal = try state.remove("b")
        state.skipDay(on: today, press: state.press())
        if newer { state.show(try list("abc"), asked: state.ask()) }
        let failed = try state.fail(removal)
        #expect(failed.isShown == newer && state.shown == (newer ? "abc" : ""))
    }

    @Test func backOnCampusReadsTheKeptListWhenNoneHasCome() throws {
        var state = TodayState(unansweredUndo: .givesWayToNewerLists)
        state.start(with: try list(""))
        state.unskipDay(kept: try list("cd", on: "2026-08-28"))
        #expect(state.shown == "", "another day's")
        state.unskipDay(kept: try list("ac", removed: "b"))
        #expect(state.shown == "ac")
    }

    @Test func aRemovalAndASkipAreForTheirOwnDay() throws {
        var state = try opened()
        let removal = try state.remove("b")
        state.skipDay(on: today, press: state.press())
        state.show(try list("abc", on: "2026-08-28"), asked: state.listsAsked)
        #expect(state.shown == "abc")
        let failed = try state.fail(removal)
        #expect(!failed.isShown && state.shown == "abc")
    }

    @Test func theListsOwnRemovalsCanBeUndoneOneAtATime() throws {
        var state = try opened()
        state.show(try list("c", removed: "ab"), asked: state.ask())
        #expect(state.removed.map(\.id) == ["a", "b"])
        let undo = try state.undo()
        #expect(state.shown == "bc" && state.removed.map(\.id) == ["a"])
        let isSaid = state.undoFailed(undo)
        #expect(isSaid && state.shown == "c" && state.removed.map(\.id) == ["a", "b"])
        let second = try state.undo()
        state.undoTaken(second)
        state.show(try list("bc", removed: "a"), asked: state.ask())
        #expect(state.shown == "bc" && state.removed.map(\.id) == ["a"])
    }

    @Test func onlyTheNewestListIsTaken() throws {
        var state = try opened()
        let (older, newer) = (state.ask(), state.ask())
        let lists = [newer, older].map { state.takesList(asked: $0) }
        #expect(lists == [true, false])
    }

    @Test func theNextAccountStartsCleanWithoutTakingLateReplies() throws {
        var state = try opened()
        let (list, removal) = (state.ask(), try state.remove("b"))
        let before = state.takesList(asked: list)
        state.forgetAccount()
        let failed = state.removalFailed(removal)
        #expect(state.day == nil && state.removed.isEmpty && failed == nil)
        let after = state.takesList(asked: list)
        #expect(before && !after)
        let (nextList, nextPress) = (state.ask(), state.press())
        #expect(nextList > list && nextPress > removal.press)
    }

    @Test(arguments: Start.allCases, [[], [.notGoing], [.cardUndo], [.notGoing, .cardUndo]] as [[Tap]])
    fileprivate func theLastPressTakenDecidesWhateverOrderTheRepliesComeIn(start: Start, pressed: [Tap]) throws {
        var first = TodayState(unansweredUndo: .givesWayToNewerLists)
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

    @Test func theCardsUndoTakesARowOnlyTheKeptListHas() throws {
        var state = TodayState(unansweredUndo: .givesWayToNewerLists)
        state.start(with: try list("ac", removed: "b"))
        state.takeRow(of: "b", from: try list("abc"))
        #expect(state.shown == "ac", "not put back")
        state.putBack("b", on: today, press: state.press())
        state.takeRow(of: "b", from: try list("abc", on: "2026-08-28"))
        #expect(state.shown == "ac", "another day's")
        state.takeRow(of: "b", from: try list("abc"))
        #expect(state.shown == "abc")
        state.show(try list("ac", removed: "b"), asked: state.listsAsked)
        #expect(state.shown == "abc", "asked for before the Undo was taken")
    }
}
