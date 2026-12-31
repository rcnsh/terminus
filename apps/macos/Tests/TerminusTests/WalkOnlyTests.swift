import Foundation
import Testing

@testable import Terminus

private let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")

private func card(_ name: String) throws -> NextAnswer.Card {
    let data = try Data(contentsOf: dir.appendingPathComponent("\(name).json"))
    return try #require(try JSONDecoder().decode(NextAnswer.self, from: data).card)
}

@Test(arguments: [
    ("after-last-bus", "Walk 27 min", "Walking directions to PGP"), ("zh/after-last-bus", "步行 27 分钟", "到 PGP 的步行路线"),
])
func aTripThatIsAllWalkingLeadsWithTheWalkAndOpensItsEnd(name: String, headline: String, button: String) throws {
    let c = try card(name)
    #expect(c.title == headline)
    #expect(c.glance == headline)
    #expect(c.onFoot?.button == button)
    #expect(WalkButton.url(c)?.absoluteString == "https://maps.apple.com/?daddr=1.291765,103.780419&dirflg=w")
}

@Test func anEndWithNoPositionShowsTheStopNearIt() throws {
    let c = try card("walk-no-position")
    #expect(c.onFoot?.button == "Find a stop near E3-06-12")
    #expect(WalkButton.url(c)?.absoluteString == "https://maps.apple.com/?ll=1.300946,103.772703&q=Raffles%20Hall")
}

@Test func aTripWithABusHasNoWalkButton() throws {
    #expect(WalkButton.url(try card("class-bus")) == nil)
}
