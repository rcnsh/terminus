import SwiftUI
import UIKit

struct SetupAlertsStep: View {
    let model: OnboardingModel
    private let locator = Locator.shared
    @Environment(\.scenePhase) private var scenePhase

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
                    hint: L("Finds your nearest stop"),
                    done: locator.allowed,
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
            if let result = model.importer.imported {
                VStack(alignment: .leading, spacing: 5) {
                    Label(L("Timetable saved"), systemImage: "checkmark.circle.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.good)
                        .accessibilityIdentifier("classes.summary")
                    if !model.unplaced.isEmpty {
                        SettingsHint(unplacedCount(model.unplaced.count))
                        SettingsHint(L("You can choose stops later in Settings → Timetable."))
                    }
                    ForEach(result.leftOut, id: \.self) { SettingsHint($0.said) }
                }
                .padding(.top, 20)
                .padding(.horizontal, 4)
                .arrives(3)
            }
        }
        .onChange(of: scenePhase) { _, p in if p == .active { Task { await model.refreshAlerts() } } }
    }
}

private struct SetupPermissionRow: View {
    static let card = RoundedRectangle(cornerRadius: 20, style: .continuous)

    let title: String
    let hint: String
    let done: Bool
    let ask: String
    let id: String
    let action: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline).foregroundStyle(Color.ink)
                SettingsHint(hint)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            if done {
                Label(L("On"), systemImage: "checkmark")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(Color.good)
                    .accessibilityIdentifier("\(id).done")
                    .transition(Drift(grows: 0.9))
            } else {
                Button(ask, action: action)
                    .buttonStyle(ChipButtonStyle(filled: true))
                    .accessibilityLabel("\(ask), \(title)")
                    .accessibilityIdentifier(id)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(minHeight: 68)
        .animation(Motion.out(220), value: done)
    }
}
