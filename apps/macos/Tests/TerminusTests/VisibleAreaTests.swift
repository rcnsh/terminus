import CoreGraphics
import Foundation
import Testing

@testable import Terminus

private struct AreaCase: Decodable, CustomTestStringConvertible {
    struct Camera: Decodable {
        let center: [Double]
        let zoom: Double
        var camera: MapCamera { MapCamera(lat: center[1], lon: center[0], zoom: zoom) }
    }

    let name: String
    let does: String
    let size: [Double]
    let covers: [[Double]]
    let point: [Double]?
    let camera: Camera?
    let zoom: Double?
    let bounds: [[Double]]?
    let minZoom: Double?
    let gives: Camera?

    var testDescription: String { name }

    var answer: MapCamera? {
        let area = VisibleArea(
            size: CGSize(width: size[0], height: size[1]),
            covers: covers.map { CGRect(x: $0[0], y: $0[1], width: $0[2] - $0[0], height: $0[3] - $0[1]) })
        switch does {
        case "show": return area.show(lat: point![1], lon: point![0], from: camera!.camera)
        case "centre": return area.centre(lat: point![1], lon: point![0], zoom: zoom!)
        default: return area.fit(bounds!.flatMap { $0 }, minZoom: minZoom!)
        }
    }
}

private struct AreaCases: Decodable { let cases: [AreaCase] }

private let areaCases = try! JSONDecoder().decode(
    AreaCases.self,
    from: Data(
        contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../../fixtures/visible-area.json"))
).cases

@Test(arguments: areaCases) private func theCameraKeepsWhatIsChosenInView(_ c: AreaCase) {
    let got = c.answer
    guard let want = c.gives?.camera else {
        #expect(got == nil)
        return
    }
    #expect(got != nil)
    guard let got else { return }
    #expect(abs(got.lat - want.lat) < 1e-6 && abs(got.lon - want.lon) < 1e-6 && abs(got.zoom - want.zoom) < 1e-4)
}
