import Foundation

struct Api: Sendable {
    static let stableSite = "https://terminus.run"
    static let site = Bundle.main.object(forInfoDictionaryKey: "TerminusSite") as? String ?? stableSite
    static var siteHost: String { site.replacingOccurrences(of: "https://", with: "") }
    static let linkBase = site
    static let support = "support@terminus.run"
    static let appStore = "https://apps.apple.com/app/id6825759345"
    static func updateLink(bundle: String?) -> String { bundle == "sh.rcn.terminus" ? appStore : site }
    static var isBeta: Bool { site != stableSite }
    static var base: String {
        let dev = devOverride("TERMINUS_API_BASE")
        #if DEBUG && TERMINUS_BENCH
            BenchServer.check(dev)
        #endif
        return dev ?? Servers.current
    }

    static func devOverride(_ name: String) -> String? {
        #if DEBUG
            let shared = "dev." + name
            if Bundle.main.bundlePath.hasSuffix(".appex") { return Shared.defaults.string(forKey: shared) }
            let value = ProcessInfo.processInfo.environment[name].flatMap { $0.isEmpty ? nil : $0 }
            if Shared.defaults.string(forKey: shared) != value { Shared.defaults.set(value, forKey: shared) }
            return value
        #else
            return nil
        #endif
    }

    let token: String?
    var fast = false
    var lang: String?
    private let server: String

    init(token: String?, fast: Bool = false, lang: String? = nil) {
        self.token = token
        self.fast = fast
        self.lang = lang
        server = token.flatMap(TokenStore.home) ?? Api.base
    }

    private func issued(_ token: String) -> String {
        TokenStore.came(token, from: server)
        return token
    }

    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"

    static var client: String {
        #if os(watchOS)
            "ios-watch/\(version)"
        #else
            "ios/\(version)"
        #endif
    }

    struct NewAccount: Sendable {
        let token: String
        let profile: Data?
        let version: String?
    }

    func anon(name: String) async throws -> NewAccount {
        let data = try await send(
            "POST", "/api/auth/anon", json: JSONSerialization.data(withJSONObject: ["name": name, "platform": "ios"]))
        let o = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard let token = o?["token"] as? String else { throw URLError(.cannotParseResponse) }
        let profile = try (o?["profile"] as? [String: Any]).map { try JSONSerialization.data(withJSONObject: $0) }
        return NewAccount(token: issued(token), profile: profile, version: o?["profileVersion"] as? String)
    }

    static func openConnection() {
        guard let url = URL(string: base + "/favicon.svg") else { return }
        var req = URLRequest(url: url, timeoutInterval: 10)
        req.httpMethod = "HEAD"
        let asked = req
        Task { _ = try? await session.data(for: asked) }
    }

    func pair(code: String, name: String) async throws -> (token: String, activate: Bool) {
        struct R: Decodable {
            let token: String
            let activate: Bool?
        }
        let r: R = try await request("POST", "/api/pair", body: ["code": code, "name": name, "platform": "ios"])
        return (issued(r.token), r.activate == true)
    }

    func pairCheck(code: String) async throws -> PairMaker {
        try await request("POST", "/api/pair/check", body: ["code": code])
    }

    func restoreTicket() async throws -> String {
        struct R: Decodable { let ticket: String }
        let r: R = try await request("POST", "/api/me/restore-ticket", body: [:])
        return r.ticket
    }

    func restore(ticket: String, name: String) async throws -> (token: String, ticket: String) {
        struct R: Decodable {
            let token: String
            let ticket: String
        }
        let r: R = try await request("POST", "/api/restore", body: ["ticket": ticket, "name": name, "platform": "ios"])
        return (issued(r.token), r.ticket)
    }

    func logout(replaced: Bool = false, discard: Bool = false) async throws {
        let query = replaced || discard ? [URLQueryItem(name: replaced ? "replaced" : "discard", value: "1")] : []
        _ = try await send("POST", "/api/auth/logout", query: query, json: Data("{}".utf8))
    }

    func next(
        _ target: Target, lat: Double?, lon: Double?, acc: Double? = nil, search: SearchOptions = .init(),
        seen: ((HTTPURLResponse) -> Void)? = nil
    ) async throws -> NextAnswer {
        var q = target == .plan || search.origin == nil ? Self.coords(lat, lon, acc) : []
        let placed = !q.isEmpty && Self.takesPlace(acc: acc)
        switch target {
        case .plan: break
        case .place(let key): q.append(URLQueryItem(name: "place", value: key))
        case .code(let code, _): q.append(URLQueryItem(name: "to", value: code))
        }
        if target != .plan {
            switch search.origin {
            case .place(let key): q.append(URLQueryItem(name: "fromPlace", value: key))
            case .code(let code, _): q.append(URLQueryItem(name: "from", value: code))
            default: break
            }
            if let by = search.arriveBy {
                q.append(URLQueryItem(name: "arriveBy", value: String(Int64(by.timeIntervalSince1970) / 60 * 60_000)))
            }
        }
        let asked = Date()
        var a = try NextAnswer.decode(try await send("GET", "/api/me/next", query: q + Self.h12, seen: seen), asked: asked)
        a.placed = placed
        return a
    }

    func signal(_ action: CardAction) async throws -> NextAnswer {
        try await signal(kind: action.id, trip: action.trip)
    }

    func signal(kind: String, trip: String?) async throws -> NextAnswer {
        var body: [String: Any] = ["kind": kind]
        if let trip { body["trip"] = trip }
        let asked = Date()
        return try NextAnswer.decode(
            try await send("POST", "/api/me/signal", query: Self.h12, json: try JSONSerialization.data(withJSONObject: body)), asked: asked)
    }

    func step(trip: String, to: StepTarget?, lat: Double?, lon: Double?, acc: Double? = nil) async throws -> NextAnswer {
        var body: [String: Any] = ["trip": trip, "to": to?.fields ?? NSNull()]
        if let lat, let lon {
            body["lat"] = lat
            body["lon"] = lon
            if let acc, acc.isFinite { body["acc"] = Int(acc.rounded()) }
        }
        let asked = Date()
        var a = try NextAnswer.decode(
            try await send("POST", "/api/me/step", query: Self.h12, json: try JSONSerialization.data(withJSONObject: body)), asked: asked)
        a.placed = body["lat"] != nil && Self.takesPlace(acc: acc)
        return a
    }

    func day(lat: Double? = nil, lon: Double? = nil, acc: Double? = nil) async throws -> (DayPlan, Data, lang: String) {
        let written = Mutex<String?>(nil)
        let data = try await send("GET", "/api/me/day", query: Self.coords(lat, lon, acc) + Self.h12) { r in
            written.withLock { $0 = r.value(forHTTPHeaderField: "content-language") }
        }
        let lang = written.withLock { $0 }?.hasPrefix("zh") == true ? "zh-Hans" : "en"
        return (try JSONDecoder().decode(DayPlan.self, from: data), data, lang)
    }

    func nearby(lat: Double?, lon: Double?, acc: Double? = nil, stopped: Bool = false) async throws -> ([NearbyStop], Data) {
        struct R: Decodable { let stops: [NearbyStop] }
        let data = try await send(
            "GET", "/api/me/nearby", query: Self.coords(lat, lon, acc) + (stopped ? [URLQueryItem(name: "stopped", value: "1")] : []))
        return (try JSONDecoder().decode(R.self, from: data).stops, data)
    }

    func board(stop: String, publicBuses: Bool = false) async throws -> Board {
        var q = [URLQueryItem(name: "stop", value: stop), URLQueryItem(name: "stopped", value: "1")]
        if publicBuses { q.append(URLQueryItem(name: "public", value: "1")) }
        var b = try JSONDecoder().decode(Board.self, from: await send("GET", "/api/arrivals", query: q))
        b.got = ServerClock.now
        return b
    }

    func line(svc: String, stop: String? = nil) async throws -> Line {
        var q = [URLQueryItem(name: "svc", value: svc)]
        if let stop { q.append(URLQueryItem(name: "stop", value: stop)) }
        var l = try JSONDecoder().decode(Line.self, from: await send("GET", "/api/line", query: q))
        l.got = ServerClock.now
        return l
    }

    func buses(svc: String) async throws -> Data {
        try await send("GET", "/api/buses", query: [URLQueryItem(name: "svc", value: svc)])
    }

    func campusJSON(etag: String? = nil) async throws -> (Data, String?)? {
        var tag: String?
        do {
            let data = try await send("GET", "/api/campus", ifNoneMatch: etag) { tag = $0.value(forHTTPHeaderField: "etag") }
            return (data, tag)
        } catch let e as ApiError where e.status == 304 {
            return nil
        }
    }

    func activatePairing() async throws -> Me {
        let account: Me = try await request("GET", "/api/me", query: [URLQueryItem(name: "activate", value: "1")])
        guard let devices = account.devices, (1...5).contains(devices) else { throw URLError(.cannotParseResponse) }
        return account
    }

    func me() async throws -> Me {
        let me = try JSONDecoder().decode(Me.self, from: await send("GET", "/api/me"))
        if let token { SignOuts.worked(token) }
        return me
    }

    func profile() async throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: await send("GET", "/api/me/profile")) as? [String: Any] ?? [:]
    }

    func tagged(_ method: String, _ path: String, json: Data? = nil, ifMatch: String? = nil) async throws -> (Data, String?) {
        let tag = Mutex<String?>(nil)
        let data = try await send(method, path, json: json, ifMatch: ifMatch) { http in
            let t = http.value(forHTTPHeaderField: "etag")
            tag.withLock { $0 = t }
        }
        return (data, tag.withLock { $0 })
    }

    func importTimetable(_ share: String) async throws -> (result: ImportResult, tag: String?) {
        let (data, tag) = try await tagged("POST", "/api/me/import", json: JSONSerialization.data(withJSONObject: ["share": share]))
        return (ImportResult(try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]), tag)
    }

    func pairCode() async throws -> String {
        struct R: Decodable { let code: String }
        return try JSONDecoder().decode(R.self, from: await send("POST", "/api/me/pair-code", json: Data("{}".utf8))).code
    }

    func devices() async throws -> [Device] {
        struct R: Decodable { let devices: [Device] }
        return try JSONDecoder().decode(R.self, from: await send("GET", "/api/me/devices")).devices
    }

    func removeDevice(_ id: String) async throws {
        let safe = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        _ = try await send("DELETE", "/api/me/devices/\(safe)")
    }

    func deleteAccount() async throws {
        _ = try await send("DELETE", "/api/me")
    }

    func export() async throws -> Data {
        try await send("GET", "/api/me/export")
    }

    func unregisterPush() async throws {
        _ = try await send("DELETE", "/api/me/push")
    }

    func notice() async throws -> (title: String, body: String)? {
        struct N: Decodable {
            let title: String?
            let body: String?
            let zhTitle: String?
            let zhBody: String?
        }
        struct R: Decodable { let notice: N? }
        let r = try JSONDecoder().decode(R.self, from: await send("GET", "/api/me/notice"))
        guard let n = r.notice else { return nil }
        if Lang.zh, let t = n.zhTitle, let b = n.zhBody { return (t, b) }
        guard let t = n.title, let b = n.body else { return nil }
        return (t, b)
    }

    func report(reason: String?, note: String, contact: String = "", answer: Data?) async throws {
        try await feedback(
            kind: "wrong", note: note, contact: contact, reason: reason,
            context: answer.flatMap { try? JSONSerialization.jsonObject(with: $0) })
    }

    func feedback(note: String, contact: String = "") async throws {
        try await feedback(kind: "other", note: note, contact: contact)
    }

    private func feedback(kind: String, note: String, contact: String, reason: String? = nil, context: Any? = nil) async throws {
        var body: [String: Any] = ["kind": kind, "note": note, "platform": "ios", "appVersion": Api.version]
        if !contact.isEmpty { body["contact"] = contact }
        if let reason { body["reason"] = reason }
        if let context { body["context"] = context }
        _ = try await send("POST", "/api/me/feedback", json: try JSONSerialization.data(withJSONObject: body))
    }

    static let maxAccM: Double = 200
    static let accPerS = 1.3

    static func takesPlace(acc: Double?) -> Bool { acc.map { !$0.isFinite || $0.rounded() <= maxAccM } ?? true }

    static func coords(_ lat: Double?, _ lon: Double?, _ acc: Double? = nil) -> [URLQueryItem] {
        guard let lat, let lon else { return [] }
        let f = { (v: Double) in String(format: "%.4f", locale: Locale(identifier: "en_US_POSIX"), v) }
        var q = [URLQueryItem(name: "lat", value: f(lat)), URLQueryItem(name: "lon", value: f(lon))]
        if let acc, acc.isFinite { q.append(URLQueryItem(name: "acc", value: String(Int(acc.rounded())))) }
        return q
    }

    static var h12: [URLQueryItem] { Clock.hour12 ? [URLQueryItem(name: "h12", value: "1")] : [] }

    private func request<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: String]? = nil)
        async throws -> T
    {
        let json = try body.map { try JSONSerialization.data(withJSONObject: $0) }
        return try JSONDecoder().decode(T.self, from: try await send(method, path, query: query, json: json))
    }

    func send(
        _ method: String, _ path: String, query: [URLQueryItem] = [], json: Data? = nil, ifNoneMatch: String? = nil, ifMatch: String? = nil,
        seen: ((HTTPURLResponse) -> Void)? = nil
    ) async throws -> Data {
        Self.inFlight.withLock { $0 += 1 }
        defer { Self.inFlight.withLock { $0 -= 1 } }
        let scope = Quiet.scope(path)
        if token != nil, Outdated.gated(method, path), Outdated.active {
            throw ApiError(status: 426, message: L("Update terminus to keep using it."))
        }
        let quietUntil = Quiet.until(scope)
        if Date() < quietUntil {
            throw ApiError(status: 429, message: L("terminus is busy. Try again in a minute."))
        }
        func urlRequest() -> URLRequest {
            var comps = URLComponents(string: server + path)!
            if !query.isEmpty { comps.queryItems = query }
            var req = URLRequest(url: comps.url!, timeoutInterval: fast ? 8 : 15)
            req.httpMethod = method
            req.setValue("application/json", forHTTPHeaderField: "accept")
            req.setValue(Api.client, forHTTPHeaderField: "x-terminus-client")
            req.setValue(lang ?? Lang.header(signedIn: token != nil), forHTTPHeaderField: "accept-language")
            if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
            if let ifNoneMatch { req.setValue(ifNoneMatch, forHTTPHeaderField: "if-none-match") }
            if let ifMatch { req.setValue(ifMatch, forHTTPHeaderField: "if-match") }
            if let json {
                req.setValue("application/json", forHTTPHeaderField: "content-type")
                req.httpBody = json
            }
            return req
        }
        let started = Date()
        func logged(_ status: Int?, _ error: Error?) {
            RequestLog.record(
                method, path, base: server, status: status, tookMs: Int(Date().timeIntervalSince(started) * 1000), failure: error)
        }
        let data: Data
        let resp: URLResponse
        do {
            (data, resp) = try await Self.load(urlRequest())
        } catch {
            logged(nil, error)
            throw error
        }
        let http = resp as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        logged(http?.statusCode, nil)
        if let http {
            ServerClock.observe(http, sent: started)
            seen?(http)
            #if TERMINUS_APP
                TimingSender.shared.answered(
                    path, says: http.value(forHTTPHeaderField: TimingSender.header), tookS: Date().timeIntervalSince(started))
            #endif
        }
        let retryAfter = http?.value(forHTTPHeaderField: "retry-after")
        if status == 429 { Quiet.after(retryAfter, scope: scope) }
        if status == 503 { Quiet.later(retryAfter) }
        if status == 426 { Outdated.mark() }
        if status == 304 { throw ApiError(status: 304, message: "") }
        guard (200..<300).contains(status) else {
            let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            let msg = o?["error"] as? String
            throw ApiError(
                status: status,
                message: status == 426
                    ? L("Update terminus to keep using it.") : msg.map(sentence) ?? L("Couldn't reach terminus. Try again in a moment."),
                missingPlaces: o?["missingPlaces"] as? [String] ?? []
            )
        }
        if token != nil, Outdated.gated(method, path) { Outdated.served() }
        return data
    }

    func waitForConnection() async throws {
        guard let url = URL(string: server + "/manifest.webmanifest") else { throw URLError(.badURL) }
        var req = URLRequest(url: url)
        req.httpMethod = "HEAD"
        _ = try await Self.loadWhenBack(req)
    }

    static let inFlight = Mutex(0)

    nonisolated(unsafe) static var load: @Sendable (URLRequest) async throws -> (Data, URLResponse) = { try await session.data(for: $0) }

    nonisolated(unsafe) static var loadWhenBack: @Sendable (URLRequest) async throws -> (Data, URLResponse) = {
        try await waitingSession.data(for: $0)
    }

    nonisolated(unsafe) static var session = made(waits: false)
    private static let waitingSession = made(waits: true)

    private static func made(waits: Bool) -> URLSession {
        let c = URLSessionConfiguration.default
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.urlCache = nil
        c.waitsForConnectivity = waits
        return URLSession(configuration: c)
    }
}
