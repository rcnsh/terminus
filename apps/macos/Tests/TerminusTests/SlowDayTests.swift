import Foundation
import Testing

@testable import Terminus

extension TokenStoreTests {
    @MainActor @Test func aSlowDayHoldsUpNoChoice() async {
        let app = await launched(holding: ["/api/me/day"])
        defer { quit(app) }
        app.popoverOpen = true
        await until { app.plan != nil && FakeServer.asked.contains("/api/me/day") }
        app.selectNearby()
        await until { app.nearby != nil }
        app.select(.place(key: "mrt"))
        await until { app.shown != nil }
        #expect(app.shown != nil && app.day == nil)
    }

    @MainActor @Test func aSlowDayOfTheLastAccountHoldsUpNoCardAndIsNotShown() async {
        let app = await launched(holding: ["/api/me/day"])
        defer { quit(app) }
        await until { app.plan != nil && FakeServer.asked.contains("/api/me/day") }
        app.unpair()
        await until { !app.paired }
        FakeServer.releaseFirst("/api/me/day", saying: #"{"date":"2000-01-01","items":[]}"#)
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.day == nil)
        #expect(TokenStore.write(FakeServer.token))
        app.paired = true
        app.start(waiting: true)
        await until { app.plan != nil }
        #expect(app.plan != nil && app.day == nil)
        await until { FakeServer.asked.filter { $0 == "/api/me/day" }.count == 2 }
        FakeServer.release("/api/me/day")
        await until { app.day != nil }
    }

    @MainActor @Test func aKeptDayIsAskedForAgainOnceTheServerIsBack() async throws {
        let token = FakeServer.token
        #expect(TokenStore.write(token))
        let kept = #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[]}"#
        Kept.save(.day, Data(kept.utf8), for: token)
        FakeServer.start()
        FakeServer.answer("/api/me/next", status: 500)
        FakeServer.answer("/api/me/day", status: 500)
        let app = AppModel(snapshot: true)
        defer { quit(app) }
        app.paired = true
        app.showKept()
        #expect(app.day != nil)
        let asked = { FakeServer.asked.filter { $0 == "/api/me/day" }.count }
        await app.refresh()
        try? await Task.sleep(for: .milliseconds(200))
        #expect(app.error != nil && asked() == 1)
        FakeServer.answer("/api/me/next", status: 200)
        FakeServer.answer("/api/me/day", status: 200)
        await app.refresh()
        await until { asked() == 2 }
        #expect(app.error == nil && asked() == 2)
    }

    @MainActor @Test func aClassWhoseRemovalFailsIsPutBackWhereItWas() async throws {
        let rows = ["a", "b"].map {
            #"{"kind":"class","key":"\#($0)","label":"\#($0)","title":"\#($0)","status":"later","startsAt":"2026-08-27T02:00:00Z"}"#
        }
        let app = await launched(holding: ["/api/me/next", "/api/me/day"])
        defer { quit(app) }
        let day = #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(rows.joined(separator: ","))]}"#
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: day)
        FakeServer.answer("/api/me/signal", status: 500)
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until { app.day != nil && !app.loading }
        app.removeFromToday(try #require(app.day?.items.first))
        #expect(app.day?.items.map(\.key) == ["b"])
        await until { app.removeFailed != nil }
        #expect(app.day?.items.map(\.key) == ["a", "b"] && app.removed.isEmpty && app.removeFailed?.key == "a")
    }

    @MainActor private func today(_ keys: String) async -> AppModel {
        let app = await launched(holding: ["/api/me/next", "/api/me/day"])
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list(keys))
        FakeServer.release("/api/me/next")
        FakeServer.release("/api/me/day")
        await until { app.day != nil && !app.loading }
        FakeServer.hold("/api/me/signal")
        FakeServer.answer("/api/me/signal", status: 500)
        return app
    }

    @MainActor private func remove(_ keys: String, from app: AppModel) async throws {
        for key in keys {
            let asked = FakeServer.waiting("/api/me/signal")
            app.removeFromToday(try #require(app.day?.items.first { $0.key == String(key) }))
            await until { FakeServer.waiting("/api/me/signal") == asked + 1 }
        }
    }

    @MainActor private func shown(_ app: AppModel) -> String { app.day?.items.map(\.key).joined() ?? "" }

    @MainActor private func fail(_ key: Character, _ out: inout String, in app: AppModel) async throws {
        let n = try #require(out.firstIndex(of: key))
        app.removeFailed = nil
        FakeServer.releaseNth(out.distance(from: out.startIndex, to: n), "/api/me/signal")
        out.remove(at: n)
        await until(within: 5) { app.removeFailed?.key == String(key) }
    }

    @MainActor @Test(arguments: ["ab", "ba", "ac", "abc", "cba"])
    func classesWhoseRemovalsFailComeBackInTheirOrder(_ removed: String) async throws {
        for failing in Set([removed, String(removed.reversed()), String(removed.sorted())]) {
            let app = await today("abcd")
            defer { quit(app) }
            try await remove(removed, from: app)
            var out = removed
            for key in failing {
                try await fail(key, &out, in: app)
                #expect(shown(app) == "abcd".filter { !out.contains($0) }, "removed \(removed), failing \(failing)")
            }
        }
    }

    @MainActor @Test func aClassComesBackInItsPlaceAfterAFreshListAndAnUndo() async throws {
        let app = await today("bcd")
        defer { quit(app) }
        try await remove("bcd", from: app)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("abc", removed: "d"))
        FakeServer.answer("/api/me/signal", status: 200)
        FakeServer.releaseNth(2, "/api/me/signal")
        await until(within: 5) { shown(app) == "a" }
        FakeServer.answer("/api/me/signal", status: 500)
        app.undoRemove()
        var out = "bc"
        try await fail("c", &out, in: app)
        #expect(shown(app) == "acd")
        try await fail("b", &out, in: app)
        #expect(shown(app) == "abcd")
    }

    @MainActor private func reopened(listing fresh: String = "abcd") async -> AppModel {
        #expect(TokenStore.write(FakeServer.token))
        Kept.save(.next, Data(#"{"label":"kept","mode":"trip","places":[]}"#.utf8), for: FakeServer.token)
        Kept.save(.day, Data(list("abc").utf8), for: FakeServer.token)
        FakeServer.start(holding: ["/api/me/next", "/api/me/signal"])
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list(fresh))
        let app = AppModel(snapshot: true)
        app.paired = true
        app.showKept()
        app.start(waiting: true)
        await until(within: 5) { FakeServer.asked.contains("/api/me/day") && FakeServer.asked.contains("/api/me/next") }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(shown(app) == "abc")
        return app
    }

    @MainActor @Test(arguments: [(true, 200), (true, 500), (false, 200), (false, 500)])
    func aRemovedClassStaysOutOfAListAskedForBefore(_ takenFirst: Bool, _ card: Int) async throws {
        let app = await reopened()
        defer { quit(app) }
        try await remove("b", from: app)
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer("/api/me/next", status: card)
        let taken = {
            FakeServer.release("/api/me/signal")
            await until(within: 5) { FakeServer.asked.filter { $0 == "/api/me/day" }.count == 2 }
            try await Task.sleep(for: .milliseconds(200))
        }
        if takenFirst { try await taken() }
        FakeServer.release("/api/me/next")
        await until(within: 5) { !app.loading && (card == 200 ? app.plan?.label == "D2" : takenFirst || app.error != nil) }
        #expect(shown(app) == "acd")
        if !takenFirst { try await taken() }
        #expect(!shown(app).contains("b") && app.removeFailed == nil)
    }

    @MainActor private func launchedOfflineAfterQuitting(_ app: AppModel) -> AppModel {
        app.stop()
        let again = AppModel(snapshot: true)
        again.showKept()
        return again
    }

    @MainActor @Test(arguments: ["sending", "taken", "failed", "undone"])
    func aRemovedClassIsNotInTheListTheNextLaunchShows(_ then: String) async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        try await remove("b", from: app)
        #expect(app.day?.answeredAt != nil)
        let answered = app.day?.answeredAt
        if then == "taken" { FakeServer.answer("/api/me/signal", status: 200) }
        if then == "undone" { app.undoRemove() } else if then != "sending" { FakeServer.release("/api/me/signal") }
        if then == "failed" { await until(within: 5) { app.removeFailed != nil } }
        if then == "taken" { await until(within: 5) { FakeServer.asked.filter { $0 == "/api/me/day" }.count == 2 && !app.loading } }
        let again = launchedOfflineAfterQuitting(app)
        defer { quit(again) }
        #expect(shown(again) == (["failed", "undone"].contains(then) ? "abc" : "ac"))
        #expect(abs(try #require(again.day?.answeredAt).timeIntervalSince(try #require(answered))) < 0.01)
        #expect(again.day?.items.first?.startsAt == "2026-08-27T01:00:00Z")
    }

    @MainActor @Test(arguments: [true, false]) func aListAskedForBeforeARemovalIsKeptWithoutTheClass(_ takenFirst: Bool) async throws {
        let app = await reopened()
        defer { quit(app) }
        try await remove("b", from: app)
        FakeServer.answer("/api/me/day", status: 503)
        if takenFirst {
            FakeServer.release("/api/me/signal")
            await until(within: 5) { FakeServer.asked.filter { $0 == "/api/me/day" }.count == 2 }
        }
        FakeServer.release("/api/me/next")
        await until(within: 5) { shown(app) == "acd" }
        let again = launchedOfflineAfterQuitting(app)
        defer { quit(again) }
        #expect(shown(again) == "acd")
    }

    @MainActor @Test func aClassRemovedFromTheKeptListAndPutBackIsKeptAgain() async throws {
        let app = await reopened()
        defer { quit(app) }
        try await remove("b", from: app)
        FakeServer.answer("/api/me/signal", status: 500)
        FakeServer.release("/api/me/signal")
        await until(within: 5) { app.removeFailed != nil }
        #expect(shown(app) == "abc")
        let again = launchedOfflineAfterQuitting(app)
        defer { quit(again) }
        #expect(shown(again) == "abc")
    }

    @MainActor @Test(arguments: [true, false]) func skippingEveryTripStaysWhateverListComesLater(_ olderListWaits: Bool) async throws {
        let signal = "/api/me/signal"
        let app = olderListWaits ? await reopened() : await today("abc")
        defer { quit(app) }
        FakeServer.hold(signal)
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer(signal, status: 200)
        FakeServer.answer(signal, to: FakeServer.token, with: #"{"label":"AWAY","mode":"free","places":[]}"#)
        await skipTheDay(in: app)
        #expect(shown(app) == "abc")
        FakeServer.release(signal)
        await until(within: 5) { app.plan?.label == "AWAY" && !app.signalling }
        #expect(shown(app) == "" && app.day != nil)
        FakeServer.release("/api/me/next")
        try await Task.sleep(for: .milliseconds(200))
        #expect(shown(app) == "")
        let again = launchedOfflineAfterQuitting(app)
        #expect(shown(again) == "")
    }

    @MainActor @Test func aFavouriteAskedForBeforeAChoiceDoesNotReplaceItsReply() async throws {
        let (next, step, home) = ("/api/me/next", "/api/me/step", Target.place(key: "home"))
        let card = { (label: String) in #"{"label":"\#(label)","mode":"trip","places":[]}"# }
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.hold(next)
        app.target = home
        let asked = Task { await app.refresh() }
        await until(within: 5) { FakeServer.waiting(next) == 1 }
        FakeServer.answer(step, to: FakeServer.token, with: card("NEW BUS"))
        app.choose(nil, trip: "place:home")
        await until(within: 5) { !app.signalling }
        #expect(app.answers[home]?.label == "NEW BUS")
        FakeServer.releaseFirst(next, saying: card("OLD BUS"))
        try await Task.sleep(for: .milliseconds(200))
        #expect(app.answers[home]?.label == "NEW BUS")
        FakeServer.release(next)
        _ = await asked.value
    }

    @MainActor @Test func tripsSkippedForTheDayComeBackWithTheUndo() async throws {
        let signal = "/api/me/signal"
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer(signal, status: 200)
        for (id, rows) in [("away", ""), ("back", "abc")] {
            FakeServer.hold(signal)
            app.signal(CardAction(id: id, label: "", trip: "a"))
            await until(within: 5) { FakeServer.waiting(signal) == 1 }
            FakeServer.release(signal)
            await until(within: 5) { !app.signalling }
            #expect(shown(app) == rows)
            #expect(shown(launchedOfflineAfterQuitting(app)) == rows)
        }
        FakeServer.answer("/api/me/day", status: 200)
        app.signal(CardAction(id: "away", label: "", trip: "a"))
        await until(within: 5) { !app.signalling }
        #expect(shown(app) == "abc", "a list asked for after the answer is shown whole")
    }

    @MainActor @Test func aDayThatCouldNotBeSkippedKeepsItsTrips() async throws {
        let app = await today("abc")
        defer { quit(app) }
        await skipTheDay(in: app)
        FakeServer.release("/api/me/signal")
        await until(within: 5) { !app.signalling }
        #expect(app.error != nil && shown(app) == "abc" && shown(launchedOfflineAfterQuitting(app)) == "abc")
    }

    @MainActor @Test(arguments: [true, false]) func anUndoThatFailsLeavesTheClassRemoved(_ takenFirst: Bool) async throws {
        let signal = "/api/me/signal"
        let app = await reopened()
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer(signal, to: FakeServer.token, with: #"{"label":"WITHOUT B","mode":"trip","places":[]}"#)
        try await remove("b", from: app)
        if takenFirst { FakeServer.releaseNth(0, signal) }
        if takenFirst { await until(within: 5) { app.plan?.label == "WITHOUT B" } }
        await undo(in: app)
        FakeServer.answer(signal, status: 500)
        FakeServer.releaseNth(takenFirst ? 0 : 1, signal)
        await until(within: 5) { app.removeFailed != nil }
        FakeServer.answer(signal, status: 200)
        FakeServer.release(signal)
        FakeServer.release("/api/me/next")
        await until(within: 5) { app.plan?.label == "D2" || app.plan?.label == "WITHOUT B" }
        try await Task.sleep(for: .milliseconds(300))
        #expect(!shown(app).contains("b") && shown(app).hasPrefix("ac"))
        let again = launchedOfflineAfterQuitting(app)
        #expect(!shown(again).contains("b") && again.plan?.label == app.plan?.label)
    }

    @MainActor @Test(arguments: ["remove", "undo", "fail"]) func aRestartBetweenTwoRemovalsBringsNothingBack(_ second: String) async throws
    {
        let signal = "/api/me/signal"
        let app = await today("abcd")
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer(signal, status: 200)
        FakeServer.answer(signal, to: FakeServer.token, with: #"{"label":"AFTER A","mode":"trip","places":[]}"#)
        try await remove("a", from: app)
        FakeServer.release(signal)
        await until(within: 5) { app.plan?.label == "AFTER A" && !app.loading }
        FakeServer.hold(signal, "/api/me/next")
        let again = launchedOfflineAfterQuitting(app)
        again.paired = true
        defer { quit(again) }
        #expect(shown(again) == "bcd" && again.plan?.label == "AFTER A")
        try await remove("b", from: again)
        if second == "undo" { again.undoRemove() }
        if second == "fail" {
            FakeServer.answer(signal, status: 500)
            FakeServer.release(signal)
            await until(within: 5) { again.removeFailed != nil }
        }
        let last = launchedOfflineAfterQuitting(again)
        #expect(shown(last) == (second == "remove" ? "cd" : "bcd") && last.plan?.label == "AFTER A")
    }

    @MainActor @Test(arguments: [false, true]) func aCardAskedForBeforeAButtonsAnswerDoesNotReplaceIt(afterThePress: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.hold("/api/me/next")
        FakeServer.answer("/api/me/signal", to: FakeServer.token, with: #"{"label":"AFTER","mode":"trip","places":[]}"#)
        FakeServer.answer("/api/me/signal", status: 200)
        app.planFetched = nil
        if afterThePress { try await remove("b", from: app) }
        let refresh = Task { await app.refresh(waiting: false) }
        await until { FakeServer.waiting("/api/me/next") == 1 }
        if !afterThePress { try await remove("b", from: app) }
        FakeServer.release("/api/me/signal")
        await until { app.plan?.label == "AFTER" }
        FakeServer.answer("/api/me/next", status: 200)
        FakeServer.releaseNth(0, "/api/me/next", saying: #"{"label":"BEFORE","mode":"trip","places":[]}"#)
        _ = await refresh.value
        if afterThePress { await until { FakeServer.waiting("/api/me/next") == 1 } }
        let again = launchedOfflineAfterQuitting(app)
        defer { quit(again) }
        #expect(again.plan?.label == "AFTER" && app.plan?.label == "AFTER")
        try await Task.sleep(for: .milliseconds(200))
        guard afterThePress else { return #expect(FakeServer.waiting("/api/me/next") == 0, "the reply is newer already") }
        FakeServer.releaseNth(0, "/api/me/next", saying: #"{"label":"NEWEST","mode":"trip","places":[]}"#)
        await until { app.plan?.label == "NEWEST" }
        try await Task.sleep(for: .milliseconds(200))
        #expect(FakeServer.waiting("/api/me/next") == 0)
    }

    @MainActor @Test func aRemovalThatFailsBringsTheClassBackFromTheNewestList() async throws {
        let app = await reopened()
        defer { quit(app) }
        try await remove("b", from: app)
        FakeServer.release("/api/me/next")
        await until(within: 5) { shown(app) == "acd" }
        FakeServer.answer("/api/me/signal", status: 500)
        FakeServer.release("/api/me/signal")
        await until(within: 5) { app.removeFailed?.key == "b" }
        #expect(shown(app) == "abcd")
    }

    @MainActor @Test(arguments: [(200, true), (200, false), (500, true), (500, false)])
    func aClassRemovedAgainStaysRemovedWhateverTheFirstRemovalSays(_ first: Int, _ arrivesLast: Bool) async throws {
        let signal = "/api/me/signal"
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer(signal, status: 200)
        try await remove("b", from: app)
        await undo(in: app)
        FakeServer.releaseNth(1, signal)
        await until(within: 5) { shown(app) == "abc" }
        try await remove("b", from: app)
        for n in arrivesLast ? [1, 0] : [0, 0] {
            let isFirst = arrivesLast ? n == 0 : FakeServer.waiting(signal) == 2
            FakeServer.answer("/api/me/day", status: isFirst && !arrivesLast ? 200 : 503)
            FakeServer.answer(signal, status: isFirst ? first : 200)
            FakeServer.releaseNth(n, signal)
            try await Task.sleep(for: .milliseconds(200))
            #expect(shown(app) == "ac" && app.removeFailed == nil && app.removed.map(\.id) == ["b"])
        }
    }

    @MainActor @Test(arguments: [true, false]) func aFailureIsNotSaidForARemovalThatWasUndone(_ undoTaken: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        try await remove("b", from: app)
        await undo(in: app)
        if undoTaken {
            FakeServer.answer("/api/me/signal", status: 200)
            FakeServer.releaseNth(1, "/api/me/signal")
            await until(within: 5) { shown(app) == "abc" }
            FakeServer.answer("/api/me/signal", status: 500)
        }
        FakeServer.release("/api/me/signal")
        try await Task.sleep(for: .milliseconds(300))
        #expect(app.removeFailed == nil && shown(app) == "abc")
    }

    @MainActor @Test(arguments: [true, false]) func aRemovalThatFailsAfterTheDayWasSkippedBringsNothingBack(_ newerList: Bool) async throws
    {
        let signal = "/api/me/signal"
        let app = await today("abc")
        defer { quit(app) }
        try await remove("b", from: app)
        await skipTheDay(in: app)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list(""))
        FakeServer.answer("/api/me/day", status: newerList ? 200 : 503)
        FakeServer.answer(signal, status: 200)
        FakeServer.releaseNth(1, signal)
        await until(within: 5) { !app.signalling }
        #expect(shown(app) == "")
        FakeServer.answer(signal, status: 500)
        FakeServer.releaseNth(0, signal)
        try await Task.sleep(for: .milliseconds(300))
        #expect(shown(app) == "" && app.removeFailed == nil && shown(launchedOfflineAfterQuitting(app)) == "")
        guard newerList else { return }
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("abc"))
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { shown(app) == "abc" }
        FakeServer.hold(signal)
        try await remove("b", from: app)
        FakeServer.release(signal)
        await until(within: 5) { app.removeFailed?.key == "b" }
        #expect(shown(app) == "abc", "a class removed after the skip still comes back")
    }

    @MainActor private func answerNext(_ status: Int, in app: AppModel) async throws {
        let (signal, asked) = ("/api/me/signal", FakeServer.waiting("/api/me/signal"))
        FakeServer.answer(signal, status: status)
        FakeServer.releaseNth(0, signal)
        await until(within: 5) { FakeServer.waiting(signal) == asked - 1 }
        try await Task.sleep(for: .milliseconds(200))
    }

    @MainActor private func skipTheDay(in app: AppModel) async {
        let asked = FakeServer.waiting("/api/me/signal")
        app.signal(CardAction(id: "away", label: "", trip: "a"))
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == asked + 1 }
    }

    @MainActor private func undo(in app: AppModel) async {
        let asked = FakeServer.waiting("/api/me/signal")
        app.undoRemove()
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == asked + 1 }
    }

    @MainActor private func expect(_ rows: String, in app: AppModel, _ when: Comment) {
        #expect(shown(app) == rows, when)
        #expect(shown(launchedOfflineAfterQuitting(app)) == rows, when)
    }

    @MainActor @Test func aClassPutBackShowsAtOnce() async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        try await remove("b", from: app)
        await undo(in: app)
        expect("abc", in: app, "from the press")
        try await answerNext(200, in: app)
        try await answerNext(200, in: app)
        expect("abc", in: app, "once the server has taken it")
    }

    @MainActor @Test(arguments: [200, 500]) func aClassPutBackAfterTheDayWasSkippedShowsAlone(_ undoing: Int) async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        try await remove("b", from: app)
        try await answerNext(200, in: app)
        await skipTheDay(in: app)
        try await answerNext(200, in: app)
        expect("", in: app, "the day skipped")
        await undo(in: app)
        expect("b", in: app, "from the press")
        try await answerNext(undoing, in: app)
        expect(undoing == 200 ? "b" : "", in: app, "once the undo is answered")
        #expect((app.removeFailed != nil) == (undoing == 500) && app.error == nil)
    }

    @MainActor @Test(arguments: [true, false]) func thePressesDecideWhichClassesASkipLeavesOut(_ undoneFirst: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        try await remove("b", from: app)
        try await answerNext(200, in: app)
        if undoneFirst { await undo(in: app) }
        await skipTheDay(in: app)
        if !undoneFirst { await undo(in: app) }
        try await answerNext(200, in: app)
        try await answerNext(200, in: app)
        expect(undoneFirst ? "" : "b", in: app, "both answered after both presses")
        FakeServer.hold("/api/me/signal")
        app.signal(CardAction(id: "back", label: "", trip: "a"))
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == 1 }
        try await answerNext(200, in: app)
        expect("abc", in: app, "back on campus")
    }

    @MainActor @Test(arguments: [200, 500]) func aClassPutBackGoesWithTheNextSkipOnceThatIsTaken(_ second: Int) async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        try await remove("b", from: app)
        await skipTheDay(in: app)
        await undo(in: app)
        for _ in 0..<3 { try await answerNext(200, in: app) }
        expect("b", in: app, "alone")
        await skipTheDay(in: app)
        expect("b", in: app, "until the server has taken it")
        try await answerNext(second, in: app)
        expect(second == 200 ? "" : "b", in: app, "skipped again")
    }

    @MainActor private func removedAndGoneFromTheList(skipping: Bool = false) async throws -> AppModel {
        let app = await today("abc")
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("ac", removed: "b"))
        try await remove("b", from: app)
        try await answerNext(200, in: app)
        await until(within: 5) { FakeServer.asked.filter { $0 == "/api/me/day" }.count == 2 && !app.loading }
        FakeServer.answer("/api/me/day", status: 503)
        guard skipping else { return app }
        await skipTheDay(in: app)
        try await answerNext(200, in: app)
        expect("", in: app, "the day skipped")
        return app
    }

    @MainActor @Test(arguments: [(false, 200), (false, 500), (true, 200), (true, 500)])
    func aClassPutBackShowsThoughTheListLostIt(_ skipping: Bool, _ undoing: Int) async throws {
        let app = try await removedAndGoneFromTheList(skipping: skipping)
        defer { quit(app) }
        await undo(in: app)
        expect(skipping ? "b" : "abc", in: app, "from the press")
        try await answerNext(undoing, in: app)
        let back = skipping ? "b" : "abc"
        let without = skipping ? "" : "ac"
        expect(undoing == 200 ? back : without, in: app, "once the undo is answered")
        #expect((app.removeFailed != nil) == (undoing == 500) && app.error == nil)
        guard undoing == 200 else { return }
        FakeServer.answer("/api/me/day", status: 200)
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { shown(app) == "ac" }
        expect("ac", in: app, "a list asked for after the answer decides")
    }

    @MainActor @Test(arguments: [200, 500]) func aListAskedForBeforeTheUndoIsAnsweredTakesNothingOut(_ undoing: Int) async throws {
        let app = try await removedAndGoneFromTheList()
        defer { quit(app) }
        await undo(in: app)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("acd"))
        FakeServer.answer("/api/me/day", status: 200)
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { shown(app).contains("d") }
        expect("abcd", in: app, "an older list landed")
        FakeServer.answer("/api/me/day", status: 503)
        try await answerNext(undoing, in: app)
        expect(undoing == 200 ? "abcd" : "acd", in: app, "once the undo is answered")
        #expect((app.removeFailed != nil) == (undoing == 500) && app.error == nil)
    }

    @MainActor @Test(arguments: [true, false]) func aClassTheListLostGoesWithASkipPressedAfterItsUndo(_ undoTaken: Bool) async throws {
        let app = try await removedAndGoneFromTheList()
        defer { quit(app) }
        await undo(in: app)
        if undoTaken { try await answerNext(200, in: app) }
        await skipTheDay(in: app)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list(""))
        let signal = "/api/me/signal"
        FakeServer.answer("/api/me/day", status: 200)
        FakeServer.answer(signal, status: 200)
        FakeServer.releaseNth(undoTaken ? 0 : 1, signal)
        await until(within: 5) { !app.signalling }
        expect("", in: app, "the day skipped")
        if !undoTaken { try await answerNext(200, in: app) }
        expect("", in: app, "whichever answer comes last")
    }

    @MainActor @Test func aClassTheListLostIsRemovedAgain() async throws {
        let app = try await removedAndGoneFromTheList()
        defer { quit(app) }
        await undo(in: app)
        try await remove("b", from: app)
        expect("ac", in: app, "removed again")
        try await answerNext(200, in: app)
        try await answerNext(200, in: app)
        expect("ac", in: app, "both answered")
        await undo(in: app)
        expect("abc", in: app, "put back again")
    }

    @MainActor private func pressNotGoing(in app: AppModel) async {
        let asked = FakeServer.waiting("/api/me/signal")
        app.signal(CardAction(id: "skipped", label: "", trip: "b"))
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == asked + 1 }
    }

    @MainActor private func takeTheNewestPress(in app: AppModel) async throws {
        let (signal, lists) = ("/api/me/signal", FakeServer.asked.filter { $0 == "/api/me/day" }.count)
        FakeServer.answer(signal, status: 200)
        FakeServer.releaseNth(FakeServer.waiting(signal) - 1, signal)
        await until(within: 5) { FakeServer.asked.filter { $0 == "/api/me/day" }.count == lists + 1 && !app.signalling }
    }

    @MainActor @Test(arguments: [true, false]) func notGoingOnTheCardStandsThoughAnEarlierRemovalFails(_ newerList: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("ac"))
        FakeServer.answer("/api/me/day", status: newerList ? 200 : 503)
        try await remove("b", from: app)
        await pressNotGoing(in: app)
        try await takeTheNewestPress(in: app)
        expect("ac", in: app, "Not going was taken")
        try await answerNext(500, in: app)
        expect("ac", in: app, "the earlier removal failed")
        #expect(app.removeFailed == nil)
    }

    @MainActor @Test(arguments: [true, false]) func notGoingOnTheCardIsForTheDayTheListIsFor(_ pressedUnderTheNextDay: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        let (day, next) = (OfflineDay.sgtDate(ServerClock.now), OfflineDay.sgtDate(ServerClock.now.addingTimeInterval(86_400)))
        if !pressedUnderTheNextDay {
            try await remove("b", from: app)
            await pressNotGoing(in: app)
        }
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("abc").replacingOccurrences(of: day, with: next))
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { app.day?.date == next }
        FakeServer.answer("/api/me/day", status: 503)
        if pressedUnderTheNextDay {
            try await remove("b", from: app)
            await pressNotGoing(in: app)
        }
        try await takeTheNewestPress(in: app)
        try await answerNext(500, in: app)
        expect(pressedUnderTheNextDay ? "ac" : "abc", in: app, "both answered")
        #expect(app.day?.date == next)
    }

    @MainActor @Test func theCardsUndoAfterALaunchKeepsAClassTheNewListLost() async throws {
        let app = await reopened(listing: "acd")
        defer { quit(app) }
        FakeServer.answer("/api/me/day", status: 503)
        await pressTheCardsUndo(in: app)
        try await takeTheNewestPress(in: app)
        await until(within: 5) { shown(app) == "abcd" }
        #expect(shown(app) == "abcd")
        #expect(shown(launchedOfflineAfterQuitting(app)) == "abcd")
    }

    @MainActor private func pressTheCardsUndo(in app: AppModel) async {
        let asked = FakeServer.waiting("/api/me/signal")
        app.signal(CardAction(id: "reset", label: "", trip: "b"))
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == asked + 1 }
    }

    @MainActor @Test(arguments: [true, false]) func theCardsUndoPutsAClassBackThoughNoListComes(_ theListLostIt: Bool) async throws {
        let app: AppModel
        if theListLostIt {
            app = try await removedAndGoneFromTheList()
        } else {
            app = await today("abc")
            FakeServer.answer("/api/me/day", status: 503)
            await pressNotGoing(in: app)
            try await answerNext(200, in: app)
        }
        defer { quit(app) }
        await pressTheCardsUndo(in: app)
        try await answerNext(500, in: app)
        expect("ac", in: app, "the card's Undo failed")
        await pressTheCardsUndo(in: app)
        try await takeTheNewestPress(in: app)
        expect("abc", in: app, "the card's Undo was taken")
        await skipTheDay(in: app)
        try await takeTheNewestPress(in: app)
        expect("", in: app, "the day skipped since")
        app.signal(CardAction(id: "back", label: "", trip: "day"))
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == 1 }
        try await takeTheNewestPress(in: app)
        expect("abc", in: app, "back on campus")
    }

    @MainActor @Test func aRowOnlyAFailedUndoShowedGoesWhenEverythingSinceFails() async throws {
        let app = try await removedAndGoneFromTheList()
        defer { quit(app) }
        await undo(in: app)
        try await remove("b", from: app)
        await undo(in: app)
        for _ in 0..<3 { try await answerNext(500, in: app) }
        expect("ac", in: app, "only the first removal was taken")
    }

    @MainActor @Test func aClassPutBackInASkippedDayStaysWhenALaterRemovalAndUndoFail() async throws {
        let app = try await removedAndGoneFromTheList(skipping: true)
        defer { quit(app) }
        await undo(in: app)
        try await answerNext(200, in: app)
        try await remove("b", from: app)
        await undo(in: app)
        for _ in 0..<2 { try await answerNext(500, in: app) }
        expect("b", in: app, "the first undo was taken")
    }

    @MainActor @Test func anUndoThatFailsTakesOutItsClassWhateverWasPutBackSince() async throws {
        let app = try await removedAndGoneFromTheList()
        defer { quit(app) }
        await undo(in: app)
        try await remove("c", from: app)
        await undo(in: app)
        expect("abc", in: app, "both put back")
        try await answerNext(500, in: app)
        expect("ac", in: app, "the first undo failed")
    }

    @MainActor @Test func aClassTheListLostBeforeItsRemovalFailedIsKeptAfterAnUndo() async throws {
        let app = await today("abc")
        defer { quit(app) }
        try await remove("b", from: app)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("acd"))
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { shown(app) == "acd" }
        FakeServer.answer("/api/me/day", status: 503)
        try await answerNext(500, in: app)
        #expect(shown(app) == "abcd")
        try await remove("b", from: app)
        await undo(in: app)
        expect("abcd", in: app, "removed again and put back")
    }

    private func turnTheServersClock(by days: Double) throws {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        let date = f.string(from: Date().addingTimeInterval(days * 86_400))
        let headers = ["cache-control": "no-store", "date": date]
        let url = try #require(URL(string: "http://127.0.0.1"))
        ServerClock.observe(try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers)))
    }

    @MainActor @Test func yesterdaysSkipDoesNotEmptyTodaysList() async throws {
        let signal = "/api/me/signal"
        defer { try? turnTheServersClock(by: 0) }
        try turnTheServersClock(by: -1)
        let app = await today("ab")
        defer { quit(app) }
        FakeServer.answer(signal, status: 200)
        await skipTheDay(in: app)
        try turnTheServersClock(by: 0)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("cd"))
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { shown(app) == "cd" }
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.release(signal)
        await until(within: 5) { !app.signalling }
        #expect(shown(app) == "cd" && app.day?.date == OfflineDay.sgtDate(ServerClock.now))
        #expect(shown(launchedOfflineAfterQuitting(app)) == "cd")
    }

    @MainActor @Test func aSkipPressedUnderYesterdaysListCountsForToday() async throws {
        let signal = "/api/me/signal"
        defer { try? turnTheServersClock(by: 0) }
        try turnTheServersClock(by: -1)
        let app = await today("ab")
        defer { quit(app) }
        try turnTheServersClock(by: 0)
        FakeServer.answer(signal, status: 200)
        FakeServer.hold("/api/me/day")
        app.dayFetched = nil
        app.planFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { FakeServer.waiting("/api/me/day") == 1 && !app.loading }
        await skipTheDay(in: app)
        FakeServer.releaseNth(0, "/api/me/day", saying: list("cd"))
        await until(within: 5) { shown(app) == "cd" }
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.release("/api/me/day")
        FakeServer.release(signal)
        await until(within: 5) { !app.signalling }
        #expect(app.day?.date == OfflineDay.sgtDate(ServerClock.now) && shown(app) == "")
        #expect(shown(launchedOfflineAfterQuitting(app)) == "")
    }

    @MainActor @Test func notGoingPressedUnderYesterdaysListCountsForToday() async throws {
        defer { try? turnTheServersClock(by: 0) }
        try turnTheServersClock(by: -1)
        let app = await today("abc")
        defer { quit(app) }
        try turnTheServersClock(by: 0)
        FakeServer.hold("/api/me/day")
        app.dayFetched = nil
        app.planFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { FakeServer.waiting("/api/me/day") == 1 && !app.loading }
        await pressNotGoing(in: app)
        FakeServer.releaseNth(0, "/api/me/day", saying: list("abcd"))
        await until(within: 5) { shown(app).contains("d") }
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.release("/api/me/day")
        try await takeTheNewestPress(in: app)
        #expect(app.day?.date == OfflineDay.sgtDate(ServerClock.now))
        expect("acd", in: app, "Not going was taken")
    }

    @MainActor @Test(arguments: [200, 500]) func yesterdaysRemovalLeavesTodaysListAlone(_ status: Int) async throws {
        let signal = "/api/me/signal"
        let app = await today("")
        defer { quit(app) }
        let (day, yesterday) = (OfflineDay.sgtDate(ServerClock.now), OfflineDay.sgtDate(ServerClock.now.addingTimeInterval(-86_400)))
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("ab").replacingOccurrences(of: day, with: yesterday))
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { app.day?.date == yesterday && shown(app) == "ab" }
        try await remove("a", from: app)
        #expect(shown(app) == "b")
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("acd"))
        app.dayFetched = nil
        await app.refresh(waiting: false)
        await until(within: 5) { app.day?.date == day }
        #expect(shown(app) == "acd", "a way home has the same key every day")
        FakeServer.answer("/api/me/day", status: 503)
        FakeServer.answer(signal, status: status)
        FakeServer.release(signal)
        try await Task.sleep(for: .milliseconds(300))
        #expect(shown(app) == "acd" && shown(launchedOfflineAfterQuitting(app)) == "acd")
    }

    @MainActor @Test(arguments: ["skipped", "away"]) func aListPutAsideBeforeAPressBringsNothingBack(_ press: String) async throws {
        let fake = FakePlace(held: place())
        let locator = Locator(standIn: fake, longestS: 0.2, nearbyS: 0.1)
        let app = await launched(holding: ["/api/me/next", "/api/me/day"], from: locator)
        defer { quit(app) }
        let (cards, lists) = ({ FakeServer.waiting("/api/me/next") }, { FakeServer.waiting("/api/me/day") })
        await until(within: 5) { cards() == 1 && lists() == 1 }
        FakeServer.releaseNth(0, "/api/me/next")
        await until(within: 5) { app.plan != nil && !app.loading }
        app.stop()
        FakeServer.releaseNth(0, "/api/me/day", saying: "nonsense")
        try await Task.sleep(for: .milliseconds(100))
        fake.held = place(400)
        let moved = Task { await app.refresh(waiting: true) }
        await until(within: 5) { cards() == 1 && lists() == 1 }
        FakeServer.answer("/api/me/next", status: 503)
        FakeServer.releaseNth(0, "/api/me/next")
        _ = await moved.value
        FakeServer.releaseNth(0, "/api/me/day", saying: list("abc"))
        await until(within: 5) { lists() == 1 }
        #expect(app.day == nil, "put aside until the card is from there too")
        FakeServer.answer("/api/me/next", status: 200)
        FakeServer.releaseNth(0, "/api/me/day", saying: list("abc"))
        await until(within: 5) { shown(app) == "abc" }
        let left = press == "away" ? "" : "ac"
        if press == "away" { app.signal(CardAction(id: "away", label: "", trip: "a")) } else { app.removeFromToday(app.day!.items[1]) }
        await until(within: 5) { lists() == 1 }
        FakeServer.releaseNth(0, "/api/me/day", saying: list(left))
        await until(within: 5) { lists() == 0 && !app.signalling && shown(app) == left }
        try await Task.sleep(for: .milliseconds(150))
        app.planFetched = nil
        let there = Task { await app.refresh(waiting: true) }
        await until(within: 5) { cards() == 1 }
        FakeServer.releaseNth(0, "/api/me/next")
        _ = await there.value
        try await Task.sleep(for: .milliseconds(200))
        #expect(shown(app) == left && shown(launchedOfflineAfterQuitting(app)) == left)
    }

    @MainActor @Test(arguments: [true, false]) func theCardOfAnEarlierPressDoesNotReplaceALaterOnes(_ undoing: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        let signal = "/api/me/signal"
        FakeServer.answer(signal, status: 200)
        try await remove("a", from: app)
        if undoing { app.undoRemove() } else { try await remove("b", from: app) }
        await until(within: 5) { FakeServer.waiting(signal) == 2 }
        FakeServer.hold("/api/me/next")
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list(undoing ? "abc" : "c"))
        FakeServer.releaseNth(1, signal, saying: #"{"label":"LATER","mode":"trip","places":[]}"#)
        await until(within: 5) { app.plan?.label == "LATER" }
        FakeServer.releaseNth(0, signal, saying: #"{"label":"EARLIER","mode":"trip","places":[]}"#)
        await until(within: 5) { FakeServer.waiting("/api/me/next") == 1 }
        #expect(app.plan?.label == "LATER" && launchedOfflineAfterQuitting(app).plan?.label == "LATER")
        FakeServer.releaseNth(0, "/api/me/next", saying: #"{"label":"NEWEST","mode":"trip","places":[]}"#)
        await until(within: 5) { app.plan?.label == "NEWEST" }
        #expect(shown(app) == (undoing ? "abc" : "c"))
    }
}

extension TokenStoreTests {
    private func card(undoing key: String?, until: Date = .now) -> String {
        let at = ISO8601DateFormatter().string(from: until)
        let undo = key.map { #"{"id":"reset","label":"Undo","trip":"\#($0)","until":"\#(at)"}"# } ?? ""
        return #"{"label":"NEXT","mode":"trip","places":[],"card":{"kind":"rest","actions":[\#(undo)]}}"#
    }

    @MainActor private func undoable(_ app: AppModel) -> String { app.removed.map(\.id).joined() }

    @MainActor private func takes(_ nth: Int, _ key: String, until: Date, listing list: String) async throws {
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list)
        FakeServer.answer("/api/me/signal", status: 200)
        FakeServer.answer("/api/me/signal", to: FakeServer.token, with: card(undoing: key, until: until))
        FakeServer.releaseNth(nth, "/api/me/signal")
        try await Task.sleep(for: .milliseconds(200))
    }

    @MainActor @Test func aSkipIsSaidOnlyOnceTheServerHasItAndItsUndoStaysInToday() async throws {
        let app = await today("abc")
        defer { quit(app) }
        try await remove("b", from: app)
        #expect(app.skipped == nil && undoable(app) == "b")
        try await takes(0, "b", until: ServerClock.now.addingTimeInterval(600), listing: list("ac", removed: "b"))
        let one = try #require(app.skipped)
        #expect(one.key == "b" && one.text == L("%@ removed from today", "b") && one.until != nil)
        app.skippedSaid(one)
        #expect(app.skipped == nil && undoable(app) == "b")
        await undo(in: app)
        app.undoSkip("b")
        #expect(shown(app) == "abc" && undoable(app) == "" && FakeServer.waiting("/api/me/signal") == 1)
    }

    @MainActor @Test(arguments: [true, false]) func twoSkipsSayTheLaterWhicheverReplyIsLast(_ laterFirst: Bool) async throws {
        let app = await today("abc")
        defer { quit(app) }
        try await remove("ab", from: app)
        let (soon, left) = (ServerClock.now.addingTimeInterval(600), list("c", removed: "ab"))
        try await takes(laterFirst ? 1 : 0, laterFirst ? "b" : "a", until: soon, listing: left)
        try await takes(0, laterFirst ? "a" : "b", until: soon, listing: left)
        #expect(app.skipped?.key == "b" && undoable(app) == "ab")
        app.undoSkip("a")
        #expect(shown(app) == "ac" && undoable(app) == "b" && app.skipped?.key == "b")
    }

    @MainActor @Test(arguments: [409, 500]) func anUndoThatIsNotTakenSaysSo(_ status: Int) async throws {
        let (app, why) = (await today("abc"), "Too late to undo. b is still removed from today.")
        defer { quit(app) }
        try await remove("b", from: app)
        try await takes(0, "b", until: ServerClock.now.addingTimeInterval(600), listing: list("ac", removed: "b"))
        await undo(in: app)
        #expect(app.skipped == nil)
        FakeServer.answer("/api/me/signal", status: status)
        FakeServer.answer("/api/me/signal", to: FakeServer.token, with: #"{"error":"\#(why)"}"#)
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list("ac", removed: status == 409 ? "" : "b"))
        FakeServer.release("/api/me/signal")
        await until(within: 5) { app.removeFailed != nil }
        #expect(app.removeFailed?.message == (status == 409 ? why : L("Couldn't put it back. Try again.")))
        #expect(app.error == nil && shown(app) == "ac")
        await until(within: 5) { undoable(app) == (status == 409 ? "" : "b") }
        #expect(undoable(app) == (status == 409 ? "" : "b"))
    }

    @MainActor @Test func anUndoIsNotSaidToHaveFailedOnceItsSkipFailsToo() async throws {
        let app = await today("abc")
        defer { quit(app) }
        try await remove("b", from: app)
        await undo(in: app)
        FakeServer.releaseNth(1, "/api/me/signal")
        await until(within: 5) { app.removeFailed != nil }
        #expect(app.removeFailed?.message == L("Couldn't put it back. Try again."))
        FakeServer.releaseNth(0, "/api/me/signal")
        await until(within: 5) { app.removeFailed == nil }
        #expect(app.removeFailed == nil && shown(app) == "abc")
    }

    @MainActor private func removedB() async throws -> AppModel {
        let app = await today("abc")
        try await remove("b", from: app)
        try await takes(0, "b", until: ServerClock.now.addingTimeInterval(600), listing: list("ac", removed: "b"))
        #expect(app.skipped?.key == "b")
        return app
    }

    @MainActor @Test(arguments: [("ac", "b"), ("abc", ""), ("ac", "")])
    func theMessageIsThereAsLongAsTheListHasItsUndo(_ left: String, _ out: String) async throws {
        let app = try await removedB()
        defer { quit(app) }
        FakeServer.answer("/api/me/day", to: FakeServer.token, with: list(left, removed: out))
        let asked = FakeServer.asked.filter { $0 == "/api/me/day" }.count
        await app.timetableChanged()
        await until(within: 5) { FakeServer.asked.filter { $0 == "/api/me/day" }.count > asked && undoable(app) == out }
        try await Task.sleep(for: .milliseconds(100))
        #expect(shown(app) == left && undoable(app) == out && app.skipped?.key ?? "" == out)
        if left == "abc" { app.undoSkip("b") }
        #expect(app.skipped?.key ?? "" == out)
    }

    @MainActor @Test(arguments: [("b", 10.0, false), ("c", 11, false), ("c", 9, true), (nil, 0, true)] as [(String?, Double, Bool)])
    func theMessageGoesWithACardThatHasNoUndoForIt(_ undo: String?, _ minutes: Double, _ isOver: Bool) async throws {
        let app = try await removedB()
        defer { quit(app) }
        let end = try #require(app.skipped?.until).addingTimeInterval((minutes - 10) * 60)
        FakeServer.answer("/api/me/next", to: FakeServer.token, with: card(undoing: undo, until: end))
        await app.refresh()
        #expect((app.skipped == nil) == isOver)
    }

    @MainActor @Test func whatWasAskedBeforeTheSkipWasTakenDoesNotEndItsMessage() async throws {
        let app = await today("abc")
        defer { quit(app) }
        FakeServer.hold("/api/me/day")
        await app.timetableChanged()
        await until(within: 5) { FakeServer.waiting("/api/me/day") == 1 }
        let old = try #require(FakeServer.requests("/api/me/day").first)
        try await remove("b", from: app)
        app.signal(CardAction(id: "back", label: "", trip: "day"))
        await until(within: 5) { FakeServer.waiting("/api/me/signal") == 2 }
        FakeServer.answer("/api/me/signal", status: 200)
        FakeServer.releaseNth(0, "/api/me/signal", saying: card(undoing: "b", until: ServerClock.now.addingTimeInterval(600)))
        await until(within: 5) { app.skipped != nil }
        FakeServer.releaseNth(0, "/api/me/signal", saying: card(undoing: nil))
        try await Task.sleep(for: .milliseconds(200))
        #expect(app.skipped?.key == "b", "another press’s card")
        FakeServer.release(old, saying: list("abc"))
        try await Task.sleep(for: .milliseconds(200))
        #expect(shown(app) == "ac" && undoable(app) == "b" && app.skipped?.key == "b", "a list")
    }

    @MainActor @Test func everyUndoGoesAtItsTimeAndNotBefore() async throws {
        let app = await today("abc")
        defer { quit(app) }
        try await remove("b", from: app)
        let end = Date(timeIntervalSince1970: (ServerClock.now.timeIntervalSince1970 + 600).rounded(.down))
        try await takes(
            0, "b", until: end,
            listing: list("ac", removed: "b").replacingOccurrences(
                of: "2099-01-01T00:00:00Z", with: ISO8601DateFormatter().string(from: end)))
        #expect(abs(app.untilOld(at: end.addingTimeInterval(-20)) - 20.1) < 0.01)
        app.catchUpClock(at: end.addingTimeInterval(-0.1))
        #expect(undoable(app) == "b" && app.skipped != nil)
        app.catchUpClock(at: end)
        #expect(undoable(app) == "" && app.skipped == nil && shown(app) == "ac")
    }
}

extension AppModel {
    func undoRemove() { if let row = removed.last { undoSkip(row.id) } }
}

private func list(_ keys: String, removed: String = "") -> String {
    let hours = ["a": 1, "b": 2, "c": 3, "d": 4]
    func row(_ key: Character, _ more: String = "") -> String {
        #"{"kind":"class","key":"\#(key)","label":"\#(key)","title":"\#(key)","status":"later","startsAt":"2026-08-27T0\#(hours[String(key)]!):00:00Z","removable":true\#(more)}"#
    }
    let rows = keys.map { row($0) }.joined(separator: ",")
    let gone = removed.map { row($0, #","until":"2099-01-01T00:00:00Z""#) }.joined(separator: ",")
    return #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(rows)],"removed":[\#(gone)]}"#
}
