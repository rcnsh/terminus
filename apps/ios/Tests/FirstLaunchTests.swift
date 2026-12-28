import Foundation
import Testing

@testable import Terminus

@MainActor
struct FirstLaunchTests {
    private typealias Beats = FirstLaunch.Beats

    private func freshDefaults(_ name: String = #function) -> UserDefaults {
        let suite = "FirstLaunchTests.\(name)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        return defaults
    }

    @Test func itPlaysOnlyTheFirstTimeTheAppOpens() {
        let defaults = freshDefaults()
        #expect(FirstLaunch.plays(in: defaults, onWelcome: true))
        #expect(FirstLaunch.plays(in: defaults, onWelcome: true), "asking does not use it up")
        FirstLaunch.markOver(in: defaults)
        #expect(!FirstLaunch.plays(in: defaults, onWelcome: true))
    }

    @Test func itDoesNotPlayWhenTheAppOpensOnAnotherScreen() {
        #expect(!FirstLaunch.plays(in: freshDefaults(), onWelcome: false))
    }

    @Test func aTapGoesStraightToTheEnd() {
        let launch = FirstLaunch(plays: true, calm: false)
        #expect(launch.piecesMs == 0)
        launch.leftScreen()
        #expect(launch.piecesMs == 0, "it has not begun, so there is nothing to cut short")
        launch.skip()
        #expect(launch.piecesMs == FirstLaunch.overMs)
        launch.begin()
        #expect(launch.piecesMs == FirstLaunch.overMs, "it does not start again")
    }

    @Test func aFreezeHoldsItInPlaceInsteadOfSkippingAhead() {
        let launch = FirstLaunch(plays: true, calm: false)
        launch.advance(by: 16)
        #expect(launch.piecesMs == 0, "it has not begun")
        launch.begin()
        launch.advance(by: 100)
        launch.advance(by: 700)
        #expect(launch.piecesMs == 2 * FirstLaunch.longestStepMs)
    }

    @Test func itEndsOnItsOwn() {
        let launch = FirstLaunch(plays: true, calm: false)
        launch.begin()
        for _ in 0..<62 { launch.advance(by: 30) }
        #expect(launch.piecesMs == 1_860)
        launch.advance(by: 30)
        #expect(launch.piecesMs == FirstLaunch.overMs)
    }

    @Test func leavingTheAppEndsIt() {
        let launch = FirstLaunch(plays: true, calm: false)
        launch.begin()
        launch.advance(by: 16)
        #expect(launch.piecesMs == 16)
        launch.leftScreen()
        #expect(launch.piecesMs == FirstLaunch.overMs)
    }

    @Test func withReducedMotionThePageOnlyFades() {
        let launch = FirstLaunch(plays: true, calm: true)
        #expect(launch.piecesMs == FirstLaunch.overMs)
        #expect(launch.pageMs == 0)
        launch.begin()
        launch.advance(by: 30)
        #expect(launch.piecesMs == FirstLaunch.overMs)
        #expect(launch.pageMs == 30)
        for _ in 0..<5 { launch.advance(by: 30) }
        #expect(launch.pageMs == FirstLaunch.overMs)
    }

    @Test func aLaterLaunchIsStill() {
        let launch = FirstLaunch(plays: false, calm: false)
        launch.begin()
        #expect(launch.piecesMs == FirstLaunch.overMs)
        #expect(launch.pageMs == FirstLaunch.overMs)
    }

    @Test func thePiecesKeepTheSharedNumbers() {
        func row(_ beat: Beat) -> [Double] { [beat.starts, beat.lasts] }
        #expect(row(Beats.tile) == [0, 220])
        #expect(row(Beats.pole) == [140, 320])
        #expect(row(Beats.flag) == [360, 320])
        #expect(row(Beats.dot) == [600, 220])
        #expect(row(Beats.climb) == [800, 520])
        #expect(row(Beats.livery) == [900, 560])
        #expect(row(Beats.wordmark) == [1_240, 400])
        #expect(row(Beats.tagline) == [1_300, 400])
        #expect(row(Beats.badges) == [1_360, 400])
        #expect(row(Beats.start) == [1_410, 400])
        #expect(row(Beats.language) == [1_410, 300])
        #expect(row(Beats.signIn) == [1_450, 400])
        #expect(row(Beats.links) == [1_490, 400])
        #expect(Beats.links.ends == FirstLaunch.wholeMs)
        #expect(Beats.start.at(FirstLaunch.buttonsWorkMs) > 0.5, "buttons work once they can be seen")
    }

    @Test func aBeatWaitsThenMovesThenStays() {
        #expect(Beats.pole.at(140) == 0)
        #expect(Beats.pole.at(141) > 0)
        #expect(Beats.pole.at(300) < 1)
        #expect(Beats.pole.at(460) == 1)
        #expect(Beats.pole.at(FirstLaunch.overMs) == 1)
    }
}
