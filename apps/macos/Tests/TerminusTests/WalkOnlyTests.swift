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
@MainActor func aTripThatIsAllWalkingLeadsWithTheWalkAndOpensItsEnd(name: String, headline: String, button: String) throws {
    let c = try card(name)
    #expect(c.title == headline)
    #expect(c.glance == headline)
    #expect(c.onFoot?.button == button)
    #expect(c.walkSymbol == "figure.walk")
    let app = AppModel(snapshot: true)
    var opened: [String] = []
    WalkButton.go(
        c, app: app,
        open: {
            opened.append($0.absoluteString)
            return true
        }, showMap: { opened.append("map") })
    #expect(opened == ["https://maps.apple.com/?daddr=1.291765,103.780419&dirflg=w"])
    #expect(app.stopOnMap == nil)
}

@Test(arguments: ["walk-no-position", "zh/walk-no-position", "after-last-bus"])
@MainActor func theWalkButtonOpensTheMapAtTheStopTheServerSent(name: String) throws {
    let c = try card(name)
    let stop = try #require(c.onFoot?.stop)
    let app = AppModel(snapshot: true)
    var shown = 0
    WalkButton.go(c, app: app, open: { _ in false }, showMap: { shown += 1 })
    #expect(shown == 1)

    let map = MapModel()
    map.show(stopOf: app)
    #expect(map.openStop == nil)
    let campus = #"{"stops":[{"code":"\#(stop.code)","name":"\#(stop.name)","lat":\#(stop.lat),"lon":\#(stop.lon)}],"routes":{}}"#
    map.campus = try #require(CampusMap.parse(Data(campus.utf8)))
    map.show(stopOf: app)
    #expect(map.openStop == stop.code)
    #expect(map.focus == .init(lat: stop.lat, lon: stop.lon))
    #expect(app.stopOnMap == nil)
}

@Test func anEndWithNoPositionNamesTheRoomUnderAPin() throws {
    #expect(try card("walk-no-position").onFoot?.button == "Find a stop near E3-06-12")
    #expect(try card("walk-no-position").walkSymbol == "mappin.and.ellipse")
}

@Test func aTripWithABusHasNoWalkButton() throws {
    #expect(try card("class-bus").onFoot == nil)
}
