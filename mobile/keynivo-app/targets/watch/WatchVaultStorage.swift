import CryptoKit
import Foundation
import Security

final class WatchVaultStorage: @unchecked Sendable {
    private struct Identity: Codable {
        let id: String
        let privateKey: Data
    }

    private struct StoredVault: Codable {
        let packet: Data
        let cloud: Data
    }

    private struct AcceptedVault {
        let data: Data
        let packet: WatchVaultPacket
        var cloud: WatchCloudState
    }

    private static let maximumStoredVaultSize = 6_000_000
    private let queue = DispatchQueue(label: "org.example.keynivo.watch.vault")
    private let files = FileManager.default
    private let acceptedFileName = "vault.json"
    private let pendingFileName = "pending.json"

    func receive(_ data: Data) throws -> UInt64? {
        guard let packet = try? WatchVaultPacket.decode(data) else { throw WatchVaultError.invalidPacket }
        return try queue.sync {
            let directory = try directoryURL()
            let identity: Identity
            do {
                identity = try readOrCreateIdentity()
            } catch WatchVaultError.protectedData {
                let pendingURL = directory.appendingPathComponent(pendingFileName)
                let previous = try? readPacket(pendingURL)
                if packet.watchId != previous?.packet.watchId || packet.sequenceNumber > (previous?.packet.sequenceNumber ?? 0) {
                    try save(data, to: pendingURL)
                }
                return nil
            }
            return try accept(data, packet, identity: identity, in: directory)
        }
    }

    func load() throws -> WatchVaultSnapshot? {
        try queue.sync {
            let identity = try readOrCreateIdentity()
            let directory = try directoryURL()
            recoverPending(identity, in: directory)
            guard let accepted = try readAccepted(identity, in: directory) else { return nil }
            return try accepted.cloud.visibleSnapshot(for: open(accepted.packet, identity: identity))
        }
    }

    func cloudRefreshAnchor() throws -> WatchCloudRefreshAnchor? {
        try queue.sync {
            let identity = try readOrCreateIdentity()
            let directory = try directoryURL()
            recoverPending(identity, in: directory)
            guard let accepted = try readAccepted(identity, in: directory), accepted.cloud.enrolled != nil else { return nil }
            return try accepted.cloud.refreshAnchor(for: open(accepted.packet, identity: identity))
        }
    }

    func applyCloud(_ vault: WatchCloudVault, for expected: WatchCloudEnrollment) throws -> Bool {
        try updateCloud { cloud, phone in cloud.apply(vault, for: expected, phone: phone) }
    }

    func rejectCloud(_ expected: WatchCloudEnrollment) throws -> Bool {
        try updateCloud { cloud, _ in cloud.reject(expected) }
    }

    private func updateCloud(_ mutate: (inout WatchCloudState, WatchVaultSnapshot) -> Bool) throws -> Bool {
        try queue.sync {
            let identity = try readOrCreateIdentity()
            let directory = try directoryURL()
            recoverPending(identity, in: directory)
            guard var accepted = try readAccepted(identity, in: directory),
                  mutate(&accepted.cloud, try open(accepted.packet, identity: identity)) else { return false }
            try saveAccepted(accepted, identity: identity, in: directory)
            return true
        }
    }

    func applicationContext() throws -> [String: Any] {
        try queue.sync {
            let identity = try readOrCreateIdentity()
            let publicKey = try privateKey(for: identity).publicKey.rawRepresentation
            var context: [String: Any] = ["keynivoWatch": 1, "watchId": identity.id, "publicKey": publicKey,
                                          "appliedSequence": "0", "cloudProtocol": 1]
            do {
                let directory = try directoryURL()
                recoverPending(identity, in: directory)
                if let accepted = try readAccepted(identity, in: directory) {
                    _ = try open(accepted.packet, identity: identity)
                    context["appliedSequence"] = String(accepted.packet.sequenceNumber)
                    if let rejected = accepted.cloud.rejectedCloudGrant { context["rejectedCloudGrant"] = rejected }
                }
            } catch {
                // The paired phone can still learn the identity when local vault storage is unavailable.
            }
            return context
        }
    }

    private func recoverPending(_ identity: Identity, in directory: URL) {
        let url = directory.appendingPathComponent(pendingFileName)
        do {
            guard let pending = try readPacket(url) else { return }
            _ = try accept(pending.data, pending.packet, identity: identity, in: directory)
            try? files.removeItem(at: url)
        } catch WatchVaultError.invalidPacket {
            // A damaged pending packet must not hide the already authenticated offline vault.
            try? files.removeItem(at: url)
        } catch {
            // Keep the encrypted pending packet when reading or saving failed temporarily.
        }
    }

    private func open(_ packet: WatchVaultPacket, identity: Identity) throws -> WatchVaultSnapshot {
        try packet.open(watchId: identity.id, privateKey: privateKey(for: identity))
    }

    private func readAccepted(_ identity: Identity, in directory: URL) throws -> AcceptedVault? {
        let url = directory.appendingPathComponent(acceptedFileName)
        guard let data = try read(url, maximumSize: Self.maximumStoredVaultSize) else { return nil }
        let file = try? JSONDecoder().decode(StoredVault.self, from: data)
        // Existing installations have the phone packet directly in vault.json.
        let packetData = file?.packet ?? data
        let packet = try WatchVaultPacket.decode(packetData)
        guard packet.watchId == identity.id else { return nil }
        let cloud: WatchCloudState
        if let file {
            let box = try AES.GCM.SealedBox(combined: file.cloud)
            let decrypted = try AES.GCM.open(box, using: cloudKey(identity), authenticating: packetBinding(packet))
            cloud = try JSONDecoder().decode(WatchCloudState.self, from: decrypted)
        } else {
            cloud = WatchCloudState()
        }
        return AcceptedVault(data: packetData, packet: packet, cloud: cloud)
    }

    private func saveAccepted(_ accepted: AcceptedVault, identity: Identity, in directory: URL) throws {
        let plaintext = try JSONEncoder().encode(accepted.cloud)
        let box = try AES.GCM.seal(plaintext, using: cloudKey(identity), authenticating: packetBinding(accepted.packet))
        guard let cloud = box.combined else { throw WatchVaultError.storedPacketUnavailable }
        let data = try JSONEncoder().encode(StoredVault(packet: accepted.data, cloud: cloud))
        guard data.count <= Self.maximumStoredVaultSize else { throw WatchVaultError.storedPacketUnavailable }
        try save(data, to: directory.appendingPathComponent(acceptedFileName))
    }

    private func cloudKey(_ identity: Identity) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: identity.privateKey),
                              info: Data("KeynivoWatch.CloudCache.v1".utf8), outputByteCount: 32)
    }

    private func packetBinding(_ packet: WatchVaultPacket) -> Data {
        Data("\(packet.watchId):\(packet.sequence)".utf8)
    }

    private func accept(_ data: Data, _ packet: WatchVaultPacket, identity: Identity, in directory: URL) throws -> UInt64? {
        let sequence = packet.sequenceNumber
        let snapshot = try open(packet, identity: identity)
        let stored: AcceptedVault?
        do {
            stored = try readAccepted(identity, in: directory)
        } catch {
            // Keep the sequence fence when the preceding packet cannot be read.
            throw WatchVaultError.storedPacketUnavailable
        }
        if let stored {
            if sequence < stored.packet.sequenceNumber { return nil }
            if sequence == stored.packet.sequenceNumber,
               (try? open(stored.packet, identity: identity)) != nil {
                guard stored.data == data else { throw WatchVaultError.invalidPacket }
                return sequence
            }
        }
        // Commit the receipt and cloud state together. Revoke advances the sequence while
        // retiring the grant, so delayed phone packets or in-flight downloads cannot restore it.
        var cloud = stored?.cloud ?? WatchCloudState()
        cloud.receive(snapshot)
        try saveAccepted(AcceptedVault(data: data, packet: packet, cloud: cloud), identity: identity, in: directory)
        return sequence
    }

    private func readPacket(_ url: URL) throws -> (data: Data, packet: WatchVaultPacket)? {
        guard let data = try read(url) else { return nil }
        guard let packet = try? WatchVaultPacket.decode(data) else { throw WatchVaultError.invalidPacket }
        return (data, packet)
    }

    private func directoryURL() throws -> URL {
        var directory = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                      appropriateFor: nil, create: true).appendingPathComponent("KeynivoWatch", isDirectory: true)
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var resource = URLResourceValues()
        resource.isExcludedFromBackup = true
        try directory.setResourceValues(resource)
        return directory
    }

    private func read(_ url: URL, maximumSize: Int = WatchVaultPacket.maximumPacketSize) throws -> Data? {
        do {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
            guard let size, size <= maximumSize else { throw WatchVaultError.invalidPacket }
            return try Data(contentsOf: url)
        } catch let error as NSError where error.domain == NSCocoaErrorDomain &&
            (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError) {
            return nil
        }
    }

    private func save(_ data: Data, to url: URL) throws {
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func privateKey(for identity: Identity) throws -> Curve25519.KeyAgreement.PrivateKey {
        try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: identity.privateKey)
    }

    private func readOrCreateIdentity() throws -> Identity {
        let item: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "org.example.keynivo.watch.vault",
            kSecAttrAccount as String: "watch-key-agreement"
        ]
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        if let identity = try lookupIdentity(query) { return identity }

        let key = Curve25519.KeyAgreement.PrivateKey()
        let identity = Identity(id: UUID().uuidString.lowercased(), privateKey: key.rawRepresentation)
        var addition = item
        addition[kSecValueData as String] = try JSONEncoder().encode(identity)
        addition[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let added = SecItemAdd(addition as CFDictionary, nil)
        if added == errSecDuplicateItem, let identity = try lookupIdentity(query) {
            return identity
        }
        guard added == errSecSuccess else { throw identityError(added) }
        return identity
    }

    private func lookupIdentity(_ query: [String: Any]) throws -> Identity? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw identityError(status) }
        guard let data = result as? Data, let identity = try? JSONDecoder().decode(Identity.self, from: data),
              UUID(uuidString: identity.id)?.uuidString.lowercased() == identity.id,
              (try? privateKey(for: identity)) != nil else { throw identityError(errSecDecode) }
        return identity
    }

    private func identityError(_ status: OSStatus) -> WatchVaultError {
        if status == errSecInteractionNotAllowed || status == errSecNotAvailable {
            return .protectedData
        }
        return .keychain(status)
    }
}
