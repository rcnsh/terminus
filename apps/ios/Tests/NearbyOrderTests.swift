import XCTest

@testable import Terminus

private let nearby = "GET /api/me/nearby"
private let slot = "places.medium"

@MainActor final class NearbyOrderTests: XCTestCase {
    private enum End: CaseIterable { case works, fails, stops }

    private struct Try {
        let isTapped: Bool
        let end: End
    }

    private let newAccount = -1
    private let reload = WidgetReload.reload
    private var isStuck = false
    private var compared: Set<String> = []

    private func tries(_ n: Int) -> [[Try]] {
        guard n > 0 else { return [[]] }
        let kinds = [false, true].flatMap { isTapped in End.allCases.map { Try(isTapped: isTapped, end: $0) } }
        return tries(n - 1).flatMap { t in kinds.map { t + [$0] } }
    }

    private func orders(_ n: Int, begun: Int = 0, out: Set<Int> = []) -> [[Int]] {
        if begun == n, out.isEmpty { return [[]] }
        let begins = begun < n ? orders(n, begun: begun + 1, out: out.union([begun])).map { [begun] + $0 } : []
        return begins + out.sorted().flatMap { i in orders(n, begun: begun, out: out.subtracting([i])).map { [i] + $0 } }
    }

    private func expected(_ tries: [Try], after steps: [Int]) -> (board: String?, newest: String?, shown: String?) {
        let ours = steps.lastIndex(of: newAccount).map { Array(steps[($0 + 1)...]) } ?? steps
        func count(_ i: Int, in steps: [Int]) -> Int { steps.filter { $0 == i }.count }
        let begun = Set(ours.filter { count($0, in: ours) == count($0, in: steps) })
        let ended = begun.filter { count($0, in: ours) == 2 }
        let heard = ended.filter { tries[$0].end != .stops }
        let board = heard.filter { tries[$0].end == .works }.max()
        let newest = heard.max().flatMap { tries[$0].end == .fails ? "Failed \($0)." : nil }
        let waits = begun.filter { tries[$0].isTapped }.max().map { !ended.contains($0) } ?? false
        return (board.map { "S\($0)" }, newest, waits ? WidgetFace.updating : newest)
    }

    override func setUp() async throws {
        AppModel.shared.clearLocal()
        FakeServer.start()
        WidgetReload.reload = { _ in }
        TokenStore.save("first account")
    }

    override func tearDown() async throws {
        FakeServer.release(nearby)
        WidgetReload.reload = reload
        NearbyShared.forget()
        await FakeServer.signOut()
    }

    private func yield(until done: () -> Bool) async {
        let end = Date(timeIntervalSinceNow: 5)
        while !done(), Date() < end { await Task.yield() }
        guard !done() else { return }
        isStuck = true
        XCTFail("never asked")
    }

    private func tapIsKilled() {
        guard let asked = Shared.defaults.object(forKey: "nearby.tapAsked") as? Date else { return }
        Shared.defaults.set(asked.addingTimeInterval(-60), forKey: "nearby.tapAsked")
    }

    private func wrong(_ tries: [Try], _ order: [Int]) async -> String? {
        Kept.forget()
        if TokenStore.read() != "first account" { TokenStore.save("first account") }
        var showsNearby = WidgetStore.Slot()
        (showsNearby.mode, showsNearby.at) = (WidgetMode.nearby.id, Date())
        WidgetStore.save(showsNearby, slot)
        FakeServer.hold(nearby)
        var (refreshes, waiting) = ([Int: Task<String?, Never>](), [Int]())
        var wrong: String?
        for (at, i) in order.enumerated() {
            if i == newAccount {
                TokenStore.save("second account")
                Kept.forget()
                WidgetStore.save(showsNearby, slot)
            } else if refreshes[i] == nil {
                WidgetStore.saveLocation(lat: 1.2927, lon: 103.7803, acc: i.isMultiple(of: 2) ? 10 : 2_000, at: Date())
                let isTapped = tries[i].isTapped
                waiting.append(i)
                refreshes[i] = Task { await NearbyShared.refresh(tapped: isTapped) }
                await yield { FakeServer.waiting(nearby) == waiting.count }
            } else if tries[i].end == .stops {
                tapIsKilled()
            } else {
                FakeServer.reply(
                    nearby,
                    tries[i].end == .works
                        ? .init(body: #"{"stops":[{"stop":{"code":"S\#(i)","name":"S\#(i)"},"board":[]}]}"#)
                        : .init(status: 500, body: #"{"error":"Failed \#(i)"}"#))
                FakeServer.release(nearby, nth: waiting.firstIndex(of: i)!)
                waiting.removeAll { $0 == i }
                _ = await refreshes[i]?.value
            }
            let steps = Array(order.prefix(at + 1))
            let history = steps.map { i in
                i == newAccount ? "new" : "\(i) \(tries[i].isTapped) \(steps.filter { $0 == i }.count == 2 ? "\(tries[i].end)" : "out")"
            }
            guard compared.insert(history.joined(separator: ", ")).inserted else { continue }
            let want = expected(tries, after: steps)
            let board = NearbyShared.stops()?.first?.stop.code
            let (shown, combined) = (NearbyShared.error, WidgetStore.slot(slot).error)
            if wrong == nil, board != want.board || shown != want.shown || combined != want.newest {
                wrong =
                    "\(tries.map { "\($0.isTapped ? "tap" : "own") \($0.end)" }) after \(steps): "
                    + "\([board, shown, combined]), not \([want.board, want.shown, want.newest])"
            }
        }
        FakeServer.release(nearby)
        for i in waiting { _ = await refreshes[i]?.value }
        return wrong
    }

    private func everyStepCounts(_ tries: [Try], _ order: [Int]) -> Bool {
        order.enumerated().allSatisfy { at, i in
            let before = order.prefix(at)
            guard i != newAccount, tries[i].end == .stops, before.contains(i) else { return true }
            return before.filter { $0 != newAccount && tries[$0].isTapped }.max() == i
        }
    }

    private func check(_ name: String, _ all: [(tries: [Try], order: [Int])], line: UInt = #line) async {
        let all = all.filter { everyStepCounts($0.tries, $0.order) }
        var wrongs: [String] = []
        for one in all where !isStuck { if let wrong = await wrong(one.tries, one.order) { wrongs.append(wrong) } }
        print("ORDERS \(name): \(wrongs.count) of \(all.count) wrong")
        XCTAssertEqual(wrongs.prefix(20), [], "\(wrongs.count) of \(all.count) orders", line: line)
    }

    func testTwoRefreshesInEveryOrder() async {
        await check("two", tries(2).flatMap { t in orders(2).map { (t, $0) } })
    }

    func testThreeRefreshesInEveryOrder() async {
        await check("three", tries(3).flatMap { t in orders(3).map { (t, $0) } })
    }

    func testTwoRefreshesInEveryOrderWithAnotherAccountSigningIn() async {
        let switched = orders(2).flatMap { o in (0...o.count).map { Array(o[..<$0]) + [newAccount] + Array(o[$0...]) } }
        await check("two, another account", tries(2).flatMap { t in switched.map { (t, $0) } })
    }

    func testATapThatJoinsARefreshEndsWithIt() async {
        for (end, want) in [(End.works, nil), (.fails, "Failed 0.")] as [(End, String?)] {
            Kept.forget()
            FakeServer.hold(nearby)
            let own = Task { await NearbyShared.refresh(tapped: false) }
            await yield { FakeServer.waiting(nearby) == 1 }
            XCTAssertNil(NearbyShared.error)
            NearbyShared.tapBegins()
            XCTAssertEqual(NearbyShared.error, WidgetFace.updating)
            let tap = Task { await NearbyShared.refresh(tapped: true) }
            for _ in 0..<20 { await Task.yield() }
            FakeServer.reply(nearby, end == .works ? .init(body: #"{"stops":[]}"#) : .init(status: 500, body: #"{"error":"Failed 0"}"#))
            FakeServer.release(nearby)
            _ = (await own.value, await tap.value)
            XCTAssertEqual(NearbyShared.error, want)
            XCTAssertNotEqual(FakeServer.asked(nearby).count, 0)
        }
        XCTAssertEqual(FakeServer.asked(nearby).count, 2, "one request for each tap and the refresh it joined")
    }

    func testACombinedWidgetsTapWaitsThroughAnotherReply() async {
        Kept.forget()
        FakeServer.hold(nearby)
        let tap = Task { await WidgetStore.choose(.nearby, slot: slot) }
        await yield { FakeServer.waiting(nearby) == 1 }
        XCTAssertEqual(WidgetStore.slot(slot).error, WidgetFace.updating)
        let board = Data(#"{"stops":[]}"#.utf8)
        XCTAssertTrue(NearbyShared.keep(board, sentWith: "first account", placed: true, asked: Date()))
        XCTAssertEqual(WidgetStore.slot(slot).error, WidgetFace.updating)
        FakeServer.reply(nearby, .init(status: 500, body: #"{"error":"Failed"}"#))
        FakeServer.release(nearby)
        await tap.value
        XCTAssertNil(WidgetStore.slot(slot).error, "the newer board answers it")
    }
}
