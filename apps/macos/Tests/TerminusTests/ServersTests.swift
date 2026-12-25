import Foundation
import Testing

@testable import Terminus

private let site = ["https://terminus.run", "https://terminus.rcn.sh"]

@Test func theSitesOwnAddressIsTheDefaultAndTheStubOnlyInDebug() {
    #expect(Servers.all(default: "https://terminus.run", backup: "https://terminus.rcn.sh", debug: false) == site)
    #expect(
        Servers.all(default: "https://terminus.run", backup: "https://terminus.rcn.sh", debug: true) == site + ["http://localhost:8787"])
}

@Test func aSavedServerNoLongerBuiltInFallsBackToTheDefault() {
    #expect(Servers.pick("https://terminus.rcn.sh", from: site) == "https://terminus.rcn.sh")
    #expect(Servers.pick(nil, from: site) == "https://terminus.run")
    #expect(Servers.pick("https://terminus.rcn.sh", from: ["https://terminus.run"]) == "https://terminus.run")
    #expect(Servers.pick("https://evil.example", from: site) == "https://terminus.run")
    #expect(Servers.pick("http://localhost:8787", from: site) == "https://terminus.run")
}

private let elsewhere = [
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

@Test(arguments: elsewhere) func anAddressThatIsNotTheAppsOwnHasNoBackupAndIsNobodys(_ base: String) {
    for own in [site, [site[0]]] {
        #expect(Servers.backup(of: base, in: own) == nil)
        for detour in [nil, site[0], site[1], base] {
            #expect(Servers.order(base, in: own, detour: detour) == [base])
            #expect(!Servers.order(site[0], in: own, detour: detour).contains(base))
        }
    }
}

@Test func aLocalAddressBuiltInIsNotTheAppsOwn() {
    #expect(Servers.own(default: "http://localhost:8787", backup: site[0]) == [site[0]])
    #expect(Servers.own(default: site[0], backup: "http://127.0.0.1:8787") == [site[0]])
}

@Test func thisBuildsOwnAddressIsItsOneSite() {
    #expect(Servers.own == ["https://terminus.run"])
    for detour in [nil, "https://terminus.rcn.sh"] { #expect(Servers.order(site[0], in: Servers.own, detour: detour) == [site[0]]) }
}

@Test func aRequestToAMadeUpAddressIsTriedOnceAndSaysWhy() async {
    actor Asked {
        var list: [String] = []
        func add(_ s: String) { list.append(s) }
    }
    let asked = Asked()
    let made = "https://nowhere.example"
    await #expect(throws: URLError(.cannotFindHost)) {
        try await Servers.first(Servers.tries(made), method: "GET") { base -> String in
            await asked.add(base)
            throw URLError(.cannotFindHost)
        }
    }
    #expect(await asked.list == [made])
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
    #expect(!Servers.isLocal("https://terminus.rcn.sh"))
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
    #expect(Servers.all(default: Servers.defaultBase, backup: nil, debug: false) == ["https://terminus.run"])
    #expect(Servers.order("https://terminus.run", in: ["https://terminus.run"], detour: nil) == ["https://terminus.run"])
    #expect(Api.site == "https://terminus.run")
    #expect(Api.linkBase == "https://terminus.run")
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
