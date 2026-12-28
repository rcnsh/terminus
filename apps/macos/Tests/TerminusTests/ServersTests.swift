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
    for saved in [nil, "https://terminus.rcn.sh", "https://evil.example", stub] { #expect(Servers.pick(saved, from: [site]) == site) }
}

@Test func aLocalAddressBuiltInIsNotTheAppsOwn() {
    #expect(Servers.own(default: stub) == nil)
    #expect(Servers.own(default: "http://127.0.0.1:8787") == nil)
    #expect(Servers.own(default: site) == site)
}

private let elsewhere = [
    "http://localhost:8787", "http://127.0.0.1:8787", "http://10.0.2.2:8787", "http://192.168.1.5:8787", "http://locahost:8787",
    "localhost:8787", "https://localhost:8787", "http://terminus.run", "https://terminus.run/", "https://beta.terminus.run",
    "https://evil.example",
]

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

@Test func theStableSiteDefaultsToItsOwnAddress() {
    #expect(Servers.defaultBase == "https://terminus.run")
    #expect(Servers.own == "https://terminus.run")
    #expect(Api.site == "https://terminus.run")
    #expect(Api.linkBase == "https://terminus.run")
}

@Test(arguments: [(site, false, "terminus"), ("https://beta.terminus.run", true, "terminus-beta")])
func aReleasedAppKeepsItsTokenWhereItAlwaysWas(site: String, beta: Bool, folder: String) {
    #expect(TokenStore.folderName(for: site, own: Servers.own(default: site), beta: beta) == folder)
}

@Test(arguments: elsewhere) func everyOtherAddressKeepsItsTokenApartFromTheSites(_ base: String) {
    #expect(TokenStore.folderName(for: base, own: site, beta: false) == "terminus-dev")
}

@Test func choosingAnotherServerInTheMenuChangesWhoseTokenIsUsed() {
    _ = Api.base
    let was = Servers.current
    defer { Servers.keep(was) }
    let folders = Servers.choices.map { base in
        Servers.keep(base)
        #expect(Servers.current == base)
        return TokenStore.folderName(for: Servers.current, beta: false)
    }
    #expect(folders == ["terminus", "terminus-dev"])
}
