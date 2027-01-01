import CoreLocation

@testable import Terminus

final class FakeManager: CLLocationManager, @unchecked Sendable {
    var held: CLLocation?
    var permission = CLAuthorizationStatus.authorizedWhenInUse
    var accuracy = CLAccuracyAuthorization.fullAccuracy
    var asked = 0
    var questions = 0

    override var location: CLLocation? { held }
    override var authorizationStatus: CLAuthorizationStatus { permission }
    override var accuracyAuthorization: CLAccuracyAuthorization { accuracy }
    override func requestLocation() { asked += 1 }
    override func requestWhenInUseAuthorization() { questions += 1 }

    func arrive(_ fix: CLLocation) {
        held = fix
        delegate?.locationManager?(self, didUpdateLocations: [fix])
    }

    func fail() { delegate?.locationManager?(self, didFailWithError: CLError(.locationUnknown)) }
}

@objc(TestPhone) @MainActor final class TestPhone: NSObject {
    override init() {
        super.init()
        let manager = FakeManager()
        manager.permission = .notDetermined
        Locator.shared = Locator(manager: manager)
    }
}

let pgp = (lat: 1.2917, lon: 103.7803)

func fix(metresAway: Double = 0, acc: Double = 10, ago: TimeInterval = 0) -> CLLocation {
    CLLocation(
        coordinate: .init(latitude: pgp.lat + metresAway / 111_195, longitude: pgp.lon), altitude: 0, horizontalAccuracy: acc,
        verticalAccuracy: 1, timestamp: Date().addingTimeInterval(-ago))
}

@MainActor func latitudes(sentTo line: String) -> [Double?] {
    FakeServer.asked(line).map { asked in
        URLComponents(string: "?" + (asked.query ?? ""))?.queryItems?.first { $0.name == "lat" }?.value.flatMap(Double.init)
    }
}
