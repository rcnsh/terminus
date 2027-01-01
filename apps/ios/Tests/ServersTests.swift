import Foundation
import Testing

@testable import Terminus

private let site = "https://terminus.run"
private let stub = "http://localhost:8787"

@Test func theSitesOwnAddressIsTheDefaultAndTheStubOnlyInDebug() {
    #expect(Servers.all(default: site, debug: false) == [site])
    #expect(Servers.all(default: site, debug: true) == [site, stub])
    #expect(Servers.all(default: stub, debug: true) == [stub])
}

@Test func aSavedServerNoLongerBuiltInFallsBackToTheDefault() {
    #expect(Servers.pick(stub, from: [site, stub]) == stub)
    for saved in [nil, "https://old.example", "https://evil.example", stub] { #expect(Servers.pick(saved, from: [site]) == site) }
}

@Test func aLocalAddressBuiltInIsNotTheAppsOwn() {
    #expect(Servers.own(default: stub) == nil)
    #expect(Servers.own(default: "http://127.0.0.1:8787") == nil)
    #expect(Servers.own(default: site) == site)
}

private let notOwn = [
    "http://localhost:8787", "http://127.0.0.1:8787", "http://10.0.2.2:8787", "http://192.168.1.5:8787", "http://locahost:8787",
    "localhost:8787", "https://localhost:8787", "http://terminus.run", "https://terminus.run/", "https://beta.terminus.run",
    "https://evil.example",
]

@Test func onlyPlainHttpToThisMacIsTheStub() {
    #expect(Servers.isLocal("http://localhost:8787"))
    #expect(Servers.isLocal("http://127.0.0.1:8787"))
    #expect(!Servers.isLocal("https://localhost:8787"))
    #expect(!Servers.isLocal("https://old.example"))
    #expect(!Servers.isLocal("http://localhost.evil.example"))
}

@Test func theMenuIsAlwaysThereInDebugAndBetaBuilds() {
    #expect(Servers.menuAlways(debug: true, beta: false))
    #expect(Servers.menuAlways(debug: false, beta: true))
    #expect(!Servers.menuAlways(debug: false, beta: false))
}

@Test func noTestCanReachTheRealServer() {
    #expect(Servers.isLocal(Api.base))
}

@Test func theStableSiteDefaultsToItsOwnAddress() {
    #expect(Servers.defaultBase == "https://terminus.run")
    #expect(Servers.own == "https://terminus.run")
    #expect(Api.site == "https://terminus.run")
    #expect(Api.linkBase == "https://terminus.run")
}

@Test(
    arguments: [
        ("sh.rcn.terminus", "https://apps.apple.com/app/id6825759345"),
        ("sh.rcn.terminus.sideload", "https://terminus.run"),
        ("sh.rcn.terminus.beta", "https://terminus.run"),
        (nil, "https://terminus.run"),
    ] as [(String?, String)])
func onlyTheAppStoreAppUpdatesFromTheAppStore(bundle: String?, link: String) {
    #expect(Api.updateLink(bundle: bundle) == link)
}

@Test(arguments: notOwn)
func everyOtherAddressKeepsATokenOfItsOwn(base: String) {
    #expect(TokenStore.account(for: base, own: site) == base)
}

@Test(arguments: [site, "https://beta.terminus.run"]) func aReleasedAppKeepsItsTokenWhereItAlwaysWas(built: String) {
    #expect(TokenStore.account(for: built, own: Servers.own(default: built)) == "site")
}

@Test func choosingAnotherServerInTheMenuChangesWhoseTokenIsUsed() {
    let was = Servers.current
    defer { Servers.choose(was) }
    let accounts = Servers.choices.map { base in
        Servers.choose(base)
        #expect(Servers.current == base)
        return TokenStore.account(for: Servers.current)
    }
    #expect(accounts == ["site", stub])
    Servers.choose("https://evil.example")
    #expect(Servers.current == stub)
}

@Test func aTestRunIsPointedAtThisMac() {
    #expect(Servers.isLocal(Api.base), "\(Api.base)")
}
