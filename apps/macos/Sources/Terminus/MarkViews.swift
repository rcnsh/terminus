import SwiftUI

struct PopoverMarks: View {
    let model: AppModel

    struct Seen: Equatable {
        let open: Bool
        let paired: Bool
        let tab: Target?
        let filled: Bool
        let updated: Date?
        let day: Bool
        var old = false
    }

    private var old: Bool { !model.showNearby && model.shown?.card != nil && model.isOld(model.shown, at: model.clock) }

    private var seen: Seen {
        Seen(
            open: model.popoverOpen, paired: model.signedInOrStarting, tab: model.showNearby ? nil : model.target,
            filled: model.showNearby ? model.nearby != nil : model.shown?.card != nil && !old, updated: model.updated,
            day: model.today != nil, old: old)
    }

    nonisolated static func ended(_ was: Seen, _ now: Seen) -> [Wait] {
        guard now.open else { return [] }
        guard now.paired else { return [.popoverSignIn] }
        var out: [Wait] = [.startTapNextScreen]
        if now.filled {
            out.append(.tabSwitch)
            if now.tab != nil {
                out += [.popoverCard, .onboardingFirstCard]
                if now.tab == .plan { out.append(.launchFirstCard) }
                if was.open, now.updated != was.updated { out.append(.popoverFreshCard) }
            }
        }
        if now.old { out.append(.launchOldCard) }
        if now.day, now.tab == .plan { out.append(.popoverDay) }
        return out
    }

    nonisolated static func over(_ now: Seen) -> [Wait] {
        guard now.open else { return [] }
        return now.paired ? [.popoverSignIn] : [.popoverCard, .popoverFreshCard, .popoverDay]
    }

    var body: some View {
        Color.clear.onChange(of: seen, initial: true) { was, now in
            for wait in Self.over(now) { Marks.gaveUp(wait) }
            for wait in Self.ended(was, now) { Marks.shown(wait) }
        }
    }
}

struct SettingsMarks: View {
    let setup: SetupModel
    let window: NSWindow?

    var body: some View {
        Color.clear.onChange(of: setup.profile != nil, initial: true) { _, rows in
            if rows { Marks.shown(.settingsRows) }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didChangeOcclusionStateNotification)) { n in
            guard let w = n.object as? NSWindow, w === window else { return }
            guard w.occlusionState.contains(.visible) else { return Marks.gaveUp(.settingsRows) }
            if setup.profile != nil { Marks.shown(.settingsRows) }
        }
    }
}
