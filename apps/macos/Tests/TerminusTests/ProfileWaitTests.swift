import AppKit
import SwiftUI
import Testing

@testable import Terminus

extension TokenStoreTests {
    @MainActor private func hosting(_ view: some View) -> NSWindow {
        let window = NSWindow(
            contentRect: .init(x: 0, y: 0, width: 700, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: view)
        window.orderFront(nil)
        return window
    }

    @MainActor private func textFields(_ window: NSWindow) -> [NSTextField] {
        func all(_ v: NSView) -> [NSView] { [v] + v.subviews.flatMap(all) }
        window.contentView?.layoutSubtreeIfNeeded()
        return all(window.contentView!).compactMap { $0 as? NSTextField }
    }

    @MainActor private func fields(_ window: NSWindow) -> [String] { textFields(window).compactMap(\.placeholderString) }

    @MainActor @Test(arguments: [nil, 40]) func aClassNameStopsWhereTheServerWouldRefuseIt(_ limit: Int?) async throws {
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
        let setup = SetupModel(profile: limit.map { ["limits": ["label": $0]] } ?? [:], campus: campus)
        let window = hosting(AddClassForm(app: app, setup: setup) {})
        defer { window.close() }
        await until(within: 5) { fields(window).contains("e.g. Gym") }
        let name = try #require(textFields(window).first { $0.placeholderString == "e.g. Gym" })
        #expect(window.makeFirstResponder(name))
        let editor = try #require(name.currentEditor() as? NSTextView)
        editor.insertText(String(repeating: "a", count: 70), replacementRange: editor.selectedRange())
        await until(within: 5) { name.stringValue.count == limit ?? 60 }
    }

    @MainActor
    @Test(arguments: [
        (SettingsPane.timetable, "https://nusmods.com/timetable/sem-1/share?…"), (.favourites, "Add a stop, building or room"),
    ]) func aPaneOffersNothingToAddToUntilTheProfileArrives(_ shown: SettingsPane, _ field: String) async throws {
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start(holding: ["/api/me/profile"])
        let campus = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../fixtures/setup/campus-en.json").standardized
        FakeServer.answer("/api/campus", to: FakeServer.token, with: try String(contentsOf: campus, encoding: .utf8))
        let app = AppModel(snapshot: true)
        app.paired = true
        defer { quit(app) }
        let setup = SetupModel(app: app)
        let window = hosting(SettingsPaneView(pane: shown, app: app, setup: setup))
        defer { window.close() }
        let loading = Task { await setup.load() }
        await until { FakeServer.waiting("/api/me/profile") == 1 }
        try await Task.sleep(for: .milliseconds(300))
        #expect(setup.profile == nil && fields(window) == [])
        FakeServer.release("/api/me/profile")
        await loading.value
        #expect(setup.profile != nil)
        await until(within: 5) { fields(window).contains(field) }
    }
}

@Test func aNameIsCutBetweenLettersAtTheLengthTheServerCounts() {
    #expect(clippedUTF16(String(repeating: "a", count: 70), 60).utf16.count == 60)
    #expect(clippedUTF16("abc", 60) == "abc")
    #expect(clippedUTF16(String(repeating: "a", count: 59) + "🏋️", 60) == String(repeating: "a", count: 59))
}
