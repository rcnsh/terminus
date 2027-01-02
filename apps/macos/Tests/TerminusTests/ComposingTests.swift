import AppKit
import SwiftUI
import Testing

@testable import Terminus

private let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
    "../../../../fixtures/setup/campus-en.json")

extension NSApplication {
    fileprivate static var handling: NSEvent?
    fileprivate static let tellsTheTestsEvent: Void = {
        let (own, test) = (#selector(getter: NSApplication.currentEvent), #selector(getter: NSApplication.eventInTest))
        method_exchangeImplementations(
            class_getInstanceMethod(NSApplication.self, own)!, class_getInstanceMethod(NSApplication.self, test)!)
    }()

    @objc fileprivate var eventInTest: NSEvent? { Self.handling ?? eventInTest }
}

@MainActor private final class Typing {
    private let window: NSWindow
    private let editor: NSTextView

    init(_ page: some View) async throws {
        _ = NSApplication.shared
        NSApplication.tellsTheTestsEvent
        window = NSWindow(
            contentRect: .init(x: -3000, y: -3000, width: 400, height: 460), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: page)
        window.orderFront(nil)
        let window = window
        await until { window.firstResponder is NSTextView }
        editor = try #require(window.firstResponder as? NSTextView)
    }

    func close() { window.close() }

    func type(_ text: String) async throws {
        editor.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
        try await Task.sleep(for: .milliseconds(200))
    }

    func compose() {
        let all = NSRange(location: 0, length: editor.string.utf16.count)
        editor.setMarkedText(editor.string, selectedRange: NSRange(location: all.length, length: 0), replacementRange: all)
        #expect(editor.hasMarkedText())
    }

    func commit() { editor.unmarkText() }

    func press(_ key: Int, _ code: UInt16) async throws {
        let text = String(UnicodeScalar(key)!)
        let event = try #require(
            NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: text, charactersIgnoringModifiers: text, isARepeat: false,
                keyCode: code))
        NSApplication.handling = event
        window.sendEvent(event)
        NSApplication.handling = nil
        try await Task.sleep(for: .milliseconds(200))
    }

    func down() async throws { try await press(NSDownArrowFunctionKey, 125) }
    func up() async throws { try await press(NSUpArrowFunctionKey, 126) }
    func enter() async throws { try await press(13, 36) }
}

@MainActor @Suite(.serialized) struct ComposingTests {
    private func arrows(_ page: some View, typing text: String, _ picked: () -> [String], expect names: (first: String, second: String))
        async throws
    {
        let typing = try await Typing(page)
        defer { typing.close() }
        try await typing.type(text)
        typing.compose()
        try await typing.down()
        typing.commit()
        try await typing.enter()
        #expect(picked() == [names.first], "the arrow belonged to the Chinese keyboard")
        try await typing.down()
        typing.compose()
        try await typing.up()
        typing.commit()
        try await typing.enter()
        #expect(picked() == [names.first, names.second])
    }

    @Test func arrowsInTheHomeStopSearchBelongToAChineseKeyboardWhileItComposes() async throws {
        let campus = try JSONDecoder().decode(Campus.self, from: Data(contentsOf: fixture))
        var picked: [String] = []
        let page = HomeStopSearch(groups: campus.homeStops, chosen: nil) { picked.append($0) }
        try await arrows(page, typing: "kent ridge", { picked }, expect: ("KR-MRT", "KR-MRT-OPP"))
    }

    @Test func arrowsInThePlaceSearchBelongToAChineseKeyboardWhileItComposes() async throws {
        let app = AppModel(snapshot: true)
        app.places = ["Alpha", "Alphabet"].map { Place(key: $0, label: $0) }
        var picked: [String] = []
        let page = PlacePicker(
            model: app, end: .to, chosen: nil, onPick: { if case .place(let key) = $0 { picked.append(key) } }, onCancel: {})
        try await arrows(page, typing: "alpha", { picked }, expect: ("Alpha", "Alphabet"))
    }
}
