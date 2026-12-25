import Foundation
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

    @MainActor @Test func aListThatCouldNotBeReloadedIsNotWhatANewDeviceIsToldFrom() async throws {
        let setup = try devicesScreen()
        defer { leave() }
        await setup.loadDevices()
        #expect(setup.devices?.map(\.id) == ["mac"])
        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac),\#(aPhone)]}"#)
        FakeServer.answer("/api/me/devices", status: 500)

        await setup.newPairCode()
        #expect(setup.pairCode == "K7QX4M")
        #expect(setup.devices?.map(\.id) == ["mac"], "the reload failed, so the list shown is the old one")
        let waiting = Task { await setup.waitForNewDevice(every: .milliseconds(20)) }
        defer { waiting.cancel() }
        FakeServer.answer("/api/me/devices", status: 200)
        let before = listsAsked()
        await until { setup.added != nil || listsAsked() >= before + 4 }
        #expect(setup.added == nil, "the phone was on the account before the code was asked for")
        #expect(setup.pairCode == "K7QX4M")

        FakeServer.answer("/api/me/devices", to: FakeServer.token, with: #"{"devices":[\#(thisMac),\#(aPhone),\#(aTablet)]}"#)
        await until { setup.added != nil }
        #expect(setup.added == "Tab S9")
    }
}
