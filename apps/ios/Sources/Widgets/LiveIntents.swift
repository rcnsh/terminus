import AppIntents

struct EndTripUpdateIntent: LiveActivityIntent {
    static let title = LocalizedStringResource("End this trip update", table: "Widgets")
    static let isDiscoverable = false

    @Parameter(title: LocalizedStringResource("Trip", table: "Widgets")) var trip: String

    init() {}

    init(trip: String) { self.trip = trip }

    func perform() async throws -> some IntentResult {
        EndedTrips.add(trip)
        #if TERMINUS_APP
            await LiveTrip.riderEnded(trip)
        #endif
        return .result()
    }
}
