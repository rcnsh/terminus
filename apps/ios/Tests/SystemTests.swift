import ActivityKit
import Foundation
import Testing

@testable import Terminus

private func answer(_ name: String) throws -> (NextAnswer, Date) {
    let data = try Data(contentsOf: fixtures.appendingPathComponent("answers/\(name).json"))
    let a = try NextAnswer.decode(data)
    let raw = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let asOf = try #require((raw["asOf"] as? String).flatMap(parseISODate))
    return (a, asOf)
}

@Test func noLiveActivityBeforeTheTripStarts() throws {
    let (a, _) = try answer("class-bus")
    #expect(a.phase == "idle")
    #expect(TripAttributes.ContentState.of(a) == nil)
}

@Test func theStateIsTheServersForEveryAnswer() throws {
    let server = try JSONDecoder().decode(
        [String: TripAttributes.ContentState].self, from: Data(contentsOf: fixtures.appendingPathComponent("live-activity.json")))
    #expect(server.count >= 10)
    for (name, want) in server.sorted(by: { $0.key < $1.key }) {
        let (a, _) = try answer(name)
        #expect(TripAttributes.ContentState.of(a) == want, "\(name)")
    }
}

@Test func aStaleActivityIsUpdatedNotEnded() {
    #expect(LiveTrip.onScreen(.active))
    #expect(LiveTrip.onScreen(.stale))
    #expect(!LiveTrip.onScreen(.ended))
    #expect(!LiveTrip.onScreen(.dismissed))
}

@Test func onTheBusCountsDownToGettingOff() throws {
    let (a, now) = try answer("riding")
    let s = try #require(TripAttributes.ContentState.of(a))
    #expect(s.phase == "riding")
    #expect(s.svc == a.card?.ride?.svc)
    #expect(s.off == a.card?.ride?.stops.last?.name)
    let arrive = try #require(s.arriveDate)
    let count = try #require(s.countdown(now: now))
    #expect(count.kind == "off")
    #expect(count.to == arrive)
    #expect(s.countdown(now: arrive.addingTimeInterval(1)) == nil)
}

@Test func waitingForABusWithNoTimeToLeaveByNamesTheBus() throws {
    let (a, now) = try answer("home-headway")
    #expect(a.leaveAt == nil)
    #expect(a.leaveHeadline(now: now) == "R1 at ~09:06")
    #expect(JourneyText.leaveIn(a, try #require(a.card?.journey), now: now) == "R1 at ~09:06")
}

@Test func missedCountsDownToNothingOfItsOwn() throws {
    let (a, now) = try answer("missed")
    let s = try #require(TripAttributes.ContentState.of(a))
    #expect(s.phase == "missed")
    #expect(s.headline == a.card?.title)
    #expect(s.line == a.card?.line)
    #expect(s.countdown(now: now) == nil)
}

@Test func theBusGoneCountsToTheNextBusNotToLeaving() throws {
    let (a, now) = try answer("bus-gone")
    let s = try #require(TripAttributes.ContentState.of(a))
    let count = try #require(s.countdown(now: now))
    #expect(count.kind == "bus")
}

@Test func theStateEncodesWithTheServersKeys() throws {
    let (a, _) = try answer("riding")
    let s = try #require(TripAttributes.ContentState.of(a))
    let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as? [String: Any])
    let allowed: Set<String> = [
        "phase", "phaseText", "headline", "line", "glance", "to", "svc", "color", "stop", "off",
        "leaveAt", "departAt", "arriveAt", "estimated", "gone", "late", "staleAt", "trip",
    ]
    #expect(Set(json.keys).isSubset(of: allowed))
    #expect(json["arriveAt"] is Int)
    let pushed =
        ##"{"phase":"due","phaseText":"Time to go","headline":"Leave now","line":"R2 09:42 at PGP","glance":"R2 09:42","to":null,"svc":"R2","color":"#34a853","stop":"PGP","off":null,"leaveAt":1788000000,"departAt":1788000300,"arriveAt":null,"estimated":false,"gone":false,"late":false,"staleAt":1788000400}"##
    let back = try JSONDecoder().decode(TripAttributes.ContentState.self, from: Data(pushed.utf8))
    #expect(back.countdown(now: Date(timeIntervalSince1970: 1_787_999_000))?.kind == "leave")
    #expect(back.countdown(now: Date(timeIntervalSince1970: 1_788_000_100))?.kind == "bus")
}

@Test func aClassTripSchedulesTheHeadsUpAndLeaveNow() throws {
    let (a, now) = try answer("class-bus")
    let remindAt = try #require(a.card?.remindAt.flatMap(parseISODate))
    let leaveAt = try #require(a.leaveAt)
    let step = TripReminders.step(a, soonTrip: nil, soonAt: nil, now: now)
    #expect(step == .schedule(clearFirst: false, trip: "4:600:UTOWN", soon: remindAt, leaveAt: leaveAt))
    let key = try #require(TripReminders.soonKey(a, now: now))
    let again = TripReminders.step(a, soonTrip: key, soonAt: now.addingTimeInterval(-60), now: now)
    #expect(again == .schedule(clearFirst: false, trip: "4:600:UTOWN", soon: nil, leaveAt: leaveAt))
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .campus
    let week = cal.dateComponents([.year, .month, .day], from: leaveAt.addingTimeInterval(-7 * 86_400))
    let lastWeek = "4:600:UTOWN@\(week.year!)-\(week.month!)-\(week.day!)"
    #expect(key != lastWeek && key.hasPrefix("4:600:UTOWN@"))
    let nextWeek = TripReminders.step(a, soonTrip: lastWeek, soonAt: now.addingTimeInterval(-7 * 86_400), now: now)
    #expect(nextWeek == .schedule(clearFirst: true, trip: "4:600:UTOWN", soon: remindAt, leaveAt: leaveAt))
    let other = TripReminders.step(a, soonTrip: "4:500:COM3", soonAt: nil, now: now)
    #expect(other == .schedule(clearFirst: true, trip: "4:600:UTOWN", soon: remindAt, leaveAt: leaveAt))
    #expect(TripReminders.step(a, soonTrip: key, soonAt: now.addingTimeInterval(-60), dismissed: key, now: now) == .clear)
    #expect(TripReminders.step(a, soonTrip: key, soonAt: nil, dismissed: lastWeek, now: now) != .clear)
    #expect(TripReminders.step(a, soonTrip: nil, soonAt: nil, now: leaveAt.addingTimeInterval(1)) == .clear)
}

@Test func goingLaterStartsAtAMinuteStillToCome() throws {
    func at(_ h: Int, _ m: Int) throws -> Date {
        try #require(parseISODate(String(format: "2026-08-20T%02d:%02d:30+08:00", h, m)))
    }
    func offered(_ h: Int, _ m: Int) throws -> Int { SettingsTime.minutes(soonOnCampus(try at(h, m)), in: .campus) }
    #expect(try offered(9, 2) == 9 * 60 + 35)
    #expect(try offered(23, 40) == 23 * 60 + 55)
    #expect(try offered(23, 54) == 23 * 60 + 55)
    #expect(try offered(23, 55) == 23 * 60 + 56)
    #expect(try offered(23, 57) == 23 * 60 + 58)
    #expect(try offered(23, 58) == 23 * 60 + 59)
    #expect(canGoLater(try at(23, 58)))
    #expect(!canGoLater(try at(23, 59)))
    #expect(canGoLater(try at(0, 0)))
}

@Test func aKindOfCardNoServerSendsIsATrip() throws {
    for kind in ["nearby", "from-the-future"] {
        let a = try NextAnswer.decode(
            Data(#"{"label":"Stops","mode":"\#(kind)","places":[],"card":{"kind":"\#(kind)","phase":"idle"}}"#.utf8))
        #expect(a.card?.kind == "trip", "\(kind)")
        #expect(a.card?.heading == nil, "\(kind)")
    }
}

@Test func onTheWayOrOnTheBusTheRemindersGo() throws {
    let (riding, now) = try answer("riding")
    #expect(TripReminders.step(riding, soonTrip: nil, soonAt: nil, now: now) == .over)
    let (missed, then) = try answer("missed")
    #expect(TripReminders.step(missed, soonTrip: nil, soonAt: nil, now: then) == .over)
    let (gone, at) = try answer("bus-gone")
    let step = TripReminders.step(gone, soonTrip: nil, soonAt: nil, now: at)
    #expect(step == (gone.card?.gone == true ? .over : .heading))
}

@Test func theRemindersWordsAreTheServers() throws {
    let (a, now) = try answer("class-bus")
    let w = TripReminders.words(a, leaveNow: false, firesAt: now, checked: now)
    #expect(w.title == a.card?.leaveBy)
    #expect(!w.body.isEmpty)
    #expect(!w.body.contains("Last checked"))
    let late = TripReminders.words(a, leaveNow: true, firesAt: try #require(a.staleAt), checked: now)
    #expect(late.title == "Leave now")
    #expect(late.body.contains("Last checked"))
}

@Test func signedOutTheWidgetSaysSo() {
    let f = WidgetFace.of(paired: false, mode: .timetable, answer: nil, error: nil, offline: nil, now: Date())
    #expect(f.headline == "terminus")
    #expect(f.sub == "Open terminus to start")
}

@Test func aClassTripLeadsWithWhenToLeave() throws {
    let (a, now) = try answer("class-bus")
    let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
    #expect(f.headline == a.card?.leaveBy)
    #expect(f.leg?.svc == "R2")
    #expect(f.sub == a.card?.journey?.arriveText)
}

@Test func aTripThatCouldNotBeCheckedIsNotMarkedLive() throws {
    func pill(_ name: String, _ error: String?) throws -> WidgetPill? {
        let (a, now) = try answer(name)
        return WidgetFace.of(paired: true, mode: .timetable, answer: a, error: error, offline: nil, now: now).pill
    }
    let live = WidgetPill(text: L("Live"), good: true)
    #expect(try pill("class-late", nil) == live)
    #expect(try pill("class-late", WidgetFace.updating) == live)
    #expect(try pill("class-late", L("Offline")) == nil)
    let estimate = WidgetPill(text: L("Estimate"), good: false)
    #expect(try pill("class-bus", nil) == estimate)
    #expect(try pill("class-bus", L("Offline")) == estimate)
}

@Test func onTheBusTheWidgetSaysWhereToGetOff() throws {
    let (a, now) = try answer("riding")
    let f = WidgetFace.of(paired: true, mode: .timetable, answer: a, error: nil, offline: nil, now: now)
    let off = try #require(a.card?.ride?.stops.last?.name)
    #expect(f.headline.hasPrefix("Off at \(off)"))
}

@Test func theWidgetsAskAgainAtTheServersMomentNotSooner() throws {
    let (a, now) = try answer("class-bus")
    let next = WidgetTiming.nextRefreshAt(a, fetchedAt: now, now: now)
    #expect(next >= now.addingTimeInterval(WidgetTiming.minGap))
    if let server = WidgetTiming.serverRefreshAt(a, now: now) { #expect(next == server) }
    #expect(WidgetTiming.due(nil, fetchedAt: nil, now: now))
    #expect(!WidgetTiming.due(a, fetchedAt: now, now: now))
    let leaveAt = try #require(a.leaveAt)
    #expect(WidgetTiming.redraws(a, now: now, until: now.addingTimeInterval(3600)).contains(leaveAt))
}

@Test func aChosenPlaceLastsHalfAnHour() throws {
    let (a, now) = try answer("class-bus")
    let place = WidgetMode.to(id: "stop:COM3", label: "COM3")
    #expect(WidgetMode.effective(place, at: now, plan: a, rowShown: true, now: now) == place)
    #expect(WidgetMode.effective(place, at: now, plan: a, rowShown: true, now: now.addingTimeInterval(WidgetMode.keep + 1)) == .timetable)
    #expect(WidgetMode.effective(place, at: now, plan: a, rowShown: false, now: now) == .timetable)
}

@Test func theBackgroundRefreshReadsBothClocksTheSameWay() throws {
    let (a, asOf) = try answer("change-riding")
    let fetched = asOf.addingTimeInterval(86_400)
    #expect(Background.refreshAt((a, fetched), now: fetched, skew: -600) == fetched.addingTimeInterval(15 * 60))
    let change = try #require(a.nextChange)
    let behind = asOf.addingTimeInterval(60)
    #expect(Background.refreshAt((a, behind), now: behind, skew: -600) == change.addingTimeInterval(600))
    let planChanges = try #require(a.planChanges)
    let ahead = change.addingTimeInterval(-100)
    #expect(Background.refreshAt((a, ahead), now: ahead, skew: 200) == planChanges.addingTimeInterval(-200))
}

@Test func aLockedKeychainIsNotSignedOut() {
    #expect(TokenStore.lookupAnswer(errSecInteractionNotAllowed, data: nil) == .locked)
    #expect(TokenStore.lookupAnswer(errSecItemNotFound, data: nil) == .none)
    #expect(TokenStore.lookupAnswer(errSecSuccess, data: Data("t".utf8)) == .found("t"))
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(WidgetTiming.signedOutReload(locked: true, now: now) == now.addingTimeInterval(300))
    #expect(WidgetTiming.signedOutReload(locked: false, now: now) == nil)
}

@Test func widgetLinksOpenTheRightPlace() {
    let key = "k1"
    #expect(Links.route(URL(string: "terminus://plan")!, key: key) == .plan)
    #expect(Links.route(URL(string: "terminus://nearby")!, key: key) == .buses(.nearby))
    #expect(Links.route(URL(string: "terminus://place/home")!, key: key) == .place("home"))
    #expect(Links.route(URL(string: "terminus://to/COM3?label=COM3&k=k1")!, key: key) == .to("COM3", "COM3"))
    #expect(Links.route(URL(string: "terminus://buses")!, key: key) == .buses(.pinned))
    #expect(Links.route(URL(string: "terminus://to/COM3?label=COM3&k=other")!, key: key) == nil)
    let long = String(repeating: "x", count: 200)
    #expect(
        Links.route(URL(string: "terminus://to/COM3?label=\(long)&k=k1")!, key: key)
            == .to("COM3", String(repeating: "x", count: Links.maxLabel)))
    #expect(Links.route(URL(string: "terminus://elsewhere")!, key: key) == nil)
}

@Test func chipsAreMeasuredInTheirOwnFont() {
    let labels = ["Timetable", "Nearby", "Home", "COM3"]
    #expect(WidgetMode.fitting(labels, width: 290) == 3)
    #expect(WidgetMode.fitting(labels, width: 310) == 4)
    #expect(WidgetMode.fitting(["时刻表", "附近", "宿舍"], width: 200) == 3)
    #expect(WidgetMode.fitting(["WWWW MMMM", "Nearby"], width: 120) == 0)
}

@Test func theWidgetsOwnLinksRoundTrip() {
    let mode = WidgetMode.to(id: "stop:COM3", label: "COM 3")
    #expect(Links.route(mode.link, key: WidgetStore.linkKey) == .to("COM3", "COM 3"))
    #expect(Links.route(WidgetMode.nearby.link, key: WidgetStore.linkKey) == .buses(.nearby))
}

@Test func pushTokensAreHexWithTheirKind() {
    let t = Api.apnsToken(Data([0x0a, 0xff, 0x00]))
    let la = Api.apnsToken(Data([0x01]), prefix: "apnsla")
    let start = Api.apnsToken(Data([0x02]), prefix: "apnsstart")
    let tail = Api.apnsSandbox ? ":sandbox" : ""
    #expect(t == "apns:0aff00" + tail)
    #expect(la == "apnsla:01" + tail)
    #expect(start == "apnsstart:02" + tail)
}

@MainActor @Test func endingTheLiveActivityEndsOnlyThatTrip() async throws {
    let (live, alerts) = (TripPrefs.liveActivity, TripPrefs.leaveAlerts)
    defer {
        (TripPrefs.liveActivity, TripPrefs.leaveAlerts) = (live, alerts)
        EndedTrips.forget()
    }
    TripPrefs.liveActivity = true
    TripPrefs.leaveAlerts = true
    let (today, nextWeek) = ("2026-08-27/4:600:UTOWN", "2026-09-03/4:600:UTOWN")
    _ = try await EndTripUpdateIntent(trip: today).perform()
    #expect(TripPrefs.liveActivity)
    #expect(TripPrefs.leaveAlerts)
    #expect(EndedTrips.has(today))
    #expect(!EndedTrips.has(nextWeek))
    let kept = try #require(EndedTrips.all()[today])
    #expect(EndedTrips.has(today, now: kept.addingTimeInterval(23 * 3600)), "past midnight, on the same service day")
    #expect(!EndedTrips.has(today, now: kept.addingTimeInterval(24 * 3600)))
}

@Test func anActivityThatWentWasDismissedOnlyIfThePlanStillHasItsTrip() throws {
    let (plan, now) = try answer("missed")
    let trip = try #require(plan.card?.tripId)
    let waiting = LiveTrip.settle(gone: ["a": trip], plan: nil, now: now)
    #expect(waiting.dismissed == nil, "no plan yet says whether the trip is still on")
    #expect(waiting.unsettled == ["a": trip])
    #expect(LiveTrip.settle(gone: ["a": trip], plan: plan, now: now).dismissed == trip)
    let skipped = LiveTrip.settle(gone: ["a": "2026-08-27/4:555:UTOWN"], plan: plan, now: now)
    #expect(skipped.dismissed == nil, "the plan has moved on, as after a skip on another device")
    #expect(skipped.unsettled.isEmpty, "and the trip starts again if it is restored")
    #expect(LiveTrip.settle(gone: [:], plan: plan, now: now).dismissed == nil)
}

@Test func anUndecidedActivityIsForgottenWhenItsServiceDayIsOver() throws {
    let gone = ["a": "2026-08-26/home:evening"]
    func left(_ name: String?, _ time: String) throws -> [String: String] {
        let now = try #require(parseISODate(time + ":00+08:00"))
        return LiveTrip.settle(gone: gone, plan: try name.map { try answer($0).0 }, now: now).unsettled
    }
    for time in ["2026-08-26T23:30", "2026-08-27T00:30", "2026-08-27T05:30"] {
        #expect(try left("rest", time) == gone, "the trip home is the same one until the morning")
        #expect(try left(nil, time) == gone)
        #expect(try left("needs-stop", time) == gone)
    }
    #expect(try left("free", "2026-08-26T12:00") == gone)
    #expect(try left("free", "2026-08-27T09:00") == [:], "the next day has begun")
    #expect(try left("rest", "2026-08-27T20:00") == [:])
    #expect(try left(nil, "2026-08-27T20:00") == [:])
    #expect(try left("needs-stop", "2026-08-27T12:30") == [:])
}

@MainActor @Test func anAppUpdateOrARestartIsNoDismissal() {
    let kept = RunningTrips.keys.map { ($0, Shared.defaults.object(forKey: $0)) }
    defer { for (key, value) in kept { Shared.defaults.set(value, forKey: key) } }
    let run = AppRun(build: "400", bootedAt: 1_788_000_000)
    RunningTrips.save(["a": "today"], in: run)
    #expect(RunningTrips.load(in: run) == ["a": "today"])
    #expect(RunningTrips.load(in: AppRun(build: "400", bootedAt: 1_788_000_002)) == ["a": "today"], "the clock was corrected")
    #expect(RunningTrips.load(in: AppRun(build: "401", bootedAt: run.bootedAt)) == [:], "iOS drops the activity when it updates the app")
    #expect(RunningTrips.load(in: AppRun(build: "400", bootedAt: 1_788_003_600)) == [:], "the phone restarted")
    #expect(AppRun.current.bootedAt > 0)
}

@Test func theActivityKeepsItsTripFromWaitingToRiding() throws {
    let trips = try ["missed", "riding"].map { try #require(TripAttributes.ContentState.of(answer($0).0)).trip }
    #expect(trips == ["2026-08-27/4:600:UTOWN", "2026-08-27/4:600:UTOWN"])
}

@Test func aSavedPlacesLinkOpensItsTab() {
    #expect(Links.route(WidgetMode.to(id: "place:home", label: "Home").link, key: "") == .place("home"))
}

@Test func thePrivacyManifestGivesEveryUserDefaultsReason() throws {
    let url = fixtures.deletingLastPathComponent().appendingPathComponent("apps/ios/Support/PrivacyInfo.xcprivacy")
    let plist = try #require(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
    let types = try #require(plist["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
    let defaults = try #require(types.first { $0["NSPrivacyAccessedAPIType"] as? String == "NSPrivacyAccessedAPICategoryUserDefaults" })
    #expect(Set(defaults["NSPrivacyAccessedAPITypeReasons"] as? [String] ?? []) == ["1C8F.1", "CA92.1"])
}
