import SwiftUI
import WidgetKit

struct SettingsNotificationsPane: View {
    @State private var leave = TripPrefs.leaveAlerts
    @State private var live = TripPrefs.liveActivity
    @State private var refused = false
    @Environment(\.scenePhase) private var phase

    var body: some View {
        if refused {
            Banner(text: L("Notifications are off for terminus."), tint: .warn) {
                Button(L("Open settings")) { Push.openSettings() }
                    .font(.subheadline.weight(.semibold))
                    .accessibilityIdentifier("settings.openSettings")
            }
        }
        SettingsGroup {
            SettingSwitch(
                label: L("Departure reminders"), sub: L("5 minutes before you need to leave for class"),
                isOn: Binding(get: { leave }, set: { setLeave($0) }), id: "settings.leaveAlerts")
            if LiveTrip.supported {
                GroupDivider()
                SettingSwitch(
                    label: L("Live trip updates"), sub: L("Next bus and countdown until arrival"),
                    isOn: Binding(get: { live }, set: { setLive($0) }), id: "settings.liveActivity")
            }
        }
        .onAppear(perform: check)
        .onChange(of: phase) { _, p in if p == .active { check() } }
    }

    private func setLeave(_ on: Bool) {
        guard on else {
            leave = false
            TripPrefs.leaveAlerts = false
            TripSync.prefsChanged()
            return
        }
        Task {
            let ok = await Push.askPermission()
            refused = !ok
            leave = ok
            TripPrefs.leaveAlerts = ok
            TripSync.prefsChanged()
        }
    }

    private func setLive(_ on: Bool) {
        live = on
        TripPrefs.liveActivity = on
        if on { Timings.begin(.liveTrip) } else { Timings.drop(.liveTrip) }
        TripSync.prefsChanged()
    }

    private func check() {
        leave = TripPrefs.leaveAlerts
        live = TripPrefs.liveActivity
        refused = leave && Push.notificationsDenied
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
