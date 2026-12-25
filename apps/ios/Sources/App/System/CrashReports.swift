import Foundation
import MetricKit

#if os(macOS)
    private enum Platform {
        static let name = "mac"
        static let os = "macOS"
        static var folder: URL { (Bench.folder ?? AppData.support).appendingPathComponent(Bundle.main.bundleIdentifier ?? "terminus") }
        static var settings: UserDefaults { AppData.settings }
        static var version: String { Api.version ?? "dev" }
        static func crashOnExceptions() { UserDefaults.standard.register(defaults: ["NSApplicationCrashOnExceptions": true]) }
        static func owns(_ crash: MXCrashDiagnostic) -> Bool {
            CrashReport.isMacCrash(callStackJSON: crash.callStackTree.jsonRepresentation())
        }
        static func guarded(_ c: URLSessionConfiguration) -> URLSessionConfiguration { Bench.guarded(c) }
    }
#else
    private enum Platform {
        static let name = "ios"
        static let os = "iOS"
        static var folder: URL {
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        }
        static var settings: UserDefaults { UserDefaults.standard }
        static var version: String { Api.version }
        static func crashOnExceptions() {}
        static func owns(_ crash: MXCrashDiagnostic) -> Bool { true }
        static func guarded(_ c: URLSessionConfiguration) -> URLSessionConfiguration { c }
    }
#endif

struct CrashReport: Codable, Equatable, Sendable {
    var platform = Platform.name
    var version: String
    var os: String
    var type: String
    var message: String
    var stack: String
    var fatal: Bool

    static let maxStackLines = 40
    static let maxStackBytes = 4_000
    static let maxMessageBytes = 1_000
    static let maxTypeBytes = 200

    static func make(version: String, os: String, type: String, message: String, stack: String, fatal: Bool) -> CrashReport {
        CrashReport(
            version: cut(version, bytes: 40),
            os: cut(os, bytes: 40),
            type: cut(type.isEmpty ? "Unknown" : type, bytes: maxTypeBytes),
            message: cut(message, bytes: maxMessageBytes),
            stack: trimStack(stack),
            fatal: fatal
        )
    }

    static func trimStack(_ stack: String) -> String {
        let lines = stack.split(separator: "\n", omittingEmptySubsequences: true).prefix(maxStackLines)
        return cut(lines.joined(separator: "\n"), bytes: maxStackBytes)
    }

    static func cut(_ s: String, bytes: Int) -> String {
        if s.utf8.count <= bytes { return s }
        var out = ""
        var used = 0
        for ch in s {
            let n = String(ch).utf8.count
            if used + n > bytes { break }
            out.append(ch)
            used += n
        }
        return out
    }

    static func osName(major: Int) -> String { "\(Platform.os) \(major)" }

    static func osName(from text: String) -> String? {
        guard let r = text.range(of: #"\d+"#, options: .regularExpression), let major = Int(text[r]) else { return nil }
        return osName(major: major)
    }

    static func crashType(exception: Int?, signal: Int?, objcName: String?) -> String {
        if let objcName, !objcName.isEmpty { return objcName }
        let parts = [exception.map(machName), signal.map(signalName)].compactMap { $0 }
        return parts.isEmpty ? "Unknown" : parts.joined(separator: " / ")
    }

    static func machName(_ n: Int) -> String {
        switch n {
        case 1: "EXC_BAD_ACCESS"
        case 2: "EXC_BAD_INSTRUCTION"
        case 3: "EXC_ARITHMETIC"
        case 4: "EXC_EMULATION"
        case 5: "EXC_SOFTWARE"
        case 6: "EXC_BREAKPOINT"
        case 10: "EXC_CRASH"
        case 11: "EXC_RESOURCE"
        case 12: "EXC_GUARD"
        default: "EXC_\(n)"
        }
    }

    static func signalName(_ n: Int) -> String {
        switch n {
        case 4: "SIGILL"
        case 5: "SIGTRAP"
        case 6: "SIGABRT"
        case 8: "SIGFPE"
        case 9: "SIGKILL"
        case 10: "SIGBUS"
        case 11: "SIGSEGV"
        case 13: "SIGPIPE"
        default: "SIG\(n)"
        }
    }

    static func frames(fromCallStackJSON data: Data) -> String {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let stacks = root["callStacks"] as? [[String: Any]]
        else {
            return String(decoding: data, as: UTF8.self)
        }
        let ordered = stacks.filter { $0["threadAttributed"] as? Bool == true } + stacks.filter { $0["threadAttributed"] as? Bool != true }
        var lines: [String] = []
        func walk(_ frames: [[String: Any]]) {
            for f in frames where lines.count < maxStackLines {
                lines.append(
                    frameLine(
                        f["binaryName"] as? String ?? "???",
                        offset: (f["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value,
                        address: (f["address"] as? NSNumber)?.uint64Value
                    ))
                if let sub = f["subFrames"] as? [[String: Any]] { walk(sub) }
            }
        }
        for (i, stack) in ordered.enumerated() where lines.count < maxStackLines {
            if i > 0 { lines.append("--") }
            walk(stack["callStackRootFrames"] as? [[String: Any]] ?? [])
        }
        return lines.joined(separator: "\n")
    }

    static func frames(addresses: [UInt], image: (UInt) -> (name: String, base: UInt)?) -> String {
        addresses.prefix(maxStackLines).map { a in
            guard let i = image(a), a >= i.base else { return frameLine("???", offset: nil, address: UInt64(a)) }
            return frameLine(i.name, offset: UInt64(a - i.base), address: UInt64(a))
        }.joined(separator: "\n")
    }

    static func frameLine(_ binary: String, offset: UInt64?, address: UInt64?) -> String {
        var line = binary
        if let offset { line += " +0x" + String(offset, radix: 16) }
        if let address { line += " (0x" + String(address, radix: 16) + ")" }
        return line
    }

    static func image(of address: UInt) -> (name: String, base: UInt)? {
        var info = Dl_info()
        guard dladdr(UnsafeRawPointer(bitPattern: address), &info) != 0, let path = info.dli_fname, let base = info.dli_fbase else {
            return nil
        }
        return ((String(cString: path) as NSString).lastPathComponent, UInt(bitPattern: base))
    }

    static func ownFrame(in stack: String, app: String) -> String? {
        guard let line = stack.split(separator: "\n").first(where: { $0.hasPrefix(app + " +0x") }),
            let open = line.range(of: " (0x")
        else { return nil }
        return String(line[line.index(after: open.lowerBound)...])
    }
}

struct CrashReportStore: Sendable {
    let dir: URL
    var limit = 5

    static var standard: CrashReportStore { CrashReportStore(dir: Platform.folder.appendingPathComponent("CrashReports")) }

    func add(_ report: CrashReport) {
        guard let data = try? JSONEncoder().encode(report) else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = String(format: "%.0f-%@.json", Date().timeIntervalSince1970 * 1000, UUID().uuidString.prefix(8) as CVarArg)
        try? data.write(to: dir.appendingPathComponent(name), options: .atomic)
        prune()
    }

    func pending() -> [(URL, CrashReport)] {
        files().compactMap { url in
            guard let data = try? Data(contentsOf: url), let r = try? JSONDecoder().decode(CrashReport.self, from: data) else {
                try? FileManager.default.removeItem(at: url)
                return nil
            }
            return (url, r)
        }
    }

    func remove(_ url: URL) { try? FileManager.default.removeItem(at: url) }

    private var exceptionsFile: URL { dir.appendingPathComponent("exceptions.txt") }

    func markException(_ frame: String) {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        write(marks: marks().suffix(max(0, limit - 1)) + [frame])
    }

    func takeException(in stack: String) -> Bool {
        var marks = marks()
        guard let hit = marks.firstIndex(where: { stack.contains($0) }) else { return false }
        marks.remove(at: hit)
        write(marks: marks)
        return true
    }

    private func marks() -> [String] {
        ((try? String(contentsOf: exceptionsFile, encoding: .utf8)) ?? "").split(separator: "\n").map(String.init)
    }

    private func write(marks: [String]) {
        try? marks.joined(separator: "\n").write(to: exceptionsFile, atomically: true, encoding: .utf8)
    }

    func removeAll() {
        files().forEach(remove)
        remove(exceptionsFile)
    }

    private func files() -> [URL] {
        let all = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        return all.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private func prune() {
        let all = files()
        all.prefix(max(0, all.count - limit)).forEach(remove)
    }
}

final class CrashReporter: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    static let shared = CrashReporter()
    static let key = "sendCrashReports"

    static var enabled: Bool { Platform.settings.object(forKey: key) as? Bool ?? true }

    nonisolated(unsafe) private static var store = CrashReportStore.standard

    private static var os: String { CrashReport.osName(major: ProcessInfo.processInfo.operatingSystemVersion.majorVersion) }

    func start() {
        Platform.crashOnExceptions()
        MXMetricManager.shared.add(self)
        NSSetUncaughtExceptionHandler { e in
            guard CrashReporter.enabled else { return }
            let stack = CrashReport.frames(addresses: e.callStackReturnAddresses.map(\.uintValue), image: CrashReport.image(of:))
            CrashReporter.store.add(
                .make(
                    version: Platform.version, os: CrashReporter.os,
                    type: e.name.rawValue, message: e.reason ?? "", stack: stack, fatal: true
                ))
            if let app = Bundle.main.executableURL?.lastPathComponent, let frame = CrashReport.ownFrame(in: stack, app: app) {
                CrashReporter.store.markException(frame)
            }
        }
        Task.detached(priority: .utility) { await Self.sendPending() }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        guard Self.enabled else { return }
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] where Platform.owns(crash) {
                let report = Self.report(crash)
                if !Self.store.takeException(in: report.stack) { Self.store.add(report) }
            }
        }
        Task.detached(priority: .utility) { await Self.sendPending() }
    }

    private static func report(_ d: MXCrashDiagnostic) -> CrashReport {
        let objc = d.exceptionReason
        let message = objc?.composedMessage ?? d.terminationReason ?? ""
        return .make(
            version: Platform.version,
            os: CrashReport.osName(from: d.metaData.osVersion) ?? os,
            type: CrashReport.crashType(exception: d.exceptionType?.intValue, signal: d.signal?.intValue, objcName: objc?.exceptionName),
            message: message,
            stack: CrashReport.frames(fromCallStackJSON: d.callStackTree.jsonRepresentation()),
            fatal: true
        )
    }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.timeoutIntervalForRequest = 20
        return URLSession(configuration: Platform.guarded(c))
    }()

    static func shouldDrop(status: Int?) -> Bool {
        guard let status else { return false }
        return (200..<500).contains(status)
    }

    private static let sending = OneAtATime()

    static func sendPending() async { await sendPending(from: store, turns: sending, post: post) }

    static func sendPending(from store: CrashReportStore, turns: OneAtATime, post: (CrashReport) async -> Int?) async {
        await turns.run {
            guard enabled else {
                store.removeAll()
                return
            }
            for (file, report) in store.pending() {
                let status = await post(report)
                if shouldDrop(status: status) { store.remove(file) } else if status == nil { return }
            }
        }
    }

    private static func post(_ report: CrashReport) async -> Int? {
        let body = try? JSONEncoder().encode(report)
        let sent = try? await Servers.reach(method: "POST") { base in
            guard let url = URL(string: base + "/api/errors") else { throw URLError(.badURL) }
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
            return try await session.data(for: req)
        }
        return sent.flatMap { ($0.1 as? HTTPURLResponse)?.statusCode }
    }
}

final class OneAtATime: @unchecked Sendable {
    private let lock = NSLock()
    private var running = false
    private var askedAgain = false

    func run(_ pass: () async -> Void) async {
        guard lock.withLock({ begin() }) else { return }
        repeat { await pass() } while lock.withLock({ again() })
    }

    private func begin() -> Bool {
        if running {
            askedAgain = true
            return false
        }
        running = true
        return true
    }

    private func again() -> Bool {
        running = askedAgain
        askedAgain = false
        return running
    }
}
