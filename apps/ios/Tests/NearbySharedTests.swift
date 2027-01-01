import XCTest

@testable import Terminus

private let nearby = "GET /api/me/nearby"
private let token = "nearby-token"

@MainActor final class NearbySharedTests: XCTestCase {
    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start([nearby: .init(body: #"{"origin":{"kind":"here"},"stops":[]}"#)])
        TokenStore.save(token)
        NearbyShared.forget()
        WidgetStore.forgetLocation()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        FakeServer.release(nearby)
        NearbyShared.forget()
        await FakeServer.signOut()
    }

    private func asks() -> Int { FakeServer.asked(nearby).count }

    private func stand(acc: Double = 10) { WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: acc, at: Date()) }

    func testWidgetsAskingAtOnceShareOneRequest() async {
        stand()
        FakeServer.hold(nearby)
        let tap = Task { await NearbyShared.refresh(tapped: true) }
        await FakeServer.until("the board is asked for") { FakeServer.waiting(nearby) > 0 }
        let others = (0..<3).map { _ in Task { await NearbyShared.refreshIfDue() } }
        await FakeServer.whileHeld()
        FakeServer.release(nearby)
        _ = await tap.value
        for t in others { await t.value }
        XCTAssertEqual(asks(), 1)
        XCTAssertNotNil(NearbyShared.stops())
    }

    func testALateBoardWithoutAPlaceDoesNotReplaceOneWithIt() async {
        FakeServer.hold(nearby)
        let before = Task { await NearbyShared.refresh(tapped: false) }
        await FakeServer.until("asked without a place") { FakeServer.waiting(nearby) == 1 }
        stand()
        let after = Task { await NearbyShared.refresh(tapped: false) }
        await FakeServer.until("asked with one") { FakeServer.waiting(nearby) == 2 }
        FakeServer.release(nearby, nth: 1)
        _ = await after.value
        FakeServer.release(nearby)
        _ = await before.value
        XCTAssertTrue(NearbyShared.placed)
    }

    func testAWidgetListingFromAnOldPlaceSaysSo() async throws {
        let anHourAgo = Date(timeIntervalSinceNow: -3_600)
        WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10, at: anHourAgo, savedAt: anHourAgo)
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(NearbyShared.board()?.origin, .lastPlace)
        stand()
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(NearbyShared.board()?.origin, .here)
        let home = try String(contentsOf: fixtures.appendingPathComponent("answers/nearby-home.json"), encoding: .utf8)
        FakeServer.reply(nearby, .init(body: home))
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(NearbyShared.board()?.origin.label, "Near home")
    }

    private func golden(_ name: String) throws -> String {
        try String(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"), encoding: .utf8)
    }

    func testALateWidgetReplyDoesNotReplaceANewerBoardFromTheApp() async throws {
        FakeServer.hold(nearby)
        let widget = Task { await NearbyShared.refresh(tapped: true) }
        await FakeServer.until("the widget has asked") { FakeServer.waiting(nearby) == 1 }
        TripSync.nearbyFetched(Data(try golden("nearby-list").utf8), token: token, placed: true, asked: Date())
        FakeServer.reply(nearby, .init(body: try golden("nearby-home")))
        FakeServer.release(nearby)
        _ = await widget.value
        XCTAssertEqual(NearbyShared.board()?.origin, .here)
        XCTAssertTrue(NearbyShared.placed)
        XCTAssertNil(NearbyShared.error)
    }

    func testALaterAskReplacesTheBoardTheAppKept() async throws {
        TripSync.nearbyFetched(Data(try golden("nearby-list").utf8), token: token, placed: true, asked: Date())
        FakeServer.reply(nearby, .init(body: try golden("nearby-home")))
        await NearbyShared.refresh(tapped: true)
        XCTAssertEqual(NearbyShared.board()?.origin.label, "Near home")
    }

    func testAClockSetBackDoesNotBlockNewBoards() throws {
        let board = Data(try golden("nearby-list").utf8)
        NearbyShared.keep(board, sentWith: token, placed: true, asked: Date(timeIntervalSinceNow: 3_600))
        XCTAssertTrue(NearbyShared.keep(board, sentWith: token, placed: true, asked: Date()))
    }

    func testABoardKeptWithoutItsOriginClaimsNoPlace() throws {
        var old = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try golden("nearby-list").utf8)) as? [String: Any])
        old["origin"] = nil
        NearbyShared.keep(try JSONSerialization.data(withJSONObject: old), sentWith: token, placed: true, asked: Date())
        XCTAssertEqual(NearbyShared.board()?.origin, .unknown)
        XCTAssertNil(NearbyShared.board()?.origin.label)
    }

    func testWithNoHomeAWidgetSaysWhatIsWrongWithTheLocation() async {
        defer { WidgetStore.hasOnlyApproximate = false }
        FakeServer.reply(nearby, .init(status: 400, body: #"{"error":"no"}"#))
        let (off, rough) = ("Turn on location, or set a home", "Set a home. Location is approximate")
        WidgetStore.hasOnlyApproximate = false
        var said = await NearbyShared.refresh(tapped: true)
        XCTAssertEqual(said, off)
        WidgetStore.hasOnlyApproximate = true
        said = await NearbyShared.refresh(tapped: true)
        XCTAssertEqual(said, rough)
        WidgetStore.hasOnlyApproximate = false
        stand(acc: 3_000)
        said = await NearbyShared.refresh(tapped: true)
        XCTAssertEqual(said, rough)
    }

    func testAFixThatWasOldWhenKeptIsLeftOutNotCalledApproximate() async {
        let now = Date()
        WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: 10 + 300 * 1.3, at: now.addingTimeInterval(-300), savedAt: now)
        XCTAssertNil(WidgetStore.nearbyLocation)
        XCTAssertNotNil(WidgetStore.location, "Now asks as before")
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(latitudes(sentTo: nearby).last, .some(nil))
        stand(acc: 3_000)
        XCTAssertNotNil(WidgetStore.nearbyLocation, "coarse in itself")
    }

    func testAChipAsksNothingWithinAMinuteOfTheLastBoardAndATapDoes() async {
        stand()
        await WidgetStore.choose(.nearby, slot: "next.large")
        XCTAssertEqual(asks(), 1)
        await WidgetStore.choose(.nearby, slot: "places.medium")
        XCTAssertEqual(asks(), 1)
        await WidgetStore.fetch(slot: "next.large", tapped: true)
        XCTAssertEqual(asks(), 2)
    }

    func testAFailedBoardIsNotAskedForAgainWithinAMinuteUnlessTapped() async {
        FakeServer.reply(nearby, .init(status: 400, body: #"{"error":"no"}"#))
        await WidgetStore.choose(.nearby, slot: "next.large")
        await WidgetStore.choose(.nearby, slot: "places.medium")
        XCTAssertEqual(asks(), 1)
        XCTAssertNotNil(WidgetStore.slot("next.large").error)
        XCTAssertEqual(WidgetStore.slot("places.medium").error, WidgetStore.slot("next.large").error)
        await WidgetStore.fetch(slot: "next.large", tapped: true)
        XCTAssertEqual(asks(), 2)
        stand()
        await WidgetStore.fetch(slot: "places.medium")
        XCTAssertEqual(asks(), 3, "a location is news")
    }

    func testAPlaceTooRoughForTheServerIsNoPlace() async {
        stand(acc: 201)
        await NearbyShared.refresh(tapped: false)
        XCTAssertFalse(NearbyShared.placed)
        stand(acc: 200)
        await NearbyShared.refresh(tapped: false)
        XCTAssertTrue(NearbyShared.placed)
    }

    func testABoardKnowsWhetherItWasAskedForWithAPlace() async {
        await NearbyShared.refresh(tapped: false)
        XCTAssertNotNil(NearbyShared.stops())
        XCTAssertFalse(NearbyShared.placed)
        stand()
        await NearbyShared.refresh(tapped: false)
        XCTAssertTrue(NearbyShared.placed)
        NearbyShared.forget()
        XCTAssertFalse(NearbyShared.placed)
    }

    private let slot = "places.medium"

    private func offline(_ isOffline: Bool) { FakeServer.fail(nearby, isOffline ? .notConnectedToInternet : nil) }

    private func theAppKeepsABoard() throws {
        TripSync.nearbyFetched(Data(try golden("nearby-list").utf8), token: token, placed: true, asked: Date())
    }

    func testAWarningOnACombinedWidgetGoesOnceTheAppKeepsANewerBoard() async throws {
        defer { offline(false) }
        await WidgetStore.choose(.nearby, slot: slot)
        offline(true)
        await WidgetStore.fetch(slot: slot, tapped: true)
        WidgetStore.swap(from: "UTOWN", to: "UTOWN-OPP", slot: slot)
        XCTAssertEqual(WidgetStore.slot(slot).error, L("Offline"), "the board it failed to replace is still shown")
        try theAppKeepsABoard()
        XCTAssertNil(WidgetStore.slot(slot).error)
        await WidgetStore.choose(.nearby, slot: "places.large")
        XCTAssertNil(WidgetStore.slot("places.large").error, "nor does another widget repeat it")
    }

    private func boardIsDue() {
        Shared.defaults.set(Date(timeIntervalSinceNow: -2 * NearbyShared.refetch), forKey: "nearby.at")
    }

    func testARefreshThatFailsAfterTheAppKeptABoardWarnsOfNothing() async throws {
        defer { offline(false) }
        await WidgetStore.choose(.nearby, slot: slot)
        FakeServer.hold(nearby)
        let combined = Task { await WidgetStore.fetch(slot: slot, tapped: true) }
        let own = Task { await NearbyShared.refresh(tapped: true) }
        await FakeServer.until("the widgets have asked") { FakeServer.waiting(nearby) > 0 }
        try theAppKeepsABoard()
        offline(true)
        FakeServer.release(nearby)
        await combined.value
        _ = await own.value
        XCTAssertNil(WidgetStore.slot(slot).error)
        XCTAssertNil(NearbyShared.error)
    }

    func testTheOtherWidgetsRedrawWhenAWarningComesOrGoes() async {
        defer { offline(false) }
        await WidgetStore.choose(.nearby, slot: slot)
        let kinds = Mutex<[String]>([])
        let real = WidgetReload.reload
        WidgetReload.reload = { kind in kinds.withLock { $0.append(kind) } }
        defer { WidgetReload.reload = real }
        func redrawn() -> [String] {
            kinds.withLock { kinds in
                let seen = kinds
                kinds = []
                return seen
            }
        }
        let all = ["nearby", "next", "places"]
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(redrawn(), [], "nothing was wrong")
        offline(true)
        await NearbyShared.refresh(tapped: true)
        XCTAssertEqual(redrawn(), all)
        offline(false)
        await WidgetStore.fetch(slot: slot, tapped: true)
        XCTAssertNil(NearbyShared.error)
        XCTAssertEqual(redrawn(), all)
        offline(true)
        await WidgetStore.fetch(slot: slot, tapped: true)
        XCTAssertEqual(redrawn(), [], "only that widget shows it")
        WidgetReload.drew("places.systemMedium", slot: slot, warnsOfNearby: true, turn: Date(timeIntervalSinceNow: 300))
        offline(false)
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(redrawn(), ["places"], "only that widget has something to clear")
    }

    private func aLateBoardLands(newerIsTapped: Bool, _ then: (_ board: String?) async -> Void) async {
        NearbyShared.forget()
        WidgetStore.forgetLocation()
        FakeServer.hold(nearby)
        let older = Task { await NearbyShared.refresh(tapped: false) }
        await FakeServer.until("asked") { FakeServer.waiting(nearby) == 1 }
        stand()
        let newer = Task { await NearbyShared.refresh(tapped: newerIsTapped) }
        await FakeServer.until("asked again") { FakeServer.waiting(nearby) == 2 }
        offline(true)
        FakeServer.release(nearby, nth: 1)
        _ = await newer.value
        for (widget, slot) in [("nearby.systemSmall", "nearby.small"), ("next.systemLarge", "next.large")] {
            WidgetReload.drew(widget, slot: slot, warnsOfNearby: slot == "nearby.small", turn: lateTurn)
        }
        offline(false)
        FakeServer.reply(nearby, .init(body: #"{"stops":[{"stop":{"code":"LATE","name":"Late"},"board":[]}]}"#))
        let kinds = Mutex<[String]>([])
        let real = WidgetReload.reload
        WidgetReload.reload = { kind in kinds.withLock { $0.append(kind) } }
        defer { WidgetReload.reload = real }
        FakeServer.forget()
        FakeServer.release(nearby)
        _ = await older.value
        XCTAssertEqual(NearbyShared.stops()?.first?.stop.code, "LATE")
        XCTAssertEqual(NearbyShared.error, L("Offline"), "the newest refresh did fail")
        await then(kinds.withLock { $0 }.joined(separator: " "))
        XCTAssertEqual(asks(), 0, "drawing it asks for nothing")
    }

    private lazy var lateTurn = Date(timeIntervalSinceNow: 300)

    func testALateOlderBoardIsDrawnOnceWithoutAskingAgain() async {
        await aLateBoardLands(newerIsTapped: true) { redrawn in
            XCTAssertEqual(redrawn, "nearby next places", "every widget has the failure on it")
            for (widget, slot) in [("nearby.systemSmall", "nearby.small"), ("next.systemLarge", "next.large")] {
                XCTAssertEqual(WidgetReload.turnToKeep(widget, slot: slot), lateTurn, "\(widget) checks at its own turn")
            }
        }
        await aLateBoardLands(newerIsTapped: false) { redrawn in
            XCTAssertEqual(redrawn, "nearby", "only the widget that says it failed")
        }
    }

    private let home = WidgetMode.to(id: "place:home", label: "Home")
    private let others: [(widget: String, slot: String?)] = [("next.small", nil), ("places.medium", "places.medium")]

    private func otherWidgetsAreDue() throws {
        WidgetStore.forget()
        for key in ["widget.nearbyRedrawAt", "widget.tappedAt", "nearby.everyWidgetWarns"] { Shared.defaults.removeObject(forKey: key) }
        FakeServer.reply(FakeServer.next, .init(body: try golden("rest")))
        WidgetStore.keep(try NextAnswer.decode(Data(try golden("class-late").utf8)), at: Date(timeIntervalSinceNow: -3_600))
        var s = WidgetStore.Slot()
        (s.mode, s.label, s.at) = (home.id, home.label, Date())
        WidgetStore.save(s, slot)
    }

    private func checks(at now: Date? = nil) async -> Int {
        FakeServer.forget()
        for (widget, slot) in others { await WidgetReload.refreshIfDue(widget: widget, slot: slot, now: now ?? Date()) }
        return FakeServer.asked(FakeServer.next).count
    }

    func testARefreshOfNearbyLeavesTheOtherWidgetsTheirTurnToCheck() async throws {
        defer { offline(false) }
        for (why, isTapped, isOffline) in [
            ("a tap that works", true, false), ("a tap that fails", true, true), ("a recovery", false, false),
        ] {
            try otherWidgetsAreDue()
            NearbyShared.error = isTapped ? nil : L("Offline")
            offline(isOffline)
            await NearbyShared.refresh(tapped: isTapped)
            let due = await checks()
            XCTAssertEqual(due, 2, "\(why): the plan and the place")
            let again = await checks()
            XCTAssertEqual(again, 0, "\(why): both were just checked")
        }
    }

    func testARefreshOfNearbyDoesNotRepeatAnotherWidgetsFailedCheck() async throws {
        defer { FakeServer.fail(FakeServer.next, nil) }
        try otherWidgetsAreDue()
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        let first = await checks()
        XCTAssertGreaterThan(first, 0, "the tap reloads every widget")
        await NearbyShared.refresh(tapped: true)
        let repeated = await checks()
        XCTAssertEqual(repeated, 0, "they failed a moment ago")
        let later = await checks(at: Date(timeIntervalSinceNow: WidgetStore.recent))
        XCTAssertEqual(later, first, "they try again at their next turn")
    }

    private func theServer(isDown: Bool) {
        offline(isDown)
        FakeServer.fail(FakeServer.next, isDown ? .notConnectedToInternet : nil)
    }

    private func tap(othersFirst: Bool) async -> (checked: Int, repeated: Int) {
        WidgetReload.riderTapped()
        if !othersFirst { await NearbyShared.refresh(tapped: true) }
        let checked = await checks()
        if othersFirst { await NearbyShared.refresh(tapped: true) }
        return (checked, await checks())
    }

    func testEachTapOnNearbyLetsTheOtherWidgetsCheckOnce() async throws {
        defer { theServer(isDown: false) }
        for isDown in [false, true] {
            for othersFirst in [true, false] {
                let why = "a second tap that \(isDown ? "fails" : "works"), \(othersFirst ? "others" : "Nearby") first"
                try otherWidgetsAreDue()
                theServer(isDown: true)
                let first = await tap(othersFirst: othersFirst)
                XCTAssertGreaterThan(first.checked, 0, why)
                XCTAssertEqual(first.repeated, 0, why)
                theServer(isDown: isDown)
                let second = await tap(othersFirst: othersFirst)
                XCTAssertEqual(second.checked, 2, "\(why): the plan and the place")
                XCTAssertEqual(second.repeated, 0, why)
            }
        }
    }

    func testACheckStillOutWhenTheRiderTapsAgainIsNotThatTapsCheck() async throws {
        defer { theServer(isDown: false) }
        try otherWidgetsAreDue()
        theServer(isDown: true)
        FakeServer.hold(FakeServer.next)
        WidgetReload.riderTapped()
        let early = Task { await WidgetReload.refreshIfDue(widget: "next.small", slot: nil) }
        await FakeServer.until("the first tap's check is out") { FakeServer.waiting(FakeServer.next) == 1 }
        WidgetReload.riderTapped()
        FakeServer.release(FakeServer.next)
        await early.value
        theServer(isDown: false)
        await NearbyShared.refresh(tapped: true)
        let checked = await checks()
        XCTAssertEqual(checked, 2, "the plan and the place")
    }

    func testWithoutATapNearbyLeavesAFailedCheckToItsNextTurn() async throws {
        defer { theServer(isDown: false) }
        for recovers in [true, false] {
            try otherWidgetsAreDue()
            NearbyShared.error = L("Offline")
            Shared.defaults.set(true, forKey: "nearby.everyWidgetWarns")
            theServer(isDown: true)
            let first = await checks()
            offline(!recovers)
            await NearbyShared.refresh(tapped: false)
            let next = await checks()
            XCTAssertEqual(next, recovers ? 0 : first, recovers ? "the redraw repeats nothing" : "nothing redrew: their own turn")
        }
    }

    func testARefreshNobodyTappedForSaysItFailedUntilOneWorks() async throws {
        defer { offline(false) }
        try theAppKeepsABoard()
        boardIsDue()
        offline(true)
        await NearbyShared.refreshIfDue()
        XCTAssertEqual(NearbyShared.error, L("Offline"))
        XCTAssertNotNil(NearbyShared.stops(), "beside the board it failed to replace")
        XCTAssertEqual(asks(), 1)
        offline(false)
        await NearbyShared.refresh(tapped: false)
        XCTAssertNil(NearbyShared.error)
    }

    func testAFailureNobodyTappedForCostsTheOtherWidgetsNothing() async throws {
        defer { offline(false) }
        try otherWidgetsAreDue()
        try theAppKeepsABoard()
        boardIsDue()
        let kinds = Mutex<[String]>([])
        let real = WidgetReload.reload
        WidgetReload.reload = { kind in kinds.withLock { $0.append(kind) } }
        defer { WidgetReload.reload = real }
        let turn = Date(timeIntervalSinceNow: 300)
        offline(true)
        await NearbyShared.refreshIfDue()
        XCTAssertEqual(kinds.withLock { $0 }, [], "the widget that asked draws it, the others at their own next turn")
        WidgetReload.drew("nearby.systemSmall", slot: "nearby.small", warnsOfNearby: true, turn: turn)
        WidgetReload.drew("nearby.systemMedium", slot: "nearby.medium", warnsOfNearby: false, turn: turn)
        XCTAssertNil(WidgetReload.turnToKeep("nearby.systemSmall", slot: "nearby.small"), "its own turn")
        offline(false)
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(kinds.withLock { $0 }, [], "the only widget that said so has just asked")

        boardIsDue()
        offline(true)
        await NearbyShared.refreshIfDue()
        WidgetReload.drew("next.systemSmall", slot: nil, warnsOfNearby: false, turn: turn)
        WidgetReload.drew("next.systemLarge", slot: "next.large", warnsOfNearby: true, turn: turn)
        offline(false)
        await NearbyShared.refresh(tapped: false)
        XCTAssertEqual(kinds.withLock { $0 }, ["next"], "only the kind that says so")
        for (widget, slot) in [("next.systemSmall", nil), ("next.systemLarge", "next.large")] as [(String, String?)] {
            XCTAssertEqual(WidgetReload.turnToKeep(widget, slot: slot), turn, "\(widget) draws, and checks at its own turn")
            XCTAssertNil(WidgetReload.turnToKeep(widget, slot: slot, now: turn), "\(widget): its turn has come")
        }
        WidgetReload.riderTapped()
        XCTAssertNil(WidgetReload.turnToKeep("next.systemSmall", slot: nil), "a tap lets it check")
        WidgetReload.drew("next.systemLarge", slot: "next.large", warnsOfNearby: false, turn: turn)
        XCTAssertNil(WidgetReload.turnToKeep("next.systemLarge", slot: "next.large"), "the warning has been cleared")
    }

    private let nextWidgets: [(widget: String, slot: String?)] = [("next.systemSmall", nil), ("next.systemLarge", "next.large")]

    private func plan(dueIn minutes: Double) throws -> NextAnswer {
        let due = Date(timeIntervalSinceNow: minutes * 60).addingTimeInterval(ServerClock.skew)
        let json: [String: Any] = ["label": "D2", "detail": "", "quality": "live", "refreshAt": ISO8601DateFormatter().string(from: due)]
        return try NextAnswer.decode(JSONSerialization.data(withJSONObject: json))
    }

    private func draw(_ widget: String, _ slot: String?, warnsOfNearby: Bool) async -> TimeInterval {
        let turn = WidgetReload.turnToKeep(widget, slot: slot)
        if turn == nil { await WidgetReload.refreshIfDue(widget: widget, slot: slot) }
        let next = WidgetReload.planTurn(keeping: turn, plan: WidgetStore.plan()?.0, error: WidgetStore.error)
        WidgetReload.drew(widget, slot: slot, warnsOfNearby: warnsOfNearby, turn: next)
        return next.timeIntervalSinceNow / 60
    }

    private func nextBusWarnsOfNearby(planDueIn minutes: Double) async throws {
        WidgetStore.forget()
        WidgetStore.keep(try plan(dueIn: minutes))
        try theAppKeepsABoard()
        NearbyShared.error = L("Offline")
        for (widget, slot) in nextWidgets {
            let wait = await draw(widget, slot, warnsOfNearby: slot != nil)
            XCTAssertEqual(wait, minutes, accuracy: 0.1)
        }
    }

    func testAPlanSavedBeforeAWarningClearsIsCheckedAtItsOwnTurn() async throws {
        try await nextBusWarnsOfNearby(planDueIn: 240)
        WidgetStore.keep(try plan(dueIn: 7))
        try theAppKeepsABoard()
        WidgetReload.clearNearbyWarnings()
        FakeServer.forget()
        for (widget, slot) in nextWidgets {
            let wait = await draw(widget, slot, warnsOfNearby: false)
            XCTAssertEqual(wait, 7, accuracy: 0.1, "\(widget): not the old plan's 240")
        }
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 0, "the clear itself asks nothing")

        try await nextBusWarnsOfNearby(planDueIn: 7)
        WidgetStore.keep(try plan(dueIn: 240))
        WidgetReload.clearNearbyWarnings()
        let wait = await draw("next.systemSmall", nil, warnsOfNearby: false)
        XCTAssertEqual(wait, 7, accuracy: 0.1, "nor does a clear put a turn off")
    }

    func testAFailedPlanCheckIsTriedAgainSoonAfterAWarningClears() async throws {
        defer { FakeServer.fail(FakeServer.next, nil) }
        try await nextBusWarnsOfNearby(planDueIn: 240)
        FakeServer.fail(FakeServer.next, .notConnectedToInternet)
        _ = await WidgetStore.refreshPlan(force: true)
        XCTAssertEqual(WidgetStore.error, L("Offline"))
        WidgetReload.clearNearbyWarnings()
        for (widget, slot) in nextWidgets {
            let wait = await draw(widget, slot, warnsOfNearby: false)
            XCTAssertEqual(wait, 5, accuracy: 0.1, widget)
        }
    }

    func testAnotherAccountsFirstDrawAfterAWarningClearsFetchesItsPlan() async throws {
        try await nextBusWarnsOfNearby(planDueIn: 240)
        WidgetReload.drew("nearby.systemSmall", slot: "nearby.small", warnsOfNearby: true, turn: Date(timeIntervalSinceNow: 1_800))
        WidgetReload.riderTapped()
        WidgetReload.clearNearbyWarnings()
        WidgetReload.drew("places.systemLarge", slot: "places.large", warnsOfNearby: true, turn: Date(timeIntervalSinceNow: 1_800))
        TokenStore.save("another-token")
        TripSync.signedIn()
        let ours = [
            "widget.drawnAt", "widget.turn", "widget.warnsOfNearby", "widget.nearbyClearedAt", "widget.nearbyRedrawAt", "widget.tappedAt",
        ]
        let left = Shared.defaults.dictionaryRepresentation().keys.filter { key in ours.contains { key.hasPrefix($0) } }
        XCTAssertEqual(left, [])
        FakeServer.reply(FakeServer.next, .init(body: try golden("rest")))
        FakeServer.forget()
        _ = await draw("next.systemSmall", nil, warnsOfNearby: false)
        XCTAssertEqual(FakeServer.asked(FakeServer.next).map(\.token), ["another-token"])
        XCTAssertNotNil(WidgetStore.plan())
    }

    func testNearbysOwnTurnIsNoLaterThanItsNewBoardNeeds() throws {
        let long = Date(timeIntervalSinceNow: 30 * 60)
        WidgetReload.drew("nearby.systemSmall", slot: "nearby.small", warnsOfNearby: true, turn: long)
        try theAppKeepsABoard()
        WidgetReload.clearNearbyWarnings()
        let kept = WidgetReload.turnToKeep("nearby.systemSmall", slot: "nearby.small")
        XCTAssertEqual(kept, long)
        let board = NearbyModel(
            paired: true, all: NearbyShared.stops(), swap: nil, fetchedAt: NearbyShared.fetchedAt, error: nil, now: Date(),
            skew: ServerClock.skew, slot: "nearby.small", refresh: true)
        XCTAssertTrue(board.running(both: false))
        let turn = WidgetReload.nearbyTurn(keeping: kept, isRunning: board.running(both: false))
        XCTAssertEqual(turn.timeIntervalSinceNow / 60, 5, accuracy: 0.1)
        let soon = Date(timeIntervalSinceNow: 60)
        XCTAssertEqual(WidgetReload.nearbyTurn(keeping: soon, isRunning: true), soon, "a clear does not put a turn off")
    }
}
