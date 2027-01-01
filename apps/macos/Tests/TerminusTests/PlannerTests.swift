import CoreLocation
import Foundation
import Testing

@testable import Terminus

private let com3 = TripEnd.code("COM3", label: "COM 3")
private let pgp = TripEnd.code("PGP", label: "PGP")
private let mrt = TripEnd.place(key: "mrt")

private func query(_ target: Target) -> [String: String] {
    let items = Api.nextQuery(target, lat: 1.2915, lon: 103.7828, acc: 12)
    return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
}

private func fields(_ query: String) -> [String: String] {
    let items = URLComponents(string: "?\(query)")?.queryItems ?? []
    return Dictionary(uniqueKeysWithValues: items.filter { $0.name != "h12" }.map { ($0.name, $0.value ?? "") })
}

@Test func anAutomaticSearchIsTheOrdinaryRequest() {
    let gps = ["lat": "1.2915", "lon": "103.7828", "acc": "12"]
    #expect(query(.plan) == gps)
    #expect(Target(Trip(to: com3)) == .code("COM3", label: "COM 3"))
    #expect(Target(Trip(to: mrt)) == .place(key: "mrt"))
    #expect(query(Target(Trip(to: com3))) == gps.merging(["to": "COM3"]) { $1 })
    #expect(query(Target(Trip(to: mrt))) == gps.merging(["place": "mrt"]) { $1 })
}

@Test func aChosenStartIsSentInsteadOfTheLocation() {
    #expect(query(Target(Trip(to: com3, from: pgp))) == ["to": "COM3", "from": "PGP"])
    #expect(query(Target(Trip(to: com3, from: mrt))) == ["to": "COM3", "fromPlace": "mrt"])
}

@Test func anArrivalTimeIsSentInMillisecondsAndKeepsTheLocation() {
    let by = Date(timeIntervalSince1970: 1_790_000_040)
    let sent = query(Target(Trip(to: mrt, arriveBy: by)))
    #expect(sent == ["lat": "1.2915", "lon": "103.7828", "acc": "12", "place": "mrt", "arriveBy": "1790000040000"])
}

@Test func anArrivalTimeIsAWholeMinuteLaterTodayInSingapore() throws {
    let now = try #require(parseISODate("2026-08-27T15:30:20Z"))
    let picked = try #require(parseISODate("2026-01-01T15:45:33Z"))
    #expect(TripBar.deadline(at: picked, now: now) == parseISODate("2026-08-27T15:45:00Z"))
    #expect(TripBar.deadline(at: try #require(parseISODate("2026-08-27T15:30:50Z")), now: now) == nil)
    #expect(TripBar.deadline(at: try #require(parseISODate("2026-08-27T16:10:00Z")), now: now) == nil)
}

@Test(arguments: [(#""PGP""#, "PGP"), (#""""#, nil), ("null", nil), ("3", nil)] as [(String, String?)])
func theAutomaticStartIsReadLeniently(_ json: String, _ expected: String?) throws {
    let a = try JSONDecoder().decode(NextAnswer.self, from: Data(#"{"label":"D2","searchFrom":\#(json)}"#.utf8))
    #expect(a.searchFrom == expected)
}

@MainActor @Test func aPlaceSavedUnderItsOtherCodeIsNotListedTwice() throws {
    let app = AppModel(snapshot: true)
    let before = app.added
    defer { app.added = before }
    let lt50 = #"[{"code":"LT50","label":"Lecture Theatre 50","stopCode":"UTOWN","kind":"building","codes":["UTSRC-LT50"]}]"#
    app.destinations = try JSONDecoder().decode([Destination].self, from: Data(lt50.utf8))
    let old = AppModel.AddedPlace(code: "UTSRC-LT50", label: "UTSRC-LT50")
    let com3 = AppModel.AddedPlace(code: "COM3", label: "COM3")
    app.places = []
    app.added = [com3, old]
    app.addPlace(code: "LT50", label: "LT50")
    #expect(app.added.map(\.code) == ["LT50", "COM3"])
    app.added = [com3, AppModel.AddedPlace(code: "LT50", label: "LT50"), old]
    app.addPlace(code: "LT50", label: "LT50")
    #expect(app.added.map(\.code) == ["COM3", "LT50"])
    app.added = [com3, old]
    app.addPlace(code: old.code, label: old.label)
    #expect(app.added == [com3, old])
    app.places = [Place(key: "lt", label: "utsrc-lt50")]
    let rows = PlacePicker.choices("utsrc-lt50", end: .to, model: app).map(\.end)
    #expect(rows == [.place(key: "lt"), .code("LT50", label: "LT50")])
    app.go(to: .code("LT50", label: "LT50"))
    #expect(app.target.trip?.to == .code("LT50", label: "LT50"))
    #expect(app.added.map(\.code) == ["LT50", "COM3"])
}

@MainActor @Test func bothEndsOfferFavouritesAndOnlyTheStartIsAutomatic() throws {
    let app = AppModel(snapshot: true)
    app.places = [Place(key: "mrt", label: "KR MRT"), Place(key: "gym", label: "Gym")]
    let stops = #"[{"code":"KR-MRT","label":"KR MRT","stopCode":"KR-MRT","kind":"stop"}]"#
    app.destinations = try JSONDecoder().decode([Destination].self, from: Data(stops.utf8))
    let ends = { (q: String, end: PlacePicker.End) in PlacePicker.choices(q, end: end, model: app).map(\.end) }
    #expect(ends("", .to) == [mrt, .place(key: "gym")])
    #expect(ends("", .from) == [nil, mrt, .place(key: "gym")])
    #expect(ends("kr", .to) == [mrt])
    #expect(ends("kr", .from) == [mrt, .code("KR-MRT", label: "KR MRT")])
}

private func answer(_ origin: String, staleAt: String = "2099-01-01T00:00:00Z") throws -> NextAnswer {
    let json = #"{"label":"D2","searchFrom":"PGP","card":{"kind":"bus","staleAt":"\#(staleAt)"},"origin":\#(origin)}"#
    return try JSONDecoder().decode(NextAnswer.self, from: Data(json.utf8))
}

private let fromHome = #"{"label":"KR MRT","text":"From KR MRT","trip":{"to":"COM3","label":"COM 3","arriveBy":1790000040000}}"#

@Test func theTripToChangeIsReadFromTheAnswer() throws {
    let by = Date(timeIntervalSince1970: 1_790_000_040)
    #expect(try answer(fromHome).origin?.text == "From KR MRT")
    #expect(try answer(fromHome).origin?.trip == Trip(to: com3, arriveBy: by))
    #expect(try answer(#"{"text":"From COM 3","trip":{"place":"_home","label":"Home"}}"#).origin?.trip == Trip(to: .place(key: "_home")))
    #expect(try answer(#"{"text":"From PGP"}"#).origin?.trip == nil)
    #expect(try answer("null").origin == nil && answer(#"{"label":"PGP"}"#).origin == nil)
}

@MainActor @Test func theRowNamesTheStartOnlyOnceLocationIsRefused() throws {
    func app(_ status: CLAuthorizationStatus, _ shown: NextAnswer?) -> AppModel {
        let fake = FakePlace()
        fake.status = status
        let app = AppModel(snapshot: true, locator: Locator(standIn: fake))
        app.paired = true
        app.answers = shown.map { [.plan: $0] } ?? [:]
        return app
    }
    let now = Date()
    let (home, none) = (try answer(fromHome), try answer("null"))
    #expect(app(.denied, home).startRow(at: now) == .named("From KR MRT"))
    #expect(app(.authorizedAlways, home).startRow(at: now) == .none)
    #expect(app(.notDetermined, home).startRow(at: now) == .none)
    #expect(app(.denied, none).startRow(at: now) == .none, "an answer with no start, whatever Elsewhere starts from")
    #expect(app(.denied, nil).startRow(at: now) == .awaited)
    #expect(app(.denied, try answer(fromHome, staleAt: "2026-01-01T00:00:00Z")).startRow(at: now) == .awaited)
    let failed = app(.denied, nil)
    failed.error = "Offline"
    #expect(failed.startRow(at: now) == .none)
    let saved = app(.denied, home)
    saved.error = "Offline"
    #expect(saved.startRow(at: now) == .named("From KR MRT"), "a saved answer offline")
    saved.showNearby = true
    #expect(saved.startRow(at: now) == .none)
}

extension TokenStoreTests {
    @MainActor @Test func aNewStartForThePlanIsASearchForTheSameTripAndNextKeepsItsOwn() async throws {
        let app = await ready()
        defer { quit(app) }
        let by = Date(timeIntervalSince1970: (ServerClock.now.timeIntervalSince1970 + 3_600).rounded())
        let trip = #"{"to":"COM3","label":"COM 3","arriveBy":\#(Int(by.timeIntervalSince1970) * 1_000)}"#
        let plan =
            #"{"label":"PLAN","mode":"trip","places":[{"key":"mrt","label":"KR MRT"}],"origin":{"text":"From KR MRT","trip":\#(trip)}}"#
        FakeServer.answer("/api/me/next", to: FakeServer.token, with: plan)
        app.planFetched = nil
        await app.refresh()
        await until(within: 5) { app.plan?.origin != nil && !app.loading }
        let kept = try Data(contentsOf: Kept.Kind.next.file)
        app.picking = .newFrom
        #expect(app.changedTrip == Trip(to: com3, arriveBy: by))
        app.setFrom(nil)
        #expect(app.target == .plan && app.picking == nil)
        app.picking = .newFrom
        app.setFrom(pgp)
        #expect(app.target.trip == Trip(to: com3, from: pgp, arriveBy: by))
        await settled(app)
        #expect(asked.last == ["to": "COM3", "from": "PGP", "arriveBy": "\(Int(by.timeIntervalSince1970) * 1_000)"])
        #expect(app.plan?.origin?.text == "From KR MRT")
        #expect(try Data(contentsOf: Kept.Kind.next.file) == kept)
    }

    @MainActor private func ready() async -> AppModel {
        let fake = FakePlace(held: place(), comes: place())
        #expect(TokenStore.write(FakeServer.token))
        FakeServer.start()
        FakeServer.answer(
            "/api/me/next", to: FakeServer.token,
            with: #"{"label":"PLAN","mode":"trip","searchFrom":"Current location","places":[{"key":"mrt","label":"KR MRT"}]}"#)
        let app = AppModel(snapshot: true, locator: Locator(standIn: fake, longestS: 0.2))
        app.paired = true
        await app.refresh()
        await until { app.plan != nil && app.day != nil && !app.loading }
        app.stop()
        return app
    }

    private var asked: [[String: String]] { FakeServer.queries("/api/me/next").map(fields) }

    @MainActor private func settled(_ app: AppModel) async {
        await until(within: 5) { app.shown != nil && !app.loading }
        app.stop()
    }

    @MainActor @Test func aSearchFromElsewhereLeavesThePlanAndWhatIsKeptAlone() async throws {
        let app = await ready()
        defer { quit(app) }
        let kept = try Data(contentsOf: Kept.Kind.next.file)
        app.openSearch()
        #expect(app.startName(app.draftFrom) == "Current location")
        app.draftFrom = mrt
        FakeServer.answer("/api/me/next", from: nil, with: #"{"label":"SEARCH","mode":"trip","searchFrom":"Home","places":[]}"#)
        app.go(to: com3)
        await settled(app)
        #expect(asked.last == ["to": "COM3", "fromPlace": "mrt"])
        #expect(app.shown?.label == "SEARCH" && app.plan?.label == "PLAN" && app.places.count == 1)
        #expect(try Data(contentsOf: Kept.Kind.next.file) == kept)
        #expect(app.startName(app.target.trip?.from) == "KR MRT")
        #expect(app.automaticFrom == "Current location", "an answer with no location does not say where you are")
        #expect(!FakeServer.asked.contains("/api/me/once"))
    }

    @MainActor @Test(arguments: ["next", "chip", "nearby"]) func aChipStartsAfreshAndForgetsTheSearch(_ chip: String) async {
        let app = await ready()
        defer { quit(app) }
        app.draftFrom = pgp
        app.go(to: com3)
        app.setArriveBy(ServerClock.now.addingTimeInterval(3_600))
        await settled(app)
        let search = app.target
        #expect(search.isSearch && app.answers[search] != nil)
        app.openSearch()
        #expect(app.draftFrom == pgp)
        switch chip {
        case "next": app.select(.plan)
        case "chip": app.select(.code("COM3", label: "COM 3"))
        default: app.selectNearby()
        }
        #expect(!app.target.isSearch && app.answers[search] == nil)
        #expect(app.picking == nil && app.draftFrom == nil)
    }

    @MainActor @Test func aNewDestinationKeepsTheStartAndDeadline() async {
        let app = await ready()
        defer { quit(app) }
        let by = ServerClock.now.addingTimeInterval(3_600)
        app.go(to: com3)
        app.setFrom(pgp)
        app.setArriveBy(by)
        app.openSearch()
        app.go(to: mrt)
        #expect(app.target.trip == Trip(to: mrt, from: pgp, arriveBy: by))
        await settled(app)
        app.openSearch()
        app.goSomewhere(code: "COM3", label: "COM 3")
        #expect(app.target.trip == Trip(to: com3))
        await settled(app)
    }

    @MainActor @Test func theStartGoesBackToAutomaticAndTheTimeCanBeCleared() async {
        let app = await ready()
        defer { quit(app) }
        app.go(to: com3)
        app.setFrom(pgp)
        app.setArriveBy(ServerClock.now.addingTimeInterval(3_600))
        app.setFrom(nil)
        #expect(app.target.trip?.from == nil && app.target.trip?.arriveBy != nil)
        app.setArriveBy(nil)
        #expect(app.target == .code("COM3", label: "COM 3"))
        await settled(app)
        #expect(asked.last?["lat"] != nil && asked.last?["from"] == nil && asked.last?["arriveBy"] == nil)
    }

    @MainActor @Test func aLateSearchAnswerDoesNotComeBack() async {
        let app = await ready()
        defer { quit(app) }
        FakeServer.hold("/api/me/next")
        app.draftFrom = pgp
        app.go(to: com3)
        let search = app.target
        await until(within: 5) { FakeServer.waiting("/api/me/next") == 1 }
        app.target = .plan
        FakeServer.release("/api/me/next")
        await until(within: 5) { !app.loading }
        #expect(app.answers[search] == nil && app.plan?.label == "PLAN")
    }

    @MainActor @Test func aRefusedSearchSaysWhyAndThePlanIsStillChecked() async {
        let app = await ready()
        defer { quit(app) }
        app.planFetched = nil
        FakeServer.answer("/api/me/next", from: nil, status: 400, with: #"{"error":"choose one starting point"}"#)
        app.draftFrom = pgp
        app.go(to: com3)
        await until(within: 5) { app.searchError != nil && !app.loading }
        app.stop()
        #expect(app.searchError == "Choose one starting point." && app.shown == nil)
        #expect(app.error == nil && app.answerError == nil && app.plan?.refreshFailed == false)
        #expect(app.planFetched != nil)
        app.select(.plan)
        #expect(app.searchError == nil)
    }

    @MainActor @Test func anArrivalTimeThatHasPassedIsDropped() async {
        let app = await ready()
        defer { quit(app) }
        app.target = Target(Trip(to: com3, from: pgp, arriveBy: ServerClock.now.addingTimeInterval(-1)))
        await app.refresh()
        #expect(app.target == .search(Trip(to: com3, from: pgp)))
        #expect(asked.last == ["to": "COM3", "from": "PGP"])
    }

    @MainActor @Test func aDeletedStartIsDroppedEvenWithAFreshPlan() async {
        let app = await ready()
        defer { quit(app) }
        let fetched = app.planFetched
        #expect(!app.planDue(at: ServerClock.now))
        FakeServer.answer(
            "/api/me/next", from: nil, status: 400, with: #"{"error":"choose one starting point","missingPlaces":["mrt"]}"#)
        app.target = Target(Trip(to: com3, from: mrt))
        await app.refresh()
        #expect(app.target == .code("COM3", label: "COM 3"))
        #expect(app.places.isEmpty)
        #expect(app.planFetched == fetched)
        #expect(app.searchError == nil)
    }

    @MainActor @Test func aStartThatIsNoLongerAFavouriteBecomesAutomatic() async {
        let app = await ready()
        defer { quit(app) }
        FakeServer.answer("/api/me/next", to: FakeServer.token, with: #"{"label":"PLAN","mode":"trip","places":[]}"#)
        app.target = Target(Trip(to: com3, from: mrt))
        app.planFetched = nil
        await app.refresh()
        #expect(app.target == .code("COM3", label: "COM 3"))
        await settled(app)
        #expect(asked.last?["fromPlace"] == nil && asked.last?["to"] == "COM3")
    }

    @MainActor @Test func aSearchIsForgottenWithTheAccount() async {
        let app = await ready()
        defer { quit(app) }
        app.target = Target(Trip(to: com3, from: mrt))
        app.openSearch()
        app.forgetAccount()
        #expect(app.target == .plan && app.picking == nil && app.draftFrom == nil && app.automaticFrom == nil)
    }

    @MainActor @Test func aNewFixDoesNotAskAgainForASearchFromElsewhere() async {
        let app = await ready()
        defer { quit(app) }
        let moved = FakePlace(held: place(age: 90), comes: place(300))
        let other = AppModel(snapshot: true, locator: Locator(standIn: moved, longestS: 2))
        other.paired = true
        other.target = Target(Trip(to: com3, from: pgp))
        await other.refresh()
        await until(within: 5) { !other.finding && !other.loading }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(asked.filter { $0["from"] == "PGP" }.count == 1)
    }
}
