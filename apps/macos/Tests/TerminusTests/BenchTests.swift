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

    @Test func anOrdinaryBuildIsNoBench() {
        #expect(!Bench.on)
        #expect(Bench.place == nil)
        #expect(Bench.keychainService == nil)
    }
}
