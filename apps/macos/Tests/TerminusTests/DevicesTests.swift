import AppKit
import CoreLocation
import Foundation
import SwiftUI
import Testing

@testable import Terminus

private func device(_ json: String) -> Device {
    try! JSONDecoder().decode(Device.self, from: Data(json.utf8))
}

@Test func aWatchIsNamedAWatch() {
    #expect(devicePlatformName(device(#"{"id":"a","platform":"ios","watch":true}"#)) == "Apple Watch")
    #expect(devicePlatformName(device(#"{"id":"b","platform":"ios","watch":false}"#)) == "iPhone")
    #expect(devicePlatformName(device(#"{"id":"c","platform":"ios"}"#)) == "iPhone")
    #expect(devicePlatformName(device(#"{"id":"d","platform":"mac"}"#)) == "Mac")
    #expect(devicePlatformName(device(#"{"id":"e","name":"iPhone 17","platform":"ios"}"#)) == "iPhone")
}

@Test func anIPadIsNamedAndDrawnAsAnIPad() {
    let iPad = device(#"{"id":"a","name":"iPad","platform":"ios"}"#)
    #expect(devicePlatformName(iPad) == "iPad" && deviceSymbol(iPad) == "ipad")
    let watch = device(#"{"id":"b","name":"iPad","platform":"ios","watch":true}"#)
    #expect(devicePlatformName(watch) == "Apple Watch" && deviceSymbol(watch) == "applewatch")
}

@Test func aWatchIsDrawnAsAWatch() {
    #expect(deviceSymbol(device(#"{"id":"a","platform":"ios","watch":true}"#)) == "applewatch")
    #expect(deviceSymbol(device(#"{"id":"c","platform":"ios"}"#)) == "iphone")
    #expect(deviceSymbol(device(#"{"id":"e","platform":"android"}"#)) == "iphone")
    #expect(deviceSymbol(device(#"{"id":"d","platform":"mac"}"#)) == "laptopcomputer")
}

private let thisMac = #"{"id":"mac","name":"This Mac","platform":"mac","current":true}"#
private let aPhone = #"{"id":"pixel","name":"Pixel 9","platform":"android"}"#
private let aTablet = #"{"id":"tab","name":"Tab S9","platform":"android"}"#

extension TokenStoreTests {
    @MainActor private func devicesScreen(showing code: String? = nil) throws -> SetupModel {
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac)]}"#)
        FakeServer.answer("/api/me/pair-code", to: FakeServer.token, with: #"{"code":"K7QX4M"}"#)
        let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
        return SetupModel(profile: ["walkPace": "normal"], campus: campus, pairCode: code)
    }

    private func leave() {
        _ = TokenStore.write(nil)
        try? FileManager.default.removeItem(at: dir)
    }

    private func listsAsked() -> Int { FakeServer.asked.filter { $0 == "/api/me/devices" }.count }

    @MainActor @Test func aDeviceAlreadyOnTheAccountIsNotSaidToBeAddedWhenTheListHadNotLoaded() async throws {
        let setup = try devicesScreen(showing: "K7QX4M")
        defer { leave() }
        #expect(setup.devices == nil)
        let waiting = Task { await setup.waitForNewDevice(every: .milliseconds(20)) }
        defer { waiting.cancel() }
        await until { setup.added != nil || listsAsked() >= 2 }
        #expect(setup.added == nil)
        #expect(setup.pairCode == "K7QX4M")
        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac),\#(aPhone)]}"#)
        await until { setup.added != nil }
        #expect(setup.added == "Pixel 9")
        await waiting.value
        #expect(setup.pairCode == nil)
        #expect(setup.devices?.map(\.id) == ["mac", "pixel"])
    }

    @MainActor @Test func addingADeviceLoadsTheListFirstEveryTime() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        await setup.newPairCode()
        #expect(setup.pairCode == "K7QX4M")
        #expect(setup.devices?.map(\.id) == ["mac"])
        #expect(FakeServer.asked.filter { $0.hasPrefix("/api/me/") } == ["/api/me/devices", "/api/me/pair-code"])
        await setup.closePairCode()
        await setup.newPairCode()
        #expect(
            FakeServer.asked.filter { $0.hasPrefix("/api/me/") }.suffix(3) == ["/api/me/devices", "/api/me/devices", "/api/me/pair-code"],
            "the list it has is asked for again before the next code")
    }

    @MainActor @Test func aDeviceThatJoinedAfterTheListLoadedIsNotSaidToBeAdded() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        await setup.loadDevices()
        #expect(setup.devices?.map(\.id) == ["mac"])
        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac),\#(aPhone)]}"#)

        await setup.newPairCode()
        #expect(setup.pairCode == "K7QX4M")
        let waiting = Task { await setup.waitForNewDevice(every: .milliseconds(20)) }
        defer { waiting.cancel() }
        let before = listsAsked()
        await until { setup.added != nil || listsAsked() >= before + 4 }
        #expect(setup.added == nil, "the phone was on the account before the code was asked for")
        #expect(setup.pairCode == "K7QX4M")

        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac),\#(aPhone),\#(aTablet)]}"#)
        await until { setup.added != nil }
        #expect(setup.added == "Tab S9")
    }

    @MainActor @Test func aCodeThatRanOutSaysSoThoughHidingItsCardStopsTheWait() async throws {
        let setup = try devicesScreen(showing: "K7QX4M")
        defer { leave() }
        FakeServer.hold("/api/me/devices")
        let waiting = Task { await setup.waitForNewDevice(for: 0) }
        await until { FakeServer.waiting("/api/me/devices") == 1 }
        if setup.pairCode == nil { waiting.cancel() }
        FakeServer.release("/api/me/devices")
        await waiting.value
        #expect(setup.pairCode == nil && setup.devices?.map(\.id) == ["mac"])
        #expect(setup.message == "That code expired. Choose Add a device for a new one.")
    }

    @MainActor @Test func leavingWhileTheListLoadsIsNotAnError() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        FakeServer.hold("/api/me/devices")
        let loading = Task { await setup.loadDevices() }
        await until { FakeServer.waiting("/api/me/devices") == 1 }
        loading.cancel()
        #expect(await loading.value == nil)
        #expect(setup.message == nil && setup.devices == nil)
    }

    @MainActor @Test func noCodeIsGivenWhileTheListCannotBeRead() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        await setup.loadDevices()
        #expect(setup.devices?.map(\.id) == ["mac"])
        FakeServer.answer("/api/me/devices", status: 500)

        await setup.newPairCode()
        #expect(setup.pairCode == nil, "with no list to tell a new device from, no code is shown")
        #expect(setup.message != nil)
        #expect(!FakeServer.asked.contains("/api/me/pair-code"))
        #expect(setup.devices?.map(\.id) == ["mac"], "the list shown is the one it had")

        FakeServer.answer("/api/me/devices", status: 200)
        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac),\#(aPhone)]}"#)
        await setup.newPairCode()
        #expect(setup.pairCode == "K7QX4M")
        #expect(setup.devices?.map(\.id) == ["mac", "pixel"])
    }

    @MainActor @Test func aNearestStopFoundDuringAnImportIsNotSaidToBePicked() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        let campus = try JSONDecoder().decode(
            Campus.self, from: Data(#"{"stops":[{"code":"COM3","name":"COM 3","lat":1.2948,"lon":103.7748}],"residences":[]}"#.utf8))
        FakeServer.hold("/api/me/import")
        var importing: Task<Void, Never>?
        await setup.pickNearestStop(campus) {
            importing = Task { await setup.importTimetable("https://example.com") }
            await until(within: 5) { FakeServer.waiting("/api/me/import") == 1 }
            return CLLocation(latitude: 1.2948, longitude: 103.7748)
        }
        #expect(setup.homeStops == [] && setup.nearestNote == nil)
        FakeServer.release("/api/me/import")
        await importing?.value
    }

    @MainActor @Test func aFailedImportIsKeptApartFromWhatEveryStepSays() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        FakeServer.answer("/api/me/import", status: 400)
        await setup.importTimetable("https://example.com")
        #expect(setup.importError != nil)
        #expect(setup.message == nil)
        setup.reset()
        #expect(setup.importError == nil)
    }
}

extension TokenStoreTests {
    @MainActor private func devicesAskedFor(anonymous: Bool) async throws -> Int {
        let setup = try devicesScreen()
        let app = AppModel(snapshot: true)
        app.paired = true
        app.anonymous = anonymous
        defer { quit(app) }
        let window = NSWindow(
            contentRect: .init(x: 0, y: 0, width: 700, height: 600), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: SettingsPaneView(pane: .devices, app: app, setup: setup))
        window.orderFront(nil)
        defer { window.close() }
        if anonymous { try await Task.sleep(for: .milliseconds(500)) } else { await until { listsAsked() > 0 } }
        return listsAsked()
    }

    @MainActor @Test func anAccountWithNoEmailIsNotOfferedAnotherDevice() async throws {
        #expect(try await devicesAskedFor(anonymous: false) == 1)
        #expect(try await devicesAskedFor(anonymous: true) == 0)
    }

    @MainActor @Test func anAccountWithNoEmailCannotSignOutFromTheMenu() {
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        app.paired = true
        app.anonymous = true
        #expect(!app.canSignOut && app.hasNoEmail(nil))
        app.anonymous = false
        #expect(app.canSignOut && !app.hasNoEmail(nil))
    }
}
