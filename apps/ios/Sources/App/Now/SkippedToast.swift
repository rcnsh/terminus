import SwiftUI

struct Skipped: Equatable {
    let press: Int
    let key: String
    let text: String
    let until: Date?
    let card: CardOrder.Place
    let list: Int
}

struct SkippedToast: View {
    @Environment(AppModel.self) private var app
    @Environment(\.accessibilityVoiceOverEnabled) private var isSpoken
    @Environment(\.accessibilitySwitchControlEnabled) private var isSwitched

    var body: some View {
        if let lost = app.lostPress {
            Toast(text: lost, undo: nil, name: "lost") {}
                .onAppear { if app.noteSaidOn == .now { announceFirst(lost) } }
                .id(lost)
        } else if let one = app.skipped {
            Toast(text: one.text, undo: { app.undoSkip(one.key) }, name: "skipped") { app.skippedSaid(one) }
                .onAppear { announceFirst(one.text) }
                .task(id: isSpoken || isSwitched) {
                    guard !isSpoken, !isSwitched, (try? await Task.sleep(for: .seconds(10))) != nil else { return }
                    app.skippedSaid(one)
                }
                .id(one.press)
        }
    }
}
