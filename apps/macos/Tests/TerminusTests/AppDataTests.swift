import Foundation
import Testing

@testable import Terminus

private let asked = ProcessInfo.processInfo.environment["TERMINUS_TEST_TOUCHES_ITS_DATA"] != nil
private let token = "the-installed-apps-token"
private let longAgo = 1_577_836_800

@Suite struct AppDataTests {
    @Test(.enabled(if: asked)) func readsAndWritesEverythingTheAppKeeps() throws {
        #expect(TokenStore.read() != token)
        #expect(TokenStore.write("a-token-from-a-test"))
        Kept.save(.next, Data("{}".utf8), for: "a-token-from-a-test")
        Kept.save(.day, Data("{}".utf8), for: "a-token-from-a-test")
        MapFiles.saveCampus(Data("{}".utf8), etag: nil, zh: false, in: MapFiles.dir)
        CrashReportStore.standard.add(.make(version: "1", os: "macOS 27", type: "t", message: "", stack: "", fatal: true))
        CrashReportStore.standard.removeAll()
    }

    @Test(.enabled(if: !asked)) func aPlainTestRunLeavesTheInstalledAppsDataAlone() throws {
        let fm = FileManager.default
        let home = fm.temporaryDirectory.appendingPathComponent("terminus-home-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: home) }
        let support = home.appendingPathComponent("Library/Application Support")
        var names: [String] = []
        for folder in ["terminus", "terminus-beta", "terminus-dev"] {
            names += ["device-token", "next.json", "day.json", "map/campus-en.json"].map { "\(folder)/\($0)" }
        }
        for name in names {
            let file = support.appendingPathComponent(name)
            try fm.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(token.utf8).write(to: file)
            #expect(utimes(file.path, [timeval(tv_sec: longAgo - 1, tv_usec: 0), timeval(tv_sec: longAgo, tv_usec: 0)]) == 0)
        }
        let everything = { Set(fm.enumerator(atPath: support.path)?.compactMap { $0 as? String } ?? []) }
        let before = everything()

        let run = Process()
        run.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
        let bundle = try #require(CommandLine.arguments.drop { $0 != "--test-bundle-path" }.dropFirst().first)
        run.arguments = [
            "--test-bundle-path", bundle, bundle, "--testing-library", "swift-testing", "--filter",
            "readsAndWritesEverythingTheAppKeeps|aSaveTheServerKeptThoughItFailedIsSaved",
        ]
        run.environment = ProcessInfo.processInfo.environment
        run.environment?["CFFIXED_USER_HOME"] = home.path
        run.environment?["TERMINUS_TEST_TOUCHES_ITS_DATA"] = "1"
        run.environment?["TERMINUS_API_BASE"] = nil
        let said = Pipe()
        run.standardOutput = said
        run.standardError = said
        try run.run()
        let text = String(decoding: said.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        run.waitUntilExit()
        #expect(run.terminationStatus == 0 && text.contains("with 2 tests"), "\(text)")

        for name in names {
            let file = support.appendingPathComponent(name)
            var s = stat()
            #expect(stat(file.path, &s) == 0 && s.st_atimespec.tv_sec == longAgo - 1, "\(name) was read")
            #expect((try? String(contentsOf: file, encoding: .utf8)) == token, "\(name) was changed")
        }
        #expect(everything() == before)
    }

    @Test func onlyTerminusItselfGetsItsRealFoldersAndKeychainItem() {
        #expect(AppData.isTheApp(bundle: "sh.rcn.terminus", executable: "Terminus"))
        #expect(AppData.isTheApp(bundle: "sh.rcn.terminus.beta", executable: nil))
        #expect(AppData.isTheApp(bundle: nil, executable: "Terminus"))
        for bundle in [nil, "com.apple.dt.xctest.tool", "run.terminus.tests", "sh.rcn.terminusx"] {
            for executable in [nil, "swiftpm-testing-helper", "xctest"] {
                #expect(!AppData.isTheApp(bundle: bundle, executable: executable))
            }
        }
        #expect(!AppData.isTheApp(bundle: Bundle.main.bundleIdentifier, executable: Bundle.main.executableURL?.lastPathComponent))
        #expect(AppData.keychainService != "sh.rcn.terminus")
    }

    @Test func onlyTerminusItselfKeepsItsSettingsWhereMacOSKeepsAnApps() {
        #expect(AppData.settings(forTheApp: true) === UserDefaults.standard)
        let apart = AppData.settings(forTheApp: false)
        #expect(apart !== UserDefaults.standard && AppData.settings !== UserDefaults.standard)

        let key = "a-setting-only-this-test-writes-\(UUID().uuidString)"
        AppData.settings.set("kept apart", forKey: key)
        defer { AppData.settings.removeObject(forKey: key) }
        #expect(AppData.settings.string(forKey: key) == "kept apart" && AppData.ownSettings?[key] as? String == "kept apart")
        #expect(UserDefaults.standard.object(forKey: key) == nil && apart.object(forKey: key) == nil)
    }

    @Test func settingsKeptApartReadBackWhateverWasLastWritten() {
        let apart = AppData.settings(forTheApp: false)
        apart.set(true, forKey: "on")
        apart.set(7, forKey: "count")
        apart.set(1.5, forKey: "share")
        apart.set(Data("a".utf8), forKey: "data")
        apart.set(["zh-Hans"], forKey: "AppleLanguages")
        #expect(apart.bool(forKey: "on") && apart.integer(forKey: "count") == 7 && apart.double(forKey: "share") == 1.5)
        #expect(apart.data(forKey: "data") == Data("a".utf8) && apart.stringArray(forKey: "AppleLanguages") == ["zh-Hans"])
        apart.set(false, forKey: "on")
        apart.removeObject(forKey: "AppleLanguages")
        #expect(!apart.bool(forKey: "on") && apart.object(forKey: "AppleLanguages") == nil)
        #expect(Set(apart.persistentDomain(forName: "any")?.keys ?? [:].keys) == ["on", "count", "share", "data"])
    }

    @Test func everySettingIsReadAndWrittenThroughAppData() throws {
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let macOSsOwn = #"UserDefaults.standard.register(defaults: ["NSApplicationCrashOnExceptions": true])"#
        var found: [String] = []
        for folder in ["Sources/Terminus", "Tests/TerminusTests"] {
            let dir = package.appendingPathComponent(folder)
            let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") }
            for file in files where !["AppData.swift", "AppDataTests.swift"].contains(file) {
                let text = try String(contentsOf: dir.appendingPathComponent(file), encoding: .utf8)
                for line in linesTheMacCompiles(text) {
                    let shared = line.contains("UserDefaults.standard") && !line.contains(macOSsOwn)
                    let stored = line.contains("@AppStorage(") && !line.contains("store: AppData.settings")
                    if shared || stored { found.append("\(file): \(line.trimmingCharacters(in: .whitespaces))") }
                }
            }
        }
        #expect(found == [])
    }

    @Test func ofAFileBothAppsCompileOnlyTheMacsSideIsRead() {
        let text = """
            always
            #if os(macOS)
                mac
            #else
                phone
            #endif
            #if !os(macOS)
                phone
            #elseif DEBUG
                mac
            #endif
            #if DEBUG
                #if os(macOS)
                    mac
                #else
                    phone
                #endif
            #else
                either
            #endif
            """
        let read = linesTheMacCompiles(text).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.hasPrefix("#") }
        #expect(read == ["always", "mac", "mac", "mac", "either"])
    }
}

func linesTheMacCompiles(_ text: String) -> [Substring] {
    var onTheMac: [Bool?] = []
    return text.split(separator: "\n").filter { raw in
        let line = raw.trimmingCharacters(in: .whitespaces)
        if line.hasPrefix("#if ") {
            onTheMac.append(line == "#if os(macOS)" ? true : line == "#if !os(macOS)" ? false : nil)
        } else if line.hasPrefix("#else"), let last = onTheMac.indices.last {
            onTheMac[last] = onTheMac[last].map { !$0 }
        } else if line.hasPrefix("#endif") {
            onTheMac.removeLast()
        }
        return !onTheMac.contains(false)
    }
}
