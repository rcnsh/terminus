import Foundation

@MainActor enum Links {
    nonisolated static let maxLabel = 40

    static func open(_ url: URL) {
        guard url.scheme == "terminus", let route = route(url, key: key) else { return }
        let app = AppModel.shared
        switch route {
        case .buses(let section):
            guard app.paired, !app.inSetup, !app.setupPaused, app.restoring == nil else { return }
            app.showInBuses([], section: section)
            return
        case .tab(let tab):
            NotificationCenter.default.post(name: .openTab, object: tab)
            return
        case .plan: if app.paired { app.select(.plan) }
        case .place(let key): if app.paired { app.select(.place(key: key)) }
        case .to(let code, let label): if app.paired { app.select(.code(code, label: label)) }
        }
        NotificationCenter.default.post(name: .openTab, object: MainTabs.Tab.now)
    }

    enum Route: Equatable {
        case plan
        case place(String)
        case to(String, String)
        case buses(BusSection)
        case tab(MainTabs.Tab)
    }

    nonisolated static func route(_ url: URL, key: String) -> Route? {
        let c = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let last = url.pathComponents.dropFirst().first
        switch url.host {
        case "plan": return .plan
        case "nearby": return .buses(.nearby)
        case "place": return last.map { .place($0) }
        case "to":
            guard let code = last, c?.queryItems?.first(where: { $0.name == "k" })?.value == key else { return nil }
            let label = c?.queryItems?.first { $0.name == "label" }?.value ?? code
            return .to(code, String(label.prefix(maxLabel)))
        case "buses": return .buses(.pinned)
        case "map": return .tab(.map)
        case "settings": return .tab(.settings)
        default: return nil
        }
    }

    nonisolated static var key: String { WidgetStore.linkKey }
}
