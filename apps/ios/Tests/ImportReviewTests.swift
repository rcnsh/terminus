import SwiftUI
import XCTest

@testable import Terminus

private let link = "https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1"

func group(_ kind: String, _ count: Int, _ title: String, _ text: String? = nil, classes: String = "") -> String {
    let text = text.map { "\"\($0)\"" } ?? "null"
    return #"{"kind":"\#(kind)","count":\#(count),"title":"\#(title)","text":\#(text),"classes":[\#(classes)]}"#
}

extension FakeServer.Reply {
    static func previewBody(_ review: String, asks: Bool, _ title: String, _ action: String, _ groups: [String]) -> String {
        #"{"review":"\#(review)","needsConfirmation":\#(asks),"title":"\#(title)","action":"\#(action)","term":"Semester 1","groups":[\#(groups.joined(separator: ","))]}"#
    }

    static func previewThatAdds(_ others: [String] = []) -> Self {
        .init(body: previewBody("a", asks: false, "Add 2 classes?", "Import", [group("added", 2, "Add 2 classes", "CS2030")] + others))
    }

    static func replacing(_ review: String = "a", action: String = "Replace") -> String {
        previewBody(
            review, asks: true, "\(action) imported classes?", action,
            [
                group("missing", 1, "1 module not found", "XX9999 has no classes in Semester 1"),
                group("removed", 1, "Remove 1 class", "MA2001", classes: #"{"name":"MA2001","when":"Wed 09:00","where":"LT19"}"#),
                group(
                    "kept", 1, "Keep 1 class", "CS2030", classes: #"{"name":"CS2030","when":"Mon 10:00","where":null,"note":"Skipped"}"#),
            ])
    }

    static let previewThatReplaces = Self(body: replacing())
}

@MainActor final class ImportReviewTests: XCTestCase {
    private let (preview, apply, save) = (FakeServer.previewImport, FakeServer.applyImport, "PUT /api/me/profile")
    private let model = SettingsModel.shared
    private var importer: Importer { model.importer }
    private var classes: [String]? { model.profile?.trips.map(\.label) }

    private func lesson(_ label: String) -> String {
        #"{"day":1,"arriveByMin":600,"endMin":720,"to":"COM3","label":"\#(label)","venue":"COM3"}"#
    }

    private func profile(_ labels: String...) -> FakeServer.Reply {
        let (lang, clock) = (Prefs.shared.lang, Prefs.shared.clock)
        return .init(
            body: #"{"lang":"\#(lang)","clock":"\#(clock)","trips":[\#(labels.map(lesson).joined(separator: ","))],"unresolved":[]}"#,
            headers: ["etag": "\"p1\""])
    }

    private func applied(already: Bool = false) -> FakeServer.Reply {
        .init(
            body: #"{"alreadyApplied":\#(already),"profile":\#(profile("CS2030").body),"term":"Semester 1","needsReimport":false}"#,
            headers: ["etag": "\"p2\""])
    }

    override func setUp() async throws {
        var replies = FakeServer.account
        replies[FakeServer.profile] = profile("CS2030", "MA2001")
        replies[preview] = .previewThatReplaces
        replies[apply] = applied()
        await FakeServer.signIn(replies)
        await model.refresh()
        FakeServer.forget()
    }

    override func tearDown() async throws {
        model.reset()
        await FakeServer.signOut()
    }

    private func sent(_ line: String) -> Int { FakeServer.asked(line).count }

    private func body(_ line: String) throws -> [String: String] {
        let text = try XCTUnwrap(FakeServer.asked(line).last?.body)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: String])
    }

    func testALinkThatRemovesAClassShowsTheServersWordsAndSavesNothingUntilItIsConfirmed() async throws {
        await importer.start(" \(link)\n")
        let review = try XCTUnwrap(importer.review)
        XCTAssertEqual([review.preview.title, review.preview.action], ["Replace imported classes?", "Replace"])
        XCTAssertEqual(review.preview.groups.map(\.kind), ["missing", "removed", "kept"])
        XCTAssertEqual(review.preview.groups[1].classes.map(\.placed), ["Wed 09:00 · LT19"])
        XCTAssertEqual(review.preview.groups[2].classes.map(\.placed), ["Mon 10:00"])
        XCTAssertEqual(review.preview.groups[2].classes.map(\.note), ["Skipped"])
        XCTAssertEqual(sent(apply), 0)
        XCTAssertEqual(classes, ["CS2030", "MA2001"])
        await importer.confirm()
        XCTAssertEqual(try body(apply), ["share": link, "review": "a"])
        XCTAssertNil(importer.review)
        XCTAssertEqual(classes, ["CS2030"])
        XCTAssertEqual(importer.imported?.classes, 1)
        XCTAssertEqual(importer.imported?.leftOut.map(\.said), ["1 module not found. XX9999 has no classes in Semester 1."])
    }

    func testALinkThatOnlyAddsIsSavedWithoutAQuestionAndCountsWhatItAdded() async {
        FakeServer.reply(preview, .previewThatAdds())
        await importer.start(link)
        XCTAssertNil(importer.review)
        XCTAssertEqual(sent(apply), 1)
        XCTAssertEqual(importer.imported?.classes, 2)
    }

    func testCancellingTheQuestionSendsNothingMore() async {
        await importer.start(link)
        FakeServer.forget()
        importer.cancel()
        await importer.confirm()
        await FakeServer.quiet()
        XCTAssertNil(importer.review)
        XCTAssertEqual(FakeServer.asked, [])
        XCTAssertEqual(classes, ["CS2030", "MA2001"])
    }

    func testAPreviewThatLandsTooLateChangesNothing() async {
        let ways: [(String, @MainActor () -> Void)] = [
            ("cancelled", { self.importer.cancel() }),
            ("another link", { self.importer.linkChanged(to: link + "2") }),
            ("left the page", { self.model.path = [] }),
            ("reset", { self.model.reset() }),
        ]
        for (why, leave) in ways {
            for reply in [FakeServer.Reply.previewThatAdds(), .previewThatReplaces] {
                FakeServer.reply(preview, reply)
                FakeServer.hold(preview)
                model.path = [.timetable]
                let reading = Task { await importer.start(link) }
                await FakeServer.until("reading") { FakeServer.waiting(preview) == 1 }
                XCTAssertTrue(importer.isImporting, why)
                leave()
                XCTAssertFalse(importer.isImporting, why)
                FakeServer.release(preview)
                await reading.value
                XCTAssertNil(importer.review, why)
                XCTAssertNil(importer.error, why)
                XCTAssertEqual(sent(apply), 0, why)
            }
        }
        FakeServer.reply(preview, .init(body: FakeServer.Reply.replacing("b")))
        await importer.start(link + "3")
        XCTAssertEqual(importer.review?.preview.review, "b", "the next link is the one asked about")
    }

    func testALinkCancelledWhileAChangeIsStillSavingIsNeverSent() async {
        FakeServer.hold(save)
        model.edit { $0.walkPace = "fast" }
        let reading = Task { await importer.start(link) }
        await FakeServer.until("the change is being saved") { FakeServer.waiting(save) == 1 && importer.isImporting }
        importer.cancel()
        FakeServer.release(save)
        await reading.value
        XCTAssertEqual(sent(preview), 0)
        XCTAssertFalse(importer.isImporting)
    }

    func testAnAccountSwitchEndsTheQuestionAndTheReading() async {
        await importer.start(link)
        AppModel.shared.signedIn(token: "test-token-of-b")
        XCTAssertNil(importer.review)
        await importer.confirm()
        XCTAssertEqual(sent(apply), 0)
        FakeServer.hold(preview)
        FakeServer.reply(preview, .previewThatAdds())
        let reading = Task { await importer.start(link) }
        await FakeServer.until("reading") { FakeServer.waiting(preview) == 1 }
        AppModel.shared.signedIn(token: "test-token-of-c")
        XCTAssertFalse(importer.isImporting)
        FakeServer.release(preview)
        await reading.value
        XCTAssertEqual(sent(apply), 0)
    }

    func testAnApplyThatLandsAfterAnAccountSwitchShowsNothing() async {
        await importer.start(link)
        FakeServer.hold(apply)
        let saving = Task { await importer.confirm() }
        await FakeServer.until("saving") { FakeServer.waiting(apply) == 1 }
        AppModel.shared.signedIn(token: "test-token-of-b")
        FakeServer.release(apply)
        await saving.value
        XCTAssertNil(importer.imported)
        XCTAssertNotEqual(classes, ["CS2030"])
    }

    func testTwoQuickTapsSendOneApplyAndItCannotBeClosedOnceSent() async {
        await importer.start(link)
        FakeServer.hold(apply)
        let taps = [Task { await importer.confirm() }, Task { await importer.confirm() }]
        await FakeServer.until("saving") { FakeServer.waiting(apply) == 1 }
        await FakeServer.whileHeld()
        importer.cancel()
        XCTAssertEqual(importer.review?.isSaving, true)
        XCTAssertEqual(sent(apply), 1)
        FakeServer.release(apply)
        for t in taps { await t.value }
        XCTAssertEqual(sent(apply), 1)
    }

    func testATimetableChangedMeanwhileAsksAgainWithTheNewPreview() async throws {
        for first in [FakeServer.Reply.previewThatReplaces, .previewThatAdds()] {
            FakeServer.reply(preview, first)
            FakeServer.reply(
                apply,
                .init(
                    status: 409,
                    body: #"{"error":"your timetable changed","preview":\#(FakeServer.Reply.replacing("b", action: "Update"))}"#))
            await importer.start(link)
            if importer.review?.error == nil { await importer.confirm() }
            XCTAssertEqual(importer.review?.error, "Your timetable changed.")
            XCTAssertEqual(importer.review?.preview.action, "Update")
            XCTAssertEqual(classes, ["CS2030", "MA2001"])
            await importer.confirm()
            XCTAssertEqual(try body(apply)["review"], "b")
            importer.cancel()
        }
    }

    func testALostReplyIsSentAgainAsItWas() async throws {
        for asks in [true, false] {
            FakeServer.forget()
            FakeServer.reply(preview, asks ? .previewThatReplaces : .previewThatAdds())
            FakeServer.fail(apply, .networkConnectionLost)
            await importer.start(link)
            if asks { await importer.confirm() }
            XCTAssertNotNil(asks ? importer.review?.error : importer.error)
            let first = try body(apply)
            FakeServer.fail(apply, nil)
            FakeServer.reply(apply, applied(already: true))
            if asks { await importer.confirm() } else { await importer.start(link) }
            XCTAssertEqual(try body(apply), first)
            XCTAssertEqual([sent(preview), sent(apply)], [1, 2])
            XCTAssertEqual(classes, ["CS2030"])
            XCTAssertNil(importer.error)
        }
    }

    func testAnotherLinkAfterALostReplyIsPreviewedFirst() async throws {
        FakeServer.reply(preview, .previewThatAdds())
        FakeServer.fail(apply, .networkConnectionLost)
        await importer.start(link)
        FakeServer.reply(preview, .previewThatReplaces)
        await importer.start(link + "2")
        XCTAssertEqual(try body(preview), ["share": link + "2"])
        XCTAssertEqual(sent(apply), 1)
    }

    private func changed() -> FakeServer.Reply {
        .init(status: 409, body: #"{"error":"your timetable changed","preview":\#(FakeServer.Reply.replacing("b", action: "Update"))}"#)
    }

    private var endings: [(String, String?, () -> Void)] {
        [
            ("saved", nil, {}),
            (
                "lost", "Couldn't reach terminus. Check your connection and try again.",
                { FakeServer.fail(self.apply, .networkConnectionLost) }
            ),
            ("409", "Your timetable changed.", { FakeServer.reply(self.apply, self.changed()) }),
        ]
    }

    func testCancellingAfterALostReplyOrA409ReadsTheTimetableOnce() async {
        for (why, error, end) in endings where error != nil {
            FakeServer.reply(FakeServer.profile, profile("CS2030", "MA2001"))
            await model.refresh()
            FakeServer.forget()
            await importer.start(link)
            end()
            await importer.confirm()
            XCTAssertEqual(sent(FakeServer.profile), 0, why)
            FakeServer.reply(FakeServer.profile, profile("CS2030"))
            importer.cancel()
            await FakeServer.until("read again") { classes == ["CS2030"] }
            await FakeServer.quiet()
            XCTAssertEqual(sent(FakeServer.profile), 1, why)
            FakeServer.fail(apply, nil)
        }
    }

    func testAnImportThatFailsAfterItsPageWasLeftIsSaidWhereTheRiderIs() async {
        FakeServer.reply(preview, .previewThatAdds())
        for tab in [MainTabs.Tab.settings, .now] {
            AppModel.shared.tab = tab
            model.path = [.timetable]
            FakeServer.hold(apply)
            let saving = Task { await importer.start(link) }
            await FakeServer.until("saving") { FakeServer.waiting(apply) == 1 }
            model.path = []
            FakeServer.fail(apply, .networkConnectionLost)
            FakeServer.release(apply)
            await saving.value
            XCTAssertNotNil(importer.error)
            XCTAssertEqual(tab == .settings ? model.message : AppModel.shared.note, importer.error)
            importer.cancel()
            await FakeServer.quiet()
        }
    }

    private func shown(in window: UIWindow) -> String? {
        func fields(_ view: UIView) -> [UITextField] { (view as? UITextField).map { [$0] } ?? view.subviews.flatMap(fields) }
        return window.rootViewController.flatMap { fields($0.view).first?.text }
    }

    func testGoingBackWhileAnImportIsSavedKeepsItsLinkAndWhatItAsksOrSays() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let old = "https://nusmods.com/timetable/sem-1/share?MA2001=LEC:1"
        FakeServer.reply(
            FakeServer.profile,
            .init(body: profile("CS2030").body.replacingOccurrences(of: "{\"lang\"", with: #"{"share":"\#(old)","lang""#)))
        await model.refresh()
        XCTAssertEqual(model.profile?.share, old)
        FakeServer.reply(preview, .previewThatAdds())
        let window = UIWindow(windowScene: scene)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        func open() {
            model.path = [.timetable]
            let pane = ScrollView { SettingsTimetablePane(model: model) }.environment(AppModel.shared).environment(Prefs.shared)
            window.rootViewController = UIHostingController(rootView: pane)
        }
        for asks in [true, false] {
            open()
            FakeServer.hold(apply)
            let saving = Task { await importer.start(link) }
            await FakeServer.until("saving") { FakeServer.waiting(apply) == 1 }
            model.path = []
            window.rootViewController = UIViewController()
            if asks {
                FakeServer.reply(
                    apply, .init(status: 409, body: #"{"error":"your timetable changed","preview":\#(FakeServer.Reply.replacing("b"))}"#))
            } else {
                FakeServer.fail(apply, .networkConnectionLost)
            }
            FakeServer.release(apply)
            await saving.value
            model.path = [.favourites]
            open()
            await FakeServer.until("the link is back") { shown(in: window) == link }
            try await Task.sleep(for: .milliseconds(300))
            XCTAssertEqual(importer.review?.preview.review, asks ? "b" : nil)
            XCTAssertNotNil(asks ? importer.review?.error : importer.error)
            model.path = []
            XCTAssertNil(importer.link, "once seen, leaving ends it")
            await FakeServer.quiet()
        }
    }

    func testAQuestionThatIsClosingCannotEndTheNextImport() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        model.path = [.timetable]
        let pane = ScrollView { SettingsTimetablePane(model: model) }.environment(AppModel.shared).environment(Prefs.shared)
        window.rootViewController = UIHostingController(rootView: pane)
        var question: UIViewController? { window.rootViewController?.presentedViewController }
        await importer.start(link)
        await FakeServer.until("asked") { question?.isBeingPresented == false }
        importer.cancel()
        FakeServer.hold(preview)
        let next = Task { await importer.start(link) }
        await FakeServer.until("the question is gone") { question == nil }
        await FakeServer.whileHeld()
        XCTAssertEqual(importer.link, link)
        FakeServer.release(preview)
        await next.value
        await FakeServer.until("asked again") { question?.isBeingPresented == false }
        XCTAssertNotNil(importer.review)
        importer.cancel()
        await FakeServer.until("closed") { question == nil }
        await FakeServer.whileHeld()
    }

    func testTheNextImportKeepsItsQuestionWhenItIsAnsweredWhileTheLastOneCloses() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        model.path = [.timetable]
        let pane = ScrollView { SettingsTimetablePane(model: model) }.environment(AppModel.shared).environment(Prefs.shared)
        window.rootViewController = UIHostingController(rootView: pane)
        var question: UIViewController? { window.rootViewController?.presentedViewController }
        await importer.start(link)
        for wait in [0, 300, 500] {
            await FakeServer.until("asked") { question?.isBeingPresented == false }
            importer.cancel()
            try await Task.sleep(for: .milliseconds(wait))
            await importer.start(link)
            try await Task.sleep(for: .seconds(1))
            XCTAssertNotNil(importer.review, "answered \(wait) ms after Cancel")
            await FakeServer.until("on screen") { question?.isBeingDismissed == false }
        }
        importer.cancel()
        await FakeServer.until("closed") { question == nil }
        await FakeServer.whileHeld()
    }

    func testLeavingSetupWhileAnImportIsBeingSavedWaitsForItsAnswer() async {
        FakeServer.reply(preview, .previewThatAdds())
        for way in [OnboardingModel.Leave.skip, .last] {
            for (why, error, end) in endings {
                FakeServer.fail(apply, nil)
                FakeServer.reply(apply, applied())
                FakeServer.hold(apply)
                let setup = OnboardingModel(at: 1)
                await setup.load()
                setup.link = link
                let importing = Task { await setup.importTimetable() }
                await FakeServer.until("saving") { FakeServer.waiting(apply) == 1 }
                FakeServer.forget()
                setup.finish(by: way)
                setup.next()
                await FakeServer.whileHeld()
                XCTAssertEqual([setup.leaving, setup.slowToLeave], [way, way], why)
                XCTAssertEqual(setup.step, 1, why)
                XCTAssertEqual(FakeServer.asked, [], why)
                end()
                FakeServer.release(apply)
                await importing.value
                await FakeServer.until("no longer leaving") { setup.leaving == nil }
                await FakeServer.quiet()
                if let error {
                    XCTAssertEqual(setup.importer.review?.error ?? setup.importer.error, error, why)
                    XCTAssertEqual([setup.step, sent(FakeServer.next), sent(save)], [1, 0, 0], why)
                    setup.importer.cancel()
                    setup.finish(by: way)
                    await FakeServer.until("left") { sent(FakeServer.next) > 0 }
                    await FakeServer.quiet()
                } else {
                    XCTAssertGreaterThan(sent(FakeServer.next), 0, "Now asks for the card once the classes are saved")
                }
            }
        }
    }

    func testARefusalIsSaidInTheServersWords() async {
        for status in [400, 409, 413, 422, 502] {
            FakeServer.reply(preview, .init(status: status, body: #"{"error":"refused with \#(status)"}"#))
            await importer.start(link)
            XCTAssertEqual(importer.error, "Refused with \(status).")
            FakeServer.reply(preview, .previewThatReplaces)
            FakeServer.reply(apply, .init(status: status, body: #"{"error":"refused with \#(status)"}"#))
            await importer.start(link)
            await importer.confirm()
            XCTAssertEqual(importer.review?.error, "Refused with \(status).")
            importer.cancel()
            await FakeServer.quiet()
        }
    }

    func testAChangeMadeWhileAnImportIsSavedStaysOnTopOfIt() async throws {
        await importer.start(link)
        FakeServer.hold(apply)
        let saving = Task { await importer.confirm() }
        await FakeServer.until("saving") { FakeServer.waiting(apply) == 1 }
        model.edit { $0.walkPace = "fast" }
        await FakeServer.whileHeld()
        XCTAssertEqual(sent(save), 0)
        FakeServer.release(apply)
        await saving.value
        await FakeServer.until("the change is sent") { sent(save) == 1 }
        let change = try XCTUnwrap(FakeServer.asked(save).first)
        XCTAssertEqual(change.ifMatch, "\"p2\"")
        let sentProfile = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(XCTUnwrap(change.body).utf8)) as? [String: Any])
        XCTAssertEqual(sentProfile["walkPace"] as? String, "fast")
        XCTAssertEqual((sentProfile["trips"] as? [[String: Any]])?.compactMap { $0["label"] as? String }, ["CS2030"])
        await FakeServer.quiet()
    }

    func testLeavingSetupWhileALinkIsReadSendsNoApply() async {
        FakeServer.reply(preview, .previewThatAdds())
        for leave in [{ $0.back() }, { $0.finish(by: .skip) }] as [@MainActor (OnboardingModel) -> Void] {
            FakeServer.hold(preview)
            let setup = OnboardingModel(at: 1)
            await setup.load()
            setup.link = link
            let reading = Task { await setup.importTimetable() }
            await FakeServer.until("reading") { FakeServer.waiting(preview) == 1 }
            leave(setup)
            FakeServer.release(preview)
            await reading.value
            await FakeServer.quiet()
            XCTAssertEqual(sent(apply), 0)
            XCTAssertNil(setup.importer.imported)
        }
    }
}
