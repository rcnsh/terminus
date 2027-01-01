import SwiftUI
import XCTest

@testable import Terminus

final class SettingsProfileTests: XCTestCase {
    private func doc(_ json: String) -> ProfileDoc {
        ProfileDoc(data: Data(json.utf8))!
    }

    func testUnknownFieldsSurviveAnEdit() {
        var p = doc(#"{"home":{"stops":["PGP"]},"walkPace":"normal","future":{"a":1}}"#)
        p.walkPace = "fast"
        let back = try! JSONSerialization.jsonObject(with: p.data) as! [String: Any]
        XCTAssertEqual(back["walkPace"] as? String, "fast")
        XCTAssertEqual((back["future"] as? [String: Any])?["a"] as? Int, 1)
    }

    func testDefaultsAndLimits() {
        var p = doc(#"{"limits":{"places":2,"homeWalkMin":{"min":1,"max":10}}}"#)
        XCTAssertEqual(p.homeWalkMin, 5)
        XCTAssertEqual(p.walkPace, "normal")
        XCTAssertTrue(p.preferBus)
        XCTAssertFalse(p.publicBuses)
        XCTAssertEqual(p.gapHours, 2)
        XCTAssertEqual(p.limits.places, 2)
        p.homeWalkMin = 40
        XCTAssertEqual(p.homeWalkMin, 10)
        p.homeWalkMin = 0
        XCTAssertEqual(p.homeWalkMin, 1)
        p.gapHours = 0
        XCTAssertEqual(p.gapHours, 0.5)
        p.gapHours = 20
        XCTAssertEqual(p.gapHours, 12)
    }

    func testTheEndSuggestedIsAnHourAfterTheStartOrTheLastMinuteOfTheDay() {
        let cases: [(Int, Int?)] = [
            (0, 60), (720, 780), (1350, 1410), (1380, 1439), (1410, 1439), (1435, 1439), (1438, 1439), (1439, nil),
        ]
        for (start, end) in cases {
            XCTAssertEqual(SettingsTime.suggestedEnd(after: start), end, "from \(start)")
            if let end { XCTAssertEqual(SettingsTime.minutes(SettingsTime.date(end)), end) }
        }
    }

    func testHomeStopsAreUniqueAndAtMostTheServersLimitOrThree() {
        var p = doc("{}")
        p.setHomeStops(["A", "B", "A", "C", "D"])
        XCTAssertEqual(p.homeStops, ["A", "B", "C"])
        var roomy = doc(#"{"limits":{"homeStops":4}}"#)
        roomy.setHomeStops(["A", "B", "A", "C", "D", "E"])
        XCTAssertEqual(roomy.homeStops, ["A", "B", "C", "D"])
        p.setHomeStops([])
        XCTAssertEqual(p.homeStops, [])
        XCTAssertTrue(p.json["home"] is NSNull)
    }

    func testRemovePlaceTakesItsUsualTimesAndUndoPutsThemBack() {
        var p = doc(
            #"{"places":[{"key":"mrt","label":"KR MRT","to":"KR-MRT"},{"key":"gym","label":"Gym","to":"UHALL"}],"usual":[{"place":"gym","day":2,"atMin":1080},{"place":"mrt","day":3,"atMin":600}]}"#
        )
        let r = p.removePlace(key: "mrt")
        XCTAssertEqual(r?.label, "KR MRT")
        XCTAssertEqual(p.places.map(\.key), ["gym"])
        XCTAssertEqual(p.usual, [UsualTime(place: "gym", day: 2, atMin: 1080)])
        p.restorePlace(r!)
        XCTAssertEqual(p.places.map(\.key), ["mrt", "gym"])
        XCTAssertEqual(Set(p.usual.map(\.place)), ["gym", "mrt"])
    }

    func testUndoDoesNothingWhenTheStopIsAFavouriteAgain() {
        var p = doc(#"{"places":[{"key":"mrt","label":"KR MRT","to":"KR-MRT"}]}"#)
        let r = p.removePlace(key: "mrt")!
        p.addPlace(label: "MRT", to: "KR-MRT")
        p.restorePlace(r)
        XCTAssertEqual(p.places.map(\.label), ["MRT"])
    }

    func testUndoSaysSoWhenTheFavouritesFilledUpMeanwhile() {
        var p = doc(#"{"limits":{"places":1},"places":[{"key":"mrt","label":"KR MRT","to":"KR-MRT"}]}"#)
        let r = p.removePlace(key: "mrt")!
        var again = p
        again.addPlace(label: "MRT", to: "KR-MRT")
        again.restorePlace(r)
        XCTAssertEqual(again.refused, [], "the stop is a favourite again")
        p.addPlace(label: "Gym", to: "UHALL")
        p.restorePlace(r)
        XCTAssertEqual(p.places.map(\.label), ["Gym"])
        XCTAssertEqual(p.refused, .favouritesFull)
    }

    func testLabelsAreCutAsTheServerCountsThem() {
        var p = doc(#"{"limits":{"placeLabel":24}}"#)
        p.addPlace(label: String(repeating: "b", count: 23) + "🚌", to: "KR-MRT")
        XCTAssertEqual(p.places.map(\.label), [String(repeating: "b", count: 23)])

        XCTAssertEqual(clippedUTF16(String(repeating: "a", count: 59) + "🚌", 60), String(repeating: "a", count: 59))
        XCTAssertEqual(clippedUTF16("ab🚌", 4), "ab🚌")
        XCTAssertEqual(clippedUTF16("Gym", 60), "Gym")
        XCTAssertEqual(clippedUTF16("SG 🇸🇬", 5), "SG ")
    }

    func testClassesAreMondayFirstThenByTime() {
        var p = doc(
            #"{"trips":[{"day":0,"arriveByMin":600,"to":"A","label":"Sun"},{"day":1,"arriveByMin":700,"to":"B","label":"Mon late"}],"manual":[{"day":1,"arriveByMin":500,"to":"C","label":"Mon early"}]}"#
        )
        XCTAssertEqual(p.classes.map(\.trip.label), ["Mon early", "Mon late", "Sun"])
        let sunday = p.classes[2]
        XCTAssertTrue(sunday.imported)
        p.setClassStop(sunday, to: "Z")
        XCTAssertEqual(p.trips[0].to, "Z")
        XCTAssertEqual((p.json["trips"] as? [[String: Any]])?.first?["chosenStop"] as? Bool, true)
        p.removeClass(p.classes[0], among: p.classes)
        XCTAssertEqual(p.classes.map(\.trip.label), ["Mon late", "Sun"])
        XCTAssertEqual(p.refused, [])
    }

    func testRemovingAChangedClassNeverRemovesAnotherDateRange() {
        func lesson(_ month: String) -> [String: Any] {
            let weeks = ["start": "2026-\(month)-01", "end": "2026-\(month)-28"]
            return ["day": 1, "arriveByMin": 600, "to": "S17", "label": "MA1100 @ LT21", "venue": "LT21", "weeks": weeks]
        }
        let seen = ProfileDoc(["trips": [lesson("08"), lesson("10")]]).classes
        var august = lesson("08")
        august["chosenStop"] = true
        var latest = ProfileDoc(["trips": [august, lesson("10")]])
        latest.removeClass(seen[0], among: seen)
        XCTAssertEqual(latest.trips, [ProfileTrip(august), ProfileTrip(lesson("10"))])
    }

    func testRemovingAnAutomaticClassTwiceLeavesItsExplicitlyPlacedTwin() {
        let trip: [String: Any] = ["day": 1, "arriveByMin": 600, "to": "S17", "label": "MA1100 @ LT21", "venue": "LT21"]
        var picked = trip
        picked["chosenStop"] = true
        let seen = ProfileDoc(["trips": [trip, picked]]).classes
        var latest = ProfileDoc(["trips": [picked]])
        latest.removeClass(seen[0], among: seen)
        XCTAssertEqual(latest.trips, [ProfileTrip(picked)])
    }

    func testClassChangesFollowTheClassNotItsPlace() {
        let seen = doc(
            #"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First"},{"day":1,"arriveByMin":600,"to":"B","label":"Second"},{"day":1,"arriveByMin":700,"to":"C","label":"Third"}]}"#
        )
        let second = seen.classes[1]
        var newer = doc(
            #"{"trips":[{"day":1,"arriveByMin":600,"to":"B","label":"Second"},{"day":1,"arriveByMin":700,"to":"C","label":"Third"}]}"#)
        newer.setClassStop(second, to: "Z")
        XCTAssertEqual(newer.trips.map(\.to), ["Z", "C"])
        newer.removeClass(newer.classes[0], among: newer.classes)
        XCTAssertEqual(newer.trips.map(\.label), ["Third"])
        XCTAssertEqual(newer.refused, [])
    }

    func testAStopForAClassThatIsGoneChangesNothingAndSaysSo() {
        let seen = doc(
            #"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First"},{"day":1,"arriveByMin":600,"to":"B","label":"Second"}]}"#)
        let first = seen.classes[0]
        var newer = doc(#"{"trips":[{"day":1,"arriveByMin":600,"to":"B","label":"Second"}]}"#)
        newer.setClassStop(first, to: "Z")
        XCTAssertEqual(newer.trips.map(\.to), ["B"])
        XCTAssertEqual(newer.refused, .classChanged)
    }

    func testRemovingAClassThatIsAlreadyGoneSaysNothing() {
        let seen = doc(
            #"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First"},{"day":1,"arriveByMin":600,"to":"B","label":"Second"}]}"#)
        var newer = doc(#"{"trips":[{"day":1,"arriveByMin":600,"to":"B","label":"Second"}]}"#)
        newer.removeClass(seen.classes[0], among: seen.classes)
        XCTAssertEqual(newer.trips.map(\.to), ["B"])
        XCTAssertEqual(newer.refused, [])
    }

    func testRemovingAClassWhoseStopOrWeeksChangedElsewhereKeepsItAndSaysSo() {
        let seen = doc(#"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First","weeks":[1,2]}]}"#)
        for changed in [#""to":"Z","weeks":[1,2]"#, #""to":"A","weeks":[1,3]"#, #""to":"A""#] {
            var newer = doc(#"{"trips":[{"day":1,"arriveByMin":500,"label":"First",\#(changed)}]}"#)
            newer.removeClass(seen.classes[0], among: seen.classes)
            XCTAssertEqual(newer.trips.count, 1, changed)
            XCTAssertEqual(newer.refused, .classChanged, changed)
        }
    }

    func testAStopChosenForAClassKeepsItsWeeksAndWhatThisAppDoesNotKnow() {
        var p = doc(#"{"trips":[{"day":1,"arriveByMin":500,"to":"A","label":"First","weeks":[1,3],"room":"B1"}]}"#)
        XCTAssertEqual(p.classes[0].trip.weeks, [1, 3])
        p.setClassStop(p.classes[0], to: "Z")
        let kept = (p.json["trips"] as? [[String: Any]])?.first
        XCTAssertEqual(kept?["to"] as? String, "Z")
        XCTAssertEqual(kept?["weeks"] as? [Int], [1, 3])
        XCTAssertEqual(kept?["room"] as? String, "B1")
    }

    func testAddManualKeepsTheEndOnlyWhenThere() {
        var p = doc("{}")
        p.addManual(ProfileTrip(day: 2, arriveByMin: 540, endMin: nil, to: "UTOWN", label: "Gym", venue: ""))
        let o = (p.json["manual"] as? [[String: Any]])?.first
        XCTAssertNil(o?["endMin"])
        XCTAssertEqual(o?["label"] as? String, "Gym")
    }

    func testNusmodsLinkInASharedSentence() {
        XCTAssertEqual(
            settingsNusmodsLink(in: "My timetable: https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1."),
            "https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1")
        XCTAssertNil(settingsNusmodsLink(in: "no link here"))
    }

    @MainActor func testFeedbackCountsAsTheServerDoes() {
        XCTAssertEqual(SettingsFeedbackPane.length("😀"), 2)
        let long = String(repeating: "😀", count: 600)
        let clipped = SettingsFeedbackPane.clipped(long)
        XCTAssertEqual(SettingsFeedbackPane.length(clipped), 1000)
        XCTAssertEqual(clipped.count, 500)
    }

    func testPairingQRIsMade() {
        XCTAssertNotNil(pairingQR("https://old.example/pair?code=ABC123"))
    }
}

final class WherePickerTests: XCTestCase {
    func testAStopAndABuildingWithOneCodeAreTwoResults() {
        let stop = WhereItem(code: "COM3", label: "COM3", kind: "stop", detail: nil, goesTo: "COM3")
        let building = WhereItem(code: "COM3", label: "COM3", kind: "building", detail: nil, goesTo: "COM3")
        XCTAssertNotEqual(stop.id, building.id)
        let row = WhereItem(code: "COM3", label: "COM3", kind: "timetable", detail: "CS2030", goesTo: "COM3")
        XCTAssertTrue(stop.isPlace(of: row))
        XCTAssertFalse(building.isPlace(of: row))
    }
}

final class SettingsDevicesTests: XCTestCase {
    private func device(_ json: String) -> Device {
        try! JSONDecoder().decode(Device.self, from: Data(json.utf8))
    }

    func testAWatchIsNamedAWatch() {
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"a","platform":"ios","watch":true}"#)), "Apple Watch")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"b","platform":"ios","watch":false}"#)), "iPhone")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"c","platform":"ios"}"#)), "iPhone")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"d","platform":"android","watch":false}"#)), "Android")
    }

    func testAnIPadIsNamedAnIPad() {
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"a","name":"iPad","platform":"ios"}"#)), "iPad")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"b","name":"iPhone 17 Pro","platform":"ios"}"#)), "iPhone")
        XCTAssertEqual(settingsPlatformName(device(#"{"id":"c","name":"iPad","platform":"ios","watch":true}"#)), "Apple Watch")
    }
}

final class SettingsStopHintTests: XCTestCase {
    func testAPlaceNamesTheStopsThatServeIt() throws {
        let was = Lang.pref
        defer { Lang.pref = was }
        Lang.pref = "en"
        let json = """
            {"stops":[{"code":"LT13","name":"LT 13","services":[]},{"code":"VENTUS","name":"Ventus","services":[]}],
             "residences":[],"routes":{},"destinations":[
              {"code":"DECK","label":"The Deck","stopCode":"LT13","kind":"landmark","stops":["LT13","VENTUS"]},
              {"code":"POOL","label":"The Pool","stopCode":"LT13","kind":"landmark"}]}
            """
        let campus = try JSONDecoder().decode(Campus.self, from: Data(json.utf8))
        XCTAssertEqual(settingsStopHint(campus, "LT13"), "LT 13 stop")
        XCTAssertEqual(settingsStopHint(campus, "DECK"), "LT 13 or Ventus stop")
        XCTAssertEqual(settingsStopHint(campus, "POOL"), "The Pool")
        XCTAssertEqual(settingsStopHint(campus, "GONE"), "GONE stop")
        Lang.pref = "zh"
        XCTAssertFalse(settingsStopHint(campus, "DECK").contains("Deck"))
    }
}

@MainActor final class SaveMessageTests: XCTestCase {
    private let model = SettingsModel.shared

    override func setUp() async throws {
        var replies = FakeServer.account
        replies["PUT /api/me/profile"] = replies[FakeServer.profile]
        await FakeServer.signIn(replies)
        await model.refresh()
        model.dismissMessage()
    }

    override func tearDown() async throws { await FakeServer.signOut() }

    func testASavedChangeSaysNothing() async {
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        XCTAssertNil(model.message)
    }

    func testAProfileAskedForBeforeAChangeDoesNotUndoIt() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, .init(body: #"{"walkPace":"fast"}"#, headers: ["etag": "\"p2\""]))
        FakeServer.hold(FakeServer.profile)
        let refresh = Task { await model.refresh() }
        await FakeServer.until("asked") { FakeServer.waiting(FakeServer.profile) == 1 }
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains(save) }
        await FakeServer.quiet()
        FakeServer.release(FakeServer.profile)
        await refresh.value
        XCTAssertEqual(model.profile?.walkPace, "fast")
    }

    func testSavingGoesOnceSaved() async {
        let save = "PUT /api/me/profile"
        FakeServer.hold(save)
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("slow") { model.message == L("Saving…") }
        FakeServer.release(save)
        await FakeServer.until("saved") { model.message == nil }
    }

    func testAMessageWithUndoStays() async {
        model.edit { $0.addPlace(label: "Gym", to: "COM3") }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        model.say("Gym removed", undo: {})
        FakeServer.forget()
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains("PUT /api/me/profile") }
        await FakeServer.quiet()
        XCTAssertEqual(model.message, "Gym removed")
        XCTAssertNotNil(model.undo)
    }

    func testALanguageThatCouldNotBeSavedIsKeptAndSentAgain() async throws {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let new = was == "zh" ? "en" : "zh"
        FakeServer.fail(save, .notConnectedToInternet)
        model.setLang(new)
        await FakeServer.until("said") { model.message != nil }
        await FakeServer.quiet()
        XCTAssertEqual(model.profile?.lang, was)
        FakeServer.fail(save, nil)
        FakeServer.reply(save, .init(body: #"{"lang":"\#(new)","clock":"\#(Prefs.shared.clock)"}"#, headers: ["etag": "\"p2\""]))
        FakeServer.forget()
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, new)
        await FakeServer.until("it is sent again") { !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        let sent = try XCTUnwrap(FakeServer.asked(save).first?.body)
        XCTAssertEqual(ProfileDoc(data: Data(sent.utf8))?.lang, new)
        XCTAssertEqual(model.profile?.lang, new)
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, was, "a language chosen on another device since then is followed")
    }

    func testTheLastOfTwoLanguagesIsKeptWhenOnlyTheFirstWasSaved() async {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let new = ["auto", "en", "zh"].filter { $0 != was }
        let saved = FakeServer.Reply(
            body: #"{"lang":"\#(new[0])","clock":"\#(Prefs.shared.clock)"}"#, headers: ["etag": "\"p2\""])
        FakeServer.reply(save, saved)
        FakeServer.hold(save)
        model.setLang(new[0])
        model.setLang(new[1])
        await FakeServer.until("the first is sent") { FakeServer.waiting(save) == 1 }
        FakeServer.release(save, nth: 0)
        await FakeServer.until("the second is sent") { FakeServer.asked(save).count == 2 && FakeServer.waiting(save) == 1 }
        FakeServer.reply(FakeServer.profile, saved)
        FakeServer.fail(save, .notConnectedToInternet)
        FakeServer.release(save)
        await FakeServer.until("said") { model.message != nil }
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, new[1])
    }

    private func account(in lang: String) -> FakeServer.Reply {
        .init(body: #"{"lang":"\#(lang)","clock":"\#(Prefs.shared.clock)"}"#, headers: ["etag": "\"p3\""])
    }

    func testALanguageChosenOnAnotherDeviceIsTakenFromTheReplyToASave() async {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        let new = was == "zh" ? "en" : "zh"
        FakeServer.reply(save, account(in: new))
        model.setLang(new)
        await FakeServer.quiet()
        FakeServer.reply(FakeServer.profile, account(in: was))
        await model.refresh()
        XCTAssertEqual(Prefs.shared.lang, was)
        FakeServer.forget()
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { !FakeServer.asked(save).isEmpty }
        await FakeServer.quiet()
        XCTAssertEqual(Prefs.shared.lang, new)
        FakeServer.reply(FakeServer.profile, account(in: new))
        await model.refresh()
        await FakeServer.quiet()
        XCTAssertEqual(FakeServer.asked(save).count, 1, "nothing is sent back")
    }

    func testAnUnsavedLanguageIsNotSentToTheNextAccount() async {
        let save = "PUT /api/me/profile"
        let was = Prefs.shared.lang
        defer { Prefs.shared.lang = was }
        FakeServer.fail(save, .notConnectedToInternet)
        model.setLang(was == "zh" ? "en" : "zh")
        await FakeServer.until("said") { model.message != nil }
        FakeServer.fail(save, nil)
        FakeServer.reply(FakeServer.profile, account(in: was))
        FakeServer.forget()
        AppModel.shared.signedIn(token: "next-token")
        await model.refresh()
        await FakeServer.quiet()
        XCTAssertEqual(Prefs.shared.lang, was)
        XCTAssertEqual(FakeServer.asked(save), [])
    }

    private func failThePace(meanwhile: () -> Void = {}) async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, .init(status: 500, body: #"{"error":"no luck"}"#))
        FakeServer.hold(save)
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("sent") { FakeServer.asked.contains(save) }
        meanwhile()
        FakeServer.release(save)
        FakeServer.hold(save)
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply(save, .init(body: #"{"walkPace":"normal","preferBus":false}"#))
    }

    private func assertStillNotSaved(line: UInt = #line) async {
        let save = "PUT /api/me/profile"
        await FakeServer.until("the other is sent") { FakeServer.asked(save).count == 2 }
        try? await Task.sleep(for: .milliseconds(1_200))
        XCTAssertEqual(model.message?.hasPrefix(L("Not saved. %@", "No luck")), true, "while the other saves", line: line)
        FakeServer.release(save)
        await FakeServer.quiet()
        XCTAssertEqual(model.profile?.preferBus, false, line: line)
        XCTAssertEqual(model.message?.hasPrefix(L("Not saved. %@", "No luck")), true, "after the other is saved", line: line)
        XCTAssertEqual(model.messageS, 4, line: line)
    }

    func testSavedDoesNotHideThatSomethingElseWasNot() async {
        await failThePace { model.edit { $0.preferBus = false } }
        await assertStillNotSaved()
    }

    func testAnotherChoiceMadeAfterTheFailureDoesNotHideIt() async {
        await failThePace()
        model.edit { $0.preferBus = false }
        await assertStillNotSaved()
    }

    func testAnotherFavouriteSavedDoesNotHideTheOneThatWasNot() async {
        let save = "PUT /api/me/profile"
        FakeServer.reply(save, .init(status: 500, body: #"{"error":"no luck"}"#))
        model.edit { $0.addPlace(label: "Gym", to: "COM3") }
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply(save, .init(body: #"{"places":[{"key":"pool","label":"Pool","to":"UTOWN"}]}"#))
        model.edit { $0.addPlace(label: "Pool", to: "UTOWN") }
        await FakeServer.quiet()
        XCTAssertEqual(model.message?.hasPrefix(L("Not saved. %@", "No luck")), true, model.message ?? "")
    }

    func testTheSameChoiceSavedClearsTheFailure() async {
        FakeServer.reply("PUT /api/me/profile", .init(status: 500, body: #"{"error":"no luck"}"#))
        model.edit { $0.walkPace = "fast" }
        await FakeServer.until("said") { model.message != nil }
        FakeServer.reply("PUT /api/me/profile", .init(body: #"{"walkPace":"slow"}"#))
        model.edit { $0.walkPace = "slow" }
        await FakeServer.until("saved") { model.message == nil }
    }
}

@MainActor final class SettingsFeedbackTests: XCTestCase {
    private let send = "POST /api/me/feedback"
    private var note = ""

    override func setUp() async throws { await FakeServer.signIn() }

    override func tearDown() async throws { await FakeServer.signOut() }

    private func begin(_ typed: String) async -> Task<String?, Never> {
        note = typed
        FakeServer.hold(send)
        let box = Binding {
            self.note
        } set: {
            self.note = $0
        }
        let sending = Task { await SettingsFeedbackPane.send(box, with: SettingsModel.shared) }
        await FakeServer.until("the feedback is on its way") { FakeServer.waiting(send) == 1 }
        return sending
    }

    func testFeedbackThatWasSentLeavesTheBox() async {
        let sending = await begin("The map is slow ")
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertNil(failure)
        XCTAssertEqual(note, "")
        XCTAssertEqual(FakeServer.bodies.count, 1)
        XCTAssertTrue(FakeServer.bodies[0].contains(#""note":"The map is slow""#), FakeServer.bodies[0])
    }

    func testFeedbackTypedWhileTheLastIsSendingStays() async {
        let sending = await begin("The map is slow")
        note += "\nAnd COM3 is missing"
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertNil(failure)
        XCTAssertEqual(note, "And COM3 is missing", "only the first line was sent")
    }

    func testFeedbackChangedWhileItIsSendingStaysAsTyped() async {
        let sending = await begin("The map is slow")
        note = "The map is quick"
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertNil(failure)
        XCTAssertEqual(note, "The map is quick")
    }

    func testFeedbackThatCouldNotBeSentStays() async {
        let sending = await begin("The map is slow")
        FakeServer.fail(send, .notConnectedToInternet)
        FakeServer.release(send)
        let failure = await sending.value
        XCTAssertEqual(failure, L("Couldn't send. Try again."))
        XCTAssertEqual(note, "The map is slow")
    }
}

final class SettingsRowTests: XCTestCase {
    @MainActor private func height(_ row: some View, width: CGFloat = 300, _ type: DynamicTypeSize) -> CGFloat {
        UIHostingController(rootView: row.environment(\.dynamicTypeSize, type))
            .sizeThatFits(in: CGSize(width: width, height: 4_000)).height
    }

    @MainActor func testALongValueIsNeverCutAtTheLargestText() {
        let long = "Ridge View Residential College"
        for type in [DynamicTypeSize.xxxLarge, .accessibility5] {
            XCTAssertGreaterThan(
                height(SettingsMenuValue(text: "\(long) \(long)"), type), height(SettingsMenuValue(text: long), type), "\(type)")
            XCTAssertGreaterThan(
                height(SettingsDeviceName(name: long, tag: nil), type), height(SettingsDeviceName(name: "Pixel", tag: nil), type), "\(type)"
            )
        }
        XCTAssertGreaterThan(
            height(SettingsMenuValue(text: "\(long) \(long)"), .accessibility5),
            height(SettingsMenuValue(text: long), .accessibility5) * 1.5)
    }

    @MainActor func testADeviceTagAndAClassStopGoUnderTheNameOnlyWhenTheyDoNotFitBesideIt() {
        let tagged = SettingsDeviceName(name: "iPhone 18 Pro", tag: "Mine")
        let alone = SettingsDeviceName(name: "iPhone 18 Pro", tag: nil)
        XCTAssertEqual(height(tagged, .large), height(alone, .large))
        XCTAssertGreaterThan(height(tagged, .accessibility5), height(alone, .accessibility5))
        let lesson = SetupClassName(time: "10:00", label: "GEA1000 @ UTown", venue: "", stop: "UTown")
        XCTAssertLessThan(height(lesson, .large), 30)
        XCTAssertGreaterThan(height(lesson, width: 200, .accessibility5), height(lesson, width: 2_000, .accessibility5) * 2)
    }

    @MainActor func testSetupsButtonsAndStatesGoUnderTheNameOnlyWhenTheyDoNotFitBesideIt() {
        func row(_ ask: String, hint: String = "5 min before you leave", partly: String? = nil) -> some View {
            SetupPermissions(rows: [permission("Departure reminders", ask, hint: hint, partly: partly)])
        }
        XCTAssertLessThan(height(row("Open Settings"), width: 360, .large), 90)
        XCTAssertLessThan(height(row("Turn on", hint: "Shows buses near your saved home", partly: "Approximate"), width: 360, .large), 100)
        XCTAssertEqual(height(row("Settings"), width: 360, .accessibility5), height(row("Go"), width: 360, .accessibility5), accuracy: 1)
    }

    private func permission(_ title: String, _ ask: String, hint: String = "", partly: String? = nil) -> SetupPermission {
        SetupPermission(title: title, hint: hint, done: false, partly: partly, ask: ask, id: title) {}
    }

    @MainActor func testSetupsRowsGoUnderTheirNamesTogether() {
        let (reminders, location) = (permission("Departure reminders", "Open Settings"), permission("Location", "Open Settings"))
        func height(_ rows: [SetupPermission]) -> CGFloat { self.height(SetupPermissions(rows: rows), width: 270, .large) }
        let beside = height([location])
        let under = height([reminders])
        XCTAssertGreaterThan(under, beside + 30, "only the longer name needs the room")
        XCTAssertEqual(height([reminders, location]), 2 * under, accuracy: 2)
        XCTAssertEqual(height([location, reminders]), 2 * under, accuracy: 2)
        XCTAssertEqual(height([location, location]), 2 * beside, accuracy: 2)
    }

    @MainActor func testTheHoursStackRatherThanPushThePageWiderThanTheScreen() {
        let hours = SettingsHours(start: 0, end: 1_439, onStart: { _ in }, onEnd: { _ in })
        func width(_ type: DynamicTypeSize) -> CGFloat {
            UIHostingController(rootView: hours.environment(\.dynamicTypeSize, type))
                .sizeThatFits(in: CGSize(width: 300, height: 4_000)).width
        }
        XCTAssertLessThan(height(hours, .large), 60)
        XCTAssertGreaterThan(height(hours, .accessibility5), 150)
        XCTAssertLessThanOrEqual(width(.accessibility5), 300)
    }

    @MainActor func testAStopsNameIsWholeOnItsSignInSetup() throws {
        let campus = try JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"routes":{},"destinations":[],"residences":[]}"#.utf8))
        let sign = { SetupStopSign(name: $0, services: ["D2"], campus: campus).fixedSize(horizontal: false, vertical: true) }
        XCTAssertEqual(height(sign("Raffles Hall"), width: 160, .large), height(sign("PGP"), width: 160, .large))
        XCTAssertGreaterThan(
            height(sign("Raffles Hall"), width: 160, .accessibility5), height(sign("PGP"), width: 160, .accessibility5) + 40)
    }
}
