import CoreLocation
import XCTest

@testable import Terminus

private func answer(_ origin: String, staleAt: String = "2099-01-01T00:00:00Z") throws -> NextAnswer {
    let json = #"{"label":"D2","searchFrom":"PGP","mode":"trip","card":{"kind":"bus","staleAt":"\#(staleAt)"},"origin":\#(origin)}"#
    return try NextAnswer.decode(Data(json.utf8))
}

private let fromHome = #"{"label":"KR MRT","text":"From KR MRT","trip":{"to":"COM3","label":"COM 3","arriveBy":1790000040000}}"#

@MainActor final class OriginRowTests: XCTestCase {
    private let com3 = Target.code("COM3", label: "COM 3")

    private func row(_ a: NextAnswer?, denied: Bool = true, error: String? = nil, leaving: NextAnswer? = nil) -> OriginRowState {
        let shows = NowShows.of(
            nearby: false, answer: a, onPlan: true, paired: true, error: error, loading: error == nil, day: nil, now: Date())
        return .of(denied: denied, shows: shows, failed: error != nil, leaving: leaving)
    }

    func testTheTripToChangeIsReadFromTheAnswer() throws {
        let origin = try XCTUnwrap(answer(fromHome).origin)
        XCTAssertEqual(origin.text, "From KR MRT")
        XCTAssertEqual(origin.trip, .init(to: com3, arriveBy: Date(timeIntervalSince1970: 1_790_000_040)))
        XCTAssertEqual(
            try answer(#"{"text":"From COM 3","trip":{"place":"_home","label":"Home"}}"#).origin?.trip,
            .init(to: .place(key: "_home"), arriveBy: nil))
        XCTAssertNil(try answer(#"{"text":"From PGP"}"#).origin?.trip)
        XCTAssertNil(try answer(#"{"label":"PGP"}"#).origin)
    }

    func testTheRowIsThereOnlyOnceLocationIsRefused() throws {
        XCTAssertEqual(row(try answer(fromHome)), .named("From KR MRT"))
        XCTAssertEqual(row(try answer(fromHome), denied: false), .none)
        XCTAssertEqual(row(try answer(fromHome), error: "Offline"), .named("From KR MRT"), "a saved answer offline")
    }

    func testAnAnswerWithNoStartHasNoRowWhateverElsewhereStartsFrom() throws {
        XCTAssertEqual(row(try answer("null")), .none)
        XCTAssertEqual(try answer("null").searchFrom, "PGP")
    }

    func testTheRowKeepsItsPlaceWhileAnAnswerIsAwaitedAndNotOnceItFailed() throws {
        let old = try answer(fromHome, staleAt: "2026-01-01T00:00:00Z")
        XCTAssertEqual(row(nil), .awaited)
        XCTAssertEqual(row(old), .awaited)
        XCTAssertEqual(row(nil, error: "Offline"), .none)
        XCTAssertEqual(row(old, error: "Offline"), .none)
        XCTAssertEqual(row(nil, leaving: try answer(fromHome)), .awaited)
        XCTAssertEqual(row(nil, leaving: try answer("null")), .none)
    }

    func testANewStartForThePlanIsASearchForTheSameTripAndNextKeepsItsOwn() async throws {
        let app = AppModel()
        let real = Locator.shared
        AppModel.shared.clearLocal()
        await CampusStore.shared.readKept()
        FakeServer.start(FakeServer.account)
        let refused = FakeManager()
        refused.permission = .denied
        Locator.shared = Locator(manager: refused)
        let by = soonOnCampus()
        let ms = Int64(by.timeIntervalSince1970) * 1_000
        let origin = #"{"text":"From KR MRT","trip":{"to":"COM3","label":"COM 3","arriveBy":\#(ms)}}"#
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"PLAN","mode":"trip","places":[],"origin":\#(origin)}"#))
        XCTAssertTrue(app.signedIn(token: "first-token"))
        await FakeServer.until("the plan") { app.answer?.origin != nil }
        await FakeServer.quiet()
        FakeServer.forget()
        app.startFrom(nil)
        XCTAssertEqual(app.target, .plan)
        FakeServer.reply(FakeServer.next, .init(body: #"{"label":"To COM 3","mode":"trip","places":[],"origin":{"text":"From PGP"}}"#))
        app.startFrom(.code("PGP", label: "PGP"))
        await FakeServer.until("the changed trip") { app.answer?.label == "To COM 3" }
        await FakeServer.quiet()
        let query = FakeServer.asked(FakeServer.next).last?.query ?? ""
        for part in ["to=COM3", "from=PGP", "arriveBy=\(ms)"] { XCTAssertTrue(query.contains(part), query) }
        XCTAssertFalse(query.contains("lat="))
        XCTAssertEqual(app.target, com3)
        XCTAssertEqual(app.plan?.origin?.text, "From KR MRT")
        XCTAssertFalse(FakeServer.asked.contains { $0.hasPrefix("PUT") || $0.hasPrefix("PATCH") })
        app.startFrom(.code("UTOWN", label: "UTown"))
        XCTAssertEqual(app.search, SearchOptions(origin: .code("UTOWN", label: "UTown"), arriveBy: by))
        await FakeServer.quiet()
        app.clearLocal()
        Locator.shared = real
        await FakeServer.signOut()
    }
}
