import Foundation
import SwiftUI
import Testing

@testable import Terminus

private func at(_ s: String) -> Date { parseISODate(s + "+08:00")! }

private func golden(_ name: String) throws -> Data {
    let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../fixtures/answers")
    return try Data(contentsOf: dir.standardized.appendingPathComponent("\(name).json"))
}

private func answer(_ name: String, failed: Bool = false) throws -> NextAnswer {
    var a = try JSONDecoder().decode(NextAnswer.self, from: golden(name))
    a.refreshFailed = failed
    return a
}

private func made(asOf: String, staleAt: String? = nil, rideEnds: String? = nil, failed: Bool = false) throws -> NextAnswer {
    var card: [String: Any] = ["kind": "trip", "title": "D2"]
    card["staleAt"] = staleAt.map { $0 + "+08:00" }
    if let rideEnds {
        card["phase"] = "riding"
        card["ride"] = ["svc": "D2", "stops": [["name": "A"], ["name": "B"]], "board": asOf + "+08:00", "arrive": rideEnds + "+08:00"]
    }
    let raw: [String: Any] = ["label": "D2", "quality": "live", "asOf": asOf + "+08:00", "card": card]
    var a = try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: raw))
    a.refreshFailed = failed
    return a
}

@Test func theAgeOfACardTurnsAtItsOwnMomentAndAtMidnight() throws {
    for failed in [false, true] {
        let a = try made(asOf: "2026-10-07T23:50:00", staleAt: "2026-10-07T23:55:00", failed: failed)
        #expect(a.freshness(at: at("2026-10-07T23:54:59")) == Freshness(age: .current, refreshFailed: failed))
        #expect(a.freshness(at: at("2026-10-07T23:55:00")) == Freshness(age: .old, refreshFailed: failed))
        #expect(a.freshness(at: at("2026-10-08T00:00:00")) == Freshness(age: .earlierDay, refreshFailed: failed))
        #expect(a.saysLive(at: at("2026-10-07T23:54:59")) == !failed)
        #expect(!a.saysLive(at: at("2026-10-07T23:55:00")))
    }
}

@Test func aRideAcrossMidnightLastsFifteenMinutesPastItsArrival() throws {
    let a = try made(asOf: "2026-10-07T23:50:00", rideEnds: "2026-10-08T00:05:00")
    #expect(a.age(at: at("2026-10-08T00:19:59")) == .current)
    #expect(a.age(at: at("2026-10-08T00:20:00")) == .earlierDay)
}

@MainActor @Test(arguments: ["place", "class-bus", "class-late"]) func theHeaderKeepsTheTimeOfAFailedCardButNotItsConfidence(_ name: String)
    throws
{
    let fresh = try answer(name)
    let now = try #require(fresh.saidAt)
    let m = AppModel(snapshot: true)
    m.clock = now
    func lines(_ a: NextAnswer) -> Header.Lines { Header(model: m).lines(a, resting: false, offline: nil, now: now) }
    let sure = lines(fresh).status
    #expect(sure?.color != .red)
    m.answerError = "Offline"
    let failed = lines(try answer(name, failed: true))
    let status = try #require(failed.status)
    #expect(status.color == .red)
    #expect(status.text.hasSuffix("Offline"))
    #expect(failed.big == lines(fresh).big && failed.head == lines(fresh).head && !failed.dimmed)
    #expect(status.spoken == [sure?.spoken, "Offline"].compactMap { $0 }.joined(separator: " · "))
}

@MainActor @Test func anErrorThatIsNotAboutTheCardIsNotGivenAsItsProblem() throws {
    let a = try answer("place")
    let m = AppModel(snapshot: true)
    m.clock = try #require(a.saidAt)
    m.error = "Couldn't change the login item"
    let status = try #require(Header(model: m).lines(a, resting: false, offline: nil, now: m.clock).status)
    #expect(!status.text.contains("login item"))
}

extension TokenStoreTests {
    private func live() throws -> String {
        var raw = try #require(JSONSerialization.jsonObject(with: golden("place")) as? [String: Any])
        var card = try #require(raw["card"] as? [String: Any])
        let now = ServerClock.now
        raw["asOf"] = ISO8601DateFormatter().string(from: now)
        raw["departsAt"] = ISO8601DateFormatter().string(from: now.addingTimeInterval(400))
        card["staleAt"] = ISO8601DateFormatter().string(from: now.addingTimeInterval(500))
        raw["card"] = card
        return String(decoding: try JSONSerialization.data(withJSONObject: raw), as: UTF8.self)
    }

    @MainActor @Test func aFailedRefreshMarksTheCardUntilTheNextAnswer() async throws {
        let app = AppModel(snapshot: true)
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer("/api/me/next", to: FakeServer.token, with: try live())
        app.paired = true
        defer { quit(app) }
        #expect(await app.refresh(waiting: false) == .done)
        #expect(app.plan?.saysLive(at: ServerClock.now) == true)
        FakeServer.answer("/api/me/next", status: 503)
        #expect(await app.refresh(waiting: false) == .failed)
        #expect(app.plan?.freshness(at: ServerClock.now) == Freshness(age: .current, refreshFailed: true))
        #expect(app.menuTitle(at: ServerClock.now) == app.plan?.card?.glance)
        FakeServer.answer("/api/me/next", status: 200)
        #expect(await app.refresh(waiting: false) == .done)
        #expect(app.plan?.refreshFailed == false)
    }

    @MainActor @Test func aFailedRefreshIsRememberedOnTheKeptCardUntilTheNextAnswer() async throws {
        func reopened() -> AppModel {
            let app = AppModel(snapshot: true)
            app.paired = true
            app.showKept()
            return app
        }
        defer { ServerClock.start(skew: 0) }
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer("/api/me/next", to: FakeServer.token, with: try live())
        let checked = ServerClock.now.addingTimeInterval(-60)
        Kept.save(.next, Data(try live().utf8), for: FakeServer.token, skew: 3, now: checked)
        let before = try #require(Kept.read(.next, as: NextAnswer.self, for: FakeServer.token))
        let bytes = try Data(contentsOf: Kept.Kind.next.file)
        let app = reopened()
        defer { quit(app) }
        #expect(before.refreshFailed == nil && app.plan?.saysLive(at: ServerClock.now) == true)
        FakeServer.answer("/api/me/next", status: 503)
        #expect(await app.refresh(waiting: false) == .failed)
        let marked = try Data(contentsOf: Kept.Kind.next.file)
        #expect(marked.suffix(bytes.count - 1) == bytes.dropFirst(), "only the failure is added")
        #expect(await app.refresh(waiting: false) == .failed)
        #expect(try Data(contentsOf: Kept.Kind.next.file) == marked)
        let after = try #require(Kept.read(.next, as: NextAnswer.self, for: FakeServer.token))
        #expect(after.refreshFailed == true && after.at == before.at && after.skew == 3)
        #expect(after.lang == before.lang && after.owner == before.owner)
        let again = reopened()
        defer { quit(again) }
        #expect(again.plan?.freshness(at: ServerClock.now) == Freshness(age: .current, refreshFailed: true))
        #expect(again.updated == before.at)
        #expect(again.plan?.raw.map { String(decoding: $0, as: UTF8.self).contains("refreshFailed") } == false)
        FakeServer.answer("/api/me/next", status: 200)
        #expect(await again.refresh(waiting: false) == .done)
        #expect(Kept.read(.next, as: NextAnswer.self, for: FakeServer.token)?.refreshFailed == nil)
        #expect(reopened().plan?.saysLive(at: ServerClock.now) == true)
    }

    @MainActor @Test func aFailureMarksOnlyTheCardItWasFor() throws {
        defer { quit(AppModel(snapshot: true)) }
        #expect(TokenStore.write(FakeServer.token))
        Kept.save(.next, Data(try live().utf8), for: FakeServer.token)
        let bytes = try Data(contentsOf: Kept.Kind.next.file)
        let other = try JSONDecoder().decode(NextAnswer.self, from: golden("class-late"))
        Kept.couldNotCheck(other, for: FakeServer.token)
        let own = try #require(Kept.read(.next, as: NextAnswer.self, for: FakeServer.token)).body
        Kept.couldNotCheck(own, for: "someone-else")
        #expect(try Data(contentsOf: Kept.Kind.next.file) == bytes)
        Kept.couldNotCheck(own, for: FakeServer.token)
        #expect(Kept.read(.next, as: NextAnswer.self, for: FakeServer.token)?.refreshFailed == true)
    }

    @MainActor @Test(arguments: [true, false]) func aCheckThatFailsAfterAPressIsAnsweredLeavesThePressedCardLive(_ taken: Bool) async throws
    {
        let (next, signal) = ("/api/me/next", "/api/me/signal")
        let app = AppModel(snapshot: true)
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer(next, to: FakeServer.token, with: try live())
        let row =
            #"{"kind":"class","key":"b","label":"b","title":"b","status":"later","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        let day = #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(row)]}"#
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: day)
        app.paired = true
        defer { quit(app) }
        #expect(await app.refresh(waiting: false) == .done)
        await until(within: 5) { app.day != nil }
        FakeServer.hold(next)
        app.planFetched = nil
        let check = Task { await app.refresh(waiting: false) }
        await until(within: 5) { FakeServer.waiting(next) == 1 }
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer(
            signal, to: FakeServer.token, with: try live().replacingOccurrences(of: #""label":"#, with: #""pressed":1,"label":"#))
        FakeServer.answer(signal, status: taken ? 200 : 500)
        app.removeFromToday(try #require(app.day?.items.first))
        await until(within: 5) {
            taken ? app.plan?.raw.map { String(decoding: $0, as: UTF8.self).contains("pressed") } == true : app.removeFailed != nil
        }
        FakeServer.answer(next, status: 503)
        FakeServer.release(next)
        #expect(await check.value == .failed)
        #expect((app.error == nil) == taken && (app.answerError == nil) == taken)
        #expect(app.plan?.refreshFailed == !taken && app.plan?.saysLive(at: ServerClock.now) == taken)
        let kept = try #require(Kept.read(.next, as: NextAnswer.self, for: FakeServer.token))
        #expect((kept.refreshFailed ?? false) == !taken)
        #expect(app.day?.items.map(\.key) == (taken ? [] : ["b"]))
    }

    @MainActor @Test func aPlaceThatFailsLeavesThePlansCardAlone() async throws {
        let app = AppModel(snapshot: true)
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer("/api/me/next", to: FakeServer.token, with: try live())
        app.paired = true
        defer { quit(app) }
        #expect(await app.refresh(waiting: false) == .done)
        app.target = .code("COM3", label: "COM3")
        #expect(await app.refresh(waiting: false) == .done)
        FakeServer.answer("/api/me/next", status: 503)
        #expect(await app.refresh(waiting: false) == .failed)
        #expect(app.shown?.refreshFailed == true && app.plan?.refreshFailed == false)
    }
}
