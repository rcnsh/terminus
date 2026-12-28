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
        var isOut = takenFirst && state.removalTaken(removal)
        state.show(try list("abc"), asked: late)
        #expect(state.shown == "ac")
        if !takenFirst { isOut = state.removalTaken(removal) }
        #expect(isOut && state.shown == "ac" && state.removed?.item.key == "b" && state.removed?.failed == false)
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
            let isNewest =
                switch reply {
                case 0 where firstFails: state.removalFailed(first) != nil
                case 0: state.removalTaken(first)
                case 1: state.undoTaken(undo)
                default: state.removalTaken(second)
                }
            #expect(isNewest == (reply == 2))
            #expect(state.shown == "ac" && state.removed?.failed == false)
        }
    }

    @Test func theNewestRemovalFailingBringsTheClassBackAndSaysSo() throws {
        var state = try opened()
        let removal = try state.remove("b")
        let failed = try state.fail(removal)
        #expect(state.shown == "abc" && failed.isShown && !failed.wasPutBack && state.removed == nil)
        state.sayFailed(removal)
        let undo = state.undoRemoval()
        #expect(state.removed?.failed == true && undo == nil)
    }

    @Test func aRemovalThatFailsAfterItsUndoWasPutBackByHand() throws {
        var state = try opened()
        let removal = try state.remove("b")
        let undo = try state.undo()
        let outUntil = state.undoFailed(undo)
        #expect(outUntil == nil && state.shown == "ac", "the removal may still be taken")
        let failed = try state.fail(removal)
        #expect(failed.wasPutBack && state.shown == "abc")
    }

    @Test func anUnansweredUndoGivesWayToANewerListUntilItIsTaken() throws {
        var state = try opened()
        try state.removeForGood("b")
        state.show(try list("ac"), asked: state.ask())
        let undo = try state.undo()
        #expect(state.shown == "abc" && state.undoing == ["b"])
        state.show(try list("ac"), asked: state.ask())
        #expect(state.shown == "ac")
        let isBack = state.undoTaken(undo)
        #expect(isBack)
        #expect(state.shown == "abc" && state.undoing.isEmpty)
        state.show(try list("ac"), asked: state.ask())
        #expect(state.shown == "ac", "a list asked for after the answer decides")
    }

    @Test func anUndoThatFailsSaysWhichListsKnowOfTheRemoval() throws {
        var state = try opened()
        try state.removeForGood("b")
        let next = state.listsAsked + 1
        let undo = try state.undo()
        let outUntil = state.undoFailed(undo)
        #expect(outUntil == next && state.shown == "ac")
        state.show(try list("abc"), asked: state.ask())
        #expect(state.shown == "abc")
    }

    @Test(arguments: [true, false]) func anOlderUndoLeavesANotGoingPressedSinceAlone(fails: Bool) throws {
        var state = try opened()
        try state.removeForGood("b")
        let undo = try state.undo()
        state.leaveOut("b", on: today)
        let changesKept = fails ? state.undoFailed(undo) != nil : state.undoTaken(undo)
        #expect(!changesKept && state.shown == "ac")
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
        let putBack = state.skipDay(on: today, press: skip)
        let isBack = state.undoTaken(undo)
        #expect(putBack == (undoneFirst ? [] : ["b"]) && isBack == !undoneFirst)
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
        let putBack = state.skipDay(on: today, press: skip)
        #expect(putBack.isEmpty && state.shown == "")
    }

    @Test(arguments: [true, false]) func aRemovalThatFailsAfterASkipIsShownOnlyInANewerList(newer: Bool) throws {
        var state = try opened()
        let removal = try state.remove("b")
        _ = state.skipDay(on: today, press: state.press())
        if newer { state.show(try list("abc"), asked: state.ask()) }
        let failed = try state.fail(removal)
        #expect(failed.isShown == newer && state.shown == (newer ? "abc" : ""))
    }

    @Test func backOnCampusReadsTheKeptListWhenNoneHasCome() throws {
        var state = TodayState(unansweredUndo: .givesWayToNewerLists)
        state.day = try list("")
        state.unskipDay(kept: try list("cd", on: "2026-08-28"))
        #expect(state.shown == "", "another day's")
        state.unskipDay(kept: try list("ac"))
        #expect(state.shown == "ac")
    }

    @Test func aRemovalAndASkipAreForTheirOwnDay() throws {
        var state = try opened()
        let removal = try state.remove("b")
        _ = state.skipDay(on: today, press: state.press())
        state.show(try list("abc", on: "2026-08-28"), asked: state.listsAsked)
        #expect(state.shown == "abc")
        let failed = try state.fail(removal)
        #expect(!failed.isShown && state.shown == "abc")
    }

    @Test func onlyTheNewestListAndCardAreTaken() throws {
        var state = try opened()
        let (older, newer) = (state.ask(), state.ask())
        let lists = [newer, older].map { state.takesList(asked: $0) }
        let (first, second) = (state.press(), state.press())
        let cards = [second, first].map { state.takesCard(fromPress: $0) }
        #expect(lists == [true, false] && cards == [true, false])
        let (plan, place) = (state.askForCard(), state.askForCard())
        state.replacedCard(for: .plan)
        #expect(!state.isNews(card: plan, for: .plan) && state.isNews(card: place, for: .place(key: "home")))
        let next = state.askForCard()
        #expect(state.isNews(card: next, for: .plan))
    }

    @Test func theNextAccountStartsCleanWithoutTakingLateReplies() throws {
        var state = try opened()
        let (list, removal) = (state.ask(), try state.remove("b"))
        let before = [state.takesList(asked: list), state.takesCard(fromPress: removal.press)]
        state.forgetAccount()
        let failed = state.removalFailed(removal)
        #expect(state.day == nil && state.removed == nil && failed == nil)
        let after = [state.takesList(asked: list), state.takesCard(fromPress: removal.press)]
        #expect(before == [true, true] && after == [false, false])
        let (nextList, nextPress) = (state.ask(), state.press())
        #expect(nextList > list && nextPress > removal.press)
    }
}
