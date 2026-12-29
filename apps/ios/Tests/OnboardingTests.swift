import CoreLocation
import XCTest

@testable import Terminus

final class PairCodeTests: XCTestCase {
    func testTypingFillsFromTheLeft() {
        XCTAssertEqual(PairCode.edit(old: "", new: "a"), "A")
        XCTAssertEqual(PairCode.edit(old: "A", new: "Ab"), "AB")
        XCTAssertEqual(PairCode.edit(old: "AB", new: "AB-"), "AB")
        XCTAssertEqual(PairCode.edit(old: "ABCDEF", new: "ABCDEFG"), "ABCDEF")
        XCTAssertEqual(PairCode.edit(old: "ABC", new: "AB"), "AB")
    }

    func testAPasteFindsTheCode() {
        XCTAssertEqual(PairCode.edit(old: "", new: "Your code is 7KQ2XM"), "7KQ2XM")
        XCTAssertEqual(PairCode.edit(old: "AB", new: "AB7KQ2XM"), "7KQ2XM")
        XCTAssertEqual(PairCode.edit(old: "", new: "7KQ 2XM"), "7KQ2XM")
        XCTAssertEqual(PairCode.edit(old: "", new: "7kq-2xm"), "7KQ2XM")
        XCTAssertEqual(PairCode.edit(old: "", new: "7KQ2XM works within"), "7KQ2XM")
    }

    func testScannedPairingCodes() {
        let hosts: Set<String> = ["terminus.run", "old.example"]
        XCTAssertEqual(PairCode.scanned("https://terminus.run/pair?code=n2nfwd", hosts: hosts), "N2NFWD")
        XCTAssertEqual(PairCode.scanned("https://old.example/pair/?code=TEST67", hosts: hosts), "TEST67")
        XCTAssertEqual(PairCode.scanned("TEST78", hosts: hosts), "TEST78")
        XCTAssertNil(PairCode.scanned("https://example.com/pair?code=TEST67", hosts: hosts))
        XCTAssertNil(PairCode.scanned("https://terminus.run/account?code=TEST67", hosts: hosts))
        XCTAssertNil(PairCode.scanned("https://terminus.run/pair", hosts: hosts))
        XCTAssertNil(PairCode.scanned("TEST0O", hosts: hosts))
        XCTAssertNil(PairCode.scanned("hello", hosts: hosts))
    }
}

final class OnboardingTests: XCTestCase {
    func testClockTimes() {
        XCTAssertEqual(setupClock(9 * 60 + 38, hour12: false), "09:38")
        XCTAssertEqual(setupClock(18 * 60 + 36, hour12: false), "18:36")
        let was = Lang.pref
        Lang.pref = "en"
        defer { Lang.pref = was }
        XCTAssertEqual(setupClock(9 * 60 + 38, hour12: true), "9:38 AM")
        XCTAssertEqual(setupClock(10 * 60, hour12: true), "10 AM")
        XCTAssertEqual(setupClock(0, hour12: true), "12 AM")
        XCTAssertEqual(setupClock(12 * 60 + 5, hour12: true), "12:05 PM")
    }

    func testDaysStartOnSunday() {
        let was = Lang.pref
        Lang.pref = "en"
        defer { Lang.pref = was }
        XCTAssertEqual(setupDay(0), "Sun")
        XCTAssertEqual(setupDay(1), "Mon")
        XCTAssertEqual(setupDay(6), "Sat")
    }

    func testNearestStop() throws {
        let json = """
            {"stops":[{"code":"PGP","name":"PGP","lat":1.2913,"lon":103.7805,"services":["A1"]},
                      {"code":"UTOWN","name":"UTown","lat":1.3036,"lon":103.7745,"services":["D2"]},
                      {"code":"NOWHERE","name":"No place","services":[]}],
             "residences":[],"destinations":[],"routes":{}}
            """
        let campus = try JSONDecoder().decode(Campus.self, from: Data(json.utf8))
        XCTAssertEqual(
            OnboardingModel.nearest(campus.stops, to: CLLocationCoordinate2D(latitude: 1.2915, longitude: 103.7807))?.code, "PGP")
        XCTAssertEqual(
            OnboardingModel.nearest(campus.stops, to: CLLocationCoordinate2D(latitude: 1.304, longitude: 103.774))?.code, "UTOWN")
    }

}
