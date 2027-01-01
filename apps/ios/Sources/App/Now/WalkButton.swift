import SwiftUI

struct WalkButton: View {
    let answer: NextAnswer
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let card = answer.card, let onFoot = card.onFoot {
            Button {
                Self.go(card, app: app) { openURL($0, completion: $1) }
            } label: {
                Label(onFoot.button, systemImage: card.walkSymbol).padding(.vertical, 10)
            }
            .buttonStyle(ChipButtonStyle(filled: true, wide: true))
            .accessibilityIdentifier("walk")
            .padding(.top, 14)
        }
    }

    static func go(_ card: Card, app: AppModel, open: (URL, @escaping (Bool) -> Void) -> Void) {
        guard let onFoot = card.onFoot else { return }
        guard let maps = card.walkTo?.mapsURL else { return app.showOnMap(stop: onFoot.stop.code) }
        open(maps) { if !$0 { app.showOnMap(stop: onFoot.stop.code) } }
    }
}

extension Card {
    var walkSymbol: String { walkTo == nil ? "mappin.and.ellipse" : "figure.walk" }
}
