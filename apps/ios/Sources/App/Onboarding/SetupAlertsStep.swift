import SwiftUI
import UIKit

struct SetupAlertsStep: View {
    let model: OnboardingModel
    private let locator = Locator.shared
    @Environment(\.scenePhase) private var scenePhase

    private var locationHint: String {
        guard locator.approximate else { return L("Finds your nearest stop") }
        return model.homeStops.isEmpty ? L("Too rough to find your nearest stop") : L("Shows buses near your saved home")
    }

    var body: some View {
        SetupPage(title: L("Turn these on?"), model: model) {
            VStack(spacing: 0) {
                SetupPermissionRow(
                    title: L("Departure reminders"),
                    hint: L("5 min before you leave"),
                    done: model.alertsOn,
                    ask: model.notificationsRefused ? L("Open Settings") : L("Continue"),
                    id: "alerts.notify"
                ) {
                    Task { await model.turnOnAlerts() }
                }
                Divider().overlay(Color.line)
                SetupPermissionRow(
                    title: L("Your location"),
                    hint: locationHint,
                    done: locator.allowed && !locator.approximate,
                    partly: locator.approximate ? L("Approximate") : nil,
                    ask: locator.denied ? L("Open Settings") : L("Continue"),
                    id: "alerts.location"
                ) {
                    if locator.denied {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    } else {
                        locator.ask()
                    }
                }
            }
            .background(Color.surface, in: SetupPermissionRow.card)
            .overlay(SetupPermissionRow.card.strokeBorder(Color.line))
            .arrives(2)
            if let result = model.imported {
                VStack(alignment: .leading, spacing: 5) {
                    Label(L("Timetable saved"), systemImage: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.good)
                        .accessibilityIdentifier("classes.summary")
                    if !model.unplaced.isEmpty {
                        SettingsHint(unplacedCount(model.unplaced.count))
                        SettingsHint(L("You can choose stops later in Settings → Timetable."))
                    }
                    ForEach(result.notices, id: \.self) { SettingsHint($0) }
                }
                .padding(.top, 20)
                .padding(.horizontal, 4)
                .arrives(3)
            }
        }
        .onChange(of: scenePhase) { _, p in if p == .active { Task { await model.refreshAlerts() } } }
    }
}

struct SetupPermissionRow: View {
    static let card = RoundedRectangle(cornerRadius: 20, style: .continuous)

    let title: String
    let hint: String
    let done: Bool
    var partly: String?
    let ask: String
    let id: String
    let action: () -> Void

    private var asks: Bool { !done && partly == nil }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    name
                    SettingsHint(hint).frame(idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                state()
            }
            VStack(alignment: .leading, spacing: 3) {
                name
                if !asks { state() }
                SettingsHint(hint)
                if asks { state(wide: true).padding(.top, 6) }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(minHeight: 68)
        .animation(Motion.out(220), value: done)
    }

    private var name: some View { Text(title).font(.headline).foregroundStyle(Color.ink) }

    @ViewBuilder private func state(wide: Bool = false) -> some View {
        if done {
            Label(L("On"), systemImage: "checkmark")
                .font(.subheadline.weight(.bold))
                .foregroundStyle(Color.good)
                .accessibilityIdentifier("\(id).done")
                .transition(Drift(grows: 0.9))
        } else if let partly {
            Text(partly)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.muted)
                .accessibilityIdentifier("\(id).partly")
        } else {
            Button(ask, action: action)
                .buttonStyle(ChipButtonStyle(filled: true, wide: wide))
                .accessibilityLabel("\(ask), \(title)")
                .accessibilityIdentifier(id)
        }
    }
}
