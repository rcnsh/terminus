import SwiftUI
import WidgetKit

@main
struct TerminusWidgets: WidgetBundle {
    var body: some Widget {
        NextBusWidget()
        PlacesWidget()
        NearbyWidget()
        TripLiveActivity()
    }
}

struct NextBusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "next", provider: BusProvider(kind: "next")) { entry in
            BusWidgetView(entry: entry, kind: "next")
        }
        .configurationDisplayName(L("Next bus"))
        .description(L("The next bus to wherever you're going next"))
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryCircular, .accessoryInline])
        .contentMarginsDisabled()
    }
}

struct PlacesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "places", provider: BusProvider(kind: "places")) { entry in
            BusWidgetView(entry: entry, kind: "places")
        }
        .configurationDisplayName(L("Next bus + favourites"))
        .description(L("The next bus, plus buttons for your favourites and nearby departures"))
        .supportedFamilies([.systemMedium, .systemLarge])
        .contentMarginsDisabled()
    }
}

extension WidgetTiming {
    static func log(asked: Date, kind: String, family: WidgetFamily) {
        PerfLog.write(
            "widget_timeline", ms: Date().timeIntervalSince(asked) * 1000, start: .warm, [("kind", kind), ("family", "\(family)")])
    }
}
