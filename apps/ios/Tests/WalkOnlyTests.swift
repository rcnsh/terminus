import Foundation
import SwiftUI
import Testing

@testable import Terminus

private func golden(_ name: String) throws -> (NextAnswer, Card, Date) {
    let a = try NextAnswer.decode(Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json")))
    return (a, try #require(a.card), try #require(a.asOf.flatMap(parseISODate)))
}

@Test(arguments: [
    ("after-last-bus", "Walk 27 min", "Walking directions to PGP"), ("zh/after-last-bus", "步行 27 分钟", "到 PGP 的步行路线"),
])
func aTripThatIsAllWalkingLeadsWithTheWalkAndOpensItsEnd(name: String, headline: String, button: String) throws {
    let (a, card, now) = try golden(name)
    let j = try #require(card.journey)
    #expect(JourneyText.leaveIn(a, j, now: now) == headline)
    #expect(card.onFoot?.button == button)
    #expect(card.walkTo?.mapsURL?.absoluteString == "https://maps.apple.com/?daddr=1.291765,103.780419&dirflg=w")
    let face = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
    #expect(face.headline == headline)
    #expect(face.sub == j.arriveText)
    #expect(face.leg?.text == j.backupText)
    #expect(Spoken.summary(a, now: now).contains(headline))
}

@Test func anEndWithNoPositionOffersTheStopNearIt() throws {
    let (_, card, _) = try golden("walk-no-position")
    #expect(card.walkTo == nil)
    #expect(card.onFoot?.button == "Find a stop near E3-06-12")
    #expect(card.onFoot?.stop.code == "RAFFLES")
}

@Test(arguments: [("walk-no-position", "RAFFLES", 0), ("zh/walk-no-position", "RAFFLES", 0), ("after-last-bus", "PGP", 1)])
@MainActor func theWalkButtonOpensTheMapAtTheStopTheServerSent(name: String, stop: String, tries: Int) throws {
    let (_, card, _) = try golden(name)
    let (app, map) = (AppModel.shared, MapModel.shared)
    let was = app.tab
    defer {
        map.closeSheet()
        app.tab = was
    }
    app.tab = .now
    var asked: [URL] = []
    WalkButton.go(card, app: app) {
        asked.append($0)
        $1(false)
    }
    #expect(asked.count == tries)
    #expect(map.openStop == stop)
    #expect(app.tab == .map)
}

@Test @MainActor func aMapsAppThatOpensLeavesTheCardWhereItIs() throws {
    let (_, card, _) = try golden("after-last-bus")
    let app = AppModel.shared
    let was = app.tab
    defer { app.tab = was }
    app.tab = .now
    WalkButton.go(card, app: app) { $1(true) }
    #expect(app.tab == .now)
    #expect(MapModel.shared.openStop == nil)
    #expect(card.walkSymbol == "figure.walk")
    #expect(try golden("walk-no-position").1.walkSymbol == "mappin.and.ellipse")
}

@Test func aWalkToAClassKeepsItsTimeToLeave() throws {
    let (a, card, _) = try golden("class-walk")
    let j = try #require(card.journey)
    let at = try #require(a.leaveAt)
    #expect(JourneyText.leaveIn(a, j, now: at.addingTimeInterval(-600)) == "Leave in 10 min")
    #expect(JourneyText.leaveIn(a, j, now: at) == "Leave now")
    #expect(card.onFoot?.button == "Walking directions to COM1")
}

private func shows(_ a: NextAnswer, now: Date) -> NowShows {
    .of(nearby: false, answer: a, onPlan: false, paired: true, error: "offline", loading: false, day: nil, now: now)
}

@Test(arguments: ["after-last-bus", "zh/after-last-bus", "walk-no-position", "class-walk"])
func anOldCardKeepsTheWalkAndDropsItsTimes(name: String) throws {
    let (a, card, _) = try golden(name)
    let stale = try #require(a.staleAt)
    guard case .journey = shows(a, now: stale.addingTimeInterval(-1)) else {
        Issue.record("\(name) is not a journey until it is old")
        return
    }
    guard case .plain(let old, old: true) = shows(a, now: stale) else {
        Issue.record("\(name) is not marked old")
        return
    }
    #expect(old.walkIsAhead(at: stale))
    #expect(old.words(old: true).title == card.heading)
    #expect(old.words(old: true).heading == nil)
    #expect(old.words(old: false).title == card.title)
}

@Test func theWalkGoesOnceItsClassIsWellUnderWayOrTheDayIsOver() throws {
    let (a, _, _) = try golden("class-walk")
    let over = try #require(a.classAt).addingTimeInterval(15 * 60)
    #expect(a.walkIsAhead(at: over.addingTimeInterval(-1)))
    #expect(!a.walkIsAhead(at: over))
    let (home, _, _) = try golden("after-last-bus")
    let midnight = try #require(parseISODate("2026-08-27T16:00:00Z"))
    #expect(home.walkIsAhead(at: midnight.addingTimeInterval(-1)))
    #expect(!home.walkIsAhead(at: midnight))
}

@Test(arguments: ["class-bus", "riding", "arrived", "skipped-undo", "free", "rest"])
func anOldCardWithNoWalkAheadKeepsItsTitleAndGetsNoButton(name: String) throws {
    let (a, card, _) = try golden(name)
    #expect(!a.walkIsAhead(at: try #require(a.staleAt)))
    #expect(a.words(old: true).title == card.title)
    #expect(a.words(old: true).heading == card.heading)
}

@MainActor private func groundHeight(_ a: NextAnswer, now: Date) -> CGFloat {
    let ground = NowGround(shows: shows(a, now: now), now: now) { _ in }.environment(AppModel.shared)
    return UIHostingController(rootView: ground).sizeThatFits(in: CGSize(width: 360, height: 2_000)).height
}

@Test @MainActor func theOldCardDrawsItsWalkButtonUntilTheWalkIsOver() throws {
    let (a, _, _) = try golden("class-walk")
    let over = try #require(a.classAt).addingTimeInterval(15 * 60)
    let without = groundHeight(a, now: over)
    #expect(groundHeight(a, now: try #require(a.staleAt)) > without + 40)
    #expect(groundHeight(a, now: over.addingTimeInterval(-1)) > without + 40)
}
