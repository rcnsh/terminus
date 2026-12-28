import Foundation
import Testing

@testable import Terminus

private func campus(_ name: String) -> Data {
    Data(#"{"stops":[{"code":"COM3","name":"\#(name)","lat":1.29,"lon":103.77}],"routes":{"D2":{"seq":["COM3"]}}}"#.utf8)
}

private func name(_ c: CampusCopy) -> String? { c.map.stops.first?.name }

private func keep(_ data: Data, in dir: URL, age: TimeInterval, etag: String = "\"v1\"") throws {
    let file = MapFiles.campusFile(zh: false, in: dir)
    try data.write(to: file)
    try Data(etag.utf8).write(to: dir.appendingPathComponent("campus-en.etag"))
    try FileManager.default.setAttributes([.modificationDate: Date().addingTimeInterval(-age)], ofItemAtPath: file.path)
}

private func savedAt(_ dir: URL) -> Date? {
    (try? FileManager.default.attributesOfItem(atPath: MapFiles.campusFile(zh: false, in: dir).path))?[.modificationDate] as? Date
}

private actor Server {
    var asked: [String?] = []
    private var held: [CheckedContinuation<Void, Never>] = []
    private var opened: Bool

    init(holding: Bool = false) { opened = !holding }

    func ask(_ etag: String?) async {
        asked.append(etag)
        if !opened { await withCheckedContinuation { held.append($0) } }
    }

    func open() {
        opened = true
        held.forEach { $0.resume() }
        held = []
    }
}

private final class Reader {}

@MainActor private func soon(_ done: () async -> Bool) async {
    for _ in 0..<200 {
        if await done() { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
}

@MainActor private func store(
    _ dir: URL, bundled: @escaping CampusStore.Bundled = { _ in nil }, fetch: @escaping CampusStore.Fetch
) -> CampusStore {
    CampusStore(dir: { dir }, zh: { false }, fetch: fetch, bundled: bundled, refused: { _, _ in })
}

@Test func whatALookDoesByTheKeptCopysAge() {
    #expect(!MapFiles.isFresh(age: nil))
    #expect(MapFiles.isFresh(age: 0))
    #expect(MapFiles.isFresh(age: 3599))
    #expect(!MapFiles.isFresh(age: 3600))
    #expect(!MapFiles.isFresh(age: 30 * 24 * 3600))
    #expect(!MapFiles.isFresh(age: -60), "a clock set back asks again")
}

@MainActor @Test func anOldCopyShowsAtOnceAndIsReplacedInPlace() async throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 2 * 3600)
    let server = Server(holding: true)
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        return (campus("COM 3"), "\"v2\"")
    }
    var changed: [String?] = []
    let reader = Reader()
    let first = try await s.load(reader, token: "t") { changed.append(name($0)) }
    #expect(name(first) == "COM3")
    #expect(changed.isEmpty)
    await server.open()
    await soon { !changed.isEmpty }
    #expect(changed == ["COM 3"])
    #expect(await server.asked == ["\"v1\""], "the ETag kept with the copy")
    #expect(MapFiles.readCampus(zh: false, in: dir)?.data == campus("COM 3"))
    #expect(MapFiles.readCampus(zh: false, in: dir)?.etag == "\"v2\"")
    #expect(name(try await s.load(reader, token: "t") { _ in }) == "COM 3")
    #expect(await server.asked.count == 1)
}

@MainActor @Test func readingTheKeptCopyAheadAsksForNothing() async throws {
    let dir = try scratch()
    let server = Server()
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        return nil
    }
    await s.readKept()
    try keep(campus("COM3"), in: dir, age: 60)
    await s.readKept()
    try FileManager.default.removeItem(at: MapFiles.campusFile(zh: false, in: dir))
    #expect(name(try await s.load(Reader(), token: "t") { _ in }) == "COM3")
    try await Task.sleep(for: .milliseconds(50))
    #expect(await server.asked.isEmpty)
}

@MainActor @Test func anUnchangedCampusCountsAsNewAgain() async throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 2 * 3600)
    let server = Server()
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        return nil
    }
    _ = try await s.load(Reader(), token: "t") { _ in }
    await soon { (savedAt(dir).map { Date().timeIntervalSince($0) } ?? .infinity) < 60 }
    #expect(MapFiles.isFresh(age: savedAt(dir).map { Date().timeIntervalSince($0) }))
    _ = try await s.load(Reader(), token: "t") { _ in }
    try await Task.sleep(for: .milliseconds(50))
    #expect(await server.asked.count == 1)
}

@MainActor @Test func aFailedCheckIsTriedAgainAtTheNextLook() async throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 2 * 3600)
    let server = Server()
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        if await server.asked.count == 1 { throw URLError(.timedOut) }
        return nil
    }
    _ = try await s.load(Reader(), token: "t") { _ in }
    await soon { await server.asked.count == 1 }
    try await Task.sleep(for: .milliseconds(20))
    _ = try await s.load(Reader(), token: "t") { _ in }
    await soon { await server.asked.count == 2 }
    #expect(await server.asked.count == 2)
}

@MainActor @Test func oneCheckAtATime() async throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 2 * 3600)
    let server = Server(holding: true)
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        return nil
    }
    _ = try await s.load(Reader(), token: "t") { _ in }
    _ = try await s.load(Reader(), token: "t") { _ in }
    await soon { await server.asked.count == 1 }
    try await Task.sleep(for: .milliseconds(30))
    #expect(await server.asked.count == 1)
    await server.open()
}

@MainActor @Test func withNothingKeptTheLookWaits() async throws {
    let dir = try scratch()
    let server = Server()
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        return (campus("COM3"), "\"v1\"")
    }
    #expect(name(try await s.load(Reader(), token: "t") { _ in }) == "COM3")
    #expect(await server.asked == [nil])
    #expect(MapFiles.readCampus(zh: false, in: dir)?.data == campus("COM3"))
}

@MainActor @Test func onlyACampusIsKept() async throws {
    let dir = try scratch()
    let before = Data("<!DOCTYPE html><title>Sign in</title>".utf8)
    try keep(before, in: dir, age: 10)
    let server = Server()
    let s = store(dir) { _, etag, _ in
        await server.ask(etag)
        return (Data("<!DOCTYPE html><title>Try later</title>".utf8), "\"v2\"")
    }
    await #expect(throws: DecodingError.self) { try await s.load(Reader(), token: "t") { _ in } }
    #expect(await server.asked == [nil])
    #expect(MapFiles.readCampus(zh: false, in: dir)?.data == before)
    #expect(MapFiles.readCampus(zh: false, in: dir)?.etag == "\"v1\"")
}

@MainActor @Test func aRefusalFoundInTheBackgroundIsActedOn() async throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 2 * 3600)
    var refused: [(Int, String?)] = []
    let s = CampusStore(
        dir: { dir }, zh: { false }, fetch: { _, _, _ in throw ApiError(status: 401, message: "signed out") },
        refused: { e, token in refused.append((e.status, token)) })
    #expect(name(try await s.load(Reader(), token: "t") { _ in }) == "COM3")
    await soon { !refused.isEmpty }
    #expect(refused.map(\.0) == [401])
    #expect(refused.map(\.1) == ["t"])
}

@MainActor @Test func theBundledCampusShowsAtOnceAndIsCheckedOnceThereIsAnAccount() async throws {
    let dir = try scratch()
    let server = Server()
    let s = store(dir, bundled: { _ in (campus("bundled"), "\"b1\"") }) { _, etag, _ in
        await server.ask(etag)
        return nil
    }
    #expect(name(try await s.load(Reader(), token: nil) { _ in }) == "bundled")
    #expect(s.inMemory.flatMap(name) == "bundled")
    try await Task.sleep(for: .milliseconds(50))
    #expect(await server.asked.isEmpty, "no account to ask with")
    #expect(name(try await s.load(Reader(), token: "t") { _ in }) == "bundled")
    await soon { MapFiles.readCampus(zh: false, in: dir)?.etag != nil }
    #expect(await server.asked == ["\"b1\""])
    #expect(MapFiles.readCampus(zh: false, in: dir)?.data == campus("bundled"), "unchanged: kept as it is")
    #expect(MapFiles.readCampus(zh: false, in: dir)?.etag == "\"b1\"")
    _ = try await s.load(Reader(), token: "t") { _ in }
    try await Task.sleep(for: .milliseconds(50))
    #expect(await server.asked.count == 1)
}

@MainActor @Test func aCampusKeptFromTheServerIsUsedBeforeTheBundledOne() async throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 60)
    let s = store(dir, bundled: { _ in (campus("bundled"), "\"b1\"") }) { _, _, _ in nil }
    #expect(name(try await s.load(Reader(), token: "t") { _ in }) == "COM3")
}

@Test func aListThatCannotBeWrittenKeepsTheOldOneAndItsTag() throws {
    let dir = try scratch()
    try keep(campus("COM3"), in: dir, age: 0)
    let file = MapFiles.campusFile(zh: false, in: dir).path
    try FileManager.default.setAttributes([.immutable: true], ofItemAtPath: file)
    defer { try? FileManager.default.setAttributes([.immutable: false], ofItemAtPath: file) }
    MapFiles.saveCampus(campus("COM 3"), etag: "\"v2\"", zh: false, in: dir)
    let kept = MapFiles.readCampus(zh: false, in: dir)
    #expect(kept?.data == campus("COM3"))
    #expect(kept?.etag == "\"v1\"", "the new tag would hide the new list until the next change")
}

@MainActor @Test func aFullPhoneStillOpensOnTheBundledList() async throws {
    let dir = try scratch()
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: dir.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: dir.path) }
    let server = Server()
    let s = store(dir, bundled: { _ in (campus("COM3"), "\"v1\"") }) { _, etag, _ in
        await server.ask(etag)
        return nil
    }
    let copy = try await s.load(Reader(), token: "t") { _ in }
    #expect(name(copy) == "COM3")
    await soon { await !server.asked.isEmpty }
    try? await Task.sleep(for: .milliseconds(100))
    #expect(MapFiles.readCampus(zh: false, in: dir) == nil)
}

@MainActor @Test func aLateListInTheOtherLanguageIsNeitherShownNorKeptAsTheCurrentOne() async throws {
    let dir = try scratch()
    let server = Server(holding: true)
    var zh = false
    let s = CampusStore(
        dir: { dir }, zh: { zh },
        fetch: { _, etag, zh in
            await server.ask(etag)
            return (campus(zh ? "中文" : "English"), nil)
        }, bundled: { _ in nil }, refused: { _, _ in })
    let reader = Reader()
    let english = Task { try await s.load(reader, token: "t") { _ in } }
    await soon { await server.asked.count == 1 }
    zh = true
    let chinese = Task { try await s.load(reader, token: "t") { _ in } }
    await soon { await server.asked.count == 2 }
    await server.open()
    #expect(name(try await chinese.value) == "中文")
    await #expect(throws: CancellationError.self) { try await english.value }
    zh = false
    #expect(name(try await s.load(reader, token: "t") { _ in }) == "English")
    #expect(MapFiles.readCampus(zh: true, in: dir)?.data == campus("中文"))
    #expect(MapFiles.readCampus(zh: false, in: dir)?.data == campus("English"))
}
