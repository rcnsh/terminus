import Foundation
import Testing

@testable import Terminus

@MainActor private final class FakeCentre {
    var access: NotifyAccess
    var answer = NotifyAccess.allowed
    var prompts = 0
    var opened = 0
    var saved: [Bool] = []

    init(_ access: NotifyAccess) { self.access = access }

    func reminders(wanted: Bool = false) -> ReminderSwitch {
        let s = ReminderSwitch(
            wanted: wanted,
            centre: .init(
                access: { self.access },
                request: {
                    self.prompts += 1
                    self.access = self.answer
                },
                openSettings: { self.opened += 1 }
            ))
        s.changed = { self.saved.append($0) }
        return s
    }
}

@MainActor @Test func aFirstTapAsksAndTurnsRemindersOn() async {
    let centre = FakeCentre(.ask)
    let s = centre.reminders()
    await s.turn(true)
    #expect(s.works && !s.warns && !s.justAllowed)
    #expect(centre.prompts == 1 && centre.opened == 0 && centre.saved == [true])
}

@MainActor @Test func aPromptLeftUnansweredCanBeAskedAgain() async {
    let centre = FakeCentre(.ask)
    centre.answer = .ask
    let s = centre.reminders()
    await s.turn(true)
    #expect(!s.works && !s.warns && !s.blocked)
    await s.turn(true)
    #expect(centre.prompts == 2 && centre.opened == 0)
}

@MainActor @Test func aRefusalWarnsAndNeverOpensSettingsByItself() async {
    let centre = FakeCentre(.ask)
    centre.answer = .blocked
    let s = centre.reminders()
    await s.turn(true)
    #expect(s.warns && s.blocked && !s.works)
    await s.turn(true)
    #expect(centre.prompts == 1 && centre.opened == 0 && centre.saved.isEmpty)
}

@MainActor @Test func comingBackAllowedFromSettingsTurnsTheTappedSwitchOn() async {
    let centre = FakeCentre(.blocked)
    let s = centre.reminders()
    await s.turn(true)
    s.openSettings()
    centre.access = .allowed
    await s.cameBack()
    #expect(s.works && !s.warns && s.justAllowed)
    #expect(centre.opened == 1 && centre.saved == [true])
}

@MainActor @Test func allowingWithoutBeingSentTurnsNothingOn() async {
    let centre = FakeCentre(.blocked)
    let s = centre.reminders()
    await s.turn(true)
    centre.access = .allowed
    await s.cameBack()
    #expect(!s.works && !s.warns && s.justAllowed && centre.saved.isEmpty)
}

@MainActor @Test func comingBackStillBlockedKeepsTheWarningAndForgetsTheVisit() async {
    let centre = FakeCentre(.blocked)
    let s = centre.reminders()
    await s.turn(true)
    s.openSettings()
    await s.cameBack()
    #expect(s.warns && !s.justAllowed)
    centre.access = .allowed
    await s.cameBack()
    #expect(!s.works && centre.saved.isEmpty)
}

@MainActor @Test func remindersBlockedInTheBackgroundKeepTheRidersChoiceAndComeBack() async {
    let centre = FakeCentre(.allowed)
    let s = centre.reminders(wanted: true)
    await s.cameBack()
    #expect(s.works && !s.justAllowed)
    centre.access = .blocked
    await s.cameBack()
    #expect(!s.works && s.warns && s.wanted)
    centre.access = .allowed
    await s.cameBack()
    #expect(s.works && !s.warns)
    #expect(centre.saved == [true], "its reminders are scheduled again")
}

@MainActor @Test func aBlockedSwitchCanBeTurnedOffWhichEndsItsWarning() async {
    let centre = FakeCentre(.blocked)
    let s = centre.reminders(wanted: true)
    await s.cameBack()
    #expect(s.wanted && s.warns && !s.works)
    s.openSettings()
    await s.turn(false)
    #expect(!s.wanted && !s.warns && centre.saved == [false])
    centre.access = .allowed
    await s.cameBack()
    #expect(!s.wanted && centre.saved == [false], "the visit is forgotten with the choice")
}

@MainActor @Test func aTapIsForgottenWhenItsPageOrAccountIsLeft() async {
    let centre = FakeCentre(.blocked)
    let s = centre.reminders()
    await s.turn(true)
    s.openSettings()
    s.left()
    #expect(!s.warns)
    centre.access = .allowed
    await s.cameBack()
    #expect(!s.wanted && centre.saved.isEmpty)
}

@MainActor @Test func theNoteGoesByItself() async {
    let centre = FakeCentre(.blocked)
    let s = centre.reminders()
    s.saysFor = .milliseconds(20)
    await s.cameBack()
    centre.access = .allowed
    await s.cameBack()
    #expect(s.justAllowed)
    for _ in 0..<200 where s.justAllowed { try? await Task.sleep(for: .milliseconds(10)) }
    #expect(!s.justAllowed)
}
