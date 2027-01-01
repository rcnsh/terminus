import WidgetKit
import XCTest

@testable import Terminus

private let nearby = "GET /api/me/nearby"
private let token = "tap-end-token"

@MainActor final class NearbyTapEndTests: XCTestCase {
    private let reload = WidgetReload.reload
    private let kinds = Mutex<[String]>([])

    private struct Shown {
        let date: Date
        let error: String?
    }

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start([nearby: .init(body: try golden())])
        TokenStore.save(token)
        WidgetStore.forget()
        let kinds = kinds
        WidgetReload.reload = { kind in kinds.withLock { $0.append(kind) } }
        XCTAssertTrue(NearbyShared.keep(Data(try golden().utf8), sentWith: token, placed: true, asked: Date()))
        FakeServer.forget()
    }

    override func tearDown() async throws {
        WidgetReload.reload = reload
        WidgetStore.forget()
        await FakeServer.signOut()
    }

    private func golden() throws -> String {
        try String(contentsOf: fixtures.appendingPathComponent("answers/nearby-list.json"), encoding: .utf8)
    }

    private func tapNearby(_ ago: TimeInterval) -> Date {
        let asked = Date(timeIntervalSinceNow: -ago)
        Shared.defaults.set(asked, forKey: "nearby.tapAsked")
        return asked
    }

    private func tapSlot(_ slot: String, _ ago: TimeInterval) -> Date {
        let asked = Date(timeIntervalSinceNow: -ago)
        var s = WidgetStore.Slot()
        (s.mode, s.at, s.error) = (WidgetMode.nearby.id, asked, WidgetFace.updating)
        WidgetStore.save(s, slot)
        return asked
    }

    private func nearbyBoard(_ family: WidgetFamily) -> [Shown] {
        NearbyProvider.timeline(family: family).entries.map { Shown(date: $0.date, error: $0.error) }
    }

    private func sharedPart(_ kind: String) -> [Shown] {
        BusProvider.timeline(kind: kind, family: .systemLarge).entries.map { Shown(date: $0.date, error: $0.nearbyError) }
    }

    private func slotPart(_ kind: String, _ family: WidgetFamily) -> [Shown] {
        BusProvider.timeline(kind: kind, family: family).entries.map { Shown(date: $0.date, error: $0.slot?.error) }
    }

    private func turn(_ widget: String) -> TimeInterval? {
        (Shared.defaults.object(forKey: "widget.turn.\(widget)") as? Date)?.timeIntervalSinceReferenceDate
    }

    private func checkEnds(
        _ name: String, widget: String, tap: () -> Date, line: UInt = #line, _ draw: () -> [Shown]
    ) throws {
        for beneath in [nil, L("Offline")] {
            Shared.defaults.removeObject(forKey: "nearby.tapAsked")
            NearbyShared.error = beneath
            _ = draw()
            let turnBefore = try XCTUnwrap(turn(widget), line: line)
            let limit = tap().addingTimeInterval(NearbyShared.longestTap)
            let shown = draw()
            let why = "\(name), beneath it \(beneath ?? "nothing")"
            XCTAssertEqual(shown.first?.error, WidgetFace.updating, why, line: line)
            let end = try XCTUnwrap(shown.first { $0.error != WidgetFace.updating }, "\(why): it never ends", line: line)
            XCTAssertTrue(
                (0..<1.001).contains(end.date.timeIntervalSince(limit)), "\(why): \(end.date.timeIntervalSince(limit))", line: line)
            for s in shown {
                XCTAssertEqual(s.error, s.date < end.date ? WidgetFace.updating : beneath, "\(why) at \(s.date)", line: line)
            }
            XCTAssertEqual(shown.map(\.date), shown.map(\.date).sorted(), why, line: line)
            XCTAssertEqual(try XCTUnwrap(turn(widget)), turnBefore, accuracy: 2, "\(why): the turn stays", line: line)
        }
        XCTAssertEqual(FakeServer.asked(nearby).count + FakeServer.asked(FakeServer.next).count, 0, name, line: line)
        XCTAssertEqual(kinds.withLock { $0 }, [], name, line: line)
    }

    func testEveryNearbyWidgetStopsSayingUpdatingAtTheTapsLimit() throws {
        for family in [WidgetFamily.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular] {
            try checkEnds("\(family)", widget: "nearby.\(family)", tap: { tapNearby(4.3) }) { nearbyBoard(family) }
        }
    }

    func testTheLargeWidgetsNearbyPartStopsAtTheTapsLimit() throws {
        for kind in ["next", "places"] {
            try checkEnds(kind, widget: "\(kind).systemLarge", tap: { tapNearby(4.3) }) { sharedPart(kind) }
        }
    }

    func testACombinedWidgetShowingNearbyStopsAtItsOwnTapsLimit() throws {
        for (kind, family, slot) in [
            ("places", WidgetFamily.systemMedium, "places.medium"), ("places", .systemLarge, "places.large"),
            ("next", .systemLarge, "next.large"),
        ] {
            _ = tapSlot(slot, 60)
            try checkEnds(slot, widget: "\(kind).\(family)", tap: { tapSlot(slot, 11.6) }) { slotPart(kind, family) }
        }
    }

    func testEveryNextBusWidgetStopsSayingUpdatingAtTheTapsLimit() throws {
        let plan = try NextAnswer.decode(Data(#"{"label":"D2","detail":"","quality":"live","places":[]}"#.utf8))
        for (kind, family) in [
            ("next", WidgetFamily.systemSmall), ("next", .systemMedium), ("next", .systemLarge), ("next", .accessoryRectangular),
            ("places", .systemMedium),
        ] {
            for beneath in [nil, L("Offline")] {
                WidgetStore.keep(plan)
                WidgetStore.error = beneath
                let asked = Date(timeIntervalSinceNow: -11.6)
                Shared.defaults.set(asked, forKey: "widget.tapAsked")
                let shown = BusProvider.timeline(kind: kind, family: family).entries
                XCTAssertEqual(shown.first?.error, WidgetFace.updating)
                let end = try XCTUnwrap(shown.first { $0.error != WidgetFace.updating }, "\(kind) \(family) never ends")
                XCTAssertTrue((0..<1.001).contains(end.date.timeIntervalSince(asked.addingTimeInterval(NearbyShared.longestTap))))
                XCTAssertEqual(Set(shown.filter { $0.date >= end.date }.map(\.error)), [beneath])
                Shared.defaults.set(asked.addingTimeInterval(-NearbyShared.longestTap), forKey: "widget.tapAsked")
                XCTAssertEqual(WidgetStore.error, beneath, "nor once it is over")
            }
        }
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 0)
        WidgetStore.forget()
        XCTAssertNil(WidgetStore.tapEnds, "nothing is kept after signing out")
    }

    func testAPlaceStopsSayingUpdatingAtTheTapsLimit() throws {
        let answer = Data(#"{"label":"D2","detail":"","quality":"live"}"#.utf8)
        let couldnt = L("Couldn't load")
        for (kind, family, slot) in [
            ("places", WidgetFamily.systemMedium, "places.medium"), ("places", .systemLarge, "places.large"),
            ("next", .systemLarge, "next.large"),
        ] {
            for (json, hadFailed, after) in [(nil, false, couldnt), (answer, false, nil), (answer, true, couldnt)]
                as [(Data?, Bool, String?)]
            {
                func tap(_ ago: TimeInterval) -> Date {
                    var s = WidgetStore.Slot()
                    let asked = Date(timeIntervalSinceNow: -ago)
                    (s.mode, s.label, s.at, s.json) = ("place:home", "Home", asked, json)
                    s.error = hadFailed ? L("Offline") : nil
                    s.error = WidgetFace.updating
                    WidgetStore.save(s, slot)
                    return asked
                }
                let limit = tap(11.6).addingTimeInterval(NearbyShared.longestTap)
                let shown = slotPart(kind, family)
                XCTAssertEqual(shown.first?.error, WidgetFace.updating, slot)
                let end = try XCTUnwrap(shown.first { $0.error != WidgetFace.updating }, "\(slot) never ends")
                XCTAssertTrue((0..<1.001).contains(end.date.timeIntervalSince(limit)), slot)
                XCTAssertEqual(Set(shown.filter { $0.date >= end.date }.map(\.error)), [after], slot)
                _ = tap(NearbyShared.longestTap)
                XCTAssertEqual(WidgetStore.slot(slot).error, after, slot)
                XCTAssertEqual(WidgetStore.slot(slot).answer?.refreshFailed, json == nil ? nil : hadFailed, slot)
            }
        }
        XCTAssertEqual(FakeServer.asked(FakeServer.next).count, 0)
    }

    func testALimitUnderASecondAwayIsNotLost() throws {
        for _ in 0..<20 {
            while Date().timeIntervalSince1970.truncatingRemainder(dividingBy: 1) > 0.05 { usleep(2_000) }
            let limit = Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down) + 0.4)
            Shared.defaults.set(limit.addingTimeInterval(-NearbyShared.longestTap), forKey: "nearby.tapAsked")
            let shown = nearbyBoard(.systemSmall)
            guard shown.first?.error == WidgetFace.updating else { continue }
            let end = try XCTUnwrap(shown.first { $0.error == nil })
            XCTAssertEqual(end.date.timeIntervalSince(limit), 0.6, accuracy: 0.001)
            XCTAssertGreaterThan(end.date, try XCTUnwrap(shown.first).date)
            return
        }
        XCTFail("never drawn in time")
    }

    func testALimitAmongMoreMomentsThanATimelineHolds() throws {
        let rows = (0..<80).map { #"{"svc":"S\#($0)","etaS":\#($0 * 7 + 3),"quality":"live","later":[]}"# }.joined(separator: ",")
        let crowded = Data(#"{"stops":[{"stop":{"code":"UTOWN","name":"UTown"},"board":[\#(rows)]}]}"#.utf8)
        XCTAssertTrue(NearbyShared.keep(crowded, sentWith: token, placed: true, asked: Date()))
        let limit = tapNearby(1).addingTimeInterval(NearbyShared.longestTap)
        for shown in [nearbyBoard(.systemSmall), sharedPart("next")] {
            XCTAssertEqual(shown.count, 61)
            let end = try XCTUnwrap(shown.first { $0.error == nil })
            XCTAssertTrue((0..<1.001).contains(end.date.timeIntervalSince(limit)))
        }
    }

    func testAFailureBeneathATapIsClearedByALaterSuccess() async throws {
        for (kind, draw) in [
            ("nearby", { self.nearbyBoard(.systemSmall) }), ("next", { self.sharedPart("next") }),
            ("places", { self.slotPart("places", .systemMedium) }),
        ] as [(String, () -> [Shown])] {
            WidgetStore.forget()
            XCTAssertTrue(NearbyShared.keep(Data(try golden().utf8), sentWith: token, placed: true, asked: Date()))
            NearbyShared.error = L("Offline")
            _ = kind == "places" ? tapSlot("places.medium", 5) : tapNearby(5)
            XCTAssertEqual(draw().last?.error, L("Offline"), kind)
            await NearbyShared.refresh(tapped: false)
            XCTAssertEqual(
                kinds.withLock { k in
                    defer { k = [] }
                    return k
                }, [kind])
            XCTAssertEqual(draw().compactMap(\.error).filter { $0 != WidgetFace.updating }, [], kind)
        }
    }
}
