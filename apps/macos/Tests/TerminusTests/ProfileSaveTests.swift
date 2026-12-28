import Foundation
import Testing

@testable import Terminus

private final class Server {
    var profile: [String: Any]
    var version = 1
    var elsewhere: [([String: Any]) -> [String: Any]] = []
    var ifMatches: [String?] = []

    init(_ profile: [String: Any]) { self.profile = profile }

    func read() throws -> (Data, String?) {
        (try JSONSerialization.data(withJSONObject: profile), "\"\(version)\"")
    }

    func save(_ body: Data, _ tag: String?) throws -> Data {
        ifMatches.append(tag)
        if !elsewhere.isEmpty {
            profile = elsewhere.removeFirst()(profile)
            version += 1
        }
        guard tag == "\"\(version)\"" else { throw ApiError(status: 412, message: "changed on another device") }
        profile = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        version += 1
        return body
    }

    func change(_ change: (inout [String: Any]) -> Void) async throws -> [String: Any] {
        try await Api.changeProfile(read: { try read() }, save: { try save($0, $1) }, change: change)
    }
}

@Test func aChangeIsSavedWithTheVersionItWasMadeOn() async throws {
    let server = Server(["walkPace": "normal", "clock": "24"])
    let saved = try await server.change { $0["walkPace"] = "fast" }
    #expect(server.ifMatches == ["\"1\""])
    #expect(saved["walkPace"] as? String == "fast")
    #expect(server.profile["clock"] as? String == "24")
}

@Test func anotherDevicesSaveMeanwhileStaysAndTheChangeIsMadeAgain() async throws {
    let server = Server(["walkPace": "normal", "places": [] as [Any]])
    server.elsewhere = [
        { p in
            var p = p
            p["places"] = [["key": "com3", "label": "COM3", "to": "COM3"]]
            return p
        }
    ]
    let saved = try await server.change { $0["walkPace"] = "slow" }
    #expect(server.ifMatches == ["\"1\"", "\"2\""])
    #expect(saved["walkPace"] as? String == "slow")
    #expect((saved["places"] as? [[String: Any]])?.first?["key"] as? String == "com3")
    #expect((server.profile["places"] as? [[String: Any]])?.count == 1)
}

@Test func aProfileThatKeepsChangingGivesUpAfterThreeTries() async throws {
    let server = Server(["walkPace": "normal"])
    server.elsewhere = Array(repeating: { $0 }, count: 5)
    await #expect(throws: ApiError.self) { _ = try await server.change { $0["walkPace"] = "fast" } }
    #expect(server.ifMatches.count == 3)
    #expect(server.profile["walkPace"] as? String == "normal")
}

@Test func aClassIsFoundByWhatItIsWhereAnotherDeviceMovedIt() {
    let c = SetupModel.Class(list: "manual", index: 1, day: 2, arriveByMin: 600, endMin: nil, to: "COM3", label: "CS2030", weeks: nil)
    let gym = ["day": 3, "arriveByMin": 480, "to": "UTOWN", "label": "Gym"] as [String: Any]
    let cs = ["day": 2, "arriveByMin": 600, "to": "COM3", "label": "CS2030"] as [String: Any]
    #expect(SetupModel.find(c, in: [gym, cs]) == 1)
    #expect(SetupModel.find(c, in: [cs]) == 0)
    #expect(SetupModel.find(c, in: [gym, gym]) == nil)
    let moved = cs.merging(["to": "UTOWN"]) { $1 }
    let odd = moved.merging(["weeks": [1, 3]]) { $1 }
    #expect(SetupModel.find(c, in: [gym, moved]) == nil)
    #expect(SetupModel.findMoved(c, in: [moved, gym]) == 0 && SetupModel.findMoved(c, in: [moved, moved]) == 1)
    #expect(SetupModel.findMoved(c, in: [odd, gym]) == nil, "a class in other weeks is another class")
}
