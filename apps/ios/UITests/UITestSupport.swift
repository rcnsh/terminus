import XCTest

let stub = ProcessInfo.processInfo.environment["TERMINUS_STUB"] ?? "http://localhost:8787"

extension XCUIApplication {
    static func terminus(signedIn: Bool = false, lang: String = "en", theme: String? = nil, extra: [String: String] = [:])
        -> XCUIApplication
    {
        let app = XCUIApplication()
        app.launchEnvironment["TERMINUS_API_BASE"] = stub
        app.launchEnvironment["TERMINUS_RESET"] = "1"
        app.launchEnvironment["TERMINUS_OPENED"] = "1"
        app.launchEnvironment["TERMINUS_LANG"] = lang
        if let theme { app.launchEnvironment["TERMINUS_THEME"] = theme }
        if signedIn {
            stubPost("/__stub/class?in=50")
            app.launchEnvironment["TERMINUS_TOKEN"] = stubSession()
        }
        for (k, v) in extra { app.launchEnvironment[k] = v }
        if ProcessInfo.processInfo.environment["TERMINUS_TURN"] == "1" { XCUIDevice.shared.orientation = .landscapeLeft }
        return app
    }

    var settingsTab: XCUIElement {
        let bar = tabBars.firstMatch
        if bar.exists { return bar.buttons.element(boundBy: 4) }
        return buttons.matching(NSPredicate(format: "label IN {'Settings', '设置'}")).firstMatch
    }
}

@MainActor func allowLocationIfAsked() {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    for label in ["Allow While Using App", "使用 App 时允许"] {
        let b = springboard.buttons[label]
        if b.waitForExistence(timeout: 2) {
            b.tap()
            return
        }
    }
}

func stubFetch(_ req: URLRequest) -> Data {
    final class Box: @unchecked Sendable { var data = Data() }
    let box = Box()
    let done = DispatchSemaphore(value: 0)
    URLSession.shared.dataTask(with: req) { d, _, _ in
        box.data = d ?? Data()
        done.signal()
    }.resume()
    done.wait()
    return box.data
}

private func stubMade(_ path: String, _ key: String) -> String {
    var req = URLRequest(url: URL(string: stub + path)!)
    req.httpMethod = "POST"
    guard let out = try? JSONSerialization.jsonObject(with: stubFetch(req)) as? [String: Any], let made = out[key] as? String else {
        fatalError("the dev stub isn't answering at \(stub)")
    }
    return made
}

func stubSession(devices: String? = nil) -> String {
    stubMade("/__stub/session" + (devices.map { "?platform=ios&devices=\($0)" } ?? ""), "token")
}

func restoreTicket(devices: String = "several") -> String {
    stubMade("/__stub/restore-ticket?platform=ios&devices=\(devices)", "ticket")
}

func stubPairCode() -> String { stubMade("/__stub/pair-code?platform=web&devices=several", "code") }

func pairCode(from token: String) -> String {
    apiJSON("POST", "/api/me/pair-code", token: token, body: [:])?["code"] as? String ?? ""
}

func pairedDevice(with token: String) -> String {
    let body = ["code": pairCode(from: token), "name": "Pixel 9", "platform": "android"]
    return apiJSON("POST", "/api/pair", token: nil, body: body)?["token"] as? String ?? ""
}

func removeEveryOtherDevice(than token: String) {
    let list = apiJSON("GET", "/api/me/devices", token: token)?["devices"] as? [[String: Any]] ?? []
    for d in list where d["current"] as? Bool != true {
        if let id = d["id"] as? String { apiJSON("DELETE", "/api/me/devices/\(id)", token: token) }
    }
}

func stubFreshDay() {
    stubPost("/__stub/reset")
    stubPost("/__stub/class?in=50")
}

func stubPost(_ path: String) {
    var req = URLRequest(url: URL(string: stub + path)!)
    req.httpMethod = "POST"
    _ = stubFetch(req)
}

extension XCTestCase {
    @MainActor func shot(_ name: String, _ app: XCUIApplication) {
        let turned = XCUIDevice.shared.orientation.isLandscape
        let s = turned ? XCUIScreen.main.screenshot() : app.screenshot()
        let a = XCTAttachment(screenshot: s)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        if let dir = ProcessInfo.processInfo.environment["TERMINUS_SHOTS"] {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }
}
