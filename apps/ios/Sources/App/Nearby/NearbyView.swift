import SwiftUI

struct NearbyView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    @State private var screen = UUID()
    private let model = NearbyTabModel.shared
    private let locator = Locator.shared
    private let front = InFront.shared
    @Environment(BusesModel.self) private var buses

    private var shown: Bool {
        app.tab == .buses && (buses.split || buses.path.isEmpty) && (locator.undecided ? scenePhase == .active : front.open)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            notice
            NearbyList()
            footer
        }
        .onDisappear { model.showing(false, in: screen) }
        .onChange(of: shown, initial: true) { _, shown in model.showing(shown, in: screen) }
        .task(id: shown) {
            guard shown else { return }
            await locator.decide()
            await model.poll()
        }
        .onChange(of: locator.status) { before, _ in
            model.locationChanged()
            if shown, before != .notDetermined { Task { await model.load(restart: true) } }
        }
    }

    @ViewBuilder private var notice: some View {
        if locator.denied {
            let message =
                model.showingHome
                ? L("Showing stops near home. Use your location to see stops near you.") : L("Use your location to see stops near you.")
            SkyNotice(text: message) {
                Button(L("Open Settings")) { openAppSettings() }
            }
            .padding(.bottom, 12)
        }
    }

    @ViewBuilder private var footer: some View {
        let parts = [
            model.error, model.fetchedAt.map { L("Updated %@", campusTime($0.addingTimeInterval(ServerClock.skew))) },
            model.finding ? L("Finding where you are…") : nil,
        ].compactMap { $0 }
        if model.loading || !parts.isEmpty {
            HStack(spacing: 0) {
                if model.loading {
                    ProgressView()
                        .controlSize(.mini)
                        .padding(.trailing, 8)
                        .accessibilityLabel(L("Refreshing"))
                }
                Text(parts.joined(separator: " · "))
                    .foregroundStyle(model.error != nil ? Color.bad : Color.muted)
                    .announced(model.error)
            }
            .font(.footnote)
            .frame(minHeight: 28)
            .padding(.top, 10)
            .padding(.horizontal, 6)
        }
    }
}
