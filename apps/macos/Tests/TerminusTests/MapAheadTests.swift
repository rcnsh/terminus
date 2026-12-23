import Foundation
import Testing

@testable import Terminus

private func folder(checked: TimeInterval? = nil) throws -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent("ahead-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    guard let checked else { return d }
    try Data("PMTiles".utf8).write(to: d.appendingPathComponent("campus-a.pmtiles"))
    try JSONSerialization.data(withJSONObject: ["file": "campus-a.pmtiles", "etag": "\"a\"", "checked": checked])
        .write(to: d.appendingPathComponent("campus.pmtiles.json"))
    return d
}

@MainActor private final class Downloads {
    var began: [Bool] = []
    var fails = false
    private var held: [CheckedContinuation<Void, Never>] = []

    func fetch(_ ahead: Bool, _ pace: Unhurried?) async throws -> Bool {
        began.append(ahead)
        await withCheckedContinuation { held.append($0) }
        if fails, ahead { throw URLError(.dataNotAllowed) }
        return true
    }

    func finish() {
        held.forEach { $0.resume() }
        held = []
    }
}

@MainActor @Suite(.serialized) struct MapAheadTests {
    @Test func aRecentFileIsNotDue() throws {
        let now = Date().timeIntervalSince1970
        #expect(MapFiles.tilesDue(in: try folder(), now: now))
        #expect(MapFiles.tilesDue(in: try folder(checked: now - 8 * 86_400), now: now))
        #expect(!MapFiles.tilesDue(in: try folder(checked: now - 86_400), now: now))
    }

    @Test func aRecentFileMakesNoRequest() async {
        let downloads = Downloads()
        let keeper = TilesKeeper(due: { false }, fetch: downloads.fetch)
        await keeper.keepAhead()
        #expect(downloads.began == [])
    }

    @Test func openingTheMapDuringItMakesOneDownload() async throws {
        let downloads = Downloads()
        let keeper = TilesKeeper(due: { true }, fetch: downloads.fetch)
        let ahead = Task { await keeper.keepAhead() }
        await until { downloads.began == [true] }
        let tap = Task { try await keeper.keep() }
        try await Task.sleep(for: .milliseconds(30))
        downloads.finish()
        #expect(try await tap.value)
        await ahead.value
        #expect(downloads.began == [true])
    }

    @Test func openingTheMapDownloadsItWhenTheOneAheadFails() async throws {
        let downloads = Downloads()
        downloads.fails = true
        let keeper = TilesKeeper(due: { true }, fetch: downloads.fetch)
        let ahead = Task { await keeper.keepAhead() }
        await until { downloads.began == [true] }
        let tap = Task { try await keeper.keep() }
        try await Task.sleep(for: .milliseconds(30))
        downloads.finish()
        await until { downloads.began.count == 2 }
        downloads.finish()
        #expect(try await tap.value)
        await ahead.value
        #expect(downloads.began == [true, false])
    }

    @Test nonisolated func onlyTheMapsFirstDownloadMayUseAMeteredConnection() async throws {
        for (ahead, kept, metered) in [(true, false, false), (false, true, false), (true, true, false), (false, false, true)] {
            var asked: URLRequest?
            _ = try? await MapFiles.keepTiles(in: folder(checked: kept ? 0 : nil), now: Date().timeIntervalSince1970, ahead: ahead) {
                asked = $0
                throw URLError(.cancelled)
            }
            #expect(asked?.allowsExpensiveNetworkAccess == metered, "ahead \(ahead), kept \(kept)")
            #expect(asked?.allowsConstrainedNetworkAccess == metered, "ahead \(ahead), kept \(kept)")
        }
    }

    @Test nonisolated func theStyleIsFetchedOnceForTheMapToOpenOn() async throws {
        let dir = try folder()
        await MapFiles.keepStyle(dark: true, zh: false, in: dir) { path in
            #expect(path == "/map/style.json?theme=dark&lang=en")
            return Data(#"{"version":8,"layers":[]}"#.utf8)
        }
        await MapFiles.keepStyle(dark: true, zh: false, in: dir) { _ in
            Issue.record("asked again")
            return Data()
        }
        #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("style-dark-en.json").path))
    }
}

extension TokenStoreTests {
    @MainActor @Test func theMapWaitsForAFreshCardSetupAndPower() async {
        let app = await launched()
        defer { quit(app) }
        #expect(!app.mayFetchMap(lowPower: false))
        await until { app.plan != nil && app.day != nil && !app.loading }
        try? await Task.sleep(for: .milliseconds(100))
        #expect(app.mayFetchMap(lowPower: false))
        #expect(!app.mayFetchMap(lowPower: true))
        app.needsSetup = true
        #expect(!app.mayFetchMap(lowPower: false))
        app.needsSetup = false
        app.error = "Offline"
        #expect(!app.mayFetchMap(lowPower: false))
        app.error = nil
        app.paired = false
        #expect(!app.mayFetchMap(lowPower: false))
    }
}
