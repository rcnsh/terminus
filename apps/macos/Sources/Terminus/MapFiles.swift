import Foundation

enum MapFiles {
    private static let tiles = "campus.pmtiles"
    private static let checkS: TimeInterval = 7 * 24 * 3600
    static let freshS: TimeInterval = 3600
    static let minTilesBytes = 64 * 1024

    static var dir: URL {
        let d = TokenStore.fileURL.deletingLastPathComponent().appendingPathComponent("map")
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    enum CampusRead: Equatable {
        case kept, keptThenCheck, wait

        static func of(age: TimeInterval?) -> CampusRead {
            guard let age else { return .wait }
            return age >= 0 && age < freshS ? .kept : .keptThenCheck
        }
    }

    static func campusFile(zh: Bool, in dir: URL) -> URL { dir.appendingPathComponent("campus-\(zh ? "zh" : "en").json") }
    private static func campusTag(zh: Bool, in dir: URL) -> URL { dir.appendingPathComponent("campus-\(zh ? "zh" : "en").etag") }

    static var shipped: URL? { Bundle.main.resourceURL?.appendingPathComponent("setup") }

    static func shippedCampus(zh: Bool, in shipped: URL?) -> (data: Data, etag: String)? {
        guard let shipped, let data = try? Data(contentsOf: campusFile(zh: zh, in: shipped)),
            let etag = try? String(contentsOf: campusTag(zh: zh, in: shipped), encoding: .utf8)
        else { return nil }
        return (data, etag)
    }

    static func readCampus(zh: Bool, in dir: URL, shipped: URL? = MapFiles.shipped) -> (data: Data, savedAt: Date?, etag: String?)? {
        let file = campusFile(zh: zh, in: dir)
        let old = dir.appendingPathComponent("campus.json")
        if !FileManager.default.fileExists(atPath: file.path), FileManager.default.fileExists(atPath: old.path) {
            try? FileManager.default.moveItem(at: old, to: file)
            try? FileManager.default.moveItem(at: dir.appendingPathComponent("campus.etag"), to: campusTag(zh: zh, in: dir))
            try? FileManager.default.setAttributes([.modificationDate: Date.distantPast], ofItemAtPath: file.path)
        }
        if !FileManager.default.fileExists(atPath: file.path), let shipped = shippedCampus(zh: zh, in: shipped) {
            saveCampus(shipped.data, etag: shipped.etag, zh: zh, in: dir)
            try? FileManager.default.setAttributes([.modificationDate: Date.distantPast], ofItemAtPath: file.path)
        }
        guard let data = try? Data(contentsOf: file) else { return nil }
        let at = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date
        let etag = (try? String(contentsOf: campusTag(zh: zh, in: dir), encoding: .utf8)).flatMap { $0.isEmpty ? nil : $0 }
        return (data, at, etag)
    }

    static func saveCampus(_ data: Data, etag: String?, zh: Bool, in dir: URL) {
        try? data.write(to: campusFile(zh: zh, in: dir), options: .atomic)
        let tagFile = campusTag(zh: zh, in: dir)
        if let etag { try? Data(etag.utf8).write(to: tagFile, options: .atomic) } else { try? FileManager.default.removeItem(at: tagFile) }
    }

    static func touchCampus(zh: Bool, in dir: URL) {
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: campusFile(zh: zh, in: dir).path)
    }

    private static func fresh(_ file: URL) -> Bool {
        guard let at = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date else { return false }
        return CampusRead.of(age: Date().timeIntervalSince(at)) == .kept
    }

    typealias FetchStyle = @Sendable (_ path: String) async throws -> Data

    private static func fetchStyle(_ path: String, to kept: URL, _ fetch: FetchStyle) async -> [String: Any]? {
        guard let data = try? await fetch(path), let json = styleJSON(data) else { return nil }
        try? data.write(to: kept, options: .atomic)
        return json
    }

    private static let checkLock = NSLock()
    nonisolated(unsafe) private static var checking: Set<String> = []

    private static func checkStyle(_ path: String, _ kept: URL, _ fetch: @escaping FetchStyle) {
        guard checkLock.withLock({ checking.insert(kept.path).inserted }) else { return }
        Task.detached(priority: .utility) {
            _ = await fetchStyle(path, to: kept, fetch)
            _ = checkLock.withLock { checking.remove(kept.path) }
        }
    }

    static func style(
        dark: Bool, zh: Bool, in dir: URL = MapFiles.dir, fetch: @escaping FetchStyle = { try await get($0, token: nil) }
    ) async -> URL? {
        let theme = dark ? "dark" : "light"
        let lang = zh ? "zh" : "en"
        let (kept, path) = styleFile(dark: dark, zh: zh, in: dir)
        var json = (try? Data(contentsOf: kept)).flatMap(styleJSON)
        if json == nil {
            json = await fetchStyle(path, to: kept, fetch)
        } else if !fresh(kept) {
            checkStyle(path, kept, fetch)
        }
        guard var json else { return nil }
        json = currentTiles(in: dir).map { localTiles(json, path: $0.path) } ?? withoutBaseMap(json)
        let out = dir.appendingPathComponent("shown-\(theme)-\(lang)-\(UUID().uuidString).json")
        guard let bytes = try? JSONSerialization.data(withJSONObject: json), (try? bytes.write(to: out)) != nil else { return nil }
        return out
    }

    static func dropStyles(except shown: URL, in dir: URL = MapFiles.dir) {
        for old in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        where old.hasPrefix("shown-") && old != shown.lastPathComponent {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(old))
        }
    }

    private static func styleJSON(_ data: Data) -> [String: Any]? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], o["version"] != nil, o["layers"] is [Any] else {
            return nil
        }
        return o
    }

    private static func meta(in dir: URL) -> URL { dir.appendingPathComponent("\(tiles).json") }
    private static func readMeta(in dir: URL) -> [String: Any]? {
        (try? Data(contentsOf: meta(in: dir))).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
    }

    static var current: URL? { currentTiles(in: dir) }

    static func currentTiles(in dir: URL) -> URL? {
        guard let name = readMeta(in: dir)?["file"] as? String else { return nil }
        let file = dir.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    static var hasTiles: Bool { current != nil }

    static func isPMTiles(_ head: Data, size: Int) -> Bool {
        size >= minTilesBytes && head.count >= 8 && head.prefix(7) == Data("PMTiles".utf8) && head[head.startIndex + 7] == 3
    }

    static func looksLikeTiles(_ file: URL) -> Bool {
        guard let h = try? FileHandle(forReadingFrom: file) else { return false }
        defer { try? h.close() }
        let head = (try? h.read(upToCount: 8)) ?? Data()
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? 0
        return isPMTiles(head, size: size)
    }

    static func dropTiles(in dir: URL = MapFiles.dir) {
        if let file = currentTiles(in: dir) { try? FileManager.default.removeItem(at: file) }
        try? FileManager.default.removeItem(at: meta(in: dir))
    }

    static func styleLoaded(_ style: URL) {
        guard let file = current, let text = try? String(contentsOf: style, encoding: .utf8),
            text.contains(file.lastPathComponent)
        else { return }
        for old in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        where old.hasPrefix("campus") && old.hasSuffix(".pmtiles") && old != file.lastPathComponent {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(old))
        }
    }

    static func readsTiles(_ style: URL) -> Bool {
        (try? String(contentsOf: style, encoding: .utf8))?.contains(".pmtiles") == true
    }

    static func withoutBaseMap(_ style: [String: Any]) -> [String: Any] {
        var s = style
        s["sources"] = [String: Any]()
        s["layers"] = (style["layers"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "background" }
        return s
    }

    static func localTiles(_ style: [String: Any], path: String) -> [String: Any] {
        var s = style
        guard var sources = style["sources"] as? [String: Any] else { return style }
        for (key, value) in sources {
            guard var src = value as? [String: Any], (src["url"] as? String)?.hasPrefix("pmtiles://http") == true else { continue }
            src["url"] = "pmtiles://" + URL(fileURLWithPath: path).absoluteString
            sources[key] = src
        }
        s["sources"] = sources
        return s
    }

    @MainActor private static let shared = TilesKeeper(due: { tilesDue(in: dir) }, fetch: download)

    private static func download(ahead: Bool, task: Unhurried?) async throws -> Bool {
        try await keepTiles(in: dir, now: Date().timeIntervalSince1970, ahead: ahead) { req in
            try await logged(req) { try await URLSession.shared.download(for: req, delegate: task) }
        }
    }

    @MainActor @discardableResult
    static func keepTiles() async throws -> Bool { try await shared.keep() }

    @MainActor static func keepAhead(dark: Bool, zh: Bool) async {
        guard shared.due() else { return }
        await keepStyle(dark: dark, zh: zh, in: dir) { try await get($0, token: nil, ahead: true) }
        await shared.keepAhead()
    }

    static func tilesDue(in dir: URL, now: TimeInterval = Date().timeIntervalSince1970) -> Bool {
        guard currentTiles(in: dir) != nil, let checked = readMeta(in: dir)?["checked"] as? Double else { return true }
        return now - checked >= checkS
    }

    static func keepStyle(dark: Bool, zh: Bool, in dir: URL, fetch: @escaping FetchStyle) async {
        let (kept, path) = styleFile(dark: dark, zh: zh, in: dir)
        if (try? Data(contentsOf: kept)).flatMap(styleJSON) == nil { _ = await fetchStyle(path, to: kept, fetch) }
    }

    private static func styleFile(dark: Bool, zh: Bool, in dir: URL) -> (kept: URL, path: String) {
        let (theme, lang) = (dark ? "dark" : "light", zh ? "zh" : "en")
        return (dir.appendingPathComponent("style-\(theme)-\(lang).json"), "/map/style.json?theme=\(theme)&lang=\(lang)")
    }

    static func onlyUnmetered(_ req: inout URLRequest) {
        req.allowsExpensiveNetworkAccess = false
        req.allowsConstrainedNetworkAccess = false
    }

    static func keepTiles(
        in dir: URL, now: TimeInterval, ahead: Bool = false, fetch: (URLRequest) async throws -> (URL, URLResponse)
    ) async throws -> Bool {
        let fm = FileManager.default
        let kept = readMeta(in: dir)
        let file = currentTiles(in: dir)
        guard tilesDue(in: dir, now: now) else { return false }
        let etag = kept?["etag"] as? String ?? ""
        let (tmp, resp) = try await Servers.reach(method: "GET") { base in
            var req = URLRequest(url: URL(string: "\(base)/map/\(tiles)")!, timeoutInterval: 30)
            req.setValue(Api.client, forHTTPHeaderField: "x-terminus-client")
            if ahead || file != nil { onlyUnmetered(&req) }
            if file != nil, !etag.isEmpty { req.setValue(etag, forHTTPHeaderField: "if-none-match") }
            return try await fetch(req)
        }
        defer { try? fm.removeItem(at: tmp) }
        let http = resp as? HTTPURLResponse
        var name = file?.lastPathComponent ?? tiles
        var fresh = false
        switch http?.statusCode {
        case 304:
            if let file, !looksLikeTiles(file) {
                dropTiles(in: dir)
                throw ApiError(status: 0, message: "not a map file")
            }
        case 200:
            let size = (try? fm.attributesOfItem(atPath: tmp.path)[.size] as? Int) ?? -1
            if http?.expectedContentLength ?? -1 > 0, Int64(size) != http?.expectedContentLength {
                throw ApiError(status: 0, message: "short download")
            }
            guard looksLikeTiles(tmp) else { throw ApiError(status: 0, message: "not a map file") }
            name = "campus-\(UUID().uuidString).pmtiles"
            var dest = dir.appendingPathComponent(name)
            try fm.moveItem(at: tmp, to: dest)
            var rv = URLResourceValues()
            rv.isExcludedFromBackup = true
            try? dest.setResourceValues(rv)
            fresh = true
        default:
            throw ApiError(status: http?.statusCode ?? 0, message: "HTTP \(http?.statusCode ?? 0)")
        }
        let tag = http?.value(forHTTPHeaderField: "etag") ?? etag
        if let bytes = try? JSONSerialization.data(withJSONObject: ["file": name, "etag": tag, "checked": now]) {
            try? bytes.write(to: meta(in: dir), options: .atomic)
        }
        return fresh
    }

    private static func logged<T>(_ req: URLRequest, _ fetch: () async throws -> (T, URLResponse)) async throws -> (T, URLResponse) {
        let started = Date()
        func note(_ status: Int?, _ error: Error?) {
            RequestLog.record(
                req.httpMethod ?? "GET", req.url?.path ?? "", base: req.url?.absoluteString ?? "", status: status,
                tookMs: Int(Date().timeIntervalSince(started) * 1000), failure: error)
        }
        do {
            let (body, resp) = try await fetch()
            note((resp as? HTTPURLResponse)?.statusCode, nil)
            return (body, resp)
        } catch {
            note(nil, error)
            throw error
        }
    }

    static func get(_ path: String, token: String?, ahead: Bool = false) async throws -> Data {
        if token != nil, Outdated.gated("GET", path), Outdated.active { throw ApiError(status: 426, message: "HTTP 426") }
        if Date() < Quiet.until(.app) { throw ApiError(status: 429, message: "HTTP 429") }
        let began = Marks.now
        let source = Timings.Source()
        let (data, resp) = try await Servers.reach(method: "GET") { base in
            var req = URLRequest(url: URL(string: base + path)!, timeoutInterval: 10)
            req.setValue(Api.client, forHTTPHeaderField: "x-terminus-client")
            req.setValue(Lang.header, forHTTPHeaderField: "accept-language")
            if ahead { onlyUnmetered(&req) }
            if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
            return try await logged(req) { try await URLSession.shared.data(for: req, delegate: source) }
        }
        if !ahead { Timings.answered(path, resp as? HTTPURLResponse, began: began, fromCache: source.wasCache) }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let retryAfter = (resp as? HTTPURLResponse)?.value(forHTTPHeaderField: "retry-after")
        if status == 429 { Quiet.after(retryAfter, scope: .app) }
        if status == 503 { Quiet.later(retryAfter) }
        if status == 426 { Outdated.mark() }
        guard status == 200 else { throw ApiError(status: status, message: "HTTP \(status)") }
        return data
    }
}

final class Unhurried: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionTask?
    private var priority = URLSessionTask.lowPriority

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        lock.withLock {
            self.task = task
            task.priority = priority
        }
    }

    func hurry() {
        lock.withLock {
            priority = URLSessionTask.highPriority
            task?.priority = priority
        }
    }
}

@MainActor
final class TilesKeeper {
    typealias Fetch = @Sendable (_ ahead: Bool, _ task: Unhurried?) async throws -> Bool

    let due: () -> Bool
    private let fetch: Fetch
    private var running: (task: Task<Bool, Error>, pace: Unhurried?)?

    init(due: @escaping () -> Bool, fetch: @escaping Fetch) {
        self.due = due
        self.fetch = fetch
    }

    func keepAhead() async {
        guard running == nil, due() else { return }
        _ = try? await run(Unhurried())
    }

    func keep() async throws -> Bool {
        guard let running else { return try await run(nil) }
        running.pace?.hurry()
        do { return try await running.task.value } catch {
            guard running.pace != nil else { throw error }
            forget(running.task)
            return try await keep()
        }
    }

    private func run(_ pace: Unhurried?) async throws -> Bool {
        let task = Task { try await fetch(pace != nil, pace) }
        running = (task, pace)
        defer { forget(task) }
        return try await task.value
    }

    private func forget(_ task: Task<Bool, Error>) {
        if running?.task == task { running = nil }
    }
}
