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
            BusWidgetView(entry: entry)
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
            BusWidgetView(entry: entry)
        }
        .configurationDisplayName(L("Next bus + favourites"))
        .description(L("The next bus, plus buttons for your favourites and nearby departures"))
        .supportedFamilies([.systemMedium, .systemLarge])
        .contentMarginsDisabled()
    }
}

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
