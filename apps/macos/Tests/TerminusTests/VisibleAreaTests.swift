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
    let stop: String?
    let text: Double?

    var testDescription: String { name }

    var answer: MapCamera? {
        let area = VisibleArea(
            size: CGSize(width: size[0], height: size[1]),
            covers: covers.map { CGRect(x: $0[0], y: $0[1], width: $0[2] - $0[0], height: $0[3] - $0[1]) })
        let keep = stop.map { Keep.named($0, text: text!) } ?? .mark
        switch does {
        case "show": return area.show(lat: point![1], lon: point![0], from: camera!.camera, keep: keep)
        case "centre": return area.centre(lat: point![1], lon: point![0], zoom: zoom!, keep: keep)
        default:
            return area.fit(
                bounds!.flatMap { $0 }, minZoom: minZoom!, mark: stop.map { _ in Marked(lat: point![1], lon: point![0], keep: keep) })
        }
    }
}

private struct CountCase: Decodable, CustomTestStringConvertible {
    let name: String
    let size: [Double]
    let covers: [[Double]]
    let count: [Double]
    let bounds: [[Double]]
    let point: [Double]
    let stop: String
    let text: Double
    let minZoom: Double
    let gives: AreaCase.Camera
    let yields: Bool

    var testDescription: String { name }
}

private struct AreaCases: Decodable {
    let cases: [AreaCase]
    let counts: [CountCase]
}

private let shared = try! JSONDecoder().decode(
    AreaCases.self,
    from: Data(
        contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../../fixtures/visible-area.json"))
)

@Test(arguments: shared.cases) private func theCameraKeepsWhatIsChosenInView(_ c: AreaCase) {
    let got = c.answer
    guard let want = c.gives?.camera else {
        #expect(got == nil)
        return
    }
    #expect(got != nil)
    guard let got else { return }
    #expect(abs(got.lat - want.lat) < 1e-6 && abs(got.lon - want.lon) < 1e-6 && abs(got.zoom - want.zoom) < 1e-4)
}

@Test(arguments: shared.counts) private func theBusCountGivesWayToTheNameOnlyWhereThereIsNoRoomForBoth(_ c: CountCase) throws {
    func rect(_ r: [Double]) -> CGRect { CGRect(x: r[0], y: r[1], width: r[2] - r[0], height: r[3] - r[1]) }
    let area = VisibleArea(size: CGSize(width: c.size[0], height: c.size[1]), covers: c.covers.map(rect))
    let mark = Marked(lat: c.point[1], lon: c.point[0], keep: .named(c.stop, text: c.text))
    let got = area.beside(rect(c.count), from: MapCamera(lat: 0, lon: 0, zoom: 13), mark: mark) {
        $0.fit(c.bounds.flatMap { $0 }, minZoom: c.minZoom, mark: mark)
    }
    let (to, want) = (try #require(got.to), c.gives.camera)
    #expect(abs(to.lat - want.lat) < 1e-6 && abs(to.lon - want.lon) < 1e-6 && abs(to.zoom - want.zoom) < 1e-4)
    #expect(got.countYields == c.yields)
}
