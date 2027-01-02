import CoreLocation
import Foundation
import Testing

@testable import Terminus

private let here = 1.2915

func place(_ metresNorth: Double = 0, accuracy: Double = 10, age: TimeInterval = 0, now: Date = Date()) -> CLLocation {
    CLLocation(
        coordinate: CLLocationCoordinate2D(latitude: here + metresNorth / 111_320, longitude: 103.7828), altitude: 0,
        horizontalAccuracy: accuracy, verticalAccuracy: 10, timestamp: now.addingTimeInterval(-age))
}

private func sent(_ metresNorth: Double) -> String { String(format: "%.4f", here + metresNorth / 111_320) }

@MainActor final class FakePlace: PlaceStandIn {
    var status = CLAuthorizationStatus.authorizedAlways
    var held: CLLocation?
    var comes: CLLocation?
    var after: Duration
    var isHeldBack = false
    private(set) var asked = 0

    init(held: CLLocation? = nil, comes: CLLocation? = nil, after: Duration = .milliseconds(50)) {
        self.held = held
        self.comes = comes
        self.after = after
    }

    func next() async -> CLLocation? {
        asked += 1
        guard let comes else { return nil }
        try? await Task.sleep(for: after)
        while isHeldBack { try? await Task.sleep(for: .milliseconds(10)) }
        return comes
    }
}

@Test func theNewestPlaceUnderTenMinutesOldIsKnown() {
    let now = Date()
    let (old, new) = (place(5, age: 599, now: now), place(age: 30, now: now))
    #expect(Here.known([old, new, nil], now: now) === new)
    #expect(Here.known([old], now: now) === old)
    #expect(Here.known([place(age: 600, now: now), place(accuracy: -1, now: now), nil], now: now) == nil)
    #expect(Here.needsNewFix(nil) && Here.needsNewFix(place(age: 61, now: now), now: now))
    #expect(!Here.needsNewFix(place(age: 59, now: now), now: now))
}

@Test func aNewFixIsWorthAskingAgainOnlyWhenItIsGoodAndMoved() {
    let now = Date()
    let from = { (l: CLLocation?) in Here(l, now: now) }
    #expect(from(nil).isMoved(by: place()))
    #expect(from(place(accuracy: 201, now: now)).isMoved(by: place()))
    #expect(from(place(accuracy: 10, age: 200, now: now)).isMoved(by: place()))
    #expect(from(place(51, now: now)).isMoved(by: place()))
    #expect(!from(place(49, now: now)).isMoved(by: place()))
    #expect(!from(nil).isMoved(by: place(accuracy: 201)))
    #expect(!from(nil).isMoved(by: nil))
}

extension TokenStoreTests {
    @MainActor private func nexts(_ fake: FakePlace, longestS: TimeInterval = 0.3) async -> (AppModel, [String?]) {
        let app = await launched(from: Locator(standIn: fake, longestS: longestS, nearbyS: 0.15))
        await until { app.plan != nil && app.day != nil }
        try? await Task.sleep(for: .milliseconds(500))
        return (app, FakeServer.latitudes("/api/me/next"))
    }

    @MainActor @Test func aFreshPlaceIsSentAtOnceAndNothingFollows() async {
        let (app, asked) = await nexts(FakePlace(held: place(age: 30), comes: place(300)))
        defer { quit(app) }
        #expect(asked == [sent(0)])
    }

    @MainActor @Test func anOldPlaceIsSentAtOnceAndANewFixFarAwayAsksForTheCardOnceMore() async {
        let (app, asked) = await nexts(FakePlace(held: place(age: 90), comes: place(300)))
        defer { quit(app) }
        #expect(asked == [sent(0), sent(300)])
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0), sent(300)])
        #expect(!app.finding)
    }

    @MainActor @Test func aNewFixCloseByAsksNothing() async {
        let (app, asked) = await nexts(FakePlace(held: place(age: 90), comes: place(20)))
        defer { quit(app) }
        #expect(asked == [sent(0)])
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0)])
    }

    @MainActor @Test func aRoughPlaceIsSentAndReplaced() async {
        let (app, asked) = await nexts(FakePlace(held: place(accuracy: 900, age: 90), comes: place(20)))
        defer { quit(app) }
        #expect(asked == [sent(0), sent(20)])
    }

    @MainActor @Test func withNoPlaceTheCardIsAskedForAtOnceThenAgainWithTheFix() async {
        let app = await launched(from: Locator(standIn: FakePlace(comes: place(), after: .milliseconds(400)), longestS: 2))
        defer { quit(app) }
        await until { app.plan != nil }
        #expect(app.finding)
        #expect(FakeServer.latitudes("/api/me/next") == [nil])
        await until { !app.finding }
        #expect(FakeServer.latitudes("/api/me/next") == [nil, sent(0)])
    }

    @MainActor @Test func aFixThatNeverComesOrComesLateAsksNothingAndSaysNothing() async {
        for fake in [FakePlace(), FakePlace(comes: place(), after: .milliseconds(450))] {
            let (app, asked) = await nexts(fake)
            #expect(asked == [nil])
            #expect(!app.finding)
            #expect(app.error == nil)
            quit(app)
        }
    }

    @MainActor @Test func withLocationOffNothingIsLookedFor() async {
        let fake = FakePlace(held: place(), comes: place())
        fake.status = .denied
        let (app, asked) = await nexts(fake)
        defer { quit(app) }
        #expect(asked == [nil])
    }

    @MainActor @Test func withNoPlaceTheDayWaitsForTheFixAndGoesOnceWithTheCards() async {
        for held in [nil, place(accuracy: 900, age: 90)] {
            let fake = FakePlace(held: held, comes: place(300), after: .milliseconds(300))
            let app = await launched(from: Locator(standIn: fake, longestS: 2))
            await until { app.plan != nil }
            try? await Task.sleep(for: .milliseconds(100))
            #expect(app.finding && FakeServer.latitudes("/api/me/day") == [])
            await until { app.day != nil && !app.finding }
            #expect(FakeServer.latitudes("/api/me/next").count == 2)
            #expect(FakeServer.latitudes("/api/me/next").last == sent(300))
            #expect(FakeServer.latitudes("/api/me/day") == [sent(300)])
            quit(app)
        }
    }

    @MainActor @Test func aFixFoundByALaterPollBringsTheDayToTheCardsPlaceOnce() async {
        let fake = FakePlace()
        let (app, asked) = await nexts(fake)
        defer { quit(app) }
        #expect(asked == [nil] && FakeServer.latitudes("/api/me/day") == [nil])
        fake.comes = place(300)
        for _ in 0..<2 {
            await app.refresh(waiting: false)
            try? await Task.sleep(for: .milliseconds(100))
        }
        #expect(FakeServer.latitudes("/api/me/next") == [nil, sent(300), sent(300)])
        #expect(FakeServer.latitudes("/api/me/day") == [nil, sent(300)])
    }

    @MainActor @Test(arguments: [("class", Target.plan), ("place:mrt", .place(key: "mrt"))])
    func choosingABusSaysWhereYouAre(_ trip: String, _ target: Target) async {
        let (app, _) = await nexts(FakePlace(held: place(age: 30)))
        defer { quit(app) }
        FakeServer.answer("/api/me/step", from: sent(0), with: card("CHOSEN"))
        app.target = target
        app.choose(nil, trip: trip)
        await until(within: 5) { !app.signalling }
        #expect(app.answers[target]?.label == "CHOSEN")
        #expect(FakeServer.latitudes("/api/me/step") == [sent(0)])
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0), sent(0)])
    }

    @MainActor @Test func aDayAskedFromTheOldPlaceNeverReplacesTheNewOne() async {
        let fake = FakePlace(held: place(age: 90), comes: place(300), after: .milliseconds(200))
        let app = await launched(holding: ["/api/me/day"], from: Locator(standIn: fake, longestS: 2))
        defer { quit(app) }
        await until { FakeServer.latitudes("/api/me/day").count == 2 }
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0), sent(300)])
        FakeServer.release("/api/me/day")
        await until { app.day != nil }
        FakeServer.releaseFirst("/api/me/day", saying: #"{"date":"2000-01-01","items":[]}"#)
        try? await Task.sleep(for: .milliseconds(100))
        #expect(app.day != nil && app.day?.date != "2000-01-01")
    }

    private func list(_ note: String) -> String {
        #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[],"note":"\#(note)"}"#
    }

    @MainActor private func listsPerPlace(cardFailsAt lat: String) {
        FakeServer.answer("/api/me/next", from: lat, status: 503, with: #"{"error":"x"}"#)
        FakeServer.answer("/api/me/day", from: lat, with: list("there"))
        for before in [nil, sent(0)] { FakeServer.answer("/api/me/day", from: before, with: list("here")) }
    }

    @MainActor @Test(arguments: [nil, place(age: 90)]) func aListWhoseCardFailsIsNotShownUnderTheOldCard(_ held: CLLocation?) async {
        let app = await launched(
            holding: ["/api/me/next"], from: Locator(standIn: FakePlace(held: held, comes: place(300)), longestS: 2))
        defer { quit(app) }
        listsPerPlace(cardFailsAt: sent(300))
        FakeServer.release("/api/me/next")
        await until { FakeServer.latitudes("/api/me/next").count == 2 && !app.finding }
        await until { app.day != nil }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.plan != nil && app.day?.note == "here")
        FakeServer.answer("/api/me/next", from: sent(300), with: FakeServer.replies["/api/me/next"]!)
        await app.refresh()
        await until { app.day?.note == "there" }
    }

    private func card(_ name: String) -> String { #"{"label":"\#(name)","mode":"trip","places":[]}"# }

    @MainActor private func cardsAndLists() {
        FakeServer.answer("/api/me/next", from: sent(0), with: card("here"))
        FakeServer.answer("/api/me/next", from: sent(300), with: card("there"))
        FakeServer.answer("/api/me/day", from: sent(0), with: list("here"))
        FakeServer.answer("/api/me/day", from: sent(300), with: list("there"))
    }

    @MainActor private func moving(holding: Set<String> = [], after: Duration = .milliseconds(200), kept: Bool = false) -> AppModel {
        #expect(TokenStore.write(FakeServer.token))
        if kept {
            Kept.save(.next, Data(card("kept").utf8), for: FakeServer.token)
            Kept.save(.day, Data(list("kept").utf8), for: FakeServer.token)
        }
        FakeServer.start(holding: holding)
        cardsAndLists()
        let fake = FakePlace(held: place(age: 90), comes: place(300), after: after)
        let app = AppModel(snapshot: true, locator: Locator(standIn: fake, longestS: 2))
        app.paired = true
        if kept { app.showKept() }
        return app
    }

    @MainActor @Test func aCardThatFailsTwiceComesBackWithItsOwnList() async {
        let app = moving(holding: ["/api/me/day"])
        defer { quit(app) }
        FakeServer.answer("/api/me/next", from: sent(300), status: 503, with: #"{"error":"x"}"#)
        await app.refresh()
        await until { FakeServer.latitudes("/api/me/next").count == 2 && !app.loading }
        FakeServer.release("/api/me/day")
        await until { app.today != nil }
        await app.refresh(waiting: false)
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.plan?.label == "here" && app.today?.note == "here")
        FakeServer.answer("/api/me/next", from: sent(300), with: card("there"))
        await app.refresh(waiting: false)
        #expect(app.plan?.label == "there" && app.today?.note == "there")
        try? await Task.sleep(for: .milliseconds(200))
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0), sent(300), sent(0)])
    }

    @MainActor @Test(arguments: [false, true]) func aServerBackAfterYouMovedBringsTheListOfWhereYouAre(_ kept: Bool) async {
        let app = moving(holding: ["/api/me/day"], kept: kept)
        defer { quit(app) }
        FakeServer.answer("/api/me/next", from: sent(0), status: 503, with: #"{"error":"x"}"#)
        await app.refresh()
        FakeServer.release("/api/me/day")
        try? await Task.sleep(for: .milliseconds(400))
        #expect(app.today?.note == "here")
        FakeServer.hold("/api/me/day")
        await app.refresh(waiting: false)
        #expect(app.plan?.label == "there" && app.today == nil)
        FakeServer.release("/api/me/day")
        await until { app.today != nil }
        await app.refresh(waiting: false)
        #expect(app.today?.note == "there")
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0), sent(300)])
    }

    @MainActor @Test func aMovedCardWhoseListFailsShowsNoListFromBefore() async {
        let app = moving()
        defer { quit(app) }
        FakeServer.answer("/api/me/day", from: sent(300), status: 503, with: #"{"error":"x"}"#)
        await app.refresh()
        await until { app.plan?.label == "there" && !app.finding }
        try? await Task.sleep(for: .milliseconds(300))
        #expect(app.today == nil)
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0), sent(300)])
        FakeServer.answer("/api/me/day", from: sent(300), with: list("there"))
        await app.refresh(waiting: false)
        await until { app.today != nil }
        #expect(app.today?.note == "there")
    }

    @MainActor @Test func aBusChosenAfterYouMovedHidesTheOldListWhenTheNewOneFails() async {
        let fake = FakePlace(held: place(age: 30))
        let app = signedIn(fake, longestS: 2)
        defer { quit(app) }
        cardsAndLists()
        await app.refresh()
        await until { app.today?.note == "here" }
        FakeServer.answer("/api/me/step", from: sent(300), with: card("there"))
        FakeServer.answer("/api/me/day", from: sent(300), status: 503, with: #"{"error":"x"}"#)
        fake.held = place(300)
        app.choose(nil, trip: "class")
        await until(within: 5) { !app.signalling }
        #expect(app.plan?.label == "there" && app.today == nil)
    }

    @MainActor private func signedIn(_ fake: FakePlace, longestS: TimeInterval) -> AppModel {
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        let app = AppModel(snapshot: true, locator: Locator(standIn: fake, longestS: longestS))
        app.paired = true
        return app
    }

    @MainActor @Test func aListThatFailsIsNotAskedForAgainWhenTheFixComes() async {
        let still = signedIn(FakePlace(held: place(age: 90), comes: place(20), after: .milliseconds(200)), longestS: 2)
        defer { quit(still) }
        cardsAndLists()
        FakeServer.answer("/api/me/day", from: sent(0), status: 503, with: "{}")
        await still.refresh()
        await until { !still.finding && !still.loading }
        try? await Task.sleep(for: .milliseconds(400))
        #expect(FakeServer.latitudes("/api/me/day") == [sent(0)])
    }

    @MainActor @Test func aRefreshWaitingForAPlaceDrawsNothingForTheNextAccount() async throws {
        let slow = FakePlace(comes: place(), after: .milliseconds(300))
        let app = signedIn(slow, longestS: 2)
        defer { quit(app) }
        let waiting = Task { await app.refresh(waiting: false) }
        await until { slow.asked == 1 }
        try Data((FakeServer.token + "-b").utf8).write(to: TokenStore.fileURL, options: .atomic)
        app.signal(CardAction(id: "away", label: "", trip: "t"))
        #expect(app.session == 1)
        _ = await waiting.value
        await until { app.plan != nil && app.day != nil }
        #expect(FakeServer.senders("/api/me/next").allSatisfy { $0 == FakeServer.token + "-b" })
        #expect(FakeServer.senders("/api/me/day").allSatisfy { $0 == FakeServer.token + "-b" })
    }

    @MainActor @Test func anAccountNoticedWhileTheLoopWaitsForAPlaceGetsItsCardAtOnce() async throws {
        let slow = FakePlace(comes: place(), after: .seconds(20))
        let app = signedIn(slow, longestS: 20)
        defer { quit(app) }
        app.start(waiting: false)
        await until { slow.asked == 1 }
        try Data((FakeServer.token + "-b").utf8).write(to: TokenStore.fileURL, options: .atomic)
        await app.setupDone()
        await until(within: 3) { app.plan != nil }
        #expect(app.plan != nil && app.session == 1)
        #expect(FakeServer.senders("/api/me/next") == [FakeServer.token + "-b"])
    }

    @MainActor @Test(arguments: [true, false]) func aButtonWhoseListFailsLeavesTheListAndUndo(_ removes: Bool) async throws {
        let app = signedIn(FakePlace(held: place()), longestS: 0.2)
        defer { quit(app) }
        cardsAndLists()
        let row = #"{"kind":"class","key":"k","label":"L","title":"L","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        FakeServer.answer(
            "/api/me/day", from: sent(0), with: #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(row)],"note":"L"}"#)
        FakeServer.answer("/api/me/day", from: nil, status: 503, with: "{}")
        await app.refresh()
        await until { app.today != nil }
        for _ in 0..<2 {
            let before = FakeServer.latitudes("/api/me/day").count
            if removes, let item = app.day?.items.first {
                app.removeFromToday(item)
            } else {
                app.signal(CardAction(id: "away", label: "", trip: "t"))
            }
            await until { FakeServer.latitudes("/api/me/day").count > before && !app.signalling }
            try await Task.sleep(for: .milliseconds(100))
            #expect(app.today?.note == "L")
            #expect((app.removed != nil) == removes)
        }
    }

    @MainActor @Test func aNewerListFromTheSamePlaceIsShownWhenItsCardFails() async throws {
        let app = signedIn(FakePlace(held: place()), longestS: 0.2)
        defer { quit(app) }
        cardsAndLists()
        FakeServer.answer("/api/me/day", from: nil, status: 503, with: "{}")
        await app.refresh()
        await until { app.today?.note == "here" }
        app.signal(CardAction(id: "away", label: "", trip: "t"))
        await until { FakeServer.latitudes("/api/me/day") == [sent(0), nil] && !app.signalling }
        FakeServer.answer("/api/me/next", from: sent(0), status: 503, with: "{}")
        FakeServer.answer("/api/me/day", from: sent(0), with: list("newer"))
        app.dayFetched = nil
        await app.refresh()
        await until(within: 5) { app.today?.note == "newer" }
        #expect(app.error != nil)
    }

    @MainActor @Test func aListIsNotLeftUnderACardAskedForWithNoPlace() async {
        let at = FakePlace(held: place(300))
        let app = signedIn(at, longestS: 0.2)
        defer { quit(app) }
        cardsAndLists()
        FakeServer.answer("/api/me/next", from: nil, with: card("home"))
        FakeServer.answer("/api/me/day", from: nil, status: 503, with: "{}")
        await app.refresh()
        await until { app.today?.note == "there" }
        at.status = .denied
        at.held = nil
        app.dayFetched = Date().addingTimeInterval(-3_700)
        for _ in 0..<2 {
            await app.refresh()
            try? await Task.sleep(for: .milliseconds(200))
            #expect(app.plan?.label == "home" && app.today == nil)
        }
    }

    @MainActor @Test(arguments: [true, false]) func theKeptListStaysWhenTheServerComesBackAndLocationIsNeverOn(_ slow: Bool) async {
        let off = FakePlace()
        off.status = .denied
        let app = signedIn(off, longestS: 0.2)
        defer { quit(app) }
        Kept.save(.next, Data(card("home").utf8), for: FakeServer.token)
        Kept.save(.day, Data(list("kept").utf8), for: FakeServer.token)
        FakeServer.answer("/api/me/next", from: nil, status: 503, with: "{}")
        FakeServer.answer("/api/me/day", from: nil, status: 503, with: "{}")
        app.showKept()
        await app.refresh()
        #expect(app.answerError != nil && app.today?.note == "kept")
        FakeServer.answer("/api/me/next", from: nil, with: card("home"))
        if slow { FakeServer.hold("/api/me/day") }
        await app.refresh()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.answerError == nil && app.plan?.label == "home" && app.today?.note == "kept")
    }

    @MainActor @Test func aListFromElsewhereGoesWhenTheOneForACardWithNoPlaceFails() async {
        let at = FakePlace(held: place(300))
        let app = signedIn(at, longestS: 0.2)
        defer { quit(app) }
        cardsAndLists()
        FakeServer.answer("/api/me/next", from: nil, with: card("home"))
        await app.refresh()
        await until { app.today?.note == "there" }
        at.status = .denied
        at.held = nil
        await app.refresh()
        #expect(app.plan?.label == "home" && app.today?.note == "there")
        FakeServer.answer("/api/me/next", from: nil, status: 503, with: "{}")
        FakeServer.answer("/api/me/day", from: nil, status: 503, with: "{}")
        app.dayFetched = Date().addingTimeInterval(-3_700)
        await app.refresh()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.plan?.label == "home" && app.today == nil)
    }

    @MainActor @Test func aListThatKeepsFailingIsAskedForLessAndLessOften() async {
        let app = moving()
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        for lat in [sent(0), sent(300)] { FakeServer.answer("/api/me/day", from: lat, status: 503, with: "{}") }
        let asked = { FakeServer.latitudes("/api/me/day").count }
        let poll = { (total: Int) in
            await app.refresh(waiting: false)
            await until(within: 5) { asked() >= total }
            try? await Task.sleep(for: .milliseconds(100))
        }
        await poll(1)
        #expect(asked() == 1)
        await poll(2)
        #expect(asked() == 2)
        for (age, more) in [(0.0, 0), (55, 0), (61, 1), (61, 0), (115, 0), (121, 1), (121, 1)] {
            app.dayFetched = Date().addingTimeInterval(-age)
            let before = asked()
            await poll(before + more)
            #expect(asked() == before + more, "\(age) s after \(before)")
        }
    }

    @MainActor @Test func aListThatFailsLeavesTheKeptOne() async {
        let app = moving(kept: true)
        defer { quit(app) }
        FakeServer.answer("/api/me/day", from: sent(300), status: 503, with: "{}")
        await app.refresh(waiting: false)
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.plan?.label == "there" && app.today?.note == "kept")
    }

    @MainActor @Test func aPollsListWaitsForTheCardOfItsPlaceAndIsNotAskedForTwice() async {
        let fake = FakePlace(held: place(age: 130))
        let (app, _) = await nexts(fake)
        defer { quit(app) }
        app.popoverOpen = true
        await until { !app.loading }
        listsPerPlace(cardFailsAt: sent(300))
        app.stop()
        app.dayFetched = nil
        fake.comes = place(300)
        await app.refresh(waiting: false)
        await until { FakeServer.latitudes("/api/me/day").last == sent(300) }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.error != nil && app.day != nil && app.day?.note != "there")
        FakeServer.answer("/api/me/next", from: sent(300), with: FakeServer.replies["/api/me/next"]!)
        await app.refresh(waiting: false)
        await until { app.day?.note == "there" }
        #expect(FakeServer.latitudes("/api/me/day").filter { $0 == sent(300) }.count == 1)
    }

    @MainActor @Test func aFavouritesNewPlaceLeavesTheListWithThePlansCard() async {
        let fake = FakePlace(held: place(age: 90))
        let (app, _) = await nexts(fake)
        defer { quit(app) }
        app.popoverOpen = true
        await until { !app.loading }
        fake.comes = place(300)
        app.dayFetched = nil
        app.select(.place(key: "mrt"))
        await until { FakeServer.latitudes("/api/me/next").last == sent(300) && !app.finding }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(Set(FakeServer.latitudes("/api/me/day")) == [sent(0)])
    }

    @MainActor @Test func aPollWaitsForTheFixAndSendsOneRequest() async {
        let fake = FakePlace(held: place(age: 130))
        let (app, _) = await nexts(fake)
        defer { quit(app) }
        app.popoverOpen = true
        try? await Task.sleep(for: .milliseconds(200))
        let before = FakeServer.latitudes("/api/me/next").count
        fake.comes = place(300)
        await app.refresh(waiting: false)
        try? await Task.sleep(for: .milliseconds(400))
        #expect(Array(FakeServer.latitudes("/api/me/next").dropFirst(before)) == [sent(300)])
    }

    @MainActor @Test func openingThePopoverEndsAPollsWaitForAFix() async {
        let fake = FakePlace()
        let app = await launched(from: Locator(standIn: fake, longestS: 600))
        defer { quit(app) }
        await until { app.plan != nil && !app.loading && fake.asked == 1 }
        app.start()
        await until { fake.asked == 2 }
        #expect(FakeServer.latitudes("/api/me/next").count == 1)
        app.popoverOpen = true
        await until { FakeServer.latitudes("/api/me/next").count == 2 }
        #expect(FakeServer.latitudes("/api/me/next").count == 2)
        #expect(app.finding)
    }

    @MainActor private func pollWaitingForAFix(_ fake: FakePlace) async -> AppModel {
        let app = signedIn(fake, longestS: 600)
        app.start(waiting: false)
        await until { fake.asked == 1 }
        #expect(FakeServer.latitudes("/api/me/next") == [])
        return app
    }

    @MainActor @Test func openingThePopoverDuringAPollGoesWithThePlaceMacOSHolds() async {
        let app = await pollWaitingForAFix(FakePlace(held: place(300, age: 5)))
        defer { quit(app) }
        app.popoverOpen = true
        await until { app.plan != nil }
        #expect(FakeServer.latitudes("/api/me/next") == [sent(300)])
    }

    @MainActor @Test func aPollCutShortWithThePopoverClosedLeavesThatPlaceAlone() async {
        let fake = FakePlace(held: place(300, age: 5))
        let app = signedIn(fake, longestS: 600)
        defer { quit(app) }
        let save = Task { await app.refresh(waiting: false) }
        await until { fake.asked == 1 }
        app.start(waiting: false)
        _ = await save.value
        #expect(FakeServer.latitudes("/api/me/next") == [nil])
    }

    @MainActor @Test func aPollWhoseNewFixFailsSendsNoPlaceOverTenMinutesOld() async {
        let fake = FakePlace(comes: place(age: 7_200))
        let locator = Locator(standIn: fake, longestS: 2)
        #expect(await locator.current(maxAge: Here.knownS) != nil)
        fake.comes = nil
        #expect(await locator.current(maxAge: Here.knownS) == nil)
        fake.comes = place(age: 300)
        let recent = await locator.current(maxAge: Here.knownS)
        fake.comes = nil
        #expect(await locator.current(maxAge: 120) === recent)
    }

    @MainActor @Test func theNearestStopAsksAgainOnceAGoodPlaceIsTooOldToTellStopsApart() async {
        let fake = FakePlace(comes: place(accuracy: 100, age: 85))
        let locator = Locator(standIn: fake, longestS: 0.3)
        let app = AppModel(snapshot: true, locator: locator)
        let old = await locator.newFix()
        #expect(Here(old).rough && fake.asked == 1)
        fake.comes = place(20, accuracy: 100)
        #expect(await app.placeToPickAStop() === fake.comes)
        #expect(fake.asked == 2)
        #expect(await app.placeToPickAStop() === fake.comes)
        #expect(fake.asked == 2)
    }

    @MainActor @Test func theNearestStopAsksOnceWhenNoBetterPlaceComes() async {
        let fake = FakePlace(comes: place(accuracy: 100, age: 85))
        let locator = Locator(standIn: fake, longestS: 0.3)
        let app = AppModel(snapshot: true, locator: locator)
        let old = await locator.newFix()
        fake.comes = nil
        #expect(await app.placeToPickAStop() === old)
        #expect(fake.asked == 2)
    }

    @MainActor @Test func aMapOpenWhereTheMacIsOnlyRoughlyPlacedAsksOnceAndEachPressAsksOnce() async {
        let fake = FakePlace(comes: place(accuracy: 500))
        let app = AppModel(snapshot: true, locator: Locator(standIn: fake, longestS: 0.3))
        let map = MapModel()
        for _ in 1...5 { await map.locate(app) }
        #expect(map.me == nil && fake.asked == 1)
        for press in 1...2 {
            #expect(await app.placeToPickAStop() === fake.comes)
            #expect(fake.asked == 1 + press)
        }
        await map.locate(app)
        #expect(fake.asked == 3)
    }

    @MainActor @Test func choosingAChipDropsTheSecondRequest() async {
        let fake = FakePlace(comes: place(), after: .milliseconds(300))
        let app = await launched(from: Locator(standIn: fake, longestS: 2))
        defer { quit(app) }
        await until { app.plan != nil && !app.loading }
        fake.comes = nil
        app.select(.place(key: "mrt"))
        try? await Task.sleep(for: .milliseconds(600))
        #expect(FakeServer.latitudes("/api/me/next") == [nil, nil])
    }

    @MainActor @Test func nearbyWaitsAMomentForAFixThenAsksWithoutOne() async {
        let app = await launched(from: Locator(standIn: FakePlace(), longestS: 0.6, nearbyS: 0.2))
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil }
        app.popoverOpen = true
        app.selectNearby()
        try? await Task.sleep(for: .milliseconds(100))
        #expect(app.finding)
        #expect(FakeServer.latitudes("/api/me/nearby") == [])
        await until { app.nearby != nil }
        #expect(FakeServer.latitudes("/api/me/nearby") == [nil])
        await until { !app.finding }
        #expect(FakeServer.latitudes("/api/me/nearby") == [nil])
    }

    @MainActor @Test func nearbyAsksOnceMoreWhenTheFixComesLater() async {
        let fake = FakePlace()
        let app = await launched(from: Locator(standIn: fake, longestS: 1, nearbyS: 0.1))
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil && !app.finding }
        fake.comes = place()
        fake.after = .milliseconds(400)
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil }
        await until { !app.finding }
        #expect(FakeServer.latitudes("/api/me/nearby") == [nil, sent(0)])
    }

    @MainActor @Test func nearbyLeavesOutAFixThatOnlyGrewOldButSendsACoarseOne() async {
        for (held, sends) in [(place(age: 300), nil), (place(accuracy: 900), sent(0))] as [(CLLocation, String?)] {
            let app = await launched(from: Locator(standIn: FakePlace(held: held), longestS: 0.3, nearbyS: 0.1))
            await until { app.plan != nil && !app.finding }
            #expect(FakeServer.latitudes("/api/me/next").first == sent(0), "Now asks as before")
            app.popoverOpen = true
            app.selectNearby()
            await until { app.nearby != nil }
            #expect(FakeServer.latitudes("/api/me/nearby") == [sends])
            quit(app)
        }
    }

    @MainActor @Test func aFirstCoarseFixThatComesLateIsSentByTheNextRefresh() async {
        let fake = FakePlace()
        fake.status = .denied
        let app = await launched(from: Locator(standIn: fake, longestS: 10, nearbyS: 0.1))
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil && !app.finding }
        fake.status = .authorizedAlways
        fake.comes = place(accuracy: 900)
        fake.isHeldBack = true
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil }
        fake.isHeldBack = false
        await until { !app.finding }
        #expect(FakeServer.latitudes("/api/me/nearby") == [nil], "not asked again for it")
        fake.comes = nil
        await app.refresh(waiting: false)
        #expect(FakeServer.latitudes("/api/me/nearby") == [nil, sent(0)])
    }

    @MainActor @Test func theHomeLabelStaysUntilTheStopsForThePlaceArrive() async throws {
        let goldens = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../fixtures/answers").standardized
        let golden = { (name: String) in try String(contentsOf: goldens.appendingPathComponent(name), encoding: .utf8) }
        let fake = FakePlace()
        fake.status = .denied
        let app = await launched(from: Locator(standIn: fake, longestS: 10, nearbyS: 10))
        defer { quit(app) }
        FakeServer.answer("/api/me/nearby", from: nil, with: try golden("nearby-home.json"))
        FakeServer.answer("/api/me/nearby", from: sent(0), with: try golden("nearby-list.json"))
        await until { app.plan != nil && app.day != nil && !app.finding }
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil && !app.finding }
        #expect(app.nearHome?.text == "Near home · PGP")
        #expect(app.nearHome?.spoken == "Near home, PGP. Location unavailable")
        #expect(app.nearby?.map(\.walkS) == [nil, nil])
        let title = { Header(model: app).lines(nil, resting: false, offline: nil, now: Date()).big }
        #expect(title() == "Departures near home")
        fake.status = .authorizedAlways
        fake.comes = place()
        FakeServer.hold("/api/me/nearby")
        let asked = FakeServer.latitudes("/api/me/nearby").count
        Task { await app.refresh() }
        await until { FakeServer.latitudes("/api/me/nearby").count > asked }
        #expect(FakeServer.latitudes("/api/me/nearby").last == sent(0))
        #expect(app.nearHome != nil, "a fix alone does not clear the label")
        FakeServer.release("/api/me/nearby")
        await until { app.nearHome == nil }
        #expect(app.nearby?.map(\.walkS) == [235, 300])
        #expect(title() == "Departures near you")
    }

    @MainActor @Test func liveStopsWithoutAnOriginClaimNoWalk() async {
        let app = await launched(from: Locator(standIn: FakePlace(), longestS: 0.5, nearbyS: 0.1))
        defer { quit(app) }
        FakeServer.answer(
            "/api/me/nearby", from: nil, with: #"{"stops":[{"stop":{"code":"PGP","name":"PGP"},"walkS":235,"available":true,"board":[]}]}"#)
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil && !app.finding }
        #expect(app.nearHome == nil)
        #expect(app.nearby?.map(\.walkS) == [nil])
    }

    @MainActor @Test func nearbyWithAFixInTimeAsksOnce() async {
        let fake = FakePlace()
        let app = await launched(from: Locator(standIn: fake, longestS: 0.5, nearbyS: 0.3))
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil && !app.finding }
        fake.comes = place()
        app.popoverOpen = true
        app.selectNearby()
        await until { app.nearby != nil && !app.finding }
        try? await Task.sleep(for: .milliseconds(300))
        #expect(FakeServer.latitudes("/api/me/nearby") == [sent(0)])
    }

    @MainActor @Test func choosingNearbyAgainWhileItWaitsForAFixStillAsks() async {
        let app = await launched(from: Locator(standIn: FakePlace(), longestS: 0.6, nearbyS: 0.3))
        defer { quit(app) }
        await until { app.plan != nil && app.day != nil && !app.finding }
        app.popoverOpen = true
        app.selectNearby()
        try? await Task.sleep(for: .milliseconds(100))
        app.selectNearby()
        await until { app.nearby != nil }
    }
}

@MainActor @Test func aPollKeepsToThePlaceTheAppLastUsedThoughMacOSHasANewerOne() async {
    let found = FakePlace(comes: place(age: 300))
    let afterAFix = Locator(standIn: found, longestS: 0.2)
    _ = await afterAFix.newFix()
    found.held = place(20)
    #expect(await afterAFix.current(maxAge: Here.knownS) === found.comes)

    let held = FakePlace(held: place(age: 300))
    let first = held.held
    let afterALaunch = Locator(standIn: held, longestS: 0.2)
    #expect(afterALaunch.useKnown() === first)
    held.held = place(20)
    #expect(await afterALaunch.current(maxAge: Here.knownS) === first)
}

@MainActor @Test func aPollWithNoPlaceOfItsOwnAsksForAFixAndNeverTakesMacOSsLast() async {
    let fake = FakePlace(held: place(20))
    let locator = Locator(standIn: fake, longestS: 0.1)
    #expect(await locator.current(maxAge: Here.knownS) == nil)
    fake.comes = place()
    #expect(await locator.current(maxAge: Here.knownS) === fake.comes)
}
