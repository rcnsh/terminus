import Observation

@MainActor @Observable
final class NearestStop {
    private(set) var text: String?
    private(set) var looking = false
    @ObservationIgnored private var asked = 0

    func find(in campus: Campus) async -> Campus.Stop? {
        asked += 1
        let mine = asked
        looking = true
        text = L("Finding the nearest stop…")
        let here = await Locator.shared.fix(maxAge: 120)
        guard mine == asked else { return nil }
        looking = false
        guard let here, let near = OnboardingModel.nearest(campus.stops, to: here.coordinate) else {
            text = L("Couldn't get your location. Choose your stop instead.")
            return nil
        }
        text = L("Picked %@. Change it if you use a different stop.", near.name)
        return near
    }

    func cancel() {
        asked += 1
        looking = false
        text = nil
    }

    func leftPage() {
        if !looking { text = nil }
    }
}
