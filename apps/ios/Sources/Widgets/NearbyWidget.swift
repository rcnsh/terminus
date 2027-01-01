import SwiftUI
import WidgetKit

struct NearbyWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "nearby", provider: NearbyProvider()) { entry in
            NearbyWidgetView(entry: entry)
        }
        .configurationDisplayName(L("Buses near you"))
        .description(L("The next buses at your stop and across the road"))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
        .contentMarginsDisabled()
    }
}

struct NearbyEntry: TimelineEntry {
    var date: Date
    var paired: Bool
    var stops: [NearbyStop]?
    var origin = NearbyShared.Origin.here
    var fetchedAt: Date?
    var error: String?
    var slot: String
    var swap: WidgetSwap.Swap?
    var newcomer: Bool
    var sample = false
    var standIn = false

    var model: NearbyModel {
        NearbyModel(
            paired: paired, all: stops, swap: swap, fetchedAt: fetchedAt, error: error, now: date, skew: ServerClock.skew, slot: slot,
            refresh: paired && !sample, standIn: standIn, hasButton: slot != NearbyProvider.slotID(.accessoryRectangular), origin: origin)
    }
}

struct NearbyProvider: TimelineProvider {
    func placeholder(in context: Context) -> NearbyEntry { Self.sampleEntry(family: context.family) }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (NearbyEntry) -> Void) {
        let e = Self.entry(family: context.family, at: Date())
        completion(e.stops == nil && context.isPreview ? Self.sampleEntry(family: context.family) : e)
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<NearbyEntry>) -> Void) {
        let family = context.family
        let asked = Date()
        Task {
            let turn = WidgetReload.turnToKeep("nearby.\(family)", slot: Self.slotID(family))
            if turn == nil { await NearbyShared.refreshIfDue() }
            let timeline = Self.timeline(family: family, keeping: turn)
            WidgetTiming.log(asked: asked, kind: "nearby", family: family)
            completion(timeline)
        }
    }

    static func slotID(_ family: WidgetFamily) -> String {
        switch family {
        case .systemSmall: "nearby.small"
        case .systemMedium: "nearby.medium"
        case .systemLarge: "nearby.large"
        default: "nearby.rect"
        }
    }

    static func entry(family: WidgetFamily, at date: Date) -> NearbyEntry {
        let paired = TokenStore.read() != nil
        let slot = slotID(family)
        let kept = paired ? NearbyShared.board() : nil
        return NearbyEntry(
            date: date, paired: paired, stops: kept?.stops, origin: kept?.origin ?? .here, fetchedAt: paired ? NearbyShared.fetchedAt : nil,
            error: paired ? NearbyShared.error : nil, slot: slot, swap: WidgetStore.slot(slot).swap, newcomer: NewToNus.on)
    }

    static func timeline(family: WidgetFamily, keeping turn: Date? = nil) -> Timeline<NearbyEntry> {
        let now = Date()
        let first = entry(family: family, at: now)
        guard first.paired else { return Timeline(entries: [first], policy: BusProvider.unpairedPolicy(now: now)) }
        let horizon = now.addingTimeInterval(3 * 3600)
        var moments = BusProvider.skyChanges(after: now, until: horizon)
        var running = false
        let model = first.model
        if first.fetchedAt != nil, model.first != nil {
            let both = family == .systemMedium || family == .systemLarge
            moments += model.moments(both: both, until: horizon)
            running = model.running(both: both)
        }
        let times = Array(Set(moments.filter { $0 > now && $0 < horizon }.map { $0.timeIntervalSince1970.rounded() })).sorted().prefix(60)
        let entries =
            [first]
            + times.map { t in
                var e = first
                e.date = Date(timeIntervalSince1970: t)
                return e
            }
        let next = turn ?? now.addingTimeInterval(running || first.stops == nil ? WidgetTiming.minReload : 30 * 60)
        WidgetReload.drew("nearby.\(family)", slot: first.slot, warnsOfNearby: WidgetFace.isFailure(first.error), turn: next)
        return Timeline(entries: entries, policy: .after(next))
    }

    static func sampleEntry(family: WidgetFamily) -> NearbyEntry {
        func row(_ svc: String, _ color: String, _ eta: Int, _ towards: [String], later: [Int] = [], crowd: String? = nil) -> [String: Any]
        {
            var r: [String: Any] = [
                "svc": svc, "color": color, "etaS": eta, "quality": "live", "towards": towards,
                "later": later.map { ["etaS": $0, "quality": "live"] },
            ]
            if let crowd { r["crowd"] = crowd }
            return r
        }
        let json: [String: Any] = [
            "stops": [
                [
                    "stop": ["code": "UTOWN", "name": "UTown", "longName": "University Town"], "opposite": "UTOWN-OPP",
                    "oppositeAcross": true,
                    "walkS": 120, "available": true, "viaText": "to Kent Ridge MRT, Science",
                    "board": [
                        row("D2", "#8e44c9", 250, ["University Health Centre", "COM 3"], later: [900], crowd: "low"),
                        row("A2", "#e2a600", 430, ["TCOMS", "Kent Ridge MRT"], later: [1300]),
                        row("C", "#3aa64c", 700, ["Kent Ridge MRT"]),
                    ],
                ],
                [
                    "stop": ["code": "UTOWN-OPP", "name": "UTown", "longName": "University Town"], "walkS": 150, "available": true,
                    "viaText": "to PGP, Clementi", "board": [row("D1", "#ec4fa0", 130, ["Yusof Ishak House", "COM 3"], later: [720])],
                ],
            ]
        ]
        let data = (try? JSONSerialization.data(withJSONObject: json)) ?? Data()
        struct R: Decodable { let stops: [NearbyStop] }
        let stops = (try? JSONDecoder().decode(R.self, from: data))?.stops
        return NearbyEntry(
            date: Date(), paired: true, stops: stops, fetchedAt: Date(), error: nil, slot: slotID(family), swap: nil, newcomer: NewToNus.on,
            sample: true)
    }
}
