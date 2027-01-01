import CoreLocation
import Observation

@MainActor @Observable
final class NearestStop {
    private(set) var text: String?
    private(set) var looking = false
    private(set) var stuck = false
    @ObservationIgnored private var asked = 0

    func find(in campus: Campus, take: (Campus.Stop) -> Bool) async {
        asked += 1
        let mine = asked
        looking = true
        stuck = false
        text = L("Finding the nearest stop…")
        let here = await Self.place()
        guard mine == asked else { return }
        looking = false
        guard let here, let near = OnboardingModel.nearest(campus.stops, to: here.coordinate) else {
            text = L("Couldn't get your location. Choose your stop instead.")
            stuck = true
            return
        }
        guard Self.tellsStopsApart(here) else {
            text = L("Your location is too rough to tell which stop is nearest.")
            stuck = true
            return
        }
        text = take(near) ? L("Picked %@. Change it if you use a different stop.", near.name) : nil
    }

    private static func place() async -> CLLocation? {
        let known = await Locator.shared.fix(maxAge: 120)
        guard let known, !tellsStopsApart(known), !Locator.shared.approximate else { return known }
        return await Locator.shared.fix(maxAge: 0) ?? known
    }

    nonisolated static func tellsStopsApart(_ here: CLLocation) -> Bool { here.acc.map { Api.takesPlace(acc: $0) } ?? false }

    func cancel() {
        asked += 1
        looking = false
        stuck = false
        text = nil
    }

    func leftPage() {
        guard !looking else { return }
        text = nil
        stuck = false
    }
}
