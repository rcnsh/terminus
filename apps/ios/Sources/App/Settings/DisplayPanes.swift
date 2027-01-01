import SwiftUI

struct SettingsNotificationsPane: View {
    @State var model = NotifyModel()

    var body: some View {
        SettingsGroup {
            SettingSwitch(
                label: L("Departure reminders"), sub: L("5 min before you leave"), isOn: isOn(.leave), id: "settings.leaveAlerts")
            warning(.leave, L("Notifications are off for terminus."), about: L("Departure reminders"))
            if LiveTrip.supported {
                GroupDivider()
                SettingSwitch(
                    label: L("Live trip updates"), sub: L("Next bus and countdown until arrival"), isOn: isOn(.live),
                    id: "settings.liveActivity")
                warning(.live, L("Live Activities are off for terminus."), about: L("Live trip updates"))
            }
        }
        .task { await model.opened() }
        .onComingBack { Task { await model.cameBack() } }
        .onChange(of: AppModel.shared.token) { model.left() }
        .onDisappear { model.left() }
        if model.justAllowed {
            Label(L("Notifications allowed"), systemImage: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.good)
                .padding(.horizontal, 4)
                .announced(L("Notifications allowed"))
                .accessibilityIdentifier("settings.notificationsAllowed")
        }
    }

    private func isOn(_ kind: NotifyKind) -> Binding<Bool> {
        Binding(get: { model.isOn(kind) }, set: { on in Task { await model.turn(kind, on) } })
    }

    @ViewBuilder private func warning(_ kind: NotifyKind, _ text: String, about: String) -> some View {
        if model.warns(kind) {
            let blocked = model.access(kind) == .blocked
            let action = blocked ? L("Open Settings") : L("Turn on")
            VStack(alignment: .leading, spacing: 0) {
                SettingsHint(text).announced(text)
                Button {
                    if blocked { model.openSettings(kind) } else { Task { await model.turn(kind, true) } }
                } label: {
                    Text(action).font(.subheadline.weight(.semibold)).padding(.vertical, 8).frame(minHeight: 44).contentShape(Rectangle())
                }
                .tint(.brand)
                .accessibilityLabel("\(action), \(about)")
                .accessibilityIdentifier(kind == .leave ? "settings.openSettings" : "settings.openLiveSettings")
            }
            .padding(.horizontal, 16)
        }
    }
}

struct SettingsLanguagePane: View {
    let model: SettingsModel
    @Environment(Prefs.self) private var prefs

    var body: some View {
        SettingsGroup(title: L("Language")) {
            SettingSegments(
                label: L("Language"), options: [("auto", L("Auto")), ("en", "English"), ("zh", "中文")],
                selection: Binding(get: { prefs.lang }, set: { model.setLang($0) }), id: "settings.lang")
        }
        SettingsGroup(title: L("Time format")) {
            SettingSegments(
                label: L("Time format"), options: [("auto", L("Auto")), ("12", L("12-hour")), ("24", L("24-hour"))],
                selection: Binding(get: { prefs.clock }, set: { model.setClock($0) }), id: "settings.clock")
        }
    }
}

struct SettingsAppearancePane: View {
    @Environment(Prefs.self) private var prefs

    var body: some View {
        SettingsGroup(title: L("Theme")) {
            SettingSegments(
                label: L("Theme"), options: [("auto", L("Auto")), ("light", L("Light")), ("dark", L("Dark"))],
                selection: Binding(get: { prefs.theme }, set: { prefs.theme = $0 }), id: "settings.theme")
        }
        SettingsGroup(title: L("Buses near you widget")) {
            SettingSwitch(
                label: L("Show destinations"),
                isOn: Binding(get: { prefs.newToNus }, set: { prefs.newToNus = $0 }), id: "settings.newToNus")
        }
    }
}
