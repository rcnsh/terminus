import Foundation
import Testing

@testable import Terminus

private let day: TimeInterval = 24 * 3600
private let now: TimeInterval = 1_790_000_000

private func scratch() throws -> URL {
    let d = FileManager.default.temporaryDirectory.appendingPathComponent("map-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    return d
}

private func map(_ label: String) -> Data {
    var d = Data("PMTiles".utf8) + Data([3]) + Data(label.utf8)
    d.append(Data(count: MapFiles.minTilesBytes - d.count))
    return d
}

private final class Server: @unchecked Sendable {
    let code: Int, body: Data, etag: String?, length: Int?
    var asked: [URLRequest] = []
    init(_ code: Int, _ body: Data = Data(), etag: String? = "\"v2\"", length: Int? = nil) {
        self.code = code
        self.body = body
        self.etag = etag
        self.length = length ?? body.count
    }
    func fetch(_ req: URLRequest) throws -> (URL, URLResponse) {
        asked.append(req)
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try body.write(to: tmp)
        var headers: [String: String] = [:]
        if let etag { headers["ETag"] = etag }
        if code == 200, let length { headers["Content-Length"] = "\(length)" }
        return (tmp, HTTPURLResponse(url: req.url!, statusCode: code, httpVersion: "HTTP/1.1", headerFields: headers)!)
    }
}

private func keep(_ dir: URL, _ s: Server, at t: TimeInterval = now) async throws -> Bool {
    try await MapFiles.keepTiles(in: dir, now: t) { try s.fetch($0) }
}

private func kept(_ dir: URL, checked: TimeInterval, etag: String = "\"v1\"") throws {
    try map("old map").write(to: dir.appendingPathComponent("campus.pmtiles"))
    try JSONSerialization.data(withJSONObject: ["etag": etag, "checked": checked]).write(
        to: dir.appendingPathComponent("campus.pmtiles.json"))
}

private func read(_ dir: URL) -> String? {
    guard let file = MapFiles.currentTiles(in: dir), let d = try? Data(contentsOf: file) else { return nil }
    return String(decoding: d.dropFirst(8).prefix { $0 != 0 }, as: UTF8.self)
}
private func meta(_ dir: URL) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("campus.pmtiles.json")))) as? [String: Any] ?? [:]
}

@Test func theFirstMapIsDownloaded() async throws {
    let dir = try scratch()
    let s = Server(200, map("new map"))
    #expect(try await keep(dir, s))
    #expect(s.asked.first?.value(forHTTPHeaderField: "if-none-match") == nil)
    #expect(read(dir) == "new map")
    #expect(meta(dir)["etag"] as? String == "\"v2\"")
    #expect(meta(dir)["checked"] as? Double == now)
}

@Test func aMapCheckedThisWeekIsNotAskedAbout() async throws {
    let dir = try scratch()
    try kept(dir, checked: now - 6 * day)
    let s = Server(200, map("new map"))
    #expect(try await !keep(dir, s))
    #expect(s.asked.isEmpty)
    #expect(read(dir) == "old map")
}

@Test func anUnchangedMapIsKeptAndCheckedAgainInAWeek() async throws {
    let dir = try scratch()
    try kept(dir, checked: now - 8 * day)
    let s = Server(304, etag: nil)
    #expect(try await !keep(dir, s))
    #expect(s.asked.first?.value(forHTTPHeaderField: "if-none-match") == "\"v1\"")
    #expect(read(dir) == "old map")
    #expect(meta(dir)["checked"] as? Double == now)
    #expect(meta(dir)["etag"] as? String == "\"v1\"")
}

@Test func aCutOffDownloadLeavesTheOldMap() async throws {
    let dir = try scratch()
    try kept(dir, checked: now - 8 * day)
    let whole = map("new map")
    await #expect(throws: ApiError.self) { try await keep(dir, Server(200, whole.prefix(whole.count - 10), length: whole.count)) }
    #expect(read(dir) == "old map")
    #expect(meta(dir)["checked"] as? Double == now - 8 * day)
}

@Test func anErrorKeepsTheOldMap() async throws {
    let dir = try scratch()
    try kept(dir, checked: now - 8 * day)
    await #expect(throws: ApiError.self) { try await keep(dir, Server(503)) }
    #expect(read(dir) == "old map")
}

@Test func aPageThatIsntAMapKeepsTheOldOne() async throws {
    let dir = try scratch()
    try kept(dir, checked: now - 8 * day)
    await #expect(throws: ApiError.self) { try await keep(dir, Server(200, Data("<!DOCTYPE html><title>Sign in</title>".utf8))) }
    #expect(read(dir) == "old map")
}

@Test func aNewerMapHasANameOfItsOwn() async throws {
    let dir = try scratch()
    try kept(dir, checked: now - 8 * day)
    #expect(try await keep(dir, Server(200, map("new map"))))
    #expect(read(dir) == "new map")
    #expect(MapFiles.currentTiles(in: dir)?.lastPathComponent != "campus.pmtiles")
    #expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("campus.pmtiles").path))
}

@Test func eachServerKeepsItsOwnMap() {
    #expect(MapFiles.folder(for: "https://terminus.rcn.sh") == "terminus.rcn.sh")
    #expect(MapFiles.folder(for: "http://localhost:8789") == "localhost-8789")
    #expect(MapFiles.folder(for: "nonsense") == "default")
}

@Test func aStyleIsOnlyAStyleIfItReadsAsOne() {
    #expect(MapFiles.styleJSON(Data(#"{"version": 8, "layers": []}"#.utf8)) != nil)
    #expect(MapFiles.styleJSON(Data("<!DOCTYPE html><title>Sign in</title>".utf8)) == nil, "a Wi-Fi sign-in page")
    #expect(MapFiles.styleJSON(Data(#"{"error": "busy"}"#.utf8)) == nil)
}

private func styled(_ paper: String) -> Data {
    Data(#"{"version":8,"sources":{},"layers":[{"id":"\#(paper)","type":"background"}]}"#.utf8)
}

private func paper(_ shown: URL?) throws -> String? {
    let o = try JSONSerialization.jsonObject(with: Data(contentsOf: try #require(shown))) as? [String: Any]
    return (o?["layers"] as? [[String: Any]])?.first?["id"] as? String
}

private func keepStyle(_ paper: String, age: TimeInterval, in dir: URL) throws -> URL {
    let kept = dir.appendingPathComponent("style-light-en.json")
    try styled(paper).write(to: kept)
    try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-age)], ofItemAtPath: kept.path)
    return kept
}

@Test(.timeLimit(.minutes(1))) func anOldStyleShowsAtOnceAndTheNewOneNextTime() async throws {
    let dir = try scratch()
    let kept = try keepStyle("old", age: 2 * 3600, in: dir)
    let (gate, open) = AsyncStream<Void>.makeStream()
    let asked = Mutex(0)
    let fetch: MapFiles.FetchStyle = { _ in
        asked.withLock { $0 += 1 }
        for await _ in gate { break }
        return styled("new")
    }
    #expect(try paper(await MapFiles.style(dark: false, zh: false, in: dir, fetch: fetch)) == "old")
    #expect(try paper(await MapFiles.style(dark: false, zh: false, in: dir, fetch: fetch)) == "old")
    open.yield()
    for _ in 0..<200 where try Data(contentsOf: kept) != styled("new") { try await Task.sleep(for: .milliseconds(10)) }
    #expect(asked.withLock { $0 } == 1, "one check at a time")
    #expect(try paper(await MapFiles.style(dark: false, zh: false, in: dir, fetch: fetch)) == "new")
    #expect(asked.withLock { $0 } == 1, "and none for an hour after it")
}

@Test func aStyleIsWaitedForOnlyWhenNoneIsKept() async throws {
    let dir = try scratch()
    #expect(await MapFiles.style(dark: false, zh: false, in: dir) { _ in throw URLError(.timedOut) } == nil)
    #expect(try paper(await MapFiles.style(dark: false, zh: false, in: dir) { _ in styled("first") }) == "first")
}

@Test func anAnswerThatIsNoStyleLeavesTheKeptOne() async throws {
    let dir = try scratch()
    let kept = try keepStyle("old", age: 2 * 3600, in: dir)
    let asked = Mutex(false)
    _ = await MapFiles.style(dark: false, zh: false, in: dir) { _ in
        asked.withLock { $0 = true }
        return Data("<html>".utf8)
    }
    for _ in 0..<200 where !asked.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    #expect(try Data(contentsOf: kept) == styled("old"))
}

private actor Download {
    private(set) var asked: [URLRequest] = []
    private var priority: MapFiles.Priority?
    private var held: [CheckedContinuation<Void, Never>] = []
    private var open = false
    private let refuses: Bool

    init(refuses: Bool = false) { self.refuses = refuses }

    func fetch(_ req: URLRequest, _ priority: MapFiles.Priority?) async throws -> (URL, URLResponse) {
        asked.append(req)
        self.priority = priority
        if !open { await withCheckedContinuation { held.append($0) } }
        if refuses, asked.count == 1 { throw URLError(.networkConnectionLost) }
        return try Server(200, map("new map")).fetch(req)
    }

    func finish() {
        for h in held { h.resume() }
        held = []
    }

    func finishAll() {
        open = true
        finish()
    }
}

@MainActor private func until(_ done: () async -> Bool) async {
    for _ in 0..<300 {
        if await done() { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("never")
}

@Suite(.serialized) @MainActor struct MapAheadTests {
    @Test(.timeLimit(.minutes(1))) func aTapDuringTheDownloadJoinsIt() async throws {
        let dir = try scratch()
        let download = Download()
        let ahead = Task { try await MapFiles.keepTiles(ahead: true, in: dir) { try await download.fetch($0, $1) } }
        await until { await download.asked.count == 1 }
        let tap = Task { try await MapFiles.keepTiles(in: dir) { try await download.fetch($0, $1) } }
        try await Task.sleep(for: .milliseconds(50))
        await download.finishAll()
        #expect(try await ahead.value)
        #expect(try await tap.value, "the map is told there is a new file")
        #expect(await download.asked.count == 1)
        #expect(await download.asked[0].allowsExpensiveNetworkAccess == false)
        #expect(await download.asked[0].allowsConstrainedNetworkAccess == false)
    }

    @Test func aTapAfterAFailureDownloadsOnAnyConnection() async throws {
        let dir = try scratch()
        let download = Download(refuses: true)
        let ahead = Task { try? await MapFiles.keepTiles(ahead: true, in: dir) { try await download.fetch($0, $1) } }
        await until { await download.asked.count == 1 }
        let tap = Task { try await MapFiles.keepTiles(in: dir) { try await download.fetch($0, $1) } }
        try await Task.sleep(for: .milliseconds(50))
        await download.finish()
        await until { await download.asked.count == 2 }
        await download.finish()
        #expect(await ahead.value == nil)
        #expect(try await tap.value)
        #expect(await download.asked[1].allowsExpensiveNetworkAccess)
    }

    @Test func theWeeklyCheckWaitsForAnUnmeteredConnection() async throws {
        let dir = try scratch()
        try kept(dir, checked: now - 8 * day)
        let s = Server(304)
        _ = try await keep(dir, s)
        #expect(s.asked[0].allowsExpensiveNetworkAccess == false)
        let first = Server(200, map("new map"))
        _ = try await keep(try scratch(), first)
        #expect(first.asked[0].allowsExpensiveNetworkAccess, "the map a user is waiting for")
    }

    @Test func eachConditionAloneStopsIt() {
        func of(_ change: (inout MapAhead.Conditions) -> Void) -> MapAhead.Conditions.Answer {
            var c = MapAhead.Conditions(signedIn: true, setUp: true, freshCardShown: true, asking: false, lowPower: false, mapDue: true)
            change(&c)
            return c.answer
        }
        #expect(of { _ in } == .go)
        #expect(of { $0.signedIn = false } == .no)
        #expect(of { $0.setUp = false } == .no)
        #expect(of { $0.freshCardShown = false } == .no)
        #expect(of { $0.lowPower = true } == .no)
        #expect(of { $0.mapDue = false } == .no)
        #expect(of { $0.asking = true } == .soon)
    }

    @Test func itGoesOnceAfterTheCardHasStayedAndWaitsForRequests() async throws {
        var asking = true
        var fetched = 0
        let ahead = MapAhead(
            afterCard: .milliseconds(80), busyRetry: .milliseconds(20),
            conditions: { .init(signedIn: true, setUp: true, freshCardShown: true, asking: asking, lowPower: false, mapDue: true) },
            fetch: { _, _ in fetched += 1 })
        ahead.freshCard(shown: true)
        try await Task.sleep(for: .milliseconds(20))
        ahead.freshCard(shown: false)
        try await Task.sleep(for: .milliseconds(120))
        #expect(!ahead.went, "left before the ten seconds")
        ahead.freshCard(shown: true)
        try await Task.sleep(for: .milliseconds(160))
        #expect(fetched == 0, "a request is in flight")
        asking = false
        await until { fetched == 1 }
        ahead.freshCard(shown: false)
        ahead.freshCard(shown: true)
        try await Task.sleep(for: .milliseconds(150))
        #expect(fetched == 1, "once a launch")
    }
}
