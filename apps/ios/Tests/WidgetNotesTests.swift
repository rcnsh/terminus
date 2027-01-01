import SwiftUI
import Testing

@testable import Terminus

private let long = "Unexpected response from terminus"

@MainActor @Suite(.serialized) struct WidgetNotesTests {
    private func inBothLanguages(_ check: () throws -> Void) rethrows {
        let was = Lang.pref
        defer { Lang.pref = was }
        for lang in ["en", "zh"] {
            Lang.pref = lang
            try check()
        }
    }

    private func answers() throws -> [(name: String, answer: NextAnswer, now: Date, stale: Date)] {
        try goldenNames().filter { $0.hasPrefix("zh/") == Lang.zh }.compactMap { name in
            let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))
            guard let a = try? NextAnswer.decode(data), let now = a.saidAt, let stale = a.staleAt, stale > now,
                !a.fromEarlierDay(at: stale)
            else { return nil }
            return (name, a, now, stale)
        }
    }

    private func face(_ a: NextAnswer, _ now: Date) -> WidgetFace { face(a, nil, now) }

    private func face(_ a: NextAnswer, _ error: String?, _ now: Date) -> WidgetFace {
        .of(paired: true, mode: .timetable, answer: a, error: error, offline: nil, now: now)
    }

    @Test func everyAnswerSaysWhenItIsOldOrWasNotRefreshed() throws {
        try inBothLanguages {
            let all = try answers()
            #expect(all.count >= 15)
            for (name, a, now, stale) in all {
                var failed = a
                failed.refreshFailed = true
                let saidAt = L("Times may be old · %@", shortCampusTime(now))
                #expect(face(a, now).notes == [] && !face(a, now).isUnsure, "\(name)")
                #expect(face(a, stale).notes == [saidAt, L("Times may be old")] && face(a, stale).dim, "\(name)")
                for t in [now, stale] {
                    #expect(face(a, L("Offline"), t).notes == [L("Offline")], "\(name)")
                    #expect(face(a, L(long), t).notes.first == L(long), "\(name)")
                    #expect(face(failed, t).notes == [L("Couldn't load")], "\(name)")
                    #expect(face(failed, WidgetFace.updating, t).notes == [L("Updating…")], "\(name)")
                    #expect(face(failed, WidgetFace.updating, t).isUnsure, "\(name)")
                }
                #expect(face(a, L("Offline"), now).isUnsure && face(a, stale).isUnsure, "\(name)")
                #expect(!face(a, WidgetFace.updating, now).isUnsure, "\(name)")
            }
        }
    }

    @Test func aLongFailureHasAShortFormForSmallWidgets() throws {
        let (_, a, now, _) = try #require(try answers().first)
        #expect(face(a, long, now).notes == [long, L("Couldn't load")])
        #expect(face(a, "Busy", now).notes == ["Busy"])
    }

    @Test func aWidgetWithNothingToShowSaysTheFailureOnce() {
        let none = WidgetFace.of(paired: true, mode: .timetable, answer: nil, error: L("Offline"), offline: nil, now: Date())
        #expect(none.headline == L("Offline") && none.isUnsure && !none.isNoted)
        #expect(none.inlineTries(nil, now: Date()) == [L("Offline")])
        let asking = WidgetFace.of(paired: true, mode: .timetable, answer: nil, error: nil, offline: nil, now: Date())
        #expect(!asking.isUnsure && asking.notes.isEmpty)
        let out = WidgetFace.of(paired: false, mode: .timetable, answer: nil, error: nil, offline: nil, now: Date())
        #expect(!out.isUnsure && out.notes.isEmpty)
    }

    @Test func aLockScreenLineGivesUpTheArrivalThenTheBusBeforeTheWarning() throws {
        let a = try NextAnswer.decode(Data(contentsOf: fixtures.appendingPathComponent("answers/class-bus.json")))
        let now = try #require(a.saidAt)
        let bus = try #require(a.card?.journey?.bus)
        let f = face(a, L("Offline"), now)
        #expect(f.notedLine.map(\.head) == [f.leg?.text, "\(bus.stop) \(bus.board)", nil])
        #expect(f.notedLine.allSatisfy { $0.note == L("Offline") })
        let glance = try #require(a.card?.glance)
        #expect(f.inlineTries(a, now: now) == ["\(glance) · \(L("Offline"))", glance])
        #expect(face(a, now).inlineTries(a, now: now) == [glance])
    }

    private func size(_ view: some View, in width: CGFloat) -> CGSize {
        UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: width, height: 400))
    }

    private func wide(_ view: some View) -> CGFloat { size(view.fixedSize(), in: 2_000).width }

    @Test func aWarningFitsTheSmallestWidgetsWhole() throws {
        try inBothLanguages {
            for (name, a, now, stale) in try answers() {
                for (error, t) in [(L("Offline"), now), (L(long), now), (WidgetFace.updating, now), (nil, stale)] as [(String?, Date)] {
                    let f = face(a, error, t)
                    let short = try #require(f.notes.last)
                    let ink = Color.red
                    #expect(wide(small(short, ink, 12)) <= 117, "\(name): \(short) in the small widget, or beside a pill")
                    #expect(wide(small(short, ink, 13)) <= 130, "\(name): \(short) on the Lock Screen")
                    for (view, width) in [
                        (AnyView(NoteLine(face: f, inks: .page)), 117), (AnyView(AccessoryNote(face: f)), 130),
                        (AnyView(HeadNote(face: f, head: f.heading, inks: .page)), 232),
                        (AnyView(HeadNote(face: f, head: nil, inks: .page)), 232),
                    ] as [(AnyView, CGFloat)] {
                        #expect(size(view, in: width).width <= width + 0.5, "\(name) in \(width)")
                    }
                    #expect(size(HeadNote(face: f, head: f.heading, inks: .page), in: 232).height <= 32, "\(name)")
                }
            }
        }
    }

    private func bus(_ svc: String, _ etaS: Int, paid: Bool = false) -> [String: Any] {
        [
            "svc": svc, "color": "#8e44c9", "etaS": etaS, "quality": "live", "paid": paid, "towards": ["Prince George's Park Foyer"],
            "crowd": "medium", "later": [["etaS": etaS + 700, "quality": "live"]],
        ]
    }

    @Test(arguments: [292, 308, 322, 336] as [CGFloat]) func twoBusesSideBySideStayInsideTheLargeWidget(width: CGFloat) throws {
        struct R: Decodable { let stops: [NearbyStop] }
        let json: [String: Any] = [
            "stops": [
                [
                    "stop": ["code": "CDE", "name": "Coll of Design & Engrg"], "available": true,
                    "board": [bus("D2", 250), bus("151", 3_500, paid: true), bus("96", 3_540, paid: true)],
                ]
            ]
        ]
        let stops = try JSONDecoder().decode(R.self, from: JSONSerialization.data(withJSONObject: json)).stops
        let at = try #require(parseISODate("2026-08-27T15:20:00Z"))
        try inBothLanguages {
            for (age, error) in [(0, nil), (0, L("Offline")), (400, nil)] as [(TimeInterval, String?)] {
                let v = NearbyModel(
                    paired: true, all: stops, swap: nil, fetchedAt: at, error: error, now: at.addingTimeInterval(age), skew: 0, slot: nil,
                    refresh: true)
                let buses = Array(v.buses.prefix(3))
                try #require(buses.count >= 2)
                for row in [Array(buses.prefix(2)), Array(buses.suffix(2))] {
                    let drawn = size(TileRow(v: v, row: row, shown: buses, cols: 2, inks: .page, height: 106), in: width)
                    #expect(drawn.width <= width + 0.5, "\(row.map(\.svc)) after \(age) s")
                    for b in row {
                        let tile = size(
                            NearbyTile(v: v, b: b, shown: buses, inks: .page, big: true).fixedSize(horizontal: false, vertical: true),
                            in: (width - 1) / 2)
                        #expect(tile.width <= (width - 1) / 2 + 0.5, "\(b.svc) after \(age) s")
                        #expect(tile.height <= 106, "\(b.svc) after \(age) s")
                    }
                }
            }
        }
    }
}
