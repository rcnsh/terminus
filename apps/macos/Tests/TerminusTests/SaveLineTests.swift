import Foundation
import Testing

@testable import Terminus

@MainActor private func settings(
    _ account: ProfileAccount, announces: Bool = true, version: String? = "\"1\"", session: @escaping @MainActor () -> Int = { 0 },
    failureShows: Duration = .seconds(4)
) throws -> SetupModel {
    let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
    return SetupModel(
        profile: account.profile, campus: campus, session: session, announces: announces, version: version, failureShows: failureShows,
        wire: account.wire)
}

private func place(_ code: String) throws -> Destination {
    try JSONDecoder().decode(Destination.self, from: JSONEncoder().encode(["code": code, "label": code, "stopCode": code, "kind": "stop"]))
}

private let classChanged = SetupModel.SaveState.failed("A class was changed on another device. Check it and try again.")

@MainActor @Suite(.serialized) struct SaveLineTests {
    @Test func aSavedTapSaysNothing() async throws {
        let account = ProfileAccount()
        let setup = try settings(account)
        setup.setPace("fast")
        #expect(setup.walkPace == "fast" && setup.saveState == nil)
        await setup.flush()
        #expect(account.puts.count == 1 && setup.saveState == nil)
    }

    @Test(arguments: [true, false]) func aSlowSaveSaysSoInSettingsButNotInSetup(_ announces: Bool) async throws {
        let account = ProfileAccount(holding: true)
        let setup = try settings(account, announces: announces)
        let started = ContinuousClock.now
        setup.setPace("fast")
        #expect(setup.saveState == nil)
        if announces {
            await until(within: 5) { setup.saveState == .saving }
            #expect(ContinuousClock.now - started >= .seconds(1))
            #expect(setup.saveState?.text == "Saving…")
        } else {
            await until { account.puts.count == 1 }
            try await Task.sleep(for: .milliseconds(1_300))
            #expect(setup.saveState == nil)
        }
        account.release()
        await setup.flush()
        #expect(setup.saveState == nil)
    }

    @Test func aFailureSaysNotSavedWithItsReasonAndPutsTheChoiceBack() async throws {
        let account = ProfileAccount(refusing: [1])
        let setup = try settings(account, failureShows: .milliseconds(80))
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == .failed("Broken.") && setup.saveState?.text == "Not saved. Broken.")
        #expect(setup.walkPace == "normal")
        await until { setup.saveState == nil }
    }

    @Test(arguments: [false, true]) func notSavedStaysWhenSomethingElseSaves(_ slowly: Bool) async throws {
        let account = ProfileAccount(refusing: [1], holding: true)
        let setup = try settings(account)
        setup.setPace("fast")
        await until { account.puts.count == 1 }
        setup.setPreferBus(true)
        account.releaseFirst()
        await until { setup.saveState?.failed == true }
        if slowly { try await Task.sleep(for: .milliseconds(1_200)) }
        #expect(setup.saveState == .failed("Broken."))
        account.release()
        await setup.flush()
        #expect(ProfileDoc(account.profile).preferBus)
        #expect(setup.saveState == .failed("Broken."))
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(ProfileDoc(account.profile).walkPace == "fast")
    }

    @Test func aClassChangedOnAnotherDeviceIsSaid() async throws {
        let lab: [String: Any] = ["day": 2, "arriveByMin": 600, "to": "UTOWN", "label": "Lab", "venue": ""]
        let account = ProfileAccount(["manual": [lab]])
        let setup = try settings(account)
        let seen = try #require(setup.classes.first)
        account.changeElsewhere("manual", [lab.merging(["to": "COM3"]) { $1 }])
        setup.removeClass(seen)
        await setup.flush()
        #expect(setup.classes.map(\.trip.to) == ["COM3"] && setup.saveState == classChanged)
        account.changeElsewhere("manual", [[String: Any]]())
        setup.setClassStop(try #require(setup.classes.first), to: "PGP")
        await setup.flush()
        #expect(setup.classes.isEmpty && setup.saveState == classChanged)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == nil, "nothing was lost, so the next save clears it")
    }

    @Test func removingAQueuedFavouriteFollowsItWhenItsKeyChanges() async throws {
        let account = ProfileAccount(["places": []], holding: true)
        let setup = try settings(account)
        let room = try JSONDecoder().decode(
            Destination.self, from: Data(#"{"code":"Frontier","label":"Frontier","stopCode":"HSSML-OPP","kind":"room"}"#.utf8))
        account.beforeTheNextSave {
            $0["places"] = [["key": "frontier", "label": "Frontier", "to": "FRONTIER-FOOD"]]
            $0["usual"] = [["place": "frontier", "day": 3, "atMin": 600]]
        }
        #expect(setup.addPlace(room) == nil)
        let removed = try #require(setup.removePlace("frontier"))
        account.release()
        await setup.flush()
        #expect(setup.places.map(\.to) == ["FRONTIER-FOOD"])
        #expect(setup.usual.map(\.to) == ["FRONTIER-FOOD"])
        setup.restorePlace(removed)
        await setup.flush()
        #expect(Set(setup.places.map(\.to)) == ["FRONTIER-FOOD", "HSSML-OPP"])
        #expect(setup.usual.map(\.to) == ["FRONTIER-FOOD"])
    }

    @Test func aFavouriteTurnedAwayIsSaidInTheMacsWords() async throws {
        let full = "Favourites are full. Remove one first."
        let favourites = (0..<12).map { ["key": "p\($0)", "label": "P\($0)", "to": "STOP\($0)"] }
        let account = ProfileAccount(["places": Array(favourites.dropLast())])
        let setup = try settings(account)
        account.changeElsewhere("places", favourites)
        #expect(setup.addPlace(try place("UTOWN")) == nil)
        await setup.flush()
        #expect(setup.places.map(\.key) == (0..<12).map { "p\($0)" })
        #expect(setup.saveState == .failed(full))
        #expect(setup.addPlace(try place("COM3")) == full)
        #expect(setup.places.count == 12 && !setup.saving)
        #expect(setup.addPlace(try place("STOP3")) == "Already a favourite: P3")
    }

    @Test(arguments: [true, false]) func nothingIsKeptOrSaidOnceTheAccountHasChanged(_ readFails: Bool) async throws {
        let account = ProfileAccount()
        account.failSaves(ApiError(status: 502, message: "Broken."), kept: false)
        account.holdReads()
        var session = 0
        let setup = try settings(account, session: { session })
        setup.setHomeWalk(6)
        setup.sendNow()
        await until { account.readsWaiting == 1 }
        account.changeElsewhere()
        if readFails { account.failReads(URLError(.timedOut)) }
        session = 1
        account.releaseReads()
        try await Task.sleep(for: .milliseconds(100))
        #expect(setup.clock != "24" && setup.saveState == nil)
        #expect(account.puts.count == 1)
    }

    @Test(arguments: [true, false]) func aSlowSaveSaysNothingOnceTheAccountHasChanged(_ saidSaving: Bool) async throws {
        let account = ProfileAccount(holding: true)
        var session = 0
        let setup = try settings(account, session: { session })
        setup.setPace("fast")
        if saidSaving { await until(within: 5) { setup.saveState == .saving } }
        session = 1
        account.release()
        try await Task.sleep(for: .milliseconds(1_500))
        #expect(setup.saveState == nil)
    }
}

extension TokenStoreTests {
    @MainActor private func finished(_ setup: SetupModel) async -> String? {
        let app = AppModel(snapshot: true)
        await setup.finish(with: app)
        return app.notSaved
    }

    @MainActor @Test func aChoiceThatSavesTheSecondTimeIsNotSaidToHaveFailed() async throws {
        let setup = try settings(ProfileAccount(refusing: [1]), announces: false)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState?.failed == true)
        setup.setPace("fast")
        await setup.flush()
        #expect(setup.saveState == nil)
        #expect(await finished(setup) == nil)
    }

    @MainActor @Test func aChoiceMadeAgainWhileTheFirstIsFailingIsNotSaidToHaveFailed() async throws {
        let account = ProfileAccount(refusing: [1], holding: true)
        let setup = try settings(account, announces: false)
        setup.addManual(day: 1, at: 600, end: nil, to: "UTOWN", label: "Lab")
        await until { account.puts.count == 1 }
        setup.addManual(day: 1, at: 600, end: nil, to: "UTOWN", label: "Lab")
        let said = Task { await finished(setup) }
        await until { account.puts.count == 1 && setup.saving }
        account.release()
        #expect(await said.value == nil)
        #expect(setup.classes.count == 1)
    }

    @MainActor @Test func aLostChoiceIsStillSaidWhenAnotherSaves() async throws {
        let account = ProfileAccount(refusing: [1], holding: true)
        let setup = try settings(account, announces: false)
        setup.setPace("fast")
        await until { account.puts.count == 1 }
        setup.setPreferBus(true)
        let said = Task { await finished(setup) }
        account.release()
        #expect(await said.value == "Not saved. Broken.")
        #expect(setup.walkPace == "normal" && setup.preferBus)
    }
}
