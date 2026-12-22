import XCTest

@testable import Terminus

final class BenchServerTests: XCTestCase {
    func testABenchBuildNeedsAServerOnThisMac() {
        XCTAssertNil(BenchServer.refusal("http://127.0.0.1:8851"))
        for base in [nil, "", "https://terminus.run", "http://127.0.0.1.example.com", "http://localhost@terminus.run"] {
            XCTAssertNotNil(BenchServer.refusal(base), base ?? "nil")
        }
    }
}
