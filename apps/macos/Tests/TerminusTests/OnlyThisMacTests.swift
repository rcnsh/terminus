import Foundation
import OnlyThisMac
import Testing

private final class Answers: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
}

@Test func onlyThisMacIsReachedFromATest() throws {
    for url in ["http://localhost:8787/api/me", "http://127.0.0.1:9/", "http://[::1]:8787/", "file:///tmp/x", "data:,x"] {
        #expect(!OnlyThisMac.canInit(with: URLRequest(url: try #require(URL(string: url)))), "\(url)")
    }
    for url in ["https://terminus.run/api/me", "http://localhost.evil.test/", "http://192.168.1.2/", "ftp://elsewhere.invalid/"] {
        #expect(OnlyThisMac.canInit(with: URLRequest(url: try #require(URL(string: url)))), "\(url)")
    }
}

@Test func aSessionAsksATestsAnswersThenTheGuardThenTheNetwork() throws {
    let config = URLSessionConfiguration.ephemeral
    let system = try #require(config.protocolClasses?.count)
    config.protocolClasses = [Answers.self] + (config.protocolClasses ?? [])
    for session in [URLSession(configuration: config), URLSession(configuration: config, delegate: nil, delegateQueue: nil)] {
        let asked = try #require(session.configuration.protocolClasses)
        #expect(asked.count == system + 2)
        #expect(asked[0] is Answers.Type)
        #expect(asked[1] is OnlyThisMac.Type)
    }
}

@Test func aBackgroundSessionIsGuardedToo() throws {
    let config = URLSessionConfiguration.background(withIdentifier: "OnlyThisMacTests")
    for session in [URLSession(configuration: config), URLSession(configuration: config, delegate: nil, delegateQueue: nil)] {
        #expect(session.configuration.identifier == nil)
        #expect(try #require(session.configuration.protocolClasses?.first) is OnlyThisMac.Type)
    }
}
