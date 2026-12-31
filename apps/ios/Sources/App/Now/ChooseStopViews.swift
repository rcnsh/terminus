import SwiftUI

struct ChooseStopButton: View {
    let choose: ChooseStop
    @Environment(\.inks) private var inks

    var body: some View {
        let isSaving = SettingsModel.shared.placing
        Button {
            Task { await SettingsModel.shared.chooseStop(choose.lesson) }
        } label: {
            HStack(spacing: 8) {
                if isSaving { ProgressView().tint(inks.paper) } else { Image(systemName: "mappin.and.ellipse") }
                Text(isSaving ? L("Saving…") : choose.label)
            }
            .font(.body.weight(.semibold))
            .foregroundStyle(inks.paper)
            .padding(.horizontal, 20)
            .padding(.vertical, 10)
            .frame(minHeight: 46)
            .background(inks.ink, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isSaving)
        .accessibilityIdentifier("now.chooseStop")
    }
}

struct ChooseStopRow: View {
    let choose: ChooseStop
    let title: String

    var body: some View {
        Button {
            Task { await SettingsModel.shared.chooseStop(choose.lesson) }
        } label: {
            Text(choose.label)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.brand)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(SettingsModel.shared.placing)
        .accessibilityLabel("\(choose.label), \(title)")
        .accessibilityIdentifier("today.chooseStop")
    }
}

extension View {
    func choosesStop() -> some View { modifier(ChooseStopSheet()) }
}

private struct ChooseStopSheet: ViewModifier {
    @Bindable private var settings = SettingsModel.shared

    func body(content: Content) -> some View {
        content.sheet(item: $settings.choosing) { row in
            SettingsWherePicker(title: L("Stop for %@", row.module), destinations: settings.campus?.destinations ?? []) { d in
                Task { await settings.placeChosen(row, to: d.goesTo) }
            }
        }
    }
}
