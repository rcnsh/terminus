import Foundation
import Testing

@testable import Terminus

@Suite struct BenchTests {
    @Test func aBenchBuildRefusesAnythingButItsOwnIdAndThisMac() {
        let local = "http://localhost:8861"
        #expect(Bench.refusal(bundle: "sh.rcn.terminus.bench.1", folder: "/tmp/x", base: local) == nil)
        #expect(Bench.refusal(bundle: "sh.rcn.terminus", folder: "/tmp/x", base: local) != nil)
        #expect(Bench.refusal(bundle: "sh.rcn.terminus.benchmark", folder: "/tmp/x", base: local) != nil)
        #expect(Bench.refusal(bundle: nil, folder: "/tmp/x", base: local) != nil)
        #expect(Bench.refusal(bundle: "sh.rcn.terminus.bench", folder: "x", base: local) != nil)
        #expect(Bench.refusal(bundle: "sh.rcn.terminus.bench", folder: "/tmp/x", base: nil) != nil)
        #expect(Bench.refusal(bundle: "sh.rcn.terminus.bench", folder: "/tmp/x", base: "https://terminus.run") != nil)
        #expect(Bench.refusal(bundle: "sh.rcn.terminus.bench", folder: "/tmp/x", base: "http://localhost.evil.test") != nil)
    }

    @Test func aBenchBuildRefusesEveryAddressButThisMac() throws {
        for url in ["http://localhost:8861/api/me", "http://127.0.0.1:8861/", "file:///tmp/x"] {
            #expect(!Bench.ThisMacOnly.refuses(URL(string: url)), "\(url)")
        }
        for url in ["https://terminus.run/api/me", "http://[::1]:8898/", "http://localhost.evil.test/", "HTTPS://localhost/"] {
            #expect(Bench.ThisMacOnly.refuses(URL(string: url)), "\(url)")
        }
    }

    private final class Redirects: URLProtocol {
        override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "localhost" }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let to = URLRequest(url: URL(string: "http://elsewhere.invalid/")!)
            let reply = HTTPURLResponse(
                url: request.url!, statusCode: 302, httpVersion: nil, headerFields: ["location": "http://elsewhere.invalid/"])!
            client?.urlProtocol(self, wasRedirectedTo: to, redirectResponse: reply)
        }
        override func stopLoading() {}
    }

    @Test func aRedirectOffThisMacIsRefused() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Bench.ThisMacOnly.self, Redirects.self]
        let failure = await #expect(throws: URLError.self) {
            _ = try await URLSession(configuration: config).data(from: URL(string: "http://localhost/")!)
        }
        #expect(failure?.code == .unsupportedURL)
    }

    @Test func anOrdinaryBuildIsNoBench() {
        #expect(!Bench.on)
        #expect(Bench.place == nil)
        #expect(Bench.keychainService == nil)
    }
}
