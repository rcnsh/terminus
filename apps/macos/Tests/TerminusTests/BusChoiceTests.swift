import AppKit
import SwiftUI
import Testing

@testable import Terminus

private let step = "/api/me/step"
private let next = "/api/me/next"

private func card(_ chosen: Int?, at board: String? = nil, trip: String? = nil, isBare: Bool = false) throws -> String {
    var dir = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { dir.deleteLastPathComponent() }
    let file = dir.appendingPathComponent("fixtures/answers/class-bus.json")
    var o = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    var card = try #require(o["card"] as? [String: Any])
    var compare = try #require(card["compare"] as? [String: Any])
    var rows = try #require(compare["rows"] as? [[String: Any]])
    if let chosen {
        for i in rows.indices { rows[i]["selected"] = i == chosen }
        compare["chosen"] = rows[chosen]["to"]
    }
    if let board, let i = rows.firstIndex(where: { $0["selected"] as? Bool == true }) {
        var journey = try #require(rows[i]["journey"] as? [String: Any])
        var bus = try #require(journey["bus"] as? [String: Any])
        bus["board"] = board
        journey["bus"] = bus
        rows[i]["journey"] = journey
    }
    compare["rows"] = rows
    if let trip { compare["trip"] = trip }
    card["compare"] = isBare ? nil : compare
    o["card"] = card
    return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
}

private func fixture(_ name: String) throws -> NextAnswer {
    var dir = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { dir.deleteLastPathComponent() }
    return try JSONDecoder().decode(NextAnswer.self, from: Data(contentsOf: dir.appendingPathComponent("fixtures/answers/\(name).json")))
}

private func answer(_ chosen: Int?, at board: String? = nil) throws -> NextAnswer {
    try JSONDecoder().decode(NextAnswer.self, from: Data(card(chosen, at: board).utf8))
}

@Test func aTappedBusIsFoundAgainAfterItsTimesMove() throws {
    let list = try #require(try answer(nil).card?.compare)
    let choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: list.rows[0].to)
    #expect(choice.row(in: list) == list.rows[0])
    let gone = try #require(list.rows[0].leaveAt)
    #expect(choice.row(in: list.left(at: gone)) == nil, "another bus of the service is not it")
    let back = BusChoice(target: .plan, trip: "4:600:UTOWN", to: nil)
    #expect(back.row(in: list) == nil)
    #expect(try back.row(in: #require(try answer(0).card?.compare))?.recommended == true)
}

private func close(_ seconds: [Int], selected: Int? = nil, recommended: Int? = nil) throws -> Compare {
    let clock = { (s: Int) in "2026-08-27T01:\(40 + s / 60):\(s % 60 < 10 ? "0" : "")\(s % 60)Z" }
    let rows: [[String: Any]] = seconds.map { s in
        [
            "label": "R2", "to": s == recommended ? NSNull() : ["svc": "R2", "stop": "PGP", "board": clock(s)] as Any,
            "selected": s == selected, "recommended": s == recommended,
            "journey": ["bus": ["svc": "R2", "stop": "PGP", "board": "\(s)"], "boardAt": clock(s)],
        ]
    }
    let other: [String: Any] = [
        "label": "D2", "selected": selected == nil, "to": ["svc": "D2", "stop": "PGP", "board": clock(600)],
        "journey": ["bus": ["svc": "D2", "stop": "PGP", "board": "09:50"], "boardAt": clock(600)],
    ]
    let list: [String: Any] = ["trip": "4:600:UTOWN", "rows": rows + [other]]
    return try JSONDecoder().decode(Compare.self, from: JSONSerialization.data(withJSONObject: list))
}

@Test func theNoteIsUnderTheBusTappedOrUnderNone() throws {
    let list = try close([60, 180, 300])
    let choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: list.rows[1].to, from: list)
    #expect(choice.row(in: list) == list.rows[1])
    let later = try close([60, 225, 300])
    #expect(choice.row(in: later) == later.rows[1], "its time moved")
    let best = try close([180, 300], recommended: 180)
    #expect(choice.row(in: best) == best.rows[0], "it is the recommended one now")
    for left in [[300], [60], [60, 300], [240, 300]] { #expect(choice.row(in: try close(left)) == nil) }
}

@Test func withTwoBusesCloseTogetherACardWithoutAListIsTheNearerOne() throws {
    let list = try close([180, 300], selected: 300)
    let state = BusChoice.State.checking(since: CardOrder.next())
    var one = BusChoice(target: .plan, trip: "4:600:UTOWN", to: list.rows[0].to, from: list)
    var back = BusChoice(target: .plan, trip: "4:600:UTOWN", to: nil, from: try close([180, 300], selected: 300, recommended: 180))
    (one.state, back.state, back.was) = (state, state, try close([240]).rows[0].to)
    for (s, isMine) in [(180, true), (225, true), (240, false), (300, false)] {
        let over = try bare(on: try close([s]).rows[0].to)
        #expect(one.judged(by: over).notice == (isMine ? nil : notChanged))
        #expect(back.judged(by: over).notice == (s == 300 ? notChanged : nil))
    }
}

@Test func aReplyIsJudgedByTheBusItFollows() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
    #expect(choice.judged(by: try answer(0)).choice == nil)
    #expect(choice.judged(by: try answer(1)).choice?.state == .failed(nil))
    #expect(choice.judged(by: try answer(nil)).choice?.state == .failed(nil))
    let back = BusChoice(target: .plan, trip: "4:600:UTOWN", to: nil)
    #expect(back.judged(by: try answer(nil)).choice == nil)
    #expect(back.judged(by: try answer(0)).choice?.state == .failed(nil))
}

@Test func aLostChoiceIsSettledByACardThatShowsItOrOneAskedForLater() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let (early, now, late) = (CardOrder.next(), CardOrder.next(), CardOrder.next())
    var choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
    #expect(choice.heard(try answer(0), on: .plan, asked: late).choice == choice, "a choice still being saved is left alone")
    for state in [BusChoice.State.checking(since: now), .unsure(since: now)] {
        choice.state = state
        #expect(choice.heard(try answer(0), on: .plan, asked: early).choice == nil)
        #expect(choice.heard(try answer(nil), on: .plan, asked: early).choice == choice, "it was asked for before the choice was lost")
        #expect(choice.heard(try answer(0), on: .place(key: "home"), asked: late).choice == choice)
        #expect(choice.heard(try answer(0), on: .plan, asked: late).choice == nil)
        #expect(choice.heard(try answer(nil), on: .plan, asked: late).choice?.state == .failed(nil))
    }
}

@Test func aCardWithNoListOrForAnotherTripEndsAChoiceMadeForItsDestination() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let (early, now, late) = (CardOrder.next(), CardOrder.next(), CardOrder.next())
    let walk = try fixture("class-walk")
    #expect(walk.card?.onFoot != nil)
    let others = [try card(nil, isBare: true), try card(nil, trip: "another"), try card(0, trip: "another")]
    for over in try others.map({ try JSONDecoder().decode(NextAnswer.self, from: Data($0.utf8)) }) + [walk] {
        var choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
        #expect(choice.judged(by: over).choice == nil)
        let told = over.card?.compare == nil && over.card?.tripId?.hasSuffix("/4:600:UTOWN") == true ? notChanged : nil
        #expect(choice.heard(over, on: .plan, asked: late).choice == choice, "it is still being saved")
        choice.state = .checking(since: now)
        #expect(choice.heard(over, on: .plan, asked: early).choice == choice, "its own check is still to come")
        for state in [BusChoice.State.checking(since: now), .unsure(since: now), .failed(nil), .failed("That bus has gone.")] {
            choice.state = state
            #expect(choice.heard(over, on: .place(key: "home"), asked: late).choice == choice)
            let ended = choice.heard(over, on: .plan, asked: late)
            #expect(ended.choice == nil)
            #expect(ended.notice == (choice.isPending ? told : nil), "a failure already told is not said again")
        }
    }
}

private func bare(at asOf: Date? = nil, on to: StepTarget? = nil) throws -> NextAnswer {
    var o = try #require(try JSONSerialization.jsonObject(with: Data(card(nil, isBare: true).utf8)) as? [String: Any])
    if let asOf { o["asOf"] = asOf.ISO8601Format() }
    if let to {
        var leave = try #require(o["leave"] as? [String: Any])
        (leave["svc"], leave["stopCode"], leave["board"]) = (to.svc, to.stop, try #require(to.board).ISO8601Format())
        o["leave"] = leave
    }
    return try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: o))
}

private let notChanged = "Couldn't change buses."

@Test func aCardWithNoListIsJudgedByItsBusThenItsTimeThenItsTrip() throws {
    let row = try #require(try answer(nil).card?.compare?.rows[0])
    let (to, trip) = (try #require(row.to), "4:600:UTOWN")
    let (board, leaves) = (try #require(to.board), try #require(row.leaveAt))
    let lost = BusChoice.State.checking(since: CardOrder.next())
    let mine = BusChoice(target: .plan, trip: trip, to: to, keptUntil: board, state: lost)
    #expect(mine.judged(by: try bare()).notice == notChanged)
    #expect(mine.judged(by: try bare(on: to)).notice == nil)
    #expect(mine.judged(by: try bare(at: board.addingTimeInterval(-1))).notice == notChanged)
    #expect(mine.judged(by: try bare(at: board)).notice == nil)
    #expect(BusChoice(target: .plan, trip: "4:720:UTOWN", to: to, state: lost).judged(by: try bare()).notice == nil)
    let gone = mine.judged(by: try bare(at: board), refused: "That bus has gone.")
    #expect(gone.choice == nil && gone.notice == "That bus has gone.")
    #expect(mine.judged(by: try bare(on: to), refused: "That bus has gone.").notice == nil)
    for (target, trip) in [(Target.plan, trip), (.place(key: "home"), "place:home")] {
        let earlier = BusChoice(target: target, trip: trip, to: to, keptUntil: leaves, state: lost)
        #expect(earlier.judged(by: try bare(at: leaves.addingTimeInterval(-1))).notice == notChanged)
        #expect(earlier.judged(by: try bare(at: leaves)).notice == nil)
    }
}

@Test func aFailureGoesWithoutAWordOnceItsBusIsTheRecommendedOne() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let best = try JSONDecoder().decode(NextAnswer.self, from: Data(CardOrders.card("newer", "best", trip: "4:600:UTOWN").utf8))
    let list = try #require(best.card?.compare)
    #expect(list.chosen == nil && list.rows[0].selected && list.rows[0].recommended)
    let mine = BusChoice(target: .plan, trip: "4:600:UTOWN", to: try #require(best.busToCatch))
    #expect(mine.to?.svc == to.svc && mine.to?.stop == to.stop)
    for state in [BusChoice.State.checking(since: CardOrder.next()), .failed(nil), .failed("That bus has gone.")] {
        var choice = mine
        choice.state = state
        let ended = choice.heard(best, on: .plan, asked: CardOrder.next())
        #expect(ended.choice == nil && ended.notice == nil)
    }
    let refused = mine.judged(by: best, refused: "That bus has gone.")
    #expect(refused.choice == nil && refused.notice == nil)
}

@Test func aPublicBusIsKnownByItsRouteHoweverTheCardGivesIt() throws {
    let to = StepTarget(svc: "151/2", stop: "IT", board: "2026-08-27T01:18:00Z")
    for (leave, bus) in [(nil, "151/2"), ("151/2", nil)] as [(String?, String?)] {
        var o = try #require(try JSONSerialization.jsonObject(with: Data(card(nil, isBare: true).utf8)) as? [String: Any])
        func timed(_ route: String) -> [String: Any] {
            ["at": "2026-08-27T01:10:00Z", "svc": "151", "route": route, "stopCode": "IT", "board": "2026-08-27T01:18:00Z"]
        }
        (o["leave"], o["bus"]) = (leave.map(timed), bus.map(timed))
        let a = try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: o))
        #expect(StepTarget.isSame(a.busToCatch, to))
    }
}

@Test func theWayBackFailedOnlyIfACardWithNoListHasTheBusChosenBefore() throws {
    let row = try #require(try answer(nil).card?.compare?.rows[0])
    let to = try #require(row.to)
    for trip in ["4:600:UTOWN", "place:home"] {
        let back = BusChoice(target: .plan, trip: trip, to: nil, was: to, state: .checking(since: CardOrder.next()))
        #expect(back.judged(by: try bare(at: to.board, on: to)).notice == notChanged, "it has no time of its own")
        #expect(back.judged(by: try bare()).notice == nil)
        #expect(back.judged(by: try fixture("class-walk")).notice == nil)
        #expect(back.judged(by: try bare(), refused: "No.").notice == "No.")
    }
    #expect(row.keptUntil != nil)
    #expect(try answer(nil).card?.compare?.keptUntil(of: to) == row.keptUntil)
    #expect(try answer(0).card?.compare?.keptUntil(of: nil) == nil)
}

@Test func aLostChoiceWhoseBusHasLeftOpensTheListAgain() throws {
    let row = try #require(try answer(nil).card?.compare?.rows[0])
    let board = try #require(row.to?.board)
    func over(_ chosen: Int?, at asOf: Date) throws -> NextAnswer {
        var o = try #require(try JSONSerialization.jsonObject(with: Data(card(chosen).utf8)) as? [String: Any])
        o["asOf"] = asOf.ISO8601Format()
        return try JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: o))
    }
    var choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: row.to, keptUntil: board, state: .checking(since: CardOrder.next()))
    let ended = choice.judged(by: try over(nil, at: board))
    #expect(ended.choice == nil && ended.notice == nil)
    #expect(choice.judged(by: try over(nil, at: board.addingTimeInterval(-1))).choice?.state == .failed(nil))
    #expect(choice.judged(by: try over(1, at: board)).choice?.state == .failed(nil), "another bus is chosen")
    choice.state = .saving
    #expect(choice.judged(by: try over(nil, at: board)).choice?.state == .failed(nil), "the server answered")
}

@Test func theBusesLeftUpAreTheOnesOfTheCardShown() throws {
    let first = try answer(nil)
    let list = try #require(first.card?.compare)
    let last = try #require(list.rows.compactMap(\.leaveAt).max())
    let held = HeldBuses(compare: try #require(list.open(at: last.addingTimeInterval(-1))), at: last.addingTimeInterval(-1))
    let trip = try #require(list.trip)
    let bare = try JSONDecoder().decode(NextAnswer.self, from: Data(card(nil, isBare: true).utf8))
    let another = try JSONDecoder().decode(NextAnswer.self, from: Data(card(nil, trip: "another").utf8))
    for state in [BusChoice.State.saving, .checking(since: CardOrder.next()), .unsure(since: CardOrder.next()), .failed(nil)] {
        let choice = BusChoice(target: .plan, trip: trip, to: list.rows[0].to, state: state)
        #expect(held.list(under: first, choice) == held.compare)
        let moved = held.list(under: try answer(1), choice)
        #expect(moved?.rows.first(where: \.selected) == (try answer(1).card?.compare?.rows[1]), "never the bus selected before")
        for over in [bare, another] { #expect(held.list(under: over, choice) == (choice.isPending ? held.compare : nil)) }
    }
}

@Test func aReadBackDecidesOnlyItsOwnChoiceWhileItIsStillSent() throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let sent = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
    var checking = sent
    checking.state = .checking(since: CardOrder.next())
    #expect(sent.isStillSent(as: checking))
    #expect(!sent.isStillSent(as: nil))
    #expect(!sent.isStillSent(as: checking.judged(by: try answer(nil)).choice), "a card has settled it")
    #expect(!sent.isStillSent(as: BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)), "the same bus chosen again")
}

@Test func theOrderKeepsNoClockThatCanBeSet() {
    let sinceBoot = { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }
    let (before, place, after) = (sinceBoot(), CardOrder.next(), sinceBoot())
    #expect(before <= place.ns && place.ns <= after + 1_000)
    #expect(!CardOrder.isFromAnEarlierBoot(place))
    #expect(CardOrder.isFromAnEarlierBoot(.init(ns: after + 3_600_000_000_000)))
}

@Test func aSaveThatIsNotShownIsReadBackUnlessTheCardShownHasIt() async throws {
    let to = try #require(try answer(nil).card?.compare?.rows[0].to)
    let one = BusChoice(target: .plan, trip: "4:600:UTOWN", to: to)
    for (shown, back, state) in [
        (0, nil, nil), (nil, 0, nil), (nil, 1, .failed(nil)),
    ] as [(Int?, Int?, BusChoice.State?)] {
        var reads = 0
        let ended = try await one.settled(
            by: { nil },
            readBack: {
                reads += 1
                return try answer(back)
            }, shown: { try? answer(shown) }, checking: { _ in })
        #expect(ended.choice?.state == state && ended.notice == nil)
        #expect(reads == (shown == 0 ? 0 : 1))
    }
    for (shown, hasList) in [(try card(nil), true), (try card(nil, isBare: true), false), (try card(nil, trip: "another"), false)] {
        let shown = try JSONDecoder().decode(NextAnswer.self, from: Data(shown.utf8))
        let undrawn = try await one.settled(by: { nil }, readBack: { nil }, shown: { shown }, checking: { _ in })
        #expect(undrawn.choice?.isUnsure == true && undrawn.notice == nil, "a card asked for before the loss does not settle it")
        #expect(undrawn.choice?.isToBeConfirmed(under: shown) == !hasList)
        let refused = try await one.settled(
            by: { throw ApiError(status: 409, message: "That bus has gone.") }, readBack: { nil }, shown: { shown }, checking: { _ in })
        #expect(refused.choice?.state == (hasList ? .failed("That bus has gone.") : nil))
        #expect(refused.notice == (hasList ? nil : "That bus has gone."))
    }
}

@Test func everyRequestHasItsOwnPlaceInTheOrder() {
    let asked = (0..<1_000).map { _ in CardOrder.next() }
    #expect(zip(asked, asked.dropFirst()).allSatisfy { $0 < $1 })
    var cards = CardOrder()
    let (read, save, later) = (asked[0], asked[1], asked[2])
    let landed = cards.takes(save: save, on: .plan)
    #expect(landed.place.map { $0 > later } == true && !landed.asksAgain, "a save belongs where its reply landed")
    #expect(!cards.isNews(later, on: .plan))
    let asksAgain = [read, later, later].map { cards.asksAgain(afterDropping: $0, on: .plan) }
    #expect(asksAgain == [false, true, false], "once, and only for a card asked for during the save")
    let crossed = cards.takes(save: read, on: .plan)
    #expect(crossed.place == nil && crossed.asksAgain, "the save asked for later wins")
    #expect(cards.isNews(read, on: .place(key: "home")))
}

@Test func aFailureEndsWithTheFirstCardThatShowsTheChoice() throws {
    let list = try #require(try answer(nil).card?.compare)
    let early = CardOrder.next()
    let lost = BusChoice(target: .plan, trip: "4:600:UTOWN", to: list.rows[0].to, state: .failed(nil))
    #expect(lost.heard(try answer(0), on: .plan, asked: early).choice == nil)
    #expect(lost.heard(try answer(nil), on: .plan, asked: early).choice == lost)
    #expect(lost.heard(try answer(1), on: .plan, asked: early).choice == lost, "another bus is the one named")
    #expect(lost.heard(try answer(0), on: .place(key: "home"), asked: early).choice == lost)
    let refused = BusChoice(target: .plan, trip: "4:600:UTOWN", to: list.rows[0].to, state: .failed("That bus has gone."))
    #expect(refused.heard(try answer(nil), on: .plan, asked: early).choice == refused)
    #expect(refused.heard(try answer(1), on: .plan, asked: early).choice == nil, "another choice is in force now")
    let after = BusChoice(
        target: .plan, trip: "4:600:UTOWN", to: list.rows[0].to, was: list.rows[1].to, state: .failed("That bus has gone."))
    #expect(after.heard(try answer(1), on: .plan, asked: early).choice == after)
    #expect(after.heard(try answer(nil), on: .plan, asked: early).choice == nil)
}

@Test func timesAreSavedWhileOfflineAndUntilTheyAreFresh() throws {
    let fresh = try answer(nil)
    var old = fresh
    old.refreshFailed = true
    #expect(SavedTimes.of(.up, fresh, choice: nil, on: .plan) == nil)
    #expect(SavedTimes.of(.down, fresh, choice: nil, on: .plan) == .offline)
    #expect(SavedTimes.of(.back, fresh, choice: nil, on: .plan) == .old)
    #expect(SavedTimes.of(.up, old, choice: nil, on: .plan) == .old, "one failed refresh is not a phone without a connection")
    #expect(SavedTimes.of(.down, old, choice: nil, on: .plan) == .offline)
    var choice = BusChoice(target: .plan, trip: "4:600:UTOWN", to: nil, state: .unsure(since: CardOrder.next()))
    #expect(SavedTimes.of(.up, fresh, choice: choice, on: .plan) == .old)
    #expect(SavedTimes.of(.up, fresh, choice: choice, on: .place(key: "home")) == nil)
    choice.state = .failed(nil)
    #expect(SavedTimes.of(.up, fresh, choice: choice, on: .plan) == nil)
    #expect(Wire.up.heard(up: true) == .up && Wire.down.heard(up: true) == .back && Wire.back.heard(up: true) == .back)
    #expect(Wire.back.fresh == .up && Wire.down.fresh == .down)
}

@MainActor @Observable private final class Listener {
    var compare: Compare
    var choice: BusChoice?
    var expanded = true
    var heard: [String] = []
    @ObservationIgnored var drawn: Drawn?
    var now: Drawn { .init(compare: compare, choice: choice, expanded: expanded) }

    struct Drawn: Equatable {
        let compare: Compare
        let choice: BusChoice?
        let expanded: Bool
    }

    init(_ compare: Compare) { self.compare = compare }
}

private struct Listened: View {
    let on: Listener

    var body: some View {
        VStack {
            CompareButton(compare: on.compare, busy: false, choice: on.choice, expanded: on.expanded) {}
            if on.expanded { BusRows(compare: on.compare, now: .now, busy: false, choice: on.choice) { _ in } }
        }
        .environment(\.speak) { on.heard.append($0) }
        .onChange(of: on.now, initial: true) { on.drawn = on.now }
    }
}

@MainActor @Test(arguments: [true, false]) func aFailureIsSpokenOnceHoweverOftenTheSelectedBusMoves(_ expanded: Bool) async throws {
    let list = try #require(try answer(nil).card?.compare)
    let on = Listener(list)
    on.expanded = expanded
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 500, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: Listened(on: on))
    window.orderFront(nil)
    defer { window.close() }
    func drawn() async {
        window.contentView?.layoutSubtreeIfNeeded()
        try? await Task.sleep(for: .milliseconds(50))
        await until { on.drawn == on.now }
    }
    await drawn()
    let trip = try #require(list.trip)
    var said: [String] = []
    for board in ["~09:43", "~09:44"] {
        on.choice = BusChoice(target: .plan, trip: trip, to: list.rows[0].to)
        await drawn()
        on.heard = []
        on.choice?.state = .failed(nil)
        said = [try #require(on.choice).said(over: on.compare)]
        await until { !on.heard.isEmpty }
        #expect(on.heard == said)
        on.compare = try #require(try answer(nil, at: board).card?.compare)
        await drawn()
        #expect(on.choice?.said(over: on.compare).contains(board) == true)
        on.expanded.toggle()
        await drawn()
        on.expanded.toggle()
        await drawn()
        #expect(on.heard == said)
    }
}

@MainActor @Observable private final class Shown {
    var now = Date()
    var old = false
    var choice: BusChoice?
    var heard: [String] = []
    @ObservationIgnored var drawn: Date?
}

private struct ShownCard: View {
    let on: Shown
    let answer: NextAnswer
    let comparing: String?

    var body: some View {
        AnswerDetail(comparing: comparing, answer: answer, now: on.now, old: on.old, choice: on.choice)
            .environment(\.speak) { on.heard.append($0) }
            .onChange(of: on.now, initial: true) { on.drawn = on.now }
    }
}

@MainActor @Test(arguments: [true, false], [true, false])
func aChoiceIsAnsweredAfterTheLastBusHasLeft(_ isOpen: Bool, _ old: Bool) async throws {
    let a = try answer(nil)
    let list = try #require(a.card?.compare)
    let left = try #require(list.rows.compactMap(\.leaveAt).max())
    #expect(list.open(at: left) == nil && list.open(at: left.addingTimeInterval(-1)) != nil)
    let on = Shown()
    on.now = left.addingTimeInterval(-1)
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 500, height: 900), styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(rootView: ShownCard(on: on, answer: a, comparing: isOpen ? list.trip : nil))
    window.orderFront(nil)
    defer { window.close() }
    func drawn() async {
        window.contentView?.layoutSubtreeIfNeeded()
        try? await Task.sleep(for: .milliseconds(50))
        await until { on.drawn == on.now }
    }
    await drawn()
    on.choice = BusChoice(target: .plan, trip: try #require(list.trip), to: list.rows[0].to)
    await drawn()
    (on.now, on.old) = (left.addingTimeInterval(1), old)
    await drawn()
    on.heard = []
    on.choice?.state = .failed("That bus has gone.")
    await until { !on.heard.isEmpty }
    #expect(on.heard == [try #require(on.choice).said(over: list)])
}

extension TokenStoreTests {
    @MainActor @Test(arguments: [200, 503]) func aRefreshLeftBehindSaysNothingOfTheNextDestination(_ status: Int) async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.hold(next)
        let left = Task { await app.refresh(waiting: false) }
        await until { FakeServer.waiting(next) == 1 }
        app.select(.place(key: "home"))
        #expect(app.shown == nil && app.problem == nil)
        let behind = FakeServer.requests(next)
        FakeServer.answer(next, status: status)
        FakeServer.release(behind[0], saying: try card(nil))
        _ = await left.value
        FakeServer.answer(next, status: 200)
        #expect(app.problem == nil && app.answerProblem == nil)
        await until { FakeServer.waiting(next) == 1 }
        FakeServer.release(next)
        await until { app.shown != nil }
        #expect(app.problem == nil)
    }

    @MainActor private func comparing() async throws -> AppModel {
        let app = await launched(holding: [next])
        FakeServer.answer(next, to: FakeServer.token, with: try card(nil))
        FakeServer.release(next)
        await until { app.plan?.card?.compare != nil && app.day != nil }
        app.stop()
        return app
    }

    @MainActor private func choose(_ row: Int, in app: AppModel) throws {
        let list = try #require(app.plan?.card?.compare)
        app.choose(list.rows[row].to, trip: try #require(list.trip))
    }

    @MainActor @Test(arguments: [0, 1, nil]) func aLostChoiceIsReadBackBeforeItIsSaidToHaveFailed(_ found: Int?) async throws {
        let app = try await comparing()
        defer { quit(app) }
        let before = FakeServer.asked.filter { $0 == next }.count
        FakeServer.answer(step, status: 500)
        FakeServer.answer(next, to: FakeServer.token, with: try card(found))
        try choose(0, in: app)
        #expect(app.choice?.state == .saving)
        try choose(1, in: app)
        await until { !app.signalling }
        #expect(app.choice?.state == (found == 0 ? nil : .failed(nil)))
        #expect(app.plan?.card?.compare?.rows.firstIndex(where: \.selected) == found ?? 6)
        #expect(app.error == nil)
        #expect(FakeServer.asked.filter { $0 == step }.count == 1)
        #expect(FakeServer.asked.filter { $0 == next }.count == before + 1)
    }

    @MainActor @Test func aChoiceThatCannotBeReadBackIsUnconfirmedUntilACardComes() async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, status: 503)
        FakeServer.answer(next, status: 503)
        try choose(0, in: app)
        await until { !app.signalling }
        #expect(app.choice?.isUnsure == true)
        #expect(app.savedTimes != nil)
        try choose(1, in: app)
        #expect(!app.signalling)
        FakeServer.answer(next, status: 200)
        FakeServer.answer(next, to: FakeServer.token, with: try card(0))
        await app.refresh(waiting: false)
        #expect(app.choice == nil)
        #expect(app.savedTimes == nil)
        #expect(FakeServer.asked.filter { $0 == step }.count == 1)
    }

    @MainActor @Test(arguments: [500, 200]) func aChoiceSavedLateEndsItsOwnFailure(_ status: Int) async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, to: FakeServer.token, with: try card(nil))
        FakeServer.answer(step, status: status)
        try choose(0, in: app)
        await until { !app.signalling }
        let failed = app.choice
        #expect(failed?.state == .failed(nil))
        await app.refresh(waiting: false)
        #expect(app.choice == failed)
        FakeServer.answer(next, to: FakeServer.token, with: try card(0))
        await app.refresh(waiting: false)
        #expect(app.choice == nil)
        #expect(app.plan?.card?.compare?.rows.firstIndex(where: \.selected) == 0)
    }

    @MainActor @Test(arguments: [0, nil], [200, 503])
    func aNewerCardOnScreenDecidesOverTheReadBackItOvertook(_ found: Int?, _ status: Int) async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, status: 503)
        FakeServer.hold(next)
        try choose(0, in: app)
        await until { app.choice?.isChecking == true && FakeServer.waiting(next) == 1 }
        let newer = Task { await app.refresh(waiting: false) }
        await until { FakeServer.waiting(next) == 2 }
        FakeServer.releaseNth(1, next, saying: try card(found))
        _ = await newer.value
        let settled = app.choice
        #expect(settled?.state == (found == 0 ? nil : .failed(nil)))
        FakeServer.answer(next, to: FakeServer.token, with: try card(nil))
        FakeServer.answer(next, status: status)
        FakeServer.release(next)
        await until { !app.signalling }
        #expect(app.choice == settled)
        #expect(app.plan?.card?.compare?.rows.firstIndex(where: \.selected) == found ?? 6)
        #expect(app.error == nil)
        #expect(app.savedTimes == nil)
        #expect(FakeServer.asked.filter { $0 == step }.count == 1)
    }

    @MainActor @Test(arguments: [false, true], [false, true])
    func aFailureIsSaidWhereTheRiderIs(_ onNearby: Bool, _ hasList: Bool) async throws {
        let app = try await comparing()
        defer { quit(app) }
        let refused = #"{"error":"That bus has gone."}"#
        try choose(0, in: app)
        await until { !app.signalling }
        #expect(app.choice != nil && app.lostChoice == nil, "beside its bus")
        FakeServer.hold(step)
        try choose(0, in: app)
        await until { FakeServer.waiting(step) == 1 }
        FakeServer.answer(next, to: FakeServer.token, with: try card(nil, isBare: !hasList))
        if !hasList { await app.refresh(waiting: false) }
        if onNearby { app.showNearby = true } else { app.select(.place(key: "home")) }
        FakeServer.answer(step, status: 409)
        FakeServer.releaseFirst(step, saying: refused)
        await until { !app.signalling }
        #expect(app.lostChoice?.hasPrefix("That bus has gone.") == true)
        #expect(app.lostChoice?.hasSuffix(" is selected.") == hasList)
        let said = app.lostChoiceSaid()
        await app.refresh(waiting: false)
        #expect(said != nil && app.lostChoice == nil, "once")
    }

    @MainActor @Test(arguments: [nil, "another"]) func aCardWithoutItsBusesEndsAChoiceThatIsNotConfirmed(_ trip: String?) async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, status: 503)
        FakeServer.answer(next, status: 503)
        try choose(0, in: app)
        await until { !app.signalling }
        #expect(app.choice?.isUnsure == true)
        FakeServer.answer(next, status: 200)
        FakeServer.answer(next, to: FakeServer.token, with: try card(nil, trip: trip, isBare: trip == nil))
        await app.refresh(waiting: false)
        #expect(app.choice == nil && app.savedTimes == nil)
    }

    @MainActor @Test func aButtonOvertakenByASaveHasNextAskedForAgainWhereverTheRiderIs() async throws {
        let app = try await comparing()
        defer { quit(app) }
        let (signal, elsewhere) = ("/api/me/signal", Target.code("COM3", label: "COM3"))
        let row = #"{"kind":"class","key":"k","label":"L","title":"L","status":"next","startsAt":"2026-08-27T02:00:00Z","removable":true}"#
        FakeServer.answer(
            "/api/me/day", to: FakeServer.token, with: #"{"date":"\#(OfflineDay.sgtDate(ServerClock.now))","items":[\#(row)]}"#)
        FakeServer.answer(next, to: FakeServer.token, with: try CardOrders.card("first", "old"))
        await app.timetableChanged()
        await until { app.day?.items.isEmpty == false && !app.loading && !app.planDue(at: .now) }
        FakeServer.hold(signal)
        app.removeFromToday(try #require(app.day?.items.first))
        await until { FakeServer.waiting(signal) == 1 }
        FakeServer.answer(step, to: FakeServer.token, with: try CardOrders.card("save", "chosen"))
        try choose(0, in: app)
        await until { !app.signalling && app.plan?.card?.compare?.rows[0].selected == true }
        FakeServer.answer(next, to: FakeServer.token, with: try CardOrders.card("there", "old", trip: "to:COM3"))
        app.select(elsewhere)
        await until { app.shown != nil && !app.loading }
        app.stop()
        FakeServer.answer(next, to: FakeServer.token, with: try CardOrders.card("again", "second"))
        FakeServer.releaseFirst(signal, saying: try CardOrders.card("button", "old"))
        await until { app.plan?.card?.compare?.rows[2].selected == true }
        #expect(app.target == elsewhere)
    }

    @MainActor @Test func aRefusedChoiceIsKeptBesideItselfUntilTheListIsClosed() async throws {
        let app = try await comparing()
        defer { quit(app) }
        FakeServer.answer(step, status: 409)
        try choose(0, in: app)
        await until { !app.signalling }
        guard case .failed(.some) = app.choice?.state else {
            Issue.record("no reason given")
            return
        }
        #expect(app.error == nil)
        await app.refresh(waiting: false)
        #expect(app.choice != nil)
        app.forgetChoice()
        #expect(app.choice == nil)
        try choose(0, in: app)
        await until { !app.signalling }
        #expect(app.choice != nil)
        FakeServer.answer(next, to: FakeServer.token, with: try card(1))
        await app.refresh(waiting: false)
        #expect(app.choice == nil, "the choice in force has changed")
    }

    private enum Leaving: CaseIterable { case pairing, signOut, removedElsewhere, replacedOnDisk }
    private enum Moment: CaseIterable { case beforeTheReply, beforeALostReply, duringTheReadBack }

    @MainActor private func leaves(_ app: AppModel, by leaving: Leaving) async {
        let (before, second) = (app.session, FakeServer.token + "-b")
        switch leaving {
        case .pairing:
            FakeServer.answer("/api/me", to: second, with: #"{"devices":2}"#)
            FakeServer.answer("/api/pair", to: "", with: #"{"activate":true,"token":"\#(second)"}"#)
            app.pair("TEST67")
        case .signOut: app.unpair()
        case .removedElsewhere: app.rejected(FakeServer.token)
        case .replacedOnDisk:
            #expect(TokenStore.write(second))
            _ = app.currentToken()
        }
        await until { app.session > before }
    }

    @MainActor @Test(arguments: Leaving.allCases, Moment.allCases)
    private func theBusesOpenForTheNextAccount(_ leaving: Leaving, _ moment: Moment) async throws {
        let app = try await comparing()
        defer { quit(app) }
        let second = FakeServer.token + "-b"
        FakeServer.answer(next, to: second, with: try card(nil))
        FakeServer.answer(step, to: second, with: try card(1))
        FakeServer.hold(step)
        try choose(0, in: app)
        await until { FakeServer.waiting(step) == 1 }
        if moment == .duringTheReadBack {
            FakeServer.hold(next)
            FakeServer.answer(step, status: 503)
            FakeServer.releaseNth(0, step, saying: "{}")
            await until { app.choice?.isChecking == true && FakeServer.waiting(next) == 1 }
        }
        let asked = FakeServer.senders(next).filter { $0 == FakeServer.token }.count
        await leaves(app, by: leaving)
        #expect(!app.signalling && app.choice == nil)
        if moment == .duringTheReadBack {
            FakeServer.releaseNth(0, next, saying: try card(0))
        } else {
            FakeServer.answer(step, status: moment == .beforeALostReply ? 503 : 200)
            FakeServer.releaseNth(0, step, saying: try card(0))
        }
        await until { await FakeServer.hasLanded(step, next) }
        try await Task.sleep(for: .milliseconds(100))
        #expect(!app.signalling && app.choice == nil && app.savedTimes == nil)
        #expect(FakeServer.senders(next).filter { $0 == FakeServer.token }.count == asked, "nothing more is asked for the last account")
        FakeServer.answer(step, status: 200)
        FakeServer.release(step)
        FakeServer.release(next)
        guard [.pairing, .replacedOnDisk].contains(leaving) else { return #expect(app.plan == nil) }
        await until { !app.loading }
        await app.refresh(waiting: false)
        await until { app.plan?.card?.compare != nil }
        try choose(1, in: app)
        await until { !app.signalling }
        #expect(app.choice == nil)
        #expect(app.plan?.card?.compare?.rows.firstIndex(where: \.selected) == 1)
    }

    @MainActor @Test func theLastAccountsButtonDoesNotUnlockTheNextOnesBuses() async throws {
        let app = try await comparing()
        defer { quit(app) }
        let (signal, second) = ("/api/me/signal", FakeServer.token + "-b")
        FakeServer.answer(next, to: second, with: try card(nil))
        FakeServer.hold(signal, step)
        app.signal(CardAction(id: "away", label: "", trip: "a-trip"))
        await until { FakeServer.waiting(signal) == 1 }
        await leaves(app, by: .replacedOnDisk)
        await app.refresh(waiting: false)
        await until { app.plan?.card?.compare != nil && !app.loading }
        try choose(0, in: app)
        await until { FakeServer.waiting(step) == 1 }
        FakeServer.release(signal)
        await until { await FakeServer.hasLanded(signal, step) }
        try await Task.sleep(for: .milliseconds(100))
        #expect(app.signalling)
        FakeServer.release(step)
        await until { !app.signalling }
    }
}
