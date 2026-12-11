import CryptoKit
import Foundation

struct WatchCloudGrant: Decodable {
    let origin: String
    let accessToken: String
    let baseRevision: UInt64?

    var credential: WatchCloudCredential {
        WatchCloudCredential(origin: origin, accessToken: accessToken)
    }

    var isValid: Bool {
        credential.url != nil && Self.isToken(accessToken) && baseRevision.map(WatchCloudVault.isRevision) != false
    }

    private static func isToken(_ token: String) -> Bool {
        guard token.hasPrefix("kw1."), token.utf8.count == 47,
              token.utf8.dropFirst(4).allSatisfy({
                  (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 95
              }), let last = token.utf8.last else { return false }
        return "AEIMQUYcgkosw048".utf8.contains(last)
    }
}

struct WatchCloudCredential: Codable, Equatable {
    let origin: String
    let accessToken: String

    var url: URL? {
        guard origin.utf8.count <= 512, var components = URLComponents(string: origin),
              components.scheme == "https", let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil, components.query == nil,
              components.fragment == nil, components.path.isEmpty,
              components.port.map({ (1...65_535).contains($0) }) != false else { return nil }
        components.path = "/public/api/v1/keynivo/account/watch/vault"
        return components.url
    }

    var fingerprint: String {
        SHA256.hash(data: Data(accessToken.utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

struct WatchCloudEnrollment: Codable, Equatable {
    let credential: WatchCloudCredential
    // Distinguish separate enrollments even if a previously issued grant is repeated.
    let generation: UUID
}

struct WatchCloudRefreshAnchor: Equatable {
    let enrollment: WatchCloudEnrollment
    let phoneRevision: UInt64
}

struct WatchCloudVault: Codable, Equatable {
    let revision: UInt64
    let entries: [WatchAuthenticator]

    static func isRevision(_ revision: UInt64) -> Bool {
        revision <= 9_007_199_254_740_991
    }

    var isValid: Bool {
        Self.isRevision(revision) && (revision > 0 || entries.isEmpty) && entries.count <= 500 &&
            Set(entries.map(\.id)).count == entries.count && entries.allSatisfy(\.isValid)
    }
}

struct WatchCloudState: Codable {
    private(set) var enrolled: WatchCloudEnrollment?
    private(set) var rejectedCloudGrant: String?
    private var owner: String?
    private var vault: WatchCloudVault?
    private var revisionFloor: UInt64 = 0
    private var retiredGrants: Set<String> = []

    mutating func receive(_ phone: WatchVaultSnapshot) {
        if phone.kind == .revoke {
            reset(owner: nil)
            return
        }
        if let newOwner = phone.owner, owner != newOwner { reset(owner: newOwner) }
        guard let grant = phone.cloud?.credential, !retiredGrants.contains(grant.fingerprint),
              enrolled?.credential != grant else { return }
        if owner == nil || enrolled?.credential.origin != grant.origin {
            vault = nil
            if rejectedCloudGrant == nil { revisionFloor = 0 }
        }
        retireEnrollment()
        enrolled = WatchCloudEnrollment(credential: grant, generation: UUID())
        rejectedCloudGrant = nil
    }

    func visibleSnapshot(for phone: WatchVaultSnapshot) -> WatchVaultSnapshot? {
        guard phone.kind == .snapshot, rejectedCloudGrant == nil else { return nil }
        // An older phone app cannot label its snapshot with a cloud revision.
        // It can still update offline until a cloud snapshot has been saved.
        if phoneRevision(phone) >= revisionFloor,
           phone.cloud.map({ !retiredGrants.contains($0.credential.fingerprint) }) != false {
            guard let vault else { return phone.displaying(phone.entries) }
            // Keep the confirmed cloud order while an eligible phone transfer supplies offline edits.
            var current = Dictionary(uniqueKeysWithValues: phone.entries.map { ($0.id, $0) })
            let surviving = vault.entries.compactMap { current.removeValue(forKey: $0.id) }
            let added = phone.entries.filter { current[$0.id] != nil }
            return phone.displaying(surviving + added)
        }
        return vault.map { phone.displaying($0.entries) }
    }

    func refreshAnchor(for phone: WatchVaultSnapshot) -> WatchCloudRefreshAnchor? {
        enrolled.map { WatchCloudRefreshAnchor(enrollment: $0, phoneRevision: phoneRevision(phone)) }
    }

    mutating func apply(_ remote: WatchCloudVault, for expected: WatchCloudEnrollment,
                        phone: WatchVaultSnapshot) -> Bool {
        guard enrolled == expected, remote.isValid, remote.revision > 0,
              remote.revision >= max(revisionFloor, phoneRevision(phone)),
              remote != vault else { return false }
        // An equal revision can repair the ordering of a cache written by an older app.
        vault = remote
        revisionFloor = remote.revision
        return true
    }

    mutating func reject(_ expected: WatchCloudEnrollment) -> Bool {
        guard enrolled == expected else { return false }
        rejectedCloudGrant = expected.credential.fingerprint
        vault = nil
        retireEnrollment()
        return true
    }

    private func phoneRevision(_ phone: WatchVaultSnapshot) -> UInt64 {
        guard let grant = phone.cloud, grant.credential == enrolled?.credential else { return 0 }
        return grant.baseRevision ?? 0
    }

    private mutating func reset(owner: String?) {
        retireEnrollment()
        self.owner = owner
        vault = nil
        revisionFloor = 0
        rejectedCloudGrant = nil
    }

    private mutating func retireEnrollment() {
        if let enrolled {
            retiredGrants.insert(enrolled.credential.fingerprint)
        }
        enrolled = nil
    }
}
