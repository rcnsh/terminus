import AppKit
import MapLibre
import SwiftUI
import Testing

@testable import Terminus

private let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")

private func answer(_ name: String) throws -> NextAnswer {
    try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: dir.appendingPathComponent("\(name).json")))
}

private func card(_ name: String) throws -> NextAnswer.Card { try #require(try answer(name).card) }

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

@MainActor private func header(_ a: NextAnswer, now: Date) -> Header.Lines {
    let app = AppModel(snapshot: true)
    app.answers = [.plan: a]
    app.clock = now
    return Header(model: app).lines(a, resting: false, offline: nil, now: now)
}

@MainActor private func height(_ a: NextAnswer, now: Date) -> CGFloat {
    let card = AnswerDetail(answer: a, now: now, failed: "Offline", old: a.isPast(at: now)).frame(width: 110)
    return NSHostingController(rootView: card).sizeThatFits(in: NSSize(width: 110, height: 2_000)).height
}

@Test(arguments: ["after-last-bus", "zh/after-last-bus", "walk-no-position", "class-walk"])
@MainActor func anOldCardKeepsTheWalkAndDropsItsTimes(name: String) throws {
    let a = try answer(name)
    let stale = try #require(a.staleAt)
    #expect(a.walkIsAhead(at: stale))
    let old = header(a, now: stale)
    #expect(old.big == a.card?.heading)
    #expect(old.head.isEmpty)
    #expect(old.dimmed)
    #expect(header(a, now: stale.addingTimeInterval(-1)).head != "")
}

@Test @MainActor func theOldCardDrawsItsWalkButtonUntilTheWalkIsOver() throws {
    let a = try answer("class-walk")
    let over = try #require(a.classAt).addingTimeInterval(15 * 60)
    let without = height(a, now: over)
    #expect(height(a, now: try #require(a.staleAt)) > without + 10)
    #expect(height(a, now: over.addingTimeInterval(-1)) > without + 10)
    let home = try answer("after-last-bus")
    let midnight = try #require(parseISODate("2026-08-27T16:00:00Z"))
    #expect(home.walkIsAhead(at: midnight.addingTimeInterval(-1)))
    #expect(!home.walkIsAhead(at: midnight))
}

@Test(arguments: ["class-bus", "riding", "arrived"])
@MainActor func anOldCardWithNoWalkAheadKeepsItsHeading(name: String) throws {
    let a = try answer(name)
    let stale = try #require(a.staleAt)
    #expect(!a.walkIsAhead(at: stale))
    #expect(header(a, now: stale).head == a.card?.heading)
}

extension KeepOnMapTests {
    private static var kept: [MLNMapView] = []

    @Test func anOpenStopKeepsTheMapWhenTheRiderIsFound() async throws {
        let style = FileManager.default.temporaryDirectory.appendingPathComponent("terminus-walk-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: style) }
        try Data(#"{"version":8,"sources":{},"layers":[{"id":"bg","type":"background"}]}"#.utf8).write(to: style)
        let view = MLNMapView(frame: NSRect(x: 0, y: 0, width: 600, height: 400), styleURL: style)
        let window = NSWindow(
            contentRect: NSRect(x: 100, y: 100, width: 600, height: 400), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFront(nil)
        for _ in 0..<50 where view.style == nil { try await Task.sleep(for: .milliseconds(100)) }
        let map = MapModel()
        let stops =
            #"{"stops":[{"code":"W","name":"W","lat":1.295,"lon":103.775},{"code":"E","name":"E","lat":1.305,"lon":103.785}],"routes":{}}"#
        let campus = try #require(CampusMap.parse(Data(stops.utf8)))
        map.campus = campus
        let c = CampusMapView.Coordinator(map: map, campus: campus)
        c.view = view
        c.still = true
        view.delegate = c
        defer {
            view.delegate = nil
            window.close()
            Self.kept.append(view)
        }
        c.mapView(view, didFinishLoading: try #require(view.style))
        c.frameCampus()
        map.pick(stop: try #require(campus.stop("W")))
        c.apply()
        try await Task.sleep(for: .milliseconds(500))
        let onStop = view.centerCoordinate
        map.me = .init(lat: 1.3049, lon: 103.7849)
        c.apply()
        try await Task.sleep(for: .milliseconds(300))
        #expect(abs(view.centerCoordinate.latitude - onStop.latitude) < 0.0005)
        #expect(abs(view.centerCoordinate.longitude - onStop.longitude) < 0.0005)
    }
}
