import AppKit
import SwiftUI

struct Skipped: Equatable {
    let press: Int
    let key: String
    let text: String
    let until: Date?
    let card: CardOrder.Place
    let list: Int
}

struct SkipBar: View {
    let model: AppModel
    @Environment(\.accessibilityVoiceOverEnabled) private var isSpoken
    @Environment(\.accessibilitySwitchControlEnabled) private var isSwitched
    @State private var isHeld = false

    var body: some View {
        VStack(spacing: 0) {
            if let failed = model.removeFailed {
                Label(failed.message, systemImage: "exclamationmark.circle")
                    .foregroundStyle(Color.bad)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .card(padding: 10)
                    .announced(failed.message)
            } else if let one = model.skipped {
                HStack(spacing: 10) {
                    Text(one.text).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    Button(L("Undo")) { model.undoSkip(one.key) }.controlSize(.small)
                }
                .card(padding: 10)
                .onHover { isHeld = $0 }
                .announced(one.text)
                .task(id: isHeld || isSpoken || isSwitched) {
                    guard !isHeld, !isSpoken, !isSwitched, (try? await Task.sleep(for: .seconds(10))) != nil else { return }
                    model.skippedSaid(one)
                }
                .id(one.press)
                .onDisappear { isHeld = false }
            }
        }
        .font(.callout)
        .padding(.horizontal, 14)
        .padding(.bottom, model.removeFailed == nil && model.skipped == nil ? 0 : 8)
    }
}
