import AppKit
import SwiftUI

struct WalkButton: View {
    let answer: NextAnswer
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        if let card = answer.card, let onFoot = card.onFoot {
            Button {
                Self.go(card, app: .shared, open: NSWorkspace.shared.open) {
                    Marks.opening(window: "map")
                    openWindow(id: "map")
                    NSApp.activate()
                }
            } label: {
                Label(onFoot.button, systemImage: card.walkSymbol)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(.brand)
            .padding(.top, 2)
        }
    }

    static func go(_ card: NextAnswer.Card, app: AppModel, open: (URL) -> Bool, showMap: () -> Void) {
        guard let onFoot = card.onFoot else { return }
        if let maps = card.walkTo?.mapsURL, open(maps) { return }
        app.stopOnMap = onFoot.stop.code
        showMap()
    }
}

extension NextAnswer.Card {
    var walkSymbol: String { walkTo == nil ? "mappin.and.ellipse" : "figure.walk" }
}

extension MapModel {
    func show(stopOf app: AppModel) {
        guard let code = app.stopOnMap, let campus else { return }
        app.stopOnMap = nil
        if let stop = campus.stop(code) { pick(stop: stop) }
    }
}
