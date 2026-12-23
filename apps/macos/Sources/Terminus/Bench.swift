import AppKit
import CoreLocation
import MapLibre
import SwiftUI

#if DEBUG
    enum Bench {
        static let id = "sh.rcn.terminus.bench"

        enum Place: String, PlaceStandIn {
            case undecided, fix, nofix, old, moved, late, found, walk

            static let hereLat = 1.2915
            static let hereLon = 103.7828
            static let walkMs = 1.3
            private static let foundAfterS: TimeInterval = 10
            private static let metresPerDegree = 111_320.0
            private static let began = Date()

            var status: CLAuthorizationStatus { self == .undecided ? .notDetermined : .authorizedAlways }

            var held: CLLocation? {
                switch self {
                case .undecided, .nofix, .late, .found: nil
                case .fix: Self.at(metresNorth: 0, Date())
                case .old: Self.at(metresNorth: 200, Self.began.addingTimeInterval(-300))
                case .moved: Self.at(metresNorth: 200, Self.began.addingTimeInterval(-90))
                case .walk: Self.at(metresNorth: 0, Self.began)
                }
            }

            private var arrivesAfter: Duration? {
                switch self {
                case .undecided, .nofix: nil
                case .found: Date().timeIntervalSince(Self.began) < Self.foundAfterS ? nil : .zero
                case .fix, .walk: .zero
                case .old, .moved: .seconds(1)
                case .late: .milliseconds(2_500)
                }
            }

            func next() async -> CLLocation? {
                guard let arrivesAfter else { return nil }
                try? await Task.sleep(for: arrivesAfter)
                return Self.at(metresNorth: self == .walk ? Date().timeIntervalSince(Self.began) * Self.walkMs : 0, Date())
            }

            private static func at(metresNorth: Double, _ time: Date) -> CLLocation {
                CLLocation(
                    coordinate: CLLocationCoordinate2D(latitude: hereLat + metresNorth / metresPerDegree, longitude: hereLon), altitude: 0,
                    horizontalAccuracy: 10, verticalAccuracy: 10, timestamp: time)
            }
        }

        static let folder: URL? = {
            guard let path = Bundle.main.object(forInfoDictionaryKey: "TerminusBench") as? String else { return nil }
            let refused = refusal(
                bundle: Bundle.main.bundleIdentifier, folder: path, base: ProcessInfo.processInfo.environment["TERMINUS_API_BASE"])
            if let refused {
                FileHandle.standardError.write(Data("bench: \(refused)\n".utf8))
                exit(78)
            }
            URLProtocol.registerClass(ThisMacOnly.self)
            return URL(fileURLWithPath: path, isDirectory: true)
        }()

        final class ThisMacOnly: URLProtocol {
            static func refuses(_ url: URL?) -> Bool {
                guard let url, let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme) else { return false }
                return !Servers.isLocal(url.absoluteString)
            }

            override class func canInit(with request: URLRequest) -> Bool { refuses(request.url) }
            override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

            override func startLoading() {
                FileHandle.standardError.write(Data("bench: refused \(request.url?.host ?? "a server") as it isn't this Mac\n".utf8))
                client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            }

            override func stopLoading() {}
        }

        static func guarded(_ c: URLSessionConfiguration) -> URLSessionConfiguration {
            if on { c.protocolClasses = [ThisMacOnly.self] + (c.protocolClasses ?? []) }
            return c
        }

        static func refusal(bundle: String?, folder: String, base: String?) -> String? {
            guard let bundle, bundle == id || bundle.hasPrefix(id + ".") else { return "the bundle id must be \(id) or start with \(id)." }
            if !folder.hasPrefix("/") { return "TerminusBench must be an absolute folder" }
            guard let base, Servers.isLocal(base) else { return "TERMINUS_API_BASE must be a server on this Mac" }
            return nil
        }

        static var on: Bool { folder != nil }
        static var keychainService: String? { on ? Bundle.main.bundleIdentifier : nil }

        static let place: Place? =
            on ? ProcessInfo.processInfo.environment["TERMINUS_BENCH_LOCATION"].flatMap(Place.init) ?? .undecided : nil

        @MainActor private static var openWindow: OpenWindowAction?
        @MainActor private static var popover: NSPanel?
        @MainActor private static weak var setup: SetupModel?
        @MainActor private static weak var map: MapModel?

        @MainActor static func saw(_ model: SetupModel) { setup = model }
        @MainActor static func saw(_ model: MapModel) { map = model }

        @MainActor static func listen(_ open: OpenWindowAction) {
            guard on, openWindow == nil else { return }
            openWindow = open
            if let c = MLNNetworkConfiguration.sharedManager.sessionConfiguration {
                MLNNetworkConfiguration.sharedManager.sessionConfiguration = guarded(c)
            }
            veilNewWindows()
            Task.detached {
                do {
                    for try await line in FileHandle.standardInput.bytes.lines { await run(line) }
                } catch {}
                await MainActor.run { NSApp.terminate(nil) }
            }
        }

        @MainActor private static func run(_ line: String) {
            let words = line.split(separator: " ").map(String.init)
            let app = AppModel.shared
            switch (words.first, words.dropFirst().first) {
            case ("popover", nil): openPopover(app)
            case ("popover", "close"): popover?.orderOut(nil)
            case ("anon", nil): app.startWithoutEmail()
            case ("pair", let code?): app.pair(code)
            case ("tab", "plan"): app.select(.plan)
            case ("tab", "nearby"): app.selectNearby()
            case ("tab", let key?): app.select(.place(key: key))
            case ("map", nil): open("map")
            case ("map", "ahead"):
                Task {
                    Marks.began(.mapAhead)
                    await app.fetchMapAhead()
                    Marks.ended(.mapAhead)
                }
            case ("map", "close"): close("map")
            case ("buses", let svc?): map?.choose(svc)
            case ("settings", nil): open("settings")
            case ("settings", "close"): close("settings")
            case ("save", nil): if let setup { setup.setFullBusMargin(!setup.fullBusMargin) }
            case ("quit", nil): NSApp.terminate(nil)
            default: FileHandle.standardError.write(Data("bench: don't know \(line)\n".utf8))
            }
        }

        @MainActor private static func open(_ id: String) {
            Marks.opening(window: id)
            openWindow?(id: id)
        }

        @MainActor private static func close(_ id: String) {
            NSApp.windows.first { $0.isVisible && $0.identifier?.rawValue.hasPrefix(id) == true }?.performClose(nil)
        }

        @MainActor private static func openPopover(_ app: AppModel) {
            if let popover {
                popover.orderFrontRegardless()
                NotificationCenter.default.post(name: NSWindow.didBecomeKeyNotification, object: popover)
                return
            }
            let panel = NSPanel(
                contentRect: NSRect(x: 40, y: 40, width: 360, height: 420), styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false)
            panel.isReleasedWhenClosed = false
            panel.contentView = NSHostingView(rootView: Popover(model: app))
            popover = panel
            veil(panel)
            panel.orderFrontRegardless()
        }

        @MainActor private static func veil(_ window: NSWindow) {
            window.alphaValue = 0.02
            window.ignoresMouseEvents = true
            window.level = .statusBar
            window.hidesOnDeactivate = false
            window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary]
        }

        @MainActor private static func veilNewWindows() {
            let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { _, _ in
                MainActor.assumeIsolated {
                    for window in NSApp.windows where window.level == .normal && window.styleMask.contains(.titled) {
                        veil(window)
                        window.orderFrontRegardless()
                    }
                }
            }
            CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        }
    }
#else
    enum Bench {
        enum Place: PlaceStandIn {
            var status: CLAuthorizationStatus { .notDetermined }
            var held: CLLocation? { nil }
            func next() async -> CLLocation? { nil }
        }

        static let folder: URL? = nil
        static let on = false
        static let keychainService: String? = nil
        static let place: Place? = nil
        static func guarded(_ c: URLSessionConfiguration) -> URLSessionConfiguration { c }
        @MainActor static func saw(_ model: SetupModel) {}
        @MainActor static func saw(_ model: MapModel) {}
        @MainActor static func listen(_ open: OpenWindowAction) {}
    }
#endif
