import SwiftUI

struct RootView: View {
    @State private var app = AppModel.shared
    @State private var prefs = Prefs.shared
    @State private var firstLaunch = FirstLaunch(opening: .shared)
    @State private var trail = ScreenTrail()
    @State private var welcomeDeep = false

    private var screen: ScreenTrail.Screen {
        app.restoring != nil ? .restoring : app.setupPaused ? .welcome : app.inSetup ? .setup : app.paired ? .tabs : .welcome
    }

    var body: some View {
        let arriving = trail.came(to: screen)
        ZStack {
            Color.page.ignoresSafeArea()
            if screen == .restoring {
                RestoringView().transition(Leaves(screen: .restoring))
            } else if screen == .setup {
                OnboardingFlow(arriving: arriving).id(app.setupID).transition(Leaves(screen: .setup)).zIndex(2)
            } else if screen == .welcome {
                WelcomeFlow(deep: $welcomeDeep)
                    .transition(Leaves(screen: .welcome, deep: welcomeDeep, inPieces: { [app] in app.inSetup && !app.setupPaused }))
                    .zIndex(1)
            } else {
                MainTabs(arriving: arriving).transition(Leaves(screen: .tabs))
            }
        }
        .animation(Motion.linear(Motion.rootHoldMs), value: screen)
        .onAppear {
            Timings.opened(cardsToCome: app.paired && !app.needsSetup)
            FirstLaunch.markOver(in: Shared.defaults)
        }
        .readsWindowWidth()
        .environment(app)
        .environment(prefs)
        .environment(firstLaunch)
        .asksToPair()
        .tint(.brand)
        .preferredColorScheme(prefs.colorScheme)
        .onChange(of: app.paired && !app.needsSetup, initial: true) { _, tabs in StatusBar.inTabs = tabs }
        .onChange(of: app.hasSetupAnswers) { app.rememberSetup() }
        .onChange(of: app.starting?.step) { app.rememberSetup() }
        .id(prefs.lang)
        .onOpenURL { url in
            firstLaunch.skip()
            #if DEBUG
                if DevLaunch.openedPairLink(url) { return }
            #endif
            Links.open(url)
        }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            guard let url = activity.webpageURL, let code = PairCode.scanned(url.absoluteString) else { return }
            firstLaunch.skip()
            WelcomeModel.shared.check(code)
        }
    }
}

struct MainTabs: View {
    @Environment(AppModel.self) private var app
    @Environment(\.windowWidth) private var width
    @Environment(\.colorScheme) private var scheme
    private let sky = SkyClock.shared
    var arriving = false

    enum Tab: Hashable { case now, buses, map, settings }

    @State private var keyboard = false
    @State private var beside = false

    var body: some View {
        let selection = Binding(
            get: { app.tab },
            set: { t in
                if t == app.tab, t == .map { MapModel.shared.home() }
                Timings.tapped(t, from: app.tab)
                if t == .buses && !width.panes {
                    app.showInBuses([], section: .nearby)
                } else {
                    app.tab = t
                }
            })
        TabView(selection: selection) {
            NowView()
                .showsNote(on: .now)
                .tabBarArrives()
                .stages(arriving: arriving)
                .keyboardRoom()
                .tabItem { Label(L("Now"), systemImage: "clock") }
                .tag(Tab.now)
            BusesView()
                .showsNote(on: .buses)
                .keyboardRoom()
                .tabItem { Label(L("Buses"), systemImage: "bus") }
                .tag(Tab.buses)
            MapTab()
                .showsNote(on: .map)
                .keyboardRoom()
                .tabItem { Label(L("Map"), systemImage: "map") }
                .tag(Tab.map)
            SettingsView()
                .showsNote(on: .settings)
                .keyboardRoom()
                .tabItem { Label(L("Settings"), systemImage: "gearshape") }
                .tag(Tab.settings)
        }
        .onComingBack { Task { await Push.checkPermission() } }
        .environment(\.keyboardUp, keyboard)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboard = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboard = false }
        .onGeometryChange(for: Bool.self) {
            $0.safeAreaInsets.top == 0 && ($0.safeAreaInsets.leading == 0) != ($0.safeAreaInsets.trailing == 0)
        } action: {
            StatusBar.beside = $0
            beside = $0
        }
        .defersSystemGestures(on: beside ? .top : [])
        .onReceive(NotificationCenter.default.publisher(for: .openTab)) { n in
            if let t = n.object as? Tab { app.tab = t }
        }
        .statusBar(light: app.tab == .map ? nil : SkyPalette.of(sky.phase, dark: scheme == .dark).lightInk)
    }
}

private struct ShowsNote: ViewModifier {
    @Environment(AppModel.self) private var app
    let tab: MainTabs.Tab

    func body(content: Content) -> some View {
        content.overlay(alignment: .top) { NoteView(text: app.note(on: tab), speaks: app.noteSaidOn == tab) }
    }
}

extension View {
    fileprivate func showsNote(on tab: MainTabs.Tab) -> some View { modifier(ShowsNote(tab: tab)) }
}

extension Notification.Name {
    static let openTab = Notification.Name("terminus.openTab")
}
