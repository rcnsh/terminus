import SwiftUI
import UIKit

struct SetupAlertsStep: View {
    let model: OnboardingModel
    private let locator = Locator.shared

    private var locationHint: String {
        guard locator.approximate else { return L("Finds your nearest stop") }
        return model.homeStops.isEmpty ? L("Too rough to find your nearest stop") : L("Shows buses near your saved home")
    }

    private var rows: [SetupPermission] {
        [
            SetupPermission(
                title: L("Departure reminders"),
                hint: L("5 min before you leave"),
                done: model.alertsOn,
                ask: model.notificationsRefused ? L("Open Settings") : L("Continue"),
                id: "alerts.notify"
            ) {
                Task { await model.turnOnAlerts() }
            },
            SetupPermission(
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
            },
        ]
    }

    var body: some View {
        SetupPage(title: L("Turn these on?"), model: model) {
            SetupPermissions(rows: rows)
                .background(Color.surface, in: SetupPermissions.card)
                .overlay(SetupPermissions.card.strokeBorder(Color.line))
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
        .onComingBack { Task { await model.refreshAlerts() } }
        .onDisappear { model.leftAlerts() }
    }
}

struct SetupPermission: Identifiable {
    let title: String
    let hint: String
    let done: Bool
    var partly: String?
    let ask: String
    let id: String
    let action: () -> Void

    var asks: Bool { !done && partly == nil }
}

struct SetupPermissions: View {
    static let card = RoundedRectangle(cornerRadius: 20, style: .continuous)

    let rows: [SetupPermission]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            list(stacked: false)
            list(stacked: true)
        }
    }

    private func list(stacked: Bool) -> some View {
        VStack(spacing: 0) {
            ForEach(rows) { row in
                if row.id != rows.first?.id { Divider().overlay(Color.line) }
                SetupPermissionRow(row: row, stacked: stacked)
            }
        }
    }
}

private struct SetupPermissionRow: View {
    let row: SetupPermission
    let stacked: Bool

    var body: some View {
        Group {
            if stacked {
                VStack(alignment: .leading, spacing: 3) {
                    name
                    if !row.asks { state }
                    SettingsHint(row.hint)
                    if row.asks { state.padding(.top, 6) }
                }
            } else {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        name
                        SettingsHint(row.hint).frame(idealWidth: 0, maxWidth: .infinity, alignment: .leading)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    state
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .frame(minHeight: 68)
        .animation(Motion.out(220), value: row.done)
    }

    private var name: some View { Text(row.title).font(.headline).foregroundStyle(Color.ink) }

    @ViewBuilder private var state: some View {
        if row.done {
            Label(L("On"), systemImage: "checkmark")
                .font(.subheadline.weight(.bold))
                .foregroundStyle(Color.good)
                .accessibilityIdentifier("\(row.id).done")
                .transition(Drift(grows: 0.9))
        } else if let partly = row.partly {
            Text(partly)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.muted)
                .accessibilityIdentifier("\(row.id).partly")
        } else {
            Button(row.ask, action: row.action)
                .buttonStyle(ChipButtonStyle(filled: true, wide: stacked))
                .accessibilityLabel("\(row.ask), \(row.title)")
                .accessibilityIdentifier(row.id)
        }
    }
}
