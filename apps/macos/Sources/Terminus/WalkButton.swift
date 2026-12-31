import AppKit
import SwiftUI

struct WalkButton: View {
    let answer: NextAnswer

    nonisolated static func url(_ card: NextAnswer.Card) -> URL? {
        card.onFoot.flatMap { card.walkTo?.mapsURL ?? $0.stop.mapsURL }
    }

    var body: some View {
        if let card = answer.card, let onFoot = card.onFoot, let url = Self.url(card) {
            Button {
                NSWorkspace.shared.open(url)
            } label: {
                Label(onFoot.button, systemImage: "figure.walk")
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(.brand)
            .padding(.top, 2)
        }
    }
}
