import XCTest

@testable import Terminus

private final class HostSpy: URLProtocol, @unchecked Sendable {
    static let seen = Mutex<[String]>([])
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let token = request.value(forHTTPHeaderField: "authorization")?.replacingOccurrences(of: "Bearer ", with: "") ?? "none"
        let port = request.url?.port.map(String.init) ?? "-"
        Self.seen.withLock { $0.append("\(port) \(token) \(request.httpMethod ?? "") \(request.url?.path ?? "")") }
        client?.urlProtocol(
            self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [:])!,
            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor final class TokenHomeTests: XCTestCase {
    private let env = "TERMINUS_API_BASE"
    private let app = AppModel.shared
    private let (stub, other) = ("http://127.0.0.1:8851", "http://127.0.0.1:8852")
    private var was: String?
    private var real: URLSession!

    override func setUp() async throws {
        was = ProcessInfo.processInfo.environment[env]
        real = Api.session
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [HostSpy.self]
        Api.session = URLSession(configuration: c)
        setenv(env, stub, 1)
        app.clearLocal()
    }

    override func tearDown() async throws {
        for base in [other, stub] {
            setenv(env, base, 1)
            TokenStore.clear()
        }
        app.clearLocal()
        Shared.defaults.removeObject(forKey: "push.sent")
        try? await Task.sleep(for: .milliseconds(200))
        if let was { setenv(env, was, 1) } else { unsetenv(env) }
        Api.session = real
    }

    private var seen: [String] { HostSpy.seen.withLock { $0 } }

    private func moveToTheOther() {
        HostSpy.seen.withLock { $0 = [] }
        setenv(env, other, 1)
        XCTAssertEqual(Api.base, other)
    }

    func testAnotherServerGetsNothingWithTheFirstsToken() async {
        app.signedIn(token: "token-of-stub", anonymous: false, email: "a@u.nus.edu")
        Shared.defaults.set(["sent"], forKey: "push.sent")
        try? await Task.sleep(for: .milliseconds(300))
        moveToTheOther()
        app.clearLocal()
        await FakeServer.until("the first gives up its alerts") { self.seen.contains("8851 token-of-stub DELETE /api/me/push") }
        try? await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(seen.filter { $0.hasPrefix("8852 token-of-stub") }, [])
    }

    func testARequestMadeAfterTheMoveStillGoesWhereItsTokenCameFrom() async throws {
        app.signedIn(token: "token-of-stub", anonymous: false, email: "a@u.nus.edu")
        let token = try XCTUnwrap(app.token)
        moveToTheOther()
        try await Api(token: token).logout()
        XCTAssertTrue(seen.contains("8851 token-of-stub POST /api/auth/logout"), "\(seen)")
        XCTAssertEqual(seen.filter { $0.hasPrefix("8852 token-of-stub") }, [])
    }

    func testAnInstallFromBeforeTheUpdateStaysSignedIn() {
        var item: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: "sh.rcn.terminus.token", kSecAttrAccount: "site",
            kSecAttrAccessGroup: Shared.group,
        ]
        SecItemDelete(item as CFDictionary)
        defer { SecItemDelete(item as CFDictionary) }
        XCTAssertEqual(TokenStore.lookup(at: Servers.defaultBase), .none)
        var kept = item
        kept[kSecValueData] = Data("token-of-3.12".utf8)
        kept[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        var added = SecItemAdd(kept as CFDictionary, nil)
        if added == errSecMissingEntitlement {
            item[kSecAttrAccessGroup] = nil
            kept[kSecAttrAccessGroup] = nil
            added = SecItemAdd(kept as CFDictionary, nil)
        }
        XCTAssertEqual(added, errSecSuccess)
        XCTAssertEqual(Servers.defaultBase, "https://terminus.run")
        XCTAssertEqual(TokenStore.lookup(at: Servers.defaultBase), .found("token-of-3.12"))
        for test in ["http://192.168.1.5:8787", "https://beta.terminus.run", "https://terminus.run/"] {
            XCTAssertEqual(TokenStore.lookup(at: test), .none, test)
        }
    }

    func testEachServersTokenIsFoundAgainOnlyThere() {
        TokenStore.save("token-of-stub")
        setenv(env, other, 1)
        XCTAssertNil(TokenStore.read())
        TokenStore.save("token-of-other")
        setenv(env, stub, 1)
        XCTAssertEqual(TokenStore.read(), "token-of-stub")
    }
}
