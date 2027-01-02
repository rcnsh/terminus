#if DEBUG
    import SwiftUI

    @MainActor
    enum Snapshots {
        static func render(to dir: String) {
            let departs = ISO8601DateFormatter().string(from: Date().addingTimeInterval(240)).replacingOccurrences(of: "Z", with: ".000Z")
            let iso = { (s: Double) in ISO8601DateFormatter().string(from: Date().addingTimeInterval(s)) }
            let leaves = iso(1080)
            let boards = iso(1380)
            let arrives = iso(1980)
            let classAt = iso(2160)
            let reach = iso(840)
            let t = { (s: Double) in campusTime(Date().addingTimeInterval(s)) }
            let json = """
                {"label":"D2 · 4 min","detail":"PGP · 3 min walk · UTown ~12 min","alt":"A1 · 9 min","stop":{"code":"PGP","name":"PGP"},
                 "departsAt":"\(departs)",
                 "timing":{"status":"on-time","text":"Arrive 09:52 · 8 min early","classAt":"\(classAt)","reachAt":"\(reach)"},
                 "leave":{"at":"\(leaves)","estimated":true,"svc":"D2","stop":"PGP","board":"\(boards)","arrive":"\(arrives)"},
                 "card":{"kind":"class","actions":[{"id":"skipped","label":"Not going","trip":"2:840:UTOWN"},{"id":"away","label":"Not on campus today","trip":"2:840:UTOWN"}],"crowd":"Crowding: low","leaveBy":"Leave by ~\(t(1080))","catch":"Catch the ~\(t(1380)) D2 at PGP","arrive":"Arrive ~\(t(1980)) · 3 min early","estimate":"Estimated"},
                 "arrivals":[{"svc":"D2","crowd":"low"}],
                 "quality":"live","asOf":"\(iso(0))","mode":"trip","dest":{"to":"UTOWN","label":"GEA1000 @ UTown","why":"class"},
                 "places":[{"key":"mrt","label":"KR MRT"},{"key":"utown","label":"UTown"},{"key":"gym","label":"Gym"}]}
                """
            let answer = try! JSONDecoder().decode(NextAnswer.self, from: Data(json.utf8))
            let nearby = nearbySample(at: Date(), zh: false)

            let restJSON = """
                {"label":"Done for today","detail":"Next: CS2030 @ COM1, tomorrow 10:00","alt":null,"stop":{"code":"","name":""},
                 "card":{"kind":"rest","upcoming":{"when":"Tomorrow · Wed","title":"CS2030 at 10:00","where":"At COM1 · get off at COM 3","off":null}},
                 "quality":"ended","asOf":"\(iso(0))","mode":"rest","dest":null,"places":[{"key":"mrt","label":"KR MRT"}]}
                """
            let rest = try! JSONDecoder().decode(NextAnswer.self, from: Data(restJSON.utf8))

            func model(nearbyTab: Bool, paired: Bool = true, resting: Bool = false) -> AppModel {
                let m = AppModel(snapshot: true)
                m.paired = paired
                m.answers = [.plan: resting ? rest : answer]
                m.day = noDay(Date())
                m.places = answer.places ?? []
                m.nearby = nearby
                m.showNearby = nearbyTab
                m.updated = Date()
                m.added = [AppModel.AddedPlace(code: "COM3", label: "COM3")]
                return m
            }

            let dayJSON = """
                {"date":"\(OfflineDay.sgtDate(Date()))","items":[
                  {"kind":"class","key":"a","label":"MA1100 @ LT21","title":"MA1100 @ LT21","status":"done","fromName":"PGP","startsAt":"\(iso(-7200))"},
                  {"kind":"class","key":"b","label":"GEA1000 @ UTown","title":"GEA1000 @ UTown","line":"Leave by ~\(campusTime(parseISODate(leaves)!)) · D2 from PGP","status":"next","fromName":"PGP","startsAt":"\(classAt)","leave":{"at":"\(leaves)","estimated":true,"svc":"D2","stop":"PGP"},"removable":true},
                  {"kind":"home","key":"h","label":"Home","title":"Home, from UTown","status":"later","fromName":"UTown","startsAt":"\(iso(12600))","removable":true}
                ],"note":null}
                """
            let day = try! JSONDecoder().decode(DayPlan.self, from: Data(dayJSON.utf8))

            let cases: [(String, AppModel)] = [
                ("next", model(nearbyTab: false)),
                ("rest", model(nearbyTab: false, resting: true)),
                (
                    "report-nus",
                    {
                        let m = model(nearbyTab: false)
                        m.reporting = true
                        m.reportReason = "never-came"
                        m.reportFromNus = true
                        return m
                    }()
                ),
                (
                    "loading",
                    {
                        let m = model(nearbyTab: false)
                        m.answers = [:]
                        m.day = nil
                        m.updated = nil
                        return m
                    }()
                ),
                (
                    "loading-nearby",
                    {
                        let m = model(nearbyTab: true)
                        m.nearby = nil
                        m.updated = nil
                        return m
                    }()
                ),
                (
                    "later",
                    {
                        let m = model(nearbyTab: false)
                        m.target = .code("COM3", label: "COM3")
                        m.answers[.code("COM3", label: "COM3")] = answer
                        return m
                    }()
                ),
                (
                    "today",
                    {
                        let m = model(nearbyTab: false)
                        m.day = day
                        m.day?.answeredAt = Date()
                        m.removed = try! JSONDecoder().decode(
                            DayPlan.Item.self,
                            from: Data(
                                #"{"kind":"class","key":"c","label":"CS2030 @ COM1","title":"CS2030 @ COM1","status":"later","startsAt":"2026-10-01T05:00:00Z","removable":true}"#
                                    .utf8))
                        return m
                    }()
                ),
                (
                    "today-refused",
                    {
                        let m = model(nearbyTab: false)
                        m.day = day
                        m.day?.answeredAt = Date()
                        m.removeFailed = ("b", "Couldn't reach terminus. Check your connection and try again.")
                        return m
                    }()
                ),
            ]
            renderShowcase(to: dir)
            renderSetup(to: dir)
            renderPairing(to: dir)
            renderLeaving(to: dir)
            renderGoldens(to: dir)
            renderMapStatus(to: dir)
            renderBusCards(to: dir)
            renderStopCards(to: dir)
            for (name, m) in cases {
                writeBoth(Popover(model: m, startShown: true).environment(\.fixedNow, Date()), to: dir, as: name)
            }
            renderNearby(to: dir, answer: answer)
            renderReopening(to: dir)
            renderPlanner(to: dir)
        }

        private static let answers = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("../../fixtures/answers").standardized

        private static func noDay(_ now: Date) -> DayPlan? {
            try? JSONDecoder().decode(DayPlan.self, from: Data(#"{"date":"\#(OfflineDay.sgtDate(now))","items":[]}"#.utf8))
        }

        private static func showing(_ answer: NextAnswer, at now: Date) -> AppModel {
            let m = AppModel(snapshot: true)
            m.paired = true
            m.answers = [.plan: answer]
            m.day = noDay(now)
            m.places = answer.places ?? []
            m.updated = now
            m.clock = now
            return m
        }

        private static func chinese() -> [String: String]? {
            let strings = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().appendingPathComponent("Support/zh-Hans.lproj/Localizable.strings")
            return (try? Data(contentsOf: strings)).flatMap {
                try? PropertyListSerialization.propertyList(from: $0, format: nil) as? [String: String]
            }
        }

        private static func fullDay(_ day: Data) -> Data {
            var o = try! JSONSerialization.jsonObject(with: day) as! [String: Any]
            let row = { (key: String, title: String, status: String, at: String) in
                ["kind": "class", "key": key, "label": title, "title": title, "status": status, "startsAt": at] as [String: Any]
            }
            let over = row("over", "MA1100 @ LT21", "done", "2026-08-27T00:00:00Z")
            let skipped = row("skipped", "ES2660 @ COM1", "skipped", "2026-08-27T01:30:00Z")
            o["items"] = [over, skipped] + (o["items"] as! [[String: Any]])
            return try! JSONSerialization.data(withJSONObject: o)
        }

        static func renderReopening(to dir: String) {
            defer { Lang.snapshotTable = nil }
            let later = parseISODate("2026-08-27T01:20:00Z")!
            let table = chinese()
            for zh in [false, true] where !zh || table != nil {
                Lang.snapshotTable = zh ? table : nil
                let read = { (name: String) in try! Data(contentsOf: answers.appendingPathComponent((zh ? "zh/" : "") + name)) }
                let card = { (name: String) in try! JSONDecoder().decode(NextAnswer.self, from: read(name)) }
                let day = try? JSONDecoder().decode(DayPlan.self, from: read("day.json"))
                func model(_ name: String? = "class-bus.json", at now: Date = later, day: DayPlan? = day) -> AppModel {
                    let m = AppModel(snapshot: true)
                    m.paired = true
                    if let name {
                        m.answers = [.plan: card(name)]
                        m.updated = parseISODate("2026-08-27T01:00:00Z")
                    }
                    m.places = card("class-bus.json").places ?? []
                    m.day = day
                    m.day?.answeredAt = parseISODate("2026-08-27T01:00:00Z")
                    m.clock = now
                    return m
                }
                func with(_ m: AppModel, _ change: (AppModel) -> Void) -> AppModel {
                    change(m)
                    return m
                }
                let fresh = later.addingTimeInterval(-1_080)
                let evening = later.addingTimeInterval(50_400)
                let full = try! JSONDecoder().decode(DayPlan.self, from: fullDay(read("day.json")))
                let cases: [(String, AppModel, Date)] = [
                    ("old", model(), later),
                    ("list-normal", model(at: fresh, day: full), fresh),
                    ("list-old-updating", model(day: full), later),
                    ("list-old-failed", with(model(day: full)) { $0.error = L("Offline") }, later),
                    (
                        "list-old-card-fresh",
                        with(model(at: fresh, day: full)) { $0.day?.answeredAt = fresh.addingTimeInterval(-1_200) }, fresh
                    ),
                    (
                        "list-fresh-card-old",
                        with(model(day: full)) {
                            $0.day?.answeredAt = later
                            $0.error = L("Offline")
                        }, later
                    ),
                    ("old-place", model("place.json"), later),
                    ("old-riding", model("riding.json", at: evening), evening),
                    ("old-arrived", model("arrived.json", at: evening), evening),
                    ("old-class-started", model("class-started.json", at: evening), evening),
                    ("old-rest", model("rest.json", at: evening), evening),
                    ("old-free", model("free.json", at: evening), evening),
                    ("old-last-bus", model("last-bus-warning.json", at: evening), evening),
                    ("old-finding", with(model()) { $0.finding = true }, later),
                    ("old-failed", with(model(day: noDay(later))) { $0.error = L("Offline") }, later),
                    (
                        "not-saved",
                        with(model(at: fresh)) {
                            $0.notSaved = L("Not saved. %@", L("Couldn't reach terminus. Check your connection and try again."))
                        },
                        fresh
                    ),
                    ("no-day", model(at: fresh, day: nil), fresh),
                    ("finding", with(model(at: fresh)) { $0.finding = true }, fresh),
                    ("finding-empty", with(model(nil, day: nil)) { $0.finding = true }, fresh),
                    (
                        "finding-nearby",
                        with(model(at: fresh)) {
                            $0.showNearby = true
                            $0.finding = true
                        }, fresh
                    ),
                ]
                for (name, m, now) in cases {
                    let view = Popover(model: m, startShown: true).environment(\.fixedNow, now)
                    writeBoth(view, hosted: true, to: dir, as: "reopen-\(name)\(zh ? "-zh" : "")")
                }
            }
        }

        static func renderPlanner(to dir: String) {
            let now = parseISODate("2026-08-27T01:00:00Z")!
            inBothLanguages { suffix in
                let file = answers.appendingPathComponent((suffix.isEmpty ? "" : "zh/") + "place.json")
                var o = try! JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
                o["searchFrom"] = suffix.isEmpty ? "Current location" : "当前位置"
                let card = try! JSONDecoder().decode(NextAnswer.self, from: JSONSerialization.data(withJSONObject: o))
                let to = TripEnd.code("COM3", label: "COM 3")
                let from = TripEnd.code("PGPR", label: "Prince George's Park Residences")
                let by = now.addingTimeInterval(5_400)
                @MainActor func model(_ trip: Trip?, answered: Bool = true, _ change: (AppModel) -> Void = { _ in }) -> AppModel {
                    let m = showing(card, at: now)
                    m.places = [Place(key: "mrt", label: "KR MRT"), Place(key: "gym", label: "Gym")]
                    if let trip {
                        m.target = Target(trip)
                        if answered { m.answers[m.target] = card }
                    }
                    change(m)
                    return m
                }
                let cases: [(String, AppModel)] = [
                    ("to", model(nil) { $0.openSearch() }),
                    ("from", model(nil) { $0.picking = .from }),
                    ("automatic", model(Trip(to: to))),
                    ("chosen", model(Trip(to: to, from: from, arriveBy: by))),
                    ("change-from", model(Trip(to: to, from: .place(key: "mrt"))) { $0.picking = .newFrom }),
                    (
                        "refused",
                        model(Trip(to: to, arriveBy: by), answered: false) { $0.searchError = L("Choose a later arrival time today.") }
                    ),
                ]
                for (name, m) in cases {
                    let view = Popover(model: m, startShown: true).environment(\.fixedNow, now)
                    writeBoth(view, hosted: true, to: dir, as: "planner-\(name)\(suffix)")
                }
            }
        }

        static func renderNearby(to dir: String, answer: NextAnswer) {
            defer { Lang.snapshotTable = nil }
            let zh = chinese()
            guard let now = parseISODate("2026-11-04T03:55:00Z") else { return }
            for (name, inZh) in [("nearby", false), ("nearby-zh", true)] where !inZh || zh != nil {
                Lang.snapshotTable = inZh ? zh : nil
                let m = showing(answer, at: now)
                m.nearby = nearbySample(at: now, zh: inZh)
                m.showNearby = true
                writeBoth(Popover(model: m, startShown: true).environment(\.fixedNow, now), hosted: true, to: dir, as: name)
            }
            guard let morning = parseISODate("2026-08-27T01:00:00Z") else { return }
            for (name, file) in [("nearby-home", "nearby-home.json"), ("nearby-home-zh", "zh/nearby-home.json")] {
                let inZh = file.hasPrefix("zh/")
                guard !inZh || zh != nil, let data = try? Data(contentsOf: answers.appendingPathComponent(file)),
                    let reply = try? JSONDecoder().decode(NearbyReply.self, from: data)
                else { continue }
                Lang.snapshotTable = inZh ? zh : nil
                let m = showing(answer, at: morning)
                (m.nearby, m.nearHome, m.showNearby) = (reply.stops, reply.home, true)
                writeBoth(Popover(model: m, startShown: true).environment(\.fixedNow, morning), hosted: true, to: dir, as: name)
            }
            renderStarts(to: dir, zh: zh)
        }

        static func renderStarts(to dir: String, zh: [String: String]?) {
            for (name, time, file, isOpen) in [
                ("nearby-evening", "2026-08-27T12:00:00Z", "nearby-evening.json", false),
                ("nearby-evening-open", "2026-08-27T12:00:00Z", "nearby-evening.json", true),
                ("nearby-evening-open-zh", "2026-08-27T12:00:00Z", "zh/nearby-evening.json", true),
                ("nearby-evening-unread", "2026-08-27T12:00:00Z", "nearby-evening-unread.json", false),
                ("nearby-night", "2026-08-27T15:50:00Z", "nearby-night.json", false),
                ("nearby-night-zh", "2026-08-27T15:50:00Z", "zh/nearby-night.json", false),
                ("nearby-night-down", "2026-08-27T15:50:00Z", "nearby-night-down.json", false),
            ] {
                let inZh = file.hasPrefix("zh/")
                guard !inZh || zh != nil, let now = parseISODate(time),
                    let data = try? Data(contentsOf: answers.appendingPathComponent(file)),
                    let reply = try? JSONDecoder().decode(NearbyReply.self, from: data),
                    let shown = try? Data(contentsOf: answers.appendingPathComponent(inZh ? "zh/scheduled.json" : "scheduled.json")),
                    let answer = try? JSONDecoder().decode(NextAnswer.self, from: shown)
                else { continue }
                Lang.snapshotTable = inZh ? zh : nil
                let m = showing(answer, at: now)
                (m.nearby, m.showNearby) = (reply.stops, true)
                let popover = Popover(model: m, startShown: true).environment(\.fixedNow, now).environment(\.startsOpen, isOpen)
                writeBoth(popover, hosted: true, to: dir, as: name)
            }
        }

        static func nearbySample(at now: Date, zh: Bool) -> [NearbyStop] {
            let iso = { (s: Double) in ISO8601DateFormatter().string(from: now.addingTimeInterval(s)) }
            let mins = { (s: Int, guess: Bool) in
                let m = zh ? "\((s + 30) / 60) 分钟" : "\((s + 30) / 60) min"
                return guess ? (zh ? "约 " : "~") + m : m
            }
            let bus = { (s: Int, guess: Bool) in
                #""etaS":\#(s),"eta":"\#(mins(s, guess))","at":"\#(iso(Double(s)))","quality":"\#(guess ? "scheduled" : "live")""#
            }
            let later = { (b: [(Int, Bool)]) in "[" + b.map { "{" + bus($0.0, $0.1) + "}" }.joined(separator: ",") + "]" }
            let to = zh ? "开往 " : "to "
            let via = zh ? "经 " : "via "
            let nb = "\u{00a0}"
            let json = """
                [{"stop":{"code":"COM3","name":"COM 3"},"walkS":180,"available":true,"board":[
                  {"svc":"D2","color":"#8e44c9",\(bus(120, false)),"later":\(later([(840, false), (1560, true)])),"dest":"\(via)PGP","destPlace":"PGP"},
                  {"svc":"D1","color":"#c93ba4",\(bus(480, false)),"later":\(later([(1200, false), (1920, true)])),"dest":"\(via)UTown","destPlace":"UTown"},
                  {"svc":"95","paid":true,\(bus(360, false)),"later":\(later([(1260, false)])),"dest":"\(to)Buona Vista Int","destPlace":"Buona Vista Int"}]},
                 {"stop":{"code":"CLB","name":"CLB"},"walkS":200,"available":true,"board":[
                  {"svc":"A1","color":"#e5484d",\(bus(240, false)),"later":\(later([(960, false), (1680, true)])),"dest":"\(to)KR\(nb)Bus\(nb)Ter","destPlace":"KR\(nb)Bus\(nb)Ter"},
                  {"svc":"K","color":"#2b9ad6",\(bus(420, false)),"later":\(later([(1140, false), (1860, true)])),"dest":"\(to)PGP\(nb)Foyer","destPlace":"PGP\(nb)Foyer"},
                  {"svc":"151","paid":true,\(bus(540, false)),"later":\(later([(1380, false)])),"dest":"\(to)Hougang Central Int","destPlace":"Hougang Central Int"},
                  {"svc":"BTC1",\(bus(40, true)),"later":\(later([(1860, true)])),"dest":"\(to)Oei Tiong Ham","destPlace":"Oei Tiong Ham"}]}]
                """
            return try! JSONDecoder().decode([NearbyStop].self, from: Data(json.utf8))
        }

        static func renderGoldens(to dir: String) {
            let cases: [(String, String, String)] = [
                ("golden-scheduled", "scheduled.json", "2026-08-27T01:00:00Z"),
                ("golden-place", "place.json", "2026-08-27T01:00:00Z"),
                ("golden-riding", "riding.json", "2026-08-27T01:47:00Z"),
                ("golden-riding-zh", "zh/riding.json", "2026-08-27T01:47:00Z"),
                ("golden-class", "class-bus.json", "2026-08-27T01:00:00Z"),
                ("golden-class-room", "class-room.json", "2026-08-27T01:00:00Z"),
                ("golden-walk", "after-last-bus.json", "2026-08-27T15:10:00Z"),
                ("golden-walk-zh", "zh/after-last-bus.json", "2026-08-27T15:10:00Z"),
                ("golden-walk-class", "class-walk.json", "2026-08-27T01:00:00Z"),
                ("golden-walk-stop", "walk-no-position.json", "2026-08-27T16:20:00Z"),
            ]
            for (name, file, at) in cases {
                guard
                    var o = (try? Data(contentsOf: answers.appendingPathComponent(file))).flatMap({
                        try? JSONSerialization.jsonObject(with: $0) as? [String: Any]
                    }),
                    let now = parseISODate(at)
                else { continue }
                if var card = o["card"] as? [String: Any], card["ride"] is [String: Any] {
                    card["staleAt"] = "2026-08-27T01:55:00Z"
                    o["card"] = card
                }
                guard let data = try? JSONSerialization.data(withJSONObject: o),
                    let a = try? JSONDecoder().decode(NextAnswer.self, from: data)
                else { continue }
                let view = Popover(model: showing(a, at: now), startShown: true).environment(\.fixedNow, now)
                writeBoth(view, hosted: name.hasPrefix("golden-class") || name.hasPrefix("golden-walk"), to: dir, as: name)
            }
            renderChoosing(to: dir)
        }

        private static func renderChoosing(to dir: String) {
            inBothLanguages { suffix in
                let file = answers.appendingPathComponent(suffix.isEmpty ? "class-bus.json" : "zh/class-bus.json")
                guard let data = try? Data(contentsOf: file), let a = try? JSONDecoder().decode(NextAnswer.self, from: data),
                    let now = parseISODate("2026-08-27T01:25:00Z"), let compare = a.card?.compare?.open(at: now), let trip = compare.trip
                else { return }
                let to = compare.rows.first { !$0.selected }?.to
                let states: [(String, BusChoice.State?, SavedTimes?)] = [
                    ("list", nil, nil), ("offline", nil, .offline), ("saving", .saving, nil), ("failed", .failed(nil), nil),
                    ("unsure", .unsure(since: CardOrder.next()), .offline),
                ]
                for (name, state, saved) in states {
                    let choice = state.map { BusChoice(target: .plan, trip: trip, to: to, state: $0) }
                    let view = VStack(alignment: .leading, spacing: 8) {
                        CompareButton(compare: compare, busy: false, choice: choice, expanded: true) {}
                        if let saved { SavedTimesNote(saved: saved, compare: compare, choice: choice) }
                        BusRows(compare: compare, now: now, busy: choice?.isSending == true, choice: choice, saved: saved) { _ in }
                    }
                    writeBoth(view.frame(width: 332).padding(14), hosted: true, to: dir, as: "buses-\(name)\(suffix)")
                }
            }
        }

        static func renderMapStatus(to dir: String) {
            let statuses: [MapModel.BusStatus] = [.running(3), .stale, .unavailable, .offline]
            let view = VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(statuses.enumerated()), id: \.offset) { _, s in StatusChip(text: s.text("D2")) }
            }
            .padding(12)
            .frame(width: 360, alignment: .leading)
            writeBoth(view, light: 0.85, to: dir, as: "map-status")
        }

        static func renderBusCards(to dir: String) {
            let ahead = ["LT 13", "AS 5", "BIZ 2", "PGP", "Kent Ridge MRT", "LT 27", "S 17", "UHC", "UTown"]
            var moving = LiveBus(id: "a", lat: 1.29, lon: 103.77, moving: true, crowd: "low", nextStop: "LT 13", plate: "PD539C")
            moving.stretch = Stretch(from: 0, to: 300, last: "CLB")
            moving.upcoming = ahead
            moving.towards = "UTown"
            var stopped = LiveBus(
                id: "b", lat: 1.29, lon: 103.77, moving: false, crowd: "high", nextStop: "BIZ 2", plate: "PD726D", at: "COM 3")
            stopped.upcoming = ["BIZ 2", "PGP"]
            stopped.towards = "Kent Ridge MRT"
            let names = Set(ahead + ["CLB", "COM 3"])
            let campus = CampusMap(
                stops: names.sorted().map { MapStop(code: $0, name: $0, lat: 1.29, lon: 103.77, services: ["A1", "D1"]) }, routes: [:],
                core: names)
            let cards: [(String, LiveBus, String, Bool, Bool)] = [
                ("between", moving, "D1", false, false), ("between-open", moving, "D1", true, false),
                ("between-all", moving, "D1", true, true), ("at-open", stopped, "A1", true, false),
            ]
            for (name, bus, svc, open, all) in cards {
                let hex = svc == "D1" ? "#C93BA4" : "#E0362F"
                let stop = MapStop(code: "X", name: bus.at ?? bus.nextStop ?? "", lat: 1.29, lon: 103.77, services: [svc])
                let view = BusCard(bus: bus, svc: svc, hex: hex, stop: stop, campus: campus, close: {}, open: open, all: all)
                    .frame(width: 320)
                    .padding(16)
                writeBoth(view, light: 0.85, hosted: true, to: dir, as: "map-bus-\(name)")
            }
            let lt13 = MapStop(code: "X", name: "LT 13", lat: 1.29, lon: 103.77, services: ["D1"])
            let short = BusCard(bus: moving, svc: "D1", hex: "#C93BA4", stop: lt13, campus: campus, close: {}, open: true, all: true)
                .frame(width: 320, height: 300, alignment: .bottom)
                .padding(16)
            writeBoth(short, light: 0.85, hosted: true, to: dir, as: "map-bus-between-short")
        }

        static func renderStopCards(to dir: String) {
            let stop = MapStop(
                code: "YIH", name: "YIH", lat: 1.2988, lon: 103.7745, services: ["A1", "D1", "D2"], longName: "Yusof Ishak House")
            let colors = ["A1": "#E0362F", "D1": "#C93BA4", "D2": "#6F3FB5"]
            let campus = CampusMap(stops: [stop], routes: colors.mapValues { MapRoute(svc: "", color: $0, line: []) }, core: ["YIH"])
            let app = AppModel(snapshot: true)
            let rows = [
                BoardRow(svc: "A1", etaS: 60, quality: "live", eta: "1 min"), BoardRow(svc: "D1", etaS: 360, quality: "live", eta: "6 min"),
                BoardRow(svc: "D2", etaS: 840, quality: "scheduled", eta: "~14 min"),
            ]
            let waiting = [BoardRow(svc: "D1", etaS: nil, quality: "scheduled"), BoardRow(svc: "D2", etaS: nil, quality: "unknown")]
            let cases: [(String, StopBoard?, String?)] = [
                ("times", StopBoard(available: true, rows: rows), nil), ("picked", StopBoard(available: true, rows: rows), "D1"),
                ("no-times", StopBoard(available: true, rows: rows.dropLast(2) + waiting), nil),
                ("none", StopBoard(available: true, rows: []), nil),
            ]
            for (name, board, picked) in cases {
                let map = MapModel()
                map.board = board
                map.selected = picked
                let view = StopCard(stop: stop, map: map, campus: campus, app: app).frame(width: 320).padding(16)
                writeBoth(view, light: 0.85, hosted: true, to: dir, as: "map-stop-\(name)")
            }
        }

        static func renderSetup(to dir: String) {
            let campusJSON = """
                {"stops":[{"code":"PGP","name":"Prince George's Park","lat":1.2917,"lon":103.7803},{"code":"COM3","name":"COM 3","lat":1.2948,"lon":103.7747},{"code":"UTOWN","name":"University Town","lat":1.3036,"lon":103.7747}],
                 "residences":[{"code":"PGPR","name":"Prince George's Park Residences","stops":["PGP"],"walkMin":4,"common":true},{"code":"RVRC","name":"Ridge View Residential College","stops":["COM3"],"walkMin":5}]}
                """
            let campus = try! JSONDecoder().decode(Campus.self, from: Data(campusJSON.utf8))
            let profile: [String: Any] = [
                "home": ["stops": ["PGP"]], "homeWalkMin": 4, "walkPace": "normal",
                "trips": [
                    ["day": 1, "arriveByMin": 600, "endMin": 720, "to": "COM3", "label": "CS2030 @ COM1"],
                    ["day": 3, "arriveByMin": 840, "to": "UTOWN", "label": "GEA1000 @ UTown"],
                    ["day": 4, "arriveByMin": 540, "to": "COM3", "label": "MA1100 @ LT21", "weeks": [1, 2, 3, 4, 5, 6]],
                ], "manual": [["day": 5, "arriveByMin": 1080, "to": "UTOWN", "label": "Gym", "venue": ""]],
                "share": "https://nusmods.com/timetable/sem-1/share?CS2030=LEC:1",
                "places": [["key": "mrt", "label": "KR MRT", "to": "KR-MRT"], ["key": "deck", "label": "The Deck", "to": "COM3"]],
            ]
            let devices = [
                Device(id: "a", name: "MacBook Air", platform: "mac", lastSeen: Date().timeIntervalSince1970 * 1000, current: true),
                Device(
                    id: "b", name: "Google Pixel 8", platform: "android", lastSeen: (Date().timeIntervalSince1970 - 7200) * 1000,
                    current: false),
                Device(
                    id: "c", name: "Apple Watch", platform: "ios", watch: true, lastSeen: (Date().timeIntervalSince1970 - 600) * 1000,
                    current: false),
            ]
            let app = AppModel(snapshot: true)
            var views: [(String, AnyView)] = (0..<3).map {
                ("setup-\($0 + 1)", AnyView(SetupView(app: app, setup: SetupModel(profile: profile, campus: campus), step: $0)))
            }
            RequestLog.clear()
            for (i, (path, status)) in [("/api/campus", 200), ("/api/me", 200), ("/api/me/next", nil), ("/api/me/next", 304)].enumerated() {
                RequestLog.record(
                    "GET", path, base: Api.base, status: status, tookMs: 80 + 40 * i, failure: status == nil ? URLError(.timedOut) : nil,
                    at: Date().addingTimeInterval(Double(i - 4) * 20))
            }
            app.places = [Place(key: "mrt", label: "KR MRT"), Place(key: "deck", label: "The Deck")]
            for pane in SettingsPane.allCases {
                let setup = SetupModel(profile: profile, campus: campus, devices: devices)
                views.append(
                    (
                        "settings-\(pane.rawValue)",
                        AnyView(SettingsPaneView(pane: pane, app: app, setup: setup).frame(width: 480, alignment: .leading).padding(24))
                    ))
            }
            let blocked = ReminderSwitch(
                wanted: true, access: .blocked, centre: .init(access: { .blocked }, request: {}, openSettings: {}))
            inBothLanguages { suffix in
                let pane = VStack(alignment: .leading, spacing: 10) { RemindersPane(reminders: blocked) }
                    .frame(width: 480, alignment: .leading).padding(24)
                writeBoth(pane, hosted: true, to: dir, as: "settings-notifications-blocked\(suffix)")
            }
            for (name, state) in [("saving", .saving), ("not-saved", .failed(L("Offline")))]
                as [(String, SetupModel.SaveState)]
            {
                let setup = SetupModel(profile: profile, campus: campus, saveState: state)
                views.append(
                    (
                        "settings-foot-\(name)",
                        AnyView(
                            VStack(spacing: 0) {
                                SettingsPaneView(pane: .trips, app: app, setup: setup).frame(width: 480, alignment: .leading).padding(24)
                                SettingsFoot(state: state)
                            })
                    ))
            }
            for (name, view) in views { writeBoth(view, to: dir, as: name) }
        }

        private static func inBothLanguages(_ render: (_ suffix: String) -> Void) {
            defer { Lang.snapshotTable = nil }
            let table = chinese()
            for zh in [false, true] where !zh || table != nil {
                Lang.snapshotTable = zh ? table : nil
                render(zh ? "-zh" : "")
            }
        }

        static func renderPairing(to dir: String) {
            func model(paired: Bool = false, _ change: (AppModel) -> Void) -> AppModel {
                let m = AppModel(snapshot: true)
                m.paired = paired
                m.wasRemoved = false
                change(m)
                return m
            }
            let asked = { (m: AppModel) in m.pairQuestion = .init(code: "K7QX4M", name: "Safari on iPhone") }
            inBothLanguages { suffix in
                let welcome: [(String, AppModel)] = [
                    ("welcome", model { _ in }),
                    ("welcome-removed", model { $0.wasRemoved = true }),
                    ("welcome-failed", model { $0.startError = L("Couldn't reach terminus. Check your connection and try again.") }),
                    ("pair", model { $0.openPairing() }),
                    (
                        "pair-question",
                        model {
                            $0.openPairing()
                            asked($0)
                        }
                    ),
                ]
                for (name, m) in welcome {
                    writeBoth(Popover(model: m, startShown: true), hosted: true, to: dir, as: name + suffix)
                }
                welcome.forEach { $0.1.wasRemoved = false }
                let cards: [(String, AppModel)] = [
                    ("pair-replaces", model(paired: true, asked)), ("pair-already", model(paired: true) { $0.alreadyPaired = true }),
                ]
                for (name, m) in cards {
                    writeBoth(PairCard(model: m).frame(width: 440).padding(24), hosted: true, to: dir, as: name + suffix)
                }
            }
        }

        static func renderLeaving(to dir: String) {
            let campus = try! JSONDecoder().decode(Campus.self, from: Data(#"{"stops":[],"residences":[]}"#.utf8))
            let at = { (ago: Double) in (Date().timeIntervalSince1970 - ago) * 1000 }
            let mac = Device(id: "a", name: "MacBook Air", platform: "mac", lastSeen: at(0), current: true)
            let several = [
                mac, Device(id: "p", name: "iPhone 17", platform: "ios", lastSeen: at(7200), current: false),
                Device(id: "b", name: "Safari on Mac", platform: "web", lastSeen: at(90_000), current: false),
                Device(id: "w", name: "Apple Watch", platform: "ios", watch: true, phone: "p", lastSeen: at(600), current: false),
            ]
            let app = AppModel(snapshot: true)
            app.paired = true
            inBothLanguages { suffix in
                for (count, devices) in [("one", [mac]), ("several", several)] {
                    for pane in [SettingsPane.devices, .data] {
                        let setup = SetupModel(profile: [:], campus: campus, devices: devices)
                        let view = SettingsPaneView(pane: pane, app: app, setup: setup).frame(width: 480, alignment: .leading).padding(24)
                        writeBoth(view, hosted: true, to: dir, as: "\(pane.rawValue)-\(count)\(suffix)")
                    }
                }
                for pane in [SettingsPane.general, .feedback] {
                    let setup = SetupModel(profile: [:], campus: campus, devices: several)
                    let view = SettingsPaneView(pane: pane, app: app, setup: setup).frame(width: 480, alignment: .leading).padding(24)
                    writeBoth(view, hosted: true, to: dir, as: "\(pane.rawValue)\(suffix)")
                }
                let code = SetupModel(profile: [:], campus: campus, devices: several, pairCode: "K7QX4M")
                let card = DevicesView(app: app, setup: code).frame(width: 440).padding(24)
                writeBoth(card, hosted: true, to: dir, as: "devices-code\(suffix)")
                app.startReport()
                writeBoth(ReportForm(model: app).frame(width: 332).padding(14), hosted: true, to: dir, as: "report\(suffix)")
            }
        }

        static func renderShowcase(to dir: String) {
            let now = ISO8601DateFormatter().date(from: "2026-09-29T01:24:00Z")!
            let iso = { (s: Double) in ISO8601DateFormatter().string(from: now.addingTimeInterval(s)) }
            let json = """
                {"label":"D2 · 5 min","detail":"PGP · 3 min walk · CS2030 @ COM1 ~11 min · quiet","alt":"A1 · 9 min","stop":{"code":"PGP","name":"PGP"},
                 "departsAt":"\(iso(300))",
                 "timing":{"status":"on-time","text":"","classAt":"\(iso(2160))","reachAt":"\(iso(960))"},
                 "leave":{"at":"\(iso(1020))","estimated":false,"svc":"D2","stop":"PGP","board":"\(iso(1260))","arrive":"\(iso(1920))"},
                 "card":{"kind":"class","heading":"Next class · CS2030 @ COM1","crowd":"Crowding: low","leaveBy":"Leave by 9:41","catch":"Catch the 9:45 D2 at PGP","arrive":"Arrive 9:56 · 4 min early",
                         "actions":[{"id":"skipped","label":"Not going","trip":"2:600:COM3"},{"id":"away","label":"Not on campus today","trip":"2:600:COM3"}],
                         "compare":{"trip":"2:600:COM3","rows":[
                          {"label":"Recommended","selected":true,"recommended":true,"leaveAt":"\(iso(1020))","journey":{"leave":"9:41","arrive":"9:56","slack":"4 min early","bus":{"svc":"D2","stop":"PGP","board":"9:45"}}},
                          {"label":"Later","to":{"svc":"D2","stop":"PGP","board":"\(iso(1620))"},"leaveAt":"\(iso(1380))","late":true,"journey":{"leave":"9:47","arrive":"10:02","slack":"2 min late","bus":{"svc":"D2","stop":"PGP","board":"9:51"}}}]}},
                 "arrivals":[{"svc":"D2","crowd":"low"}],
                 "quality":"live","asOf":"2026-09-29T01:24:00Z","mode":"trip","dest":{"to":"COM3","label":"CS2030 @ COM1","why":"class"},
                 "places":[{"key":"mrt","label":"KR MRT"},{"key":"utown","label":"UTown"},{"key":"deck","label":"The Deck"}]}
                """
            let answer = try! JSONDecoder().decode(NextAnswer.self, from: Data(json.utf8))
            let m = showing(answer, at: now)
            m.added = []
            for (scheme, bg) in [
                (ColorScheme.light, Color(red: 0.965, green: 0.961, blue: 0.953)), (.dark, Color(red: 0.137, green: 0.129, blue: 0.122)),
            ] {
                let view = Popover(model: m, startShown: true)
                    .environment(\.fixedNow, now)
                    .background(bg)
                    .environment(\.colorScheme, scheme)
                writeHosted(view, scale: 3, to: dir, as: "showcase-\(scheme == .dark ? "dark" : "light")")
            }
        }

        private static func writeBoth(_ view: some View, light: Double = 0.95, hosted: Bool = false, to dir: String, as name: String) {
            for (scheme, bg) in [(ColorScheme.dark, Color(white: 0.16)), (.light, Color(white: light))] {
                let themed = view.background(bg).environment(\.colorScheme, scheme)
                let file = "\(name)-\(scheme == .dark ? "dark" : "light")"
                if hosted {
                    writeHosted(themed, scale: 2, to: dir, as: file)
                } else {
                    write(themed, scale: 2, to: dir, as: file)
                }
            }
        }

        private static func writeHosted(_ view: some View, scale: CGFloat, to dir: String, as name: String) {
            let host = NSHostingView(rootView: view)
            var size = host.fittingSize
            host.frame = NSRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.contentView = host
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            size = host.fittingSize
            host.frame = NSRect(origin: .zero, size: size)
            window.setContentSize(size)
            host.layoutSubtreeIfNeeded()
            guard
                let rep = NSBitmapImageRep(
                    bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale), bitsPerSample: 8,
                    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
            else { return }
            rep.size = size
            host.cacheDisplay(in: host.bounds, to: rep)
            guard let png = rep.representation(using: .png, properties: [:]) else { return }
            save(png, to: dir, as: name)
        }

        private static func save(_ png: Data, to dir: String, as name: String) {
            let folder = URL(fileURLWithPath: dir)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try png.write(to: folder.appendingPathComponent("\(name).png"))
            } catch {
                print("\(name).png was not saved: \(error.localizedDescription)")
            }
        }

        private static func write(_ view: some View, scale: CGFloat, to dir: String, as name: String) {
            let r = ImageRenderer(content: view)
            r.scale = scale
            guard let img = r.nsImage, let tiff = img.tiffRepresentation,
                let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
            else { return }
            save(png, to: dir, as: name)
        }
    }
#endif
