import AppKit
import CoreLocation
import Foundation
import SwiftUI
import Testing

@testable import Terminus

private let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../..").standardized

@MainActor private func serversList() throws -> Campus {
    try JSONDecoder().decode(Campus.self, from: Data(contentsOf: root.appendingPathComponent("fixtures/setup/campus-en.json")))
}

private actor Account {
    private var profile: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5]
    private var version = 1
    private let residences: [Campus.Residence]
    private let keepsTheResidence: Bool
    private var homes: [String] = []
    private var losesTheNextReply = false

    init(_ campus: Campus, keepsTheResidence: Bool = true) {
        residences = campus.residences
        self.keepsTheResidence = keepsTheResidence
    }

    func read() throws -> (Data, String?) { (try JSONSerialization.data(withJSONObject: profile), "\"\(version)\"") }

    func save(_ body: Data, _ tag: String?) throws -> (Data, String?) {
        guard tag == "\"\(version)\"" else { throw ApiError(status: 412, message: "changed") }
        let sent = try JSONSerialization.jsonObject(with: body) as? [String: Any] ?? [:]
        if let home = sent["home"] as? [String: Any] {
            homes.append(String(decoding: try JSONSerialization.data(withJSONObject: home, options: .sortedKeys), as: UTF8.self))
        }
        profile = sent
        profile["home"] = held(sent["home"])
        version += 1
        if losesTheNextReply {
            losesTheNextReply = false
            throw URLError(.timedOut)
        }
        return try read()
    }

    private func held(_ home: Any?) -> Any {
        guard let home = home as? [String: Any], let stops = home["stops"] as? [String], !stops.isEmpty else { return NSNull() }
        guard keepsTheResidence else { return ["stops": stops] }
        let fitting = residences.filter { Set($0.stops) == Set(stops) }
        let code = (fitting.first { $0.code == home["residence"] as? String } ?? fitting.first)?.code
        return ["stops": stops, "residence": code ?? NSNull()] as [String: Any]
    }

    func anotherDeviceSaves(stops: [String], residence: String? = nil) {
        profile["home"] = held(["stops": stops, "residence": residence ?? NSNull()] as [String: Any])
        version += 1
    }

    func loseTheNextReply() { losesTheNextReply = true }

    var homesSent: [String] { homes }
}

@MainActor private func settings(_ campus: Campus, reading account: Account) async throws -> SetupModel {
    let (data, tag) = try await account.read()
    let profile = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    return SetupModel(
        profile: profile, campus: campus, version: tag,
        server: { .init(read: { try await account.read() }, save: { try await account.save($0, $1) }) })
}

@MainActor private func settings(_ campus: Campus, home: [String: Any]?) -> SetupModel {
    var profile: [String: Any] = ["walkPace": "normal", "homeWalkMin": 5]
    if let home { profile["home"] = home }
    let offline = URLError(.notConnectedToInternet)
    return SetupModel(profile: profile, campus: campus, server: { .init(read: { throw offline }, save: { _, _ in throw offline }) })
}

@MainActor @Test func theResidencePickedIsTheOneShownThoughAnotherSharesItsStops() async throws {
    let campus = try serversList()
    #expect(Set(campus.residences.map(\.stops)).count < campus.residences.count, "some residences share their stops")
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    for r in campus.residences {
        setup.setResidence(r)
        #expect(setup.residence?.name == r.name)
        await setup.flush()
        #expect(setup.residence?.name == r.name)
        #expect(setup.homeStops == r.stops && setup.homeWalkMin == r.walkMin)
        #expect(try await settings(campus, reading: account).residence?.name == r.name, "read again, as the next launch does")
    }
}

@MainActor @Test(arguments: [("TEMBUSU", "UTR"), ("SHEARES", "KRH")])
func aResidenceStaysTheOnePickedWhenTheProfileIsReadAgain(_ picked: String, _ sharing: String) async throws {
    let campus = try serversList()
    let mine = try #require(campus.residences.first { $0.code == picked })
    let first = try #require(campus.residences.first { $0.stops == mine.stops })
    #expect(first.code == sharing, "another residence with the same stops comes first in the list")
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    setup.setResidence(mine)
    #expect(setup.residence?.code == picked)
    await setup.flush()
    #expect(setup.residence?.code == picked)
    #expect(await account.homesSent.last == #"{"residence":"\#(picked)","stops":\#(try json(mine.stops))}"#)
    let nextLaunch = try await settings(campus, reading: account)
    #expect(nextLaunch.residence?.code == picked && nextLaunch.homeStops == mine.stops)
    nextLaunch.setPace("fast")
    await nextLaunch.flush()
    #expect(nextLaunch.residence?.code == picked, "another setting saved leaves the residence as it is")
    #expect(try await settings(campus, reading: account).residence?.code == picked)
}

private func json(_ stops: [String]) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: stops), as: UTF8.self) }

@MainActor @Test func aProfileWithoutAResidenceShowsTheFirstWithItsStops() throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let sheares = try #require(campus.residences.first { $0.code == "SHEARES" })
    #expect(settings(campus, home: ["stops": tembusu.stops]).residence?.code == "UTR")
    #expect(settings(campus, home: ["stops": sheares.stops]).residence?.code == "KRH")
    #expect(settings(campus, home: ["stops": ["KR-MRT"]]).residence == nil)
    #expect(settings(campus, home: nil).residence == nil)
}

@MainActor @Test func theResidenceShownIsTheProfilesNotWorkedOutFromItsStops() throws {
    let campus = try serversList()
    #expect(settings(campus, home: ["stops": ["UTOWN"], "residence": "RC4"]).residence?.code == "RC4")
    #expect(settings(campus, home: ["stops": ["UTOWN"], "residence": NSNull()]).residence == nil)
}

@MainActor @Test func aServerThatKeepsOnlyTheStopsShowsTheFirstResidenceWithThem() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let account = Account(campus, keepsTheResidence: false)
    let setup = try await settings(campus, reading: account)
    setup.setResidence(tembusu)
    #expect(setup.residence?.code == "TEMBUSU")
    await setup.flush()
    #expect(setup.saveState == nil && setup.homeStops == tembusu.stops && setup.homeWalkMin == tembusu.walkMin)
    #expect(setup.residence?.code == "UTR")
    #expect(try await settings(campus, reading: account).residence?.code == "UTR")
}

@MainActor @Test func aResidencePickedOnAnotherDeviceIsShownNotTheOnePickedHereBefore() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let pgp = try #require(campus.residences.first { $0.code == "PGP" })
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    setup.setResidence(tembusu)
    await setup.flush()
    #expect(setup.residence?.code == "TEMBUSU")

    await account.anotherDeviceSaves(stops: pgp.stops, residence: "PGP")
    setup.setPace("fast")
    await setup.flush()
    #expect(setup.residence?.code == "PGP")

    await account.anotherDeviceSaves(stops: tembusu.stops, residence: "RC4")
    setup.setPace("slow")
    await setup.flush()
    #expect(setup.homeStops == tembusu.stops)
    #expect(setup.residence?.code == "RC4", "Tembusu was picked here before, and UTown Residence is the first with these stops")

    await account.anotherDeviceSaves(stops: tembusu.stops)
    setup.setPace("normal")
    await setup.flush()
    #expect(setup.residence?.code == "UTR", "an older app saved the stops alone, so the server names the first residence with them")
}

@MainActor @Test func stopsChosenByHandAreSavedWithNoResidence() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    setup.setResidence(tembusu)
    await setup.flush()
    setup.setFirstHomeStop("KR-MRT")
    #expect(setup.residence == nil)
    await setup.flush()
    #expect(setup.residence == nil && setup.homeStops == ["KR-MRT"])
    #expect(await account.homesSent.last == #"{"residence":null,"stops":["KR-MRT"]}"#)

    setup.setResidence(tembusu)
    await setup.flush()
    setup.setHomeStops(["COM3", "KR-MRT"])
    await setup.flush()
    #expect(setup.residence == nil)
    #expect(await account.homesSent.last == #"{"residence":null,"stops":["COM3","KR-MRT"]}"#)
}

@MainActor private final class Flag {
    var on = false
}

@MainActor @Test func theResidenceSavedCanBePickedAgainAfterOffCampus() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    let offCampus = Flag()
    let choice = ResidenceItems.choice(of: setup, offCampus: Binding(get: { offCampus.on }, set: { offCampus.on = $0 }))
    #expect(choice.wrappedValue == "")

    choice.wrappedValue = "TEMBUSU"
    await setup.flush()
    #expect(choice.wrappedValue == "TEMBUSU" && !offCampus.on)

    choice.wrappedValue = ""
    #expect(choice.wrappedValue == "" && offCampus.on, "Off campus shows the stop picker")
    #expect(setup.homeStops == tembusu.stops, "and saves nothing until a stop is chosen")

    choice.wrappedValue = "TEMBUSU"
    #expect(choice.wrappedValue == "TEMBUSU" && !offCampus.on, "the residence whose stops are still the saved ones")
    await setup.flush()
    #expect(choice.wrappedValue == "TEMBUSU" && setup.homeStops == tembusu.stops)
    #expect(await account.homesSent.last == #"{"residence":"TEMBUSU","stops":\#(try json(tembusu.stops))}"#)
}

@MainActor @Test func aResidencesOwnStopChosenByHandIsSavedWithNoResidenceAndTheServerNamesOne() async throws {
    let campus = try serversList()
    let tembusu = try #require(campus.residences.first { $0.code == "TEMBUSU" })
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    setup.setResidence(tembusu)
    await setup.flush()
    #expect(setup.residence?.code == "TEMBUSU")
    setup.setFirstHomeStop("UTOWN")
    await setup.flush()
    #expect(await account.homesSent.last == #"{"residence":null,"stops":["UTOWN"]}"#)
    #expect(setup.homeStops == tembusu.stops)
    #expect(setup.residence?.code == "UTR")
}

@MainActor @Test func aStopChosenByHandThatTheServerNamesAResidenceForIsSavedThoughTheReplyWasLost() async throws {
    let campus = try serversList()
    let account = Account(campus)
    let setup = try await settings(campus, reading: account)
    await account.loseTheNextReply()
    setup.setFirstHomeStop("UTOWN")
    await setup.flush()
    #expect(setup.saveState == nil)
    #expect(setup.homeStops == ["UTOWN"] && setup.residence?.code == "UTR")
}

@Test func aHomeIsSavedWhenItsStopsAreAndTheResidenceAskedForIs() {
    let landed = { (sent: [String: Any], held: [String: Any]) in ProfileLists.landed(["home": sent], ["home": held]) }
    let utown = ["UTOWN"]
    #expect(landed(["stops": utown, "residence": "TEMBUSU"], ["stops": utown, "residence": "TEMBUSU"]))
    #expect(landed(["stops": utown, "residence": NSNull()], ["stops": utown, "residence": "UTR"]))
    #expect(landed(["stops": utown, "residence": NSNull()], ["stops": utown, "residence": NSNull()]))
    #expect(landed(["stops": utown, "residence": "TEMBUSU"], ["stops": utown]), "a server that keeps only the stops")
    #expect(!landed(["stops": utown, "residence": "TEMBUSU"], ["stops": utown, "residence": "UTR"]))
    #expect(!landed(["stops": utown, "residence": "TEMBUSU"], ["stops": utown, "residence": NSNull()]))
    #expect(!landed(["stops": ["PGP"], "residence": NSNull()], ["stops": utown, "residence": "UTR"]))
    #expect(!ProfileLists.landed(["home": ["stops": utown, "residence": NSNull()]], ["home": NSNull()]))
    #expect(ProfileLists.landed(["home": NSNull()], ["home": NSNull()]))
}

@MainActor private func at(_ code: String, _ campus: Campus) throws -> CLLocation {
    let stop = try #require(campus.stops.first { $0.code == code })
    return CLLocation(latitude: try #require(stop.lat), longitude: try #require(stop.lon))
}

@MainActor @Test func leavingAResidenceDropsItsSecondStop() async throws {
    let campus = try serversList()
    let sheares = try #require(campus.residences.first { $0.code == "SHEARES" })
    #expect(sheares.stops.count == 2)
    let homes: [[String: Any]] = [["stops": sheares.stops, "residence": "SHEARES"], ["stops": sheares.stops]]
    for home in homes {
        let byHand = settings(campus, home: home)
        byHand.setFirstHomeStop("KR-MRT")
        #expect(byHand.homeStops == ["KR-MRT"])

        let cleared = settings(campus, home: home)
        cleared.setFirstHomeStop("")
        #expect(cleared.homeStops == [] && cleared.profile?["home"] is NSNull)

        let nearest = settings(campus, home: home)
        let here = try at("KR-MRT", campus)
        await nearest.pickNearestStop(campus) { here }
        #expect(nearest.homeStops == ["KR-MRT"])
    }
}

@MainActor @Test func aSecondStopSetByHandIsKeptAndTheFirstReplaced() async throws {
    let campus = try serversList()
    let home: [String: Any] = ["stops": ["PGP", "COM3"], "residence": NSNull()]
    let byHand = settings(campus, home: home)
    byHand.setFirstHomeStop("KR-MRT")
    #expect(byHand.homeStops == ["KR-MRT", "COM3"])
    byHand.setFirstHomeStop("COM3")
    #expect(byHand.homeStops == ["COM3"])

    let nearest = settings(campus, home: home)
    let here = try at("KR-MRT", campus)
    await nearest.pickNearestStop(campus) { here }
    #expect(nearest.homeStops == ["KR-MRT", "COM3"])
    #expect(nearest.nearestNote?.hasPrefix("Picked ") == true)
}

@MainActor @Test(arguments: ["stop", "residence", "another account"])
func aHomePickedWhileThisMacIsBeingFoundIsKept(_ how: String) async throws {
    let campus = try serversList()
    let pgp = try #require(campus.residences.first { $0.code == "PGP" })
    let setup = settings(campus, home: nil)
    let here = try at("KR-MRT", campus)
    await setup.pickNearestStop(campus) {
        #expect(setup.nearestNote == "Finding the nearest stop…")
        switch how {
        case "stop": setup.setFirstHomeStop("COM3")
        case "residence": setup.setResidence(pgp)
        default: setup.reset()
        }
        #expect(setup.nearestNote == nil)
        return here
    }
    #expect(setup.homeStops == (how == "stop" ? ["COM3"] : how == "residence" ? pgp.stops : []))
    #expect(setup.nearestNote == nil)
}

@MainActor @Test(arguments: ["settings", "setup"]) func theNearestStopsNoteGoesWithItsPageButALookupFinishes(_ place: String) async throws {
    let campus = try serversList()
    let app = AppModel(snapshot: true)
    let setup = try await settings(campus, reading: Account(campus))
    let here = try at("KR-MRT", campus)
    let page =
        place == "setup"
        ? AnyView(SetupView(app: app, setup: setup)) : AnyView(SettingsPaneView(pane: .trips, app: app, setup: setup))
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 700, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let host = NSHostingView(rootView: page)
    window.contentView = host
    window.orderFront(nil)
    defer { window.close() }
    try await Task.sleep(for: .milliseconds(300))

    await setup.pickNearestStop(campus) { here }
    #expect(setup.nearestNote?.hasPrefix("Picked ") == true)
    host.rootView = AnyView(EmptyView())
    await until(within: 5) { setup.nearestNote == nil }
    #expect(setup.homeStops == ["KR-MRT"])

    host.rootView = page
    try await Task.sleep(for: .milliseconds(300))
    setup.setFirstHomeStop("")
    await setup.pickNearestStop(campus) {
        host.rootView = AnyView(EmptyView())
        try? await Task.sleep(for: .milliseconds(300))
        #expect(setup.nearestNote == "Finding the nearest stop…")
        return here
    }
    #expect(setup.homeStops == ["KR-MRT"] && setup.nearestNote?.hasPrefix("Picked ") == true)
}

@MainActor @Test func onlyTheLastLookupPicksTheStop() async throws {
    let campus = try serversList()
    let setup = settings(campus, home: nil)
    let (first, last) = (try at("PGP", campus), try at("KR-MRT", campus))
    await setup.pickNearestStop(campus) {
        await setup.pickNearestStop(campus) { last }
        return first
    }
    #expect(setup.homeStops == ["KR-MRT"])
}
