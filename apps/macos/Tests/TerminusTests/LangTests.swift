import Foundation
import Testing

@testable import Terminus

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

private func chinese() throws -> [String: String] {
    let data = try Data(contentsOf: root.appendingPathComponent("Support/zh-Hans.lproj/Localizable.strings"))
    return try #require(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: String])
}

private func sources() throws -> [(String, String)] {
    let dir = root.appendingPathComponent("Sources/Terminus")
    return try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".swift") && $0 != "Snapshots.swift" }.map {
        ($0, try String(contentsOf: dir.appendingPathComponent($0), encoding: .utf8))
    }
}

private func literals(_ pattern: String, in text: String) throws -> [String] {
    let re = try NSRegularExpression(pattern: pattern)
    return re.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { m in
        Range(m.range(at: 1), in: text).map {
            String(text[$0]).replacingOccurrences(of: "\\\"", with: "\"").replacingOccurrences(of: "\\\\", with: "\\")
        }
    }
}

@Test func everyStringTheAppWritesIsTranslated() throws {
    let zh = try chinese()
    var missing: [String] = []
    for (file, text) in try sources() {
        for key in try literals(#"\bL\(\s*"((?:\\.|[^"\\])*)""#, in: text) where zh[key] == nil {
            missing.append("\(file): \(key)")
        }
    }
    #expect(missing == [])
}

@Test func translationsHaveTheSameBlanks() throws {
    let blanks = try NSRegularExpression(pattern: #"%(?:\d\$)?@"#)
    let count = { (s: String) in blanks.numberOfMatches(in: s, range: NSRange(s.startIndex..., in: s)) }
    for (en, zh) in try chinese() {
        #expect(count(en) == count(zh), "\(en)")
        #expect(
            zh.unicodeScalars.contains {
                (0x4E00...0x9FFF).contains($0.value) || (0x3000...0x303F).contains($0.value) || (0xFF00...0xFFEF).contains($0.value)
            }, "\(en): \(zh)")
    }
}

@Test func noWordsAreLeftInTheViews() throws {
    let allowed: Set = ["terminus", "termi", "nus", "you@u.nus.edu", "ABC 123", "https://nusmods.com/timetable/sem-1/share?…"]
    var found: [String] = []
    for (file, text) in try sources() {
        for s in try literals(
            #"\b(?:Text|Button|Toggle|Label|Picker|TextField|Window|Stepper|Hint|help|accessibilityLabel)\(\s*"((?:\\.|[^"\\])*[A-Za-z]{2,}(?:\\.|[^"\\])*)""#,
            in: text)
        where !allowed.contains(s) && !s.hasPrefix("\\(") {
            found.append("\(file): \(s)")
        }
    }
    #expect(found == [])
}

@Test func chineseErrorsEndWithAFullWidthStop() {
    #expect(sentence("请先登录") == "请先登录。")
    #expect(sentence("not a valid link") == "Not a valid link.")
}

extension TokenStoreTests {
    @MainActor private func launchedInChinese(account: String, applied: String) async -> AppModel {
        Lang.set("zh")
        Lang.noteAccount(applied)
        #expect(Lang.pref == "zh")
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer("/api/me/profile", to: FakeServer.token, with: #"{"lang":"\#(account)"}"#)
        let app = AppModel(snapshot: true)
        app.paired = true
        return app
    }

    private func forgetLang() {
        AppData.settings.removeObject(forKey: "AppleLanguages")
        AppData.settings.removeObject(forKey: "langApplied")
    }

    private var applied: String? { AppData.settings.string(forKey: "langApplied") }
    private var saves: Int { FakeServer.senders("PUT /api/me/profile").count }

    @MainActor @Test(arguments: ["en", "auto"]) func aLanguagePickedInSystemSettingsIsSavedToTheAccount(_ account: String) async {
        defer { forgetLang() }
        let app = await launchedInChinese(account: account, applied: account)
        defer { quit(app) }
        await app.refresh()
        await until { saves == 1 && applied == "zh" }
        #expect(Lang.pref == "zh")
        #expect(Lang.followAccount("zh") == nil)
    }

    @MainActor @Test func aLanguageThatCouldNotBeSavedIsSentAtTheNextLaunch() async {
        defer { forgetLang() }
        let app = await launchedInChinese(account: "en", applied: "en")
        defer { quit(app) }
        FakeServer.answer("/api/me/profile", status: 500)
        #expect(Lang.followAccount("en") == "zh")
        await app.refresh()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(applied == "en" && Lang.pref == "zh")
        #expect(Lang.followAccount("en") == "zh")
    }

    @MainActor @Test(arguments: [200, 500]) func aLanguageChosenInSettingsCountsAsSavedOnlyOnceItIs(_ status: Int) async {
        defer { forgetLang() }
        let app = await launchedInChinese(account: "en", applied: "en")
        defer { quit(app) }
        Lang.set("en")
        FakeServer.answer("/api/me/profile", status: status)
        var restarts = 0
        app.setLang("zh") { restarts += 1 }
        await until { restarts == 1 }
        #expect(Lang.pref == "zh" && applied == (status == 200 ? "zh" : "en"))
        if status == 500 { #expect(Lang.followAccount("en") == "zh", "the next launch sends it again") }
        #expect(Lang.pref == "zh")
    }

    @MainActor @Test func aFirstLanguageIsNotTakenAsSavedBeforeItIsSent() {
        defer { forgetLang() }
        forgetLang()
        Lang.set("zh")
        for _ in 0..<2 { #expect(Lang.followAccount("auto") == "zh") }
        #expect(Lang.pref == "zh" && applied == nil)
    }

    @MainActor @Test(arguments: ["en", "auto"]) func aLanguageOfTheLastAccountIsNotSentToTheNext(_ account: String) async {
        defer { forgetLang() }
        let app = await launchedInChinese(account: account, applied: account)
        defer { quit(app) }
        app.forgetAccount()
        #expect(Lang.followAccount(account) == nil)
        #expect(Lang.pref == account && applied == account)
    }

    @MainActor @Test func aLanguageChosenOnAnotherDeviceStillComesToThisMac() {
        defer { forgetLang() }
        Lang.set("zh")
        Lang.noteAccount("zh")
        #expect(Lang.followAccount("en") == nil)
        #expect(Lang.pref == "en" && applied == "en")
        Lang.set("auto")
        #expect(Lang.followAccount("en") == "auto", "the choice was removed in System Settings")
    }
}
