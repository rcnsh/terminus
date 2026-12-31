import SwiftUI

struct ChooseStopMenu: View {
    let choose: ChooseStop
    var title: String?
    @Environment(AppModel.self) private var app: AppModel?

    var body: some View {
        if let app {
            Menu(app.placing == choose.lesson ? L("Saving…") : choose.label) {
                ForEach(app.destinations.filter { $0.kind == "stop" }, id: \.code) { stop in
                    Button(stop.label) { app.place(choose.lesson, at: stop.code) }
                }
            }
            .menuStyle(.button)
            .controlSize(.small)
            .fixedSize()
            .disabled(app.placing != nil)
            .onAppear { app.loadDestinations() }
            .accessibilityLabel([choose.label, title].compactMap { $0 }.joined(separator: L(", ")))
        }
    }
}
