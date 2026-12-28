import XCTest

@testable import Terminus

final class LicencesTests: XCTestCase {
    func testTheAppShipsEveryLicenceWithItsText() {
        let licences = Licence.all()
        XCTAssertTrue(licences.map(\.name).contains("MapLibre Native"))
        for entry in licences { XCTAssertFalse(entry.paragraphs().isEmpty, entry.name) }
    }
}
