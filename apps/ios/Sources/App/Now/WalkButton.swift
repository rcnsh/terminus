import SwiftUI

struct WalkButton: View {
    let answer: NextAnswer
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    var body: some View {
        if let onFoot = answer.card?.onFoot {
            Button {
                let lookUp = { app.showInBuses([.stop(onFoot.stop.code)]) }
                guard let maps = answer.card?.walkTo?.mapsURL else { return lookUp() }
                openURL(maps) { if !$0 { lookUp() } }
            } label: {
                Label(onFoot.button, systemImage: "figure.walk").padding(.vertical, 10)
            }
            .buttonStyle(ChipButtonStyle(filled: true, wide: true))
            .accessibilityIdentifier("walk")
            .padding(.top, 14)
        }
    }
}
