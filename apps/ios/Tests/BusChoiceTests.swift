import SwiftUI
import XCTest

@testable import Terminus

@MainActor final class BusChoiceTests: XCTestCase {
    private let step = "POST /api/me/step"
    private let app = AppModel.shared

    override func setUp() async throws {
        app.clearLocal()
        FakeServer.start(FakeServer.account)
        FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
        await FakeServer.untilNowIsUp { app.signedIn(token: "test-token") }
        await FakeServer.until("a list") { list != nil }
        await FakeServer.quiet()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        for line in [step, FakeServer.next] {
            FakeServer.fail(line, nil)
            FakeServer.release(line)
        }
        app.linkChanged(isUp: true)
        await FakeServer.signOut()
    }

    private func card(_ chosen: Int?) throws -> String {
        let file = fixtures.appendingPathComponent("answers/class-bus.json")
        var o = try XCTUnwrap(CardOrders.toNow(JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: Any])
        var card = try XCTUnwrap(o["card"] as? [String: Any])
        var compare = try XCTUnwrap(card["compare"] as? [String: Any])
        var rows = try XCTUnwrap(compare["rows"] as? [[String: Any]])
        if let chosen {
            for i in rows.indices { rows[i]["selected"] = i == chosen }
            compare["chosen"] = rows[chosen]["to"]
        }
        compare["rows"] = rows
        card["compare"] = compare
        o["card"] = card
        o["asOf"] = Date().ISO8601Format()
        return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
    }

    private var list: Compare? { app.plan?.card?.compare }
    private var selected: Int? { list?.rows.firstIndex(where: \.selected) }

    private func tap(_ row: Int?) throws {
        let list = try XCTUnwrap(list)
        app.choose(row.map { list.rows[$0].to } ?? nil, trip: try XCTUnwrap(list.trip))
    }

    private func untilReadBack() async {
        await FakeServer.until("read back", saw: "Choice: \(String(describing: app.choice?.state)).") {
            FakeServer.asked(FakeServer.next).contains(where: \.isFast)
        }
    }

    private func settled() async { await FakeServer.until("settled") { !app.signalling } }

    private func lost(_ row: Int, savedAs chosen: Int?) async throws {
        FakeServer.fail(step, .networkConnectionLost)
        FakeServer.reply(FakeServer.next, .init(body: try card(chosen)))
        try tap(row)
        await settled()
    }

    func testAChoiceStaysOnTheServersBusUntilItAnswers() async throws {
        FakeServer.reply(step, .init(body: try card(0)))
        FakeServer.hold(step)
        try tap(0)
        XCTAssertEqual(app.choice?.state, .saving)
        XCTAssertNil(list?.chosen)
        XCTAssertEqual(app.choice?.row(in: try XCTUnwrap(list)), list?.rows[0])
        await FakeServer.until("sent") { FakeServer.waiting(step) == 1 }
        try tap(1)
        FakeServer.release(step)
        await settled()
        XCTAssertNil(app.choice)
        XCTAssertEqual(selected, 0)
        XCTAssertEqual(FakeServer.asked(step).count, 1, "a second tap is not sent")
        XCTAssertTrue(FakeServer.asked(FakeServer.next).isEmpty, "nothing is read back")
    }

    func testALostReplyToASavedChoiceIsShownAsSaved() async throws {
        try await lost(0, savedAs: 0)
        XCTAssertNil(app.choice)
        XCTAssertEqual(selected, 0)
        XCTAssertEqual(FakeServer.asked(step).count, 1)
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 1)
    }

    func testAServerErrorIsReadBackToo() async throws {
        FakeServer.reply(step, .init(status: 500, body: "{}"))
        FakeServer.reply(FakeServer.next, .init(body: try card(0)))
        try tap(0)
        await settled()
        XCTAssertNil(app.choice)
        XCTAssertEqual(selected, 0)
    }

    func testALostChoiceNamesTheBusStillSelected() async throws {
        try await lost(0, savedAs: nil)
        XCTAssertEqual(app.choice?.state, .failed(nil))
        XCTAssertEqual(app.choice?.said(over: list), "Couldn't change buses. R2 at ~09:42 is selected.")
        XCTAssertNil(app.error)
        app.forgetChoice()
        XCTAssertNil(app.choice)
    }

    func testAChoiceMadeElsewhereMeanwhileIsTheOneNamed() async throws {
        try await lost(0, savedAs: 1)
        XCTAssertEqual(app.choice?.state, .failed(nil))
        XCTAssertEqual(selected, 1)
    }

    func testARefusalSaysWhyAndIsNotReadBack() async throws {
        FakeServer.reply(step, .init(status: 409, body: #"{"error":"That bus has gone"}"#))
        try tap(0)
        await settled()
        XCTAssertEqual(app.choice?.state, .failed("That bus has gone."))
        XCTAssertNil(app.error)
        XCTAssertTrue(FakeServer.asked(FakeServer.next).isEmpty)
        await app.load(restart: true)
        XCTAssertNotNil(app.choice)
        FakeServer.reply(FakeServer.next, .init(body: try card(1)))
        await app.load(restart: true)
        XCTAssertNil(app.choice, "the choice in force has changed")
    }

    func testAChoiceThatCannotBeReadBackIsUnconfirmedUntilALaterCard() async throws {
        for saved in [0, nil] {
            FakeServer.fail(step, .timedOut)
            FakeServer.fail(FakeServer.next, .notConnectedToInternet)
            try tap(0)
            await settled()
            XCTAssertEqual(app.choice?.isUnsure, true)
            XCTAssertEqual(app.savedTimes, .old, "the phone still reports a connection")
            let sent = FakeServer.asked(step).count
            try tap(1)
            XCTAssertFalse(app.signalling, "nothing is chosen from saved times")
            FakeServer.fail(FakeServer.next, nil)
            FakeServer.fail(step, nil)
            FakeServer.reply(FakeServer.next, .init(body: try card(saved)))
            await app.load(restart: true)
            XCTAssertEqual(app.choice?.state, saved == nil ? .failed(nil) : nil)
            XCTAssertNil(app.savedTimes)
            XCTAssertEqual(FakeServer.asked(step).count, sent, "a choice is never sent again")
            app.forgetChoice()
            FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
            await app.load(restart: true)
        }
    }

    func testANewerCardOnScreenDecidesOverTheReadBackItOvertook() async throws {
        for (saved, readBackFails) in [(0, false), (0, true), (nil, false), (nil, true)] as [(Int?, Bool)] {
            FakeServer.fail(step, .timedOut)
            FakeServer.hold(FakeServer.next)
            FakeServer.forget()
            try tap(0)
            await untilReadBack()
            XCTAssertEqual(app.choice?.isChecking, true)
            let newer = Task { await app.load(restart: true) }
            await FakeServer.until("newer asked") { FakeServer.waiting(FakeServer.next) == 2 }
            FakeServer.reply(FakeServer.next, .init(body: try card(saved)))
            FakeServer.release(FakeServer.next, nth: 1)
            await newer.value
            let settled = app.choice
            XCTAssertEqual(settled?.state, saved == nil ? .failed(nil) : nil)
            FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
            if readBackFails { FakeServer.fail(FakeServer.next, .timedOut) }
            FakeServer.release(FakeServer.next)
            await FakeServer.quiet()
            XCTAssertEqual(app.choice, settled)
            XCTAssertEqual(list?.chosen, saved == nil ? nil : list?.rows[0].to)
            XCTAssertNil(app.error)
            XCTAssertNil(app.savedTimes)
            FakeServer.fail(FakeServer.next, nil)
            app.forgetChoice()
            await app.load(restart: true)
        }
    }

    func testTheChoiceAgreesWithTheCardShownWhenTheWidgetSavedANewerOne() async throws {
        for (byWidget, readBack) in [(0, nil), (nil, 0)] as [(Int?, Int?)] {
            FakeServer.fail(step, .timedOut)
            FakeServer.hold(FakeServer.next)
            FakeServer.forget()
            try tap(0)
            await untilReadBack()
            XCTAssertTrue(WidgetStore.keep(try NextAnswer.decode(Data(try card(byWidget).utf8))))
            FakeServer.reply(FakeServer.next, .init(body: try card(readBack)))
            FakeServer.release(FakeServer.next)
            await settled()
            XCTAssertEqual(app.choice?.state, selected == 0 ? nil : .failed(nil))
            XCTAssertNil(app.savedTimes)
            XCTAssertEqual(WidgetStore.plan()?.0.card?.compare?.chosen == nil, byWidget == nil, "the widget keeps the newer card")
            app.forgetChoice()
            FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
            await app.load(restart: true)
        }
    }

    func testAChoiceSavedLateEndsItsOwnFailure() async throws {
        for status in [500, 200] {
            FakeServer.reply(step, .init(status: status, body: try card(nil)))
            FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
            try tap(0)
            await settled()
            let failed = app.choice
            XCTAssertEqual(failed?.state, .failed(nil))
            await app.load(restart: true)
            XCTAssertEqual(app.choice, failed)
            FakeServer.reply(FakeServer.next, .init(body: try card(0)))
            await app.load(restart: true)
            XCTAssertNil(app.choice)
            XCTAssertEqual(selected, 0)
            FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
            await app.load(restart: true)
        }
    }

    func testTheReplyToAnotherButtonEndsAFailureToo() async throws {
        try await lost(0, savedAs: nil)
        XCTAssertEqual(app.choice?.state, .failed(nil))
        FakeServer.reply("POST /api/me/signal", .init(body: try card(0)))
        app.signal(CardAction(id: "left", label: "", trip: try XCTUnwrap(list?.trip)))
        await settled()
        XCTAssertEqual(selected, 0)
        XCTAssertNil(app.choice)
    }

    func testOneFailedRefreshOnAWorkingConnectionIsNotOffline() async throws {
        FakeServer.fail(FakeServer.next, .timedOut)
        await app.load(restart: true)
        XCTAssertEqual(app.savedTimes, .old)
        try tap(0)
        XCTAssertNil(app.choice)
        app.linkChanged(isUp: false)
        XCTAssertEqual(app.savedTimes, .offline)
    }

    func testNothingIsSentOfflineNorWhenTheConnectionReturns() async throws {
        app.linkChanged(isUp: false)
        XCTAssertEqual(app.savedTimes, .offline)
        try tap(0)
        XCTAssertNil(app.choice)
        FakeServer.hold(FakeServer.next)
        app.linkChanged(isUp: true)
        XCTAssertEqual(app.savedTimes, .old, "until the times are fresh")
        await FakeServer.until("asked again") { FakeServer.waiting(FakeServer.next) == 1 }
        FakeServer.release(FakeServer.next)
        await FakeServer.until("fresh") { app.savedTimes == nil }
        XCTAssertTrue(FakeServer.asked(step).isEmpty)
    }

    func testACardAskedForBeforeTheChoiceDoesNotReplaceItsReply() async throws {
        FakeServer.hold(FakeServer.next)
        let old = Task { await app.load(restart: true) }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.next) == 1 }
        FakeServer.reply(step, .init(body: try card(0)))
        try tap(0)
        await settled()
        FakeServer.release(FakeServer.next)
        await old.value
        XCTAssertEqual(selected, 0)
        XCTAssertNil(app.choice)
    }

    func testSigningOutDropsAChoiceBeingSaved() async throws {
        FakeServer.hold(step)
        try tap(0)
        await FakeServer.until("sent") { FakeServer.waiting(step) == 1 }
        app.clearLocal()
        XCTAssertNil(app.choice)
        XCTAssertFalse(app.signalling)
    }

    func testTheBusesOpenForTheNextAccount() async throws {
        let checked = try JSONDecoder().decode(Me.self, from: Data(#"{"devices":1}"#.utf8))
        let leaving: [(String, @MainActor (AppModel, String) -> Void)] = [
            ("pairing", { app, _ in XCTAssertTrue(app.pairedWith(UUID().uuidString, account: checked)) }),
            ("sign-in", { app, _ in XCTAssertTrue(app.signedIn(token: UUID().uuidString)) }),
            ("sign-out", { app, _ in app.signOut() }),
            ("removed elsewhere", { app, token in app.rejected(token) }),
        ]
        for (name, leaves) in leaving {
            for moment in ["reply", "lost reply", "read-back"] {
                let (why, token) = ("\(name), before the \(moment)", UUID().uuidString)
                app.clearLocal()
                await FakeServer.quiet()
                FakeServer.reply(FakeServer.next, .init(body: try card(nil)))
                await FakeServer.untilNowIsUp { app.signedIn(token: token) }
                await FakeServer.until("a list") { self.list != nil }
                await FakeServer.quiet()
                FakeServer.hold(step)
                try tap(0)
                await FakeServer.until("sent") { FakeServer.waiting(self.step) == 1 }
                if moment == "read-back" {
                    FakeServer.hold(FakeServer.next)
                    FakeServer.forget()
                    FakeServer.fail(step, .networkConnectionLost)
                    FakeServer.release(step)
                    await untilReadBack()
                }
                FakeServer.forget()
                leaves(app, token)
                XCTAssertFalse(app.signalling, why)
                FakeServer.reply(step, .init(body: try card(0)))
                FakeServer.fail(step, moment == "lost reply" ? .networkConnectionLost : nil)
                FakeServer.release(step)
                FakeServer.release(FakeServer.next)
                await FakeServer.until("landed") { FakeServer.stillOut.isEmpty }
                await FakeServer.quiet()
                XCTAssertFalse(app.signalling, why)
                XCTAssertNil(app.choice, why)
                XCTAssertNil(app.savedTimes, why)
                XCTAssertFalse(FakeServer.asked(with: token).contains(FakeServer.next), why)
                FakeServer.fail(step, nil)
                if !app.paired { XCTAssertNil(app.plan, why) }
                guard name == "pairing" || name == "sign-in" else { continue }
                await FakeServer.until("the next account's list") { self.list != nil }
                XCTAssertNil(list?.chosen, why)
                try tap(0)
                XCTAssertTrue(app.signalling, why)
                await settled()
                XCTAssertEqual(selected, 0, why)
            }
        }
    }

    private func block(for s: TimeInterval) { Thread.sleep(forTimeInterval: s) }

    private func quietens() async -> TimeInterval {
        let start = Date()
        await FakeServer.quiet()
        return Date().timeIntervalSince(start)
    }

    func testQuietDoesNotWaitForWhatTheFakeServerWillNotAnswer() async throws {
        FakeServer.hold(step)
        try tap(0)
        await FakeServer.until("sent") { FakeServer.waiting(step) == 1 }
        var took = await quietens()
        XCTAssertLessThan(took, 5, "a request it holds")
        FakeServer.start(FakeServer.account)
        took = await quietens()
        XCTAssertLessThan(took, 5, "one it held before it was started again")
        Api.inFlight.withLock { $0 += 1 }
        took = await quietens()
        Api.inFlight.withLock { $0 -= 1 }
        XCTAssertLessThan(took, 5, "one that was not sent to it")
    }

    func testQuietWaitsForARequestThatHasNotArrived() async {
        FakeServer.delay(FakeServer.next)
        let load = Task { await app.load(restart: true, waiting: false) }
        await FakeServer.until("sent") { FakeServer.stillOut == [FakeServer.next] }
        var isQuiet = false
        let quiet = Task {
            await FakeServer.quiet()
            isQuiet = true
        }
        await FakeServer.whileHeld()
        XCTAssertFalse(isQuiet)
        XCTAssertEqual(FakeServer.stillOut, [FakeServer.next])
        FakeServer.arrive(FakeServer.next)
        await quiet.value
        await load.value
        XCTAssertTrue(FakeServer.stillOut.isEmpty)
    }

    func testQuietNamesWhatNeverArrivedAndIsNotHurriedByASlowMainThread() async {
        FakeServer.patience = 0.2
        defer { FakeServer.patience = 30 }
        let slow = Task {
            while !Task.isCancelled {
                block(for: 0.1)
                await Task.yield()
            }
        }
        await FakeServer.quiet()
        slow.cancel()
        FakeServer.delay(FakeServer.next)
        let load = Task { await app.load(restart: true, waiting: false) }
        await FakeServer.until("sent") { FakeServer.stillOut == [FakeServer.next] }
        let named = XCTExpectedFailure.Options()
        named.issueMatcher = { $0.compactDescription.contains("never quiet, still out: [\"\(FakeServer.next)\"]") }
        XCTExpectFailure("it says what it waited for", options: named)
        await FakeServer.quiet()
        FakeServer.arrive(FakeServer.next)
        await load.value
    }

    func testTheSheetKeepsItsLastBusesUntilTheChoiceHasEnded() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        for isChosen in [true, false] {
            let leaves = ServerClock.now.addingTimeInterval(3)
            let on = Compared(try JSONDecoder().decode(NextAnswer.self, from: Data(try card(nil, leaving: leaves).utf8)))
            let list = try XCTUnwrap(on.answer.card?.compare)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: ComparedView(on: on))
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            on.key = on.answer.comparisonKey
            await FakeServer.until("the sheet is up") { window.rootViewController?.presentedViewController != nil }
            XCTAssertLessThan(ServerClock.now, leaves)
            if isChosen { on.choice = BusChoice(target: .plan, trip: try XCTUnwrap(list.trip), to: list.rows[0].to) }
            await FakeServer.until("every bus has left") { list.open(at: ServerClock.now) == nil }
            guard isChosen else {
                await FakeServer.until("with nothing chosen it closes") { on.key == nil }
                continue
            }
            for state in [BusChoice.State.saving, .checking(since: CardOrder.next()), .failed("That bus has gone.")] {
                on.choice?.state = state
                try await Task.sleep(for: .milliseconds(1_200))
                XCTAssertNotNil(on.key, "\(state)")
            }
            on.choice = nil
            await FakeServer.until("it closes with its choice") { on.key == nil }
        }
    }

    func testTheSheetClosesUnderACardThatHasNoBusesForAFailedChoice() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        for how in ["bare", "moved"] {
            let on = Compared(try JSONDecoder().decode(NextAnswer.self, from: Data(try CardOrders.card("first", "old").utf8)))
            let list = try XCTUnwrap(on.answer.card?.compare)
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UIHostingController(rootView: ComparedView(on: on))
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            on.key = on.answer.comparisonKey
            await FakeServer.until("the sheet is up") { window.rootViewController?.presentedViewController != nil }
            on.choice = BusChoice(target: .plan, trip: try XCTUnwrap(list.trip), to: list.rows[0].to)
            try await Task.sleep(for: .milliseconds(300))
            on.answer = try JSONDecoder().decode(NextAnswer.self, from: Data(try CardOrders.card("newer", how, trip: list.trip).utf8))
            try await Task.sleep(for: .milliseconds(1_200))
            XCTAssertNotNil(on.key, "\(how): the choice is still being saved")
            on.choice?.state = .failed(nil)
            await FakeServer.until("\(how): it closes with no bus to name") { on.key == nil }
        }
    }

    func testTheSheetStaysForAChoiceWhoseBusHasLeftAndGoesWithItsBuses() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        func answer(_ name: String, _ how: String) throws -> NextAnswer {
            try JSONDecoder().decode(NextAnswer.self, from: Data(try CardOrders.card(name, how, trip: CardOrders.here).utf8))
        }
        let on = Compared(try answer("first", "old"))
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: ComparedView(on: on))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        on.key = on.answer.comparisonKey
        await FakeServer.until("the sheet is up") { window.rootViewController?.presentedViewController != nil }
        let to = on.answer.card?.compare?.rows[0].to
        for (how, isOpen) in [("past", true), ("bare", false)] {
            on.choice = BusChoice(target: .plan, trip: CardOrders.here, to: to, state: .checking(since: CardOrder.next()))
            try await Task.sleep(for: .milliseconds(300))
            on.answer = try answer("check", how)
            on.choice = nil
            try await Task.sleep(for: .milliseconds(1_200))
            XCTAssertEqual(on.key != nil, isOpen, how)
        }
        await FakeServer.until("it has closed") { on.closed == 1 }
        XCTAssertNil(window.rootViewController?.presentedViewController, "a notice comes after the sheet")
    }

    func testAChoiceLostWithItsBusesIsSaidOnNow() async throws {
        FakeServer.fail(step, .networkConnectionLost)
        FakeServer.reply(FakeServer.next, .init(body: try CardOrders.card("check", "bare", trip: CardOrders.here)))
        try tap(0)
        await settled()
        XCTAssertNil(app.choice)
        await FakeServer.until("it is said") { app.note == "Couldn't change buses." }
        XCTAssertNil(app.lostChoiceSaid(), "once")
        XCTAssertNil(app.error)
        app.clearLocal()
        XCTAssertNil(app.note)
    }

    func testAFailureIsSaidOnTheTabInFront() async throws {
        defer { app.tab = .now }
        for (how, said) in [("bare", "Couldn't change buses."), ("old", "Couldn't change buses. R2 at ")] {
            app.tab = .now
            FakeServer.reply(FakeServer.next, .init(body: try CardOrders.card("first", "old", trip: CardOrders.here)))
            await app.load(restart: true)
            FakeServer.fail(step, .networkConnectionLost)
            FakeServer.reply(FakeServer.next, .init(body: try CardOrders.card("check", how, trip: CardOrders.here)))
            try tap(0)
            app.tab = .buses
            await settled()
            await FakeServer.until("\(how): it is said") { app.note(on: .buses)?.hasPrefix(said) == true }
            XCTAssertEqual(app.noteSaidOn, .buses)
            XCTAssertNil(app.note(on: .now))
            app.tab = .map
            XCTAssertEqual(app.note(on: .map), app.note, "it goes along")
            XCTAssertNil(app.noteSaidOn, "and is not spoken again, here or there")
            XCTAssertNil(app.lostChoiceSaid(), "once")
            app.forgetChoice()
        }
    }

    private func card(_ chosen: Int?, leaving at: Date) throws -> String {
        var o = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try card(chosen).utf8)) as? [String: Any])
        var card = try XCTUnwrap(o["card"] as? [String: Any])
        var compare = try XCTUnwrap(card["compare"] as? [String: Any])
        var rows = try XCTUnwrap(compare["rows"] as? [[String: Any]])
        for i in rows.indices { rows[i]["leaveAt"] = at.ISO8601Format() }
        compare["rows"] = rows
        card["compare"] = compare
        card["staleAt"] = at.addingTimeInterval(600).ISO8601Format()
        o["card"] = card
        return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
    }
}

@MainActor @Observable private final class Compared {
    var answer: NextAnswer
    var key: String?
    var choice: BusChoice?
    var closed = 0

    init(_ answer: NextAnswer) { self.answer = answer }
}

private struct ComparedView: View {
    @Bindable var on: Compared

    var body: some View {
        Color.clear.compareSheet($on.key, onDismiss: { on.closed += 1 }) {
            CompareSheet(key: $0, answer: on.answer, busy: on.choice?.isSending == true, choice: on.choice, saved: nil) { _, _ in }
        }
    }
}
