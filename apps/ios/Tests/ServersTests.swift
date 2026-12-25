import Foundation
import Testing

@testable import Terminus

private let site = ["https://terminus.run", "https://backup.terminus.run"]

@Test func theSitesOwnAddressIsTheDefaultAndTheStubOnlyInDebug() {
    #expect(Servers.all(default: "https://terminus.run", backup: "https://backup.terminus.run", debug: false) == site)
    #expect(
        Servers.all(default: "https://terminus.run", backup: "https://backup.terminus.run", debug: true) == site + ["http://localhost:8787"]
    )
}

@Test func aSavedServerNoLongerBuiltInFallsBackToTheDefault() {
    #expect(Servers.pick("https://backup.terminus.run", from: site) == "https://backup.terminus.run")
    #expect(Servers.pick(nil, from: site) == "https://terminus.run")
    #expect(Servers.pick("https://terminus.rcn.sh", from: ["https://terminus.run"]) == "https://terminus.run")
    #expect(Servers.pick("https://evil.example", from: site) == "https://terminus.run")
    #expect(Servers.pick("http://localhost:8787", from: site) == "https://terminus.run")
}

private let notOwn = [
    "http://localhost:8787", "http://127.0.0.1:8787", "http://10.0.2.2:8787", "http://192.168.1.5:8787", "http://locahost:8787",
    "localhost:8787", "https://localhost:8787", "http://terminus.run", "https://terminus.run/", "https://beta.terminus.run",
    "https://evil.example",
]

@Test func eachOfTheAppsOwnAddressesIsTheOthersBackup() {
    #expect(Servers.own(default: site[0], backup: site[1]) == site)
    #expect(Servers.backup(of: site[0], in: site) == site[1])
    #expect(Servers.backup(of: site[1], in: site) == site[0])
    #expect(Servers.order(site[0], in: site, detour: nil) == site)
    #expect(Servers.order(site[0], in: site, detour: site[1]) == site.reversed())
}

@Test(arguments: [nil, "https://terminus.run", "https://backup.terminus.run"])
func oneOwnAddressIsOnItsOwn(detour: String?) {
    #expect(Servers.order("https://terminus.run", in: ["https://terminus.run"], detour: detour) == ["https://terminus.run"])
}

@Test(arguments: notOwn, [nil, "https://terminus.run", "https://backup.terminus.run"])
func anAddressThatIsNotTheAppsOwnHasNoBackup(base: String, detour: String?) {
    for own in [site, [site[0]]] {
        #expect(Servers.backup(of: base, in: own) == nil)
        #expect(Servers.order(base, in: own, detour: detour) == [base])
        #expect(Servers.order(site[0], in: own, detour: base) == own)
    }
    #expect(Servers.tries(base) == [base])
}

@Test func aLocalAddressBuiltInIsNotTheAppsOwn() {
    #expect(Servers.own(default: "http://localhost:8787", backup: nil).isEmpty)
    #expect(Servers.own(default: site[0], backup: "http://127.0.0.1:8787") == [site[0]])
}

@Test func theMenusTestAddressIsNeverTheSitesBackup() {
    #expect(Servers.choices.contains("http://localhost:8787"))
    #expect(Servers.tries("https://terminus.run") == ["https://terminus.run"])
}

@Test func anAddressWithNoHostIsTriedOnceAndSaysSo() async {
    let asked = Mutex<[String]>([])
    await #expect(throws: URLError(.cannotFindHost)) {
        try await Servers.first(Servers.tries("https://terminus.example"), method: "GET") { base -> String in
            asked.withLock { $0.append(base) }
            throw URLError(.cannotFindHost)
        }
    }
    #expect(asked.withLock { $0 } == ["https://terminus.example"])
}

@Test func onlyAServerNeverReachedIsTriedAgainElsewhere() {
    for method in ["GET", "POST"] {
        #expect(Servers.unreached(URLError(.secureConnectionFailed), method: method))
        #expect(Servers.unreached(URLError(.cannotFindHost), method: method))
        #expect(Servers.unreached(URLError(.cannotConnectToHost), method: method))
    }
    #expect(Servers.unreached(URLError(.networkConnectionLost), method: "GET"))
    #expect(!Servers.unreached(URLError(.networkConnectionLost), method: "POST"))
    #expect(!Servers.unreached(URLError(.timedOut), method: "GET"))
    #expect(!Servers.unreached(URLError(.notConnectedToInternet), method: "GET"))
    #expect(!Servers.unreached(ApiError(status: 502, message: "x"), method: "GET"))
}

@Test func onlyPlainHttpToThisMacIsTheStub() {
    #expect(Servers.isLocal("http://localhost:8787"))
    #expect(Servers.isLocal("http://127.0.0.1:8787"))
    #expect(!Servers.isLocal("https://localhost:8787"))
    #expect(!Servers.isLocal("https://backup.terminus.run"))
    #expect(!Servers.isLocal("http://localhost.evil.example"))
}

@Test func theMenuIsAlwaysThereInDebugAndBetaBuilds() {
    #expect(Servers.menuAlways(debug: true, beta: false))
    #expect(Servers.menuAlways(debug: false, beta: true))
    #expect(!Servers.menuAlways(debug: false, beta: false))
}

@Test func theStableSiteDefaultsToItsOwnAddressWithNoBackup() {
    #expect(Servers.defaultBase == "https://terminus.run")
    #expect(Servers.backupBase == nil)
    #expect(Servers.own == ["https://terminus.run"])
    #expect(Servers.all(default: Servers.defaultBase, backup: nil, debug: false) == ["https://terminus.run"])
    #expect(Servers.order("https://terminus.run", in: ["https://terminus.run"], detour: nil) == ["https://terminus.run"])
    #expect(Api.site == "https://terminus.run")
    #expect(Api.linkBase == "https://terminus.run")
}

@Test(arguments: [("https://terminus.run", nil), ("https://beta.terminus.run", nil), (site[0], site[1])])
func aReleasedAppKeepsItsTokenWhereItAlwaysWas(built: (base: String, backup: String?)) {
    for base in Servers.all(default: built.base, backup: built.backup, debug: false) {
        #expect(TokenStore.account(for: base, own: Servers.own(default: built.base, backup: built.backup)) == "site")
    }
}

@Test(arguments: notOwn)
func everyOtherAddressKeepsATokenOfItsOwn(base: String) {
    #expect(TokenStore.account(for: base, own: site) == base)
}

@Test func aRequestGoesToTheBackupOnlyWhenTheFirstWasNeverReached() async throws {
    actor Asked {
        var list: [String] = []
        func add(_ s: String) { list.append(s) }
    }
    var asked = Asked()
    let r = try await Servers.first(site, method: "GET") { base in
        await asked.add(base)
        if base == site[0] { throw URLError(.secureConnectionFailed) }
        return "ok"
    }
    #expect(r.at == site[1] && r.result == "ok")
    #expect(await asked.list == site)
    asked = Asked()
    await #expect(throws: URLError.self) {
        try await Servers.first(site, method: "GET") { base -> String in
            await asked.add(base)
            throw URLError(.timedOut)
        }
    }
    #expect(await asked.list == [site[0]])
    asked = Asked()
    await #expect(throws: URLError.self) {
        try await Servers.first(site, method: "POST") { base -> String in
            await asked.add(base)
            throw URLError(.networkConnectionLost)
        }
    }
    #expect(await asked.list == [site[0]])
    await #expect(throws: URLError(.cannotFindHost)) {
        try await Servers.first(site, method: "GET") { _ -> String in throw URLError(.cannotFindHost) }
    }
}

@Test func aTestRunIsPointedAtThisMac() {
    #expect(Servers.isLocal(Api.base), "\(Api.base)")
}
