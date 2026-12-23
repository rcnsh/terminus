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
        #expect(w.lap(.profileSave, begun: 1, at: 2)?.cold == true)
        #expect(w.lap(.profileSave, begun: 1, at: 2)?.cold == false)
        #expect(w.lap(.mapFirstBus, begun: 1, at: 2)?.cold == true)
    }

    @Test func aPauseDropsEveryWaitBegunBeforeItHoweverItIsTimed() {
        var w = Stopwatch()
        for wait in Wait.allCases { w.begin(wait, at: 10) }
        w.pause(at: 11)
        for wait in Wait.allCases {
            #expect(w.startOf(wait) == nil, "\(wait)")
            #expect(w.end(wait, begun: 10, at: 12) == nil, "\(wait)")
            #expect(w.lap(wait, begun: 10, at: 12) == nil, "\(wait)")
            #expect(w.lap(wait, begun: 12, at: 12.25) == .init(wait: wait, ms: 250, cold: true), "\(wait)")
        }
    }

    @Test func aWaitGivenUpNeverEndsAndLeavesTheNextCold() {
        var w = Stopwatch()
        w.begin(.mapFirstFrame, at: 1)
        w.giveUp(.mapFirstFrame)
        #expect(w.end(.mapFirstFrame, begun: 1, at: 2) == nil)
        w.begin(.mapFirstFrame, at: 3)
        #expect(w.end(.mapFirstFrame, begun: 3, at: 4)?.cold == true)
    }

    @Test func aWaitTakenWhileNobodyListensIsNotColdLater() {
        var w = Stopwatch()
        w.begin(.tabSwitch, at: 1)
        w.pass(.tabSwitch)
        #expect(w.end(.tabSwitch, begun: 1, at: 2) == nil)
        w.begin(.tabSwitch, at: 3)
        #expect(w.end(.tabSwitch, begun: 3, at: 4)?.cold == false)
    }

    @MainActor @Test func onlyASignInFromTheOpenPopoverIsAStart() {
        let start = [Wait.startTapNextScreen, .onboardingFirstCard]
        Marks.starting(popoverOpen: false, paired: false)
        Marks.starting(popoverOpen: true, paired: true)
        #expect(!start.contains { Marks.waiting($0) })
        Marks.starting(popoverOpen: true, paired: false)
        #expect(start.allSatisfy { Marks.waiting($0) })
        Marks.startFailed()
        #expect(!start.contains { Marks.waiting($0) })
    }

    @MainActor @Test func signingOutLeavesNoWaitForTheNextAccount() {
        Marks.began(.launchFirstCard, .launchFreshCard, .popoverCard, .tabSwitch, .mapFirstBus)
        Marks.leftOff()
        #expect(!Wait.allCases.contains { $0 != .launchFirstFrame && Marks.waiting($0) })
    }

    @Test func theLogLineIsWhatTheRunnerReads() {
        let lap = Stopwatch.Lap(wait: .popoverCard, ms: 12.34, cold: false)
        #expect(Marks.line(lap, at: Date(timeIntervalSince1970: 1.5)) == "perf popover_card 12.3 warm at=1500.0")
    }

    private func seen(
        open: Bool = true, paired: Bool = true, tab: Target? = .plan, filled: Bool = true, updated: Date? = nil, day: Bool = false,
        old: Bool = false
    ) -> PopoverMarks.Seen {
        .init(open: open, paired: paired, tab: tab, filled: filled, updated: updated, day: day, old: old)
    }

    @Test func aClosedPopoverShowsNothing() {
        #expect(PopoverMarks.ended(seen(), seen(open: false, day: true)) == [])
    }

    @Test func theSignInScreenIsNotTheNextScreen() {
        #expect(PopoverMarks.ended(seen(open: false), seen(paired: false, filled: false)) == [.popoverSignIn])
        #expect(PopoverMarks.ended(seen(paired: false), seen(filled: false)) == [.startTapNextScreen])
    }

    @Test func theSignInScreenAndTheCardAreNeverTheSameWait() {
        #expect(PopoverMarks.over(seen(paired: false)) == [.popoverCard, .popoverFreshCard, .popoverDay])
        #expect(PopoverMarks.over(seen()) == [.popoverSignIn])
        #expect(PopoverMarks.over(seen(open: false)) == [])
    }

    @Test func aCardIsFreshOnlyWhenAnAnswerCameWhileOpen() {
        let old = Date(timeIntervalSince1970: 1)
        let new = Date(timeIntervalSince1970: 2)
        #expect(!PopoverMarks.ended(seen(open: false, updated: old), seen(updated: old)).contains(.popoverFreshCard))
        #expect(PopoverMarks.ended(seen(open: false, updated: old), seen(updated: old)).contains(.popoverCard))
        #expect(PopoverMarks.ended(seen(updated: old), seen(updated: new)).contains(.popoverFreshCard))
    }

    @Test func anOldCardIsNoCardButHasAWaitOfItsOwn() {
        #expect(PopoverMarks.ended(seen(open: false), seen(filled: false, old: true)) == [.startTapNextScreen, .launchOldCard])
        #expect(PopoverMarks.ended(seen(open: false), seen()).contains(.launchFirstCard))
        #expect(!Wait.launchOldCard.sent && !Wait.cardSettled.sent)
    }

    @Test func nearbyFillsATabButIsNoCard() {
        #expect(PopoverMarks.ended(seen(), seen(tab: nil, day: true)) == [.startTapNextScreen, .tabSwitch])
        #expect(PopoverMarks.ended(seen(), seen(tab: nil, filled: false)) == [.startTapNextScreen])
    }
}
