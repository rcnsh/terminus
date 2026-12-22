import Foundation
import Testing

@testable import Terminus

@Suite struct MarksTests {
    @Test func aWaitIsTimedOnceFromItsLatestStart() {
        var w = Stopwatch()
        w.begin(.tabSwitch, at: 10)
        w.begin(.tabSwitch, at: 11)
        #expect(w.end(.tabSwitch, begun: 10, at: 12) == nil)
        #expect(w.end(.tabSwitch, begun: 11, at: 11.25) == .init(wait: .tabSwitch, ms: 250, cold: true))
        #expect(w.end(.tabSwitch, begun: 11, at: 12) == nil)
    }

    @Test func onlyTheFirstOfEachWaitIsCold() {
        var w = Stopwatch()
        #expect(w.lap(.profileSave, ms: 5).cold)
        #expect(!w.lap(.profileSave, ms: 5).cold)
        #expect(w.lap(.mapFirstBus, ms: 5).cold)
    }

    @Test func aWaitGivenUpNeverEndsAndLeavesTheNextCold() {
        var w = Stopwatch()
        w.begin(.mapFirstFrame, at: 1)
        w.giveUp(.mapFirstFrame)
        #expect(w.end(.mapFirstFrame, begun: 1, at: 2) == nil)
        w.begin(.mapFirstFrame, at: 3)
        #expect(w.end(.mapFirstFrame, begun: 3, at: 4)?.cold == true)
    }

    @Test func theLogLineIsWhatTheRunnerReads() {
        let lap = Stopwatch.Lap(wait: .popoverCard, ms: 12.34, cold: false)
        #expect(Marks.line(lap, at: Date(timeIntervalSince1970: 1.5)) == "perf popover_card 12.3 warm at=1500.0")
    }

    private func seen(
        open: Bool = true, paired: Bool = true, tab: Target? = .plan, filled: Bool = true, updated: Date? = nil, day: Bool = false
    ) -> PopoverMarks.Seen {
        .init(open: open, paired: paired, tab: tab, filled: filled, updated: updated, day: day)
    }

    @Test func aClosedPopoverShowsNothing() {
        #expect(PopoverMarks.ended(seen(), seen(open: false, day: true)) == [])
    }

    @Test func theSignInScreenIsNotTheNextScreen() {
        #expect(PopoverMarks.ended(seen(open: false), seen(paired: false, filled: false)) == [.popoverSignIn])
        #expect(PopoverMarks.ended(seen(paired: false), seen(filled: false)) == [.startTapNextScreen])
    }

    @Test func aCardIsFreshOnlyWhenAnAnswerCameWhileOpen() {
        let old = Date(timeIntervalSince1970: 1)
        let new = Date(timeIntervalSince1970: 2)
        #expect(!PopoverMarks.ended(seen(open: false, updated: old), seen(updated: old)).contains(.popoverFreshCard))
        #expect(PopoverMarks.ended(seen(open: false, updated: old), seen(updated: old)).contains(.popoverCard))
        #expect(PopoverMarks.ended(seen(updated: old), seen(updated: new)).contains(.popoverFreshCard))
    }

    @Test func nearbyFillsATabButIsNoCard() {
        #expect(PopoverMarks.ended(seen(), seen(tab: nil, day: true)) == [.startTapNextScreen, .tabSwitch])
        #expect(PopoverMarks.ended(seen(), seen(tab: nil, filled: false)) == [.startTapNextScreen])
    }
}
