import Foundation

@main
struct WatchCloudStateTests {
    private static let firstOwner = String(repeating: "a", count: 64)
    private static let secondOwner = String(repeating: "b", count: 64)
    private static let origin = "https://keynivo.example"

    static func main() throws {
        try verifyCloudGrants()
        try verifyCloudOrder()
        verifyPageChanges()
        print("Keynivo watch cloud state and page selection tests passed")
    }

    private static func verifyCloudGrants() throws {
        let old = authenticator("a")
        let new = authenticator("b")
        let active = grant("A", revision: 5)
        let phone = snapshot([old], owner: firstOwner, grant: active)
        let deleted = WatchCloudVault(revision: 6, entries: [])
        let legacy = snapshot([old], owner: nil)

        var state = WatchCloudState()
        state.receive(legacy)
        precondition(state.visibleSnapshot(for: legacy)?.entries.map(\.id) == [old.id])
        state.receive(phone)
        let enrollment = require(state.enrolled)
        precondition(state.apply(deleted, for: enrollment, phone: phone))
        precondition(state.visibleSnapshot(for: phone)?.entries.isEmpty == true)

        // An offline iPhone can deliver a newer WC packet containing an older cloud vault.
        state.receive(legacy)
        precondition(state.visibleSnapshot(for: legacy)?.entries.isEmpty == true)
        precondition(!state.apply(WatchCloudVault(revision: 5, entries: [old]), for: enrollment, phone: phone))
        let edited = snapshot([new], owner: firstOwner, grant: grant("A", revision: 6))
        state.receive(edited)
        precondition(state.visibleSnapshot(for: edited)?.entries.map(\.id) == [new.id])
        precondition(!state.apply(deleted, for: enrollment, phone: edited))

        precondition(state.reject(enrollment))
        let saved = try JSONEncoder().encode(state)
        state = try JSONDecoder().decode(WatchCloudState.self, from: saved)
        precondition(state.rejectedCloudGrant == active.credential.fingerprint)
        state.receive(phone)
        precondition(state.enrolled == nil && state.visibleSnapshot(for: phone) == nil)
        state.receive(legacy)
        precondition(state.visibleSnapshot(for: legacy) == nil)

        let reopened = snapshot([old], owner: firstOwner, grant: grant("B", revision: 5))
        state.receive(reopened)
        let renewed = require(state.enrolled)
        precondition(state.visibleSnapshot(for: reopened) == nil)
        precondition(!state.apply(WatchCloudVault(revision: 7, entries: [old]), for: enrollment, phone: reopened))
        precondition(state.apply(deleted, for: renewed, phone: reopened))
        precondition(state.visibleSnapshot(for: reopened)?.entries.isEmpty == true)

        // The next owner's phone packet may omit cloud data while its grant is being issued.
        let switched = snapshot([new], owner: secondOwner)
        state.receive(switched)
        precondition(state.enrolled == nil && state.visibleSnapshot(for: switched)?.entries.map(\.id) == [new.id])
        precondition(!state.apply(deleted, for: renewed, phone: switched))

        let reapproved = snapshot([new], owner: secondOwner, grant: grant("C", revision: 1))
        state.receive(reapproved)
        let secondEnrollment = require(state.enrolled)
        let revoke = WatchVaultSnapshot(kind: .revoke, entries: [], sentAt: 1, owner: nil, cloud: nil)
        state.receive(revoke)
        precondition(!state.apply(deleted, for: secondEnrollment, phone: revoke))
        state.receive(reapproved)
        precondition(state.enrolled == nil && state.visibleSnapshot(for: reapproved) == nil)

        // Large JavaScript-safe revisions also decode on 32-bit watchOS targets.
        let json = Data("""
            {"kind":"snapshot","entries":[],"sentAt":1,"cloud":{
            "origin":"\(origin)","accessToken":"\(active.accessToken)","baseRevision":9007199254740991}}
            """.utf8)
        let decoded = try JSONDecoder().decode(WatchVaultSnapshot.self, from: json)
        precondition(decoded.cloud?.isValid == true)
        precondition(decoded.cloud?.baseRevision == 9_007_199_254_740_991)
        precondition(WatchCloudCredential(origin: "http://example.com", accessToken: active.accessToken).url == nil)
        precondition(WatchCloudCredential(origin: "https://example.com/path", accessToken: active.accessToken).url == nil)
    }

    private static func verifyCloudOrder() throws {
        let first = authenticator("a")
        let second = authenticator("b")
        let third = authenticator("c")
        let phone = snapshot([first, second], owner: firstOwner, grant: grant("A", revision: 5))
        var state = WatchCloudState()
        state.receive(phone)
        let enrollment = require(state.enrolled)

        // A cache encoded by the older model might hold the phone order for this revision.
        precondition(state.apply(WatchCloudVault(revision: 5, entries: [first, second]), for: enrollment, phone: phone))
        state = try JSONDecoder().decode(WatchCloudState.self, from: JSONEncoder().encode(state))
        let shared = WatchCloudVault(revision: 5, entries: [second, first])
        precondition(state.apply(shared, for: enrollment, phone: phone))
        precondition(!state.apply(shared, for: enrollment, phone: phone))
        precondition(state.visibleSnapshot(for: phone)?.entries == [second, first])

        let offlineEdit = snapshot([first, third, second], owner: firstOwner, grant: grant("A", revision: 5))
        state.receive(offlineEdit)
        precondition(state.visibleSnapshot(for: offlineEdit)?.entries == [second, first, third])
        let newerPhone = snapshot([first, third, second], owner: firstOwner, grant: grant("A", revision: 6))
        state.receive(newerPhone)
        precondition(state.visibleSnapshot(for: newerPhone)?.entries == [second, first, third])
        precondition(state.refreshAnchor(for: newerPhone)?.phoneRevision == 6)

        let cloudDeletion = WatchCloudVault(revision: 7, entries: [third, first])
        precondition(state.apply(cloudDeletion, for: enrollment, phone: newerPhone))
        precondition(state.visibleSnapshot(for: newerPhone)?.entries == [third, first])
        state = try JSONDecoder().decode(WatchCloudState.self, from: JSONEncoder().encode(state))
        precondition(state.visibleSnapshot(for: newerPhone)?.entries == [third, first])
    }

    private static func verifyPageChanges() {
        var page = WatchPageSelection()
        page.update(["a", "b", "c", "d", "e"])
        precondition(page.selectedID == "a")
        page.select("c")
        page.update(["e", "a", "c", "d", "b", "f"])
        precondition(page.selectedID == "c")
        page.update(["b", "d", "a", "f", "e"])
        precondition(page.selectedID == "d", "Prefer the following old neighbor when both are equally close")
        page.update(["b", "f", "e"])
        precondition(page.selectedID == "b", "The nearest surviving previous neighbor wins")
        page.select("e")
        page.update(["m", "n"])
        precondition(page.selectedID == "n", "Clamp the old slot when all entries have changed")
        page.update([])
        precondition(page.selectedID == nil)
    }

    private static func grant(_ seed: Character, revision: UInt64) -> WatchCloudGrant {
        WatchCloudGrant(origin: origin, accessToken: "kw1." + String(repeating: seed, count: 42) + "A", baseRevision: revision)
    }

    private static func snapshot(_ entries: [WatchAuthenticator], owner: String?,
                                 grant: WatchCloudGrant? = nil) -> WatchVaultSnapshot {
        WatchVaultSnapshot(kind: .snapshot, entries: entries, sentAt: 1, owner: owner, cloud: grant)
    }

    private static func authenticator(_ id: Character) -> WatchAuthenticator {
        WatchAuthenticator(id: String(repeating: id, count: 32), issuer: "Test", account: "Test", secret: "ME",
                           algorithm: .sha1, digits: 6, period: 30)
    }

    private static func require<T>(_ value: T?) -> T {
        guard let value else { preconditionFailure("Expected a cloud enrollment") }
        return value
    }
}
