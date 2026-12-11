import CryptoKit
import Foundation

enum WatchVaultError: Error {
    case invalidPacket
    case protectedData
    case keychain(Int32)
    case storedPacketUnavailable
}

struct WatchVaultPacket: Decodable {
    static let maximumPacketSize = 2_000_000
    private static let maximumPayloadSize = 1_048_576

    let version: Int
    let watchId: String
    let sequence: String
    let ephemeralPublicKey: Data
    let sealedBox: Data

    var sequenceNumber: UInt64 {
        UInt64(sequence) ?? 0
    }

    static func decode(_ data: Data) throws -> WatchVaultPacket {
        guard data.count <= maximumPacketSize else { throw WatchVaultError.invalidPacket }
        let packet = try JSONDecoder().decode(WatchVaultPacket.self, from: data)
        guard packet.version == 1, UUID(uuidString: packet.watchId)?.uuidString.lowercased() == packet.watchId,
              packet.sequenceNumber > 0, packet.sequence == String(packet.sequenceNumber),
              packet.ephemeralPublicKey.count == 32,
              packet.sealedBox.count > 28, packet.sealedBox.count <= maximumPayloadSize + 28 else {
            throw WatchVaultError.invalidPacket
        }
        return packet
    }

    func open(watchId expectedID: String, privateKey: Curve25519.KeyAgreement.PrivateKey) throws -> WatchVaultSnapshot {
        guard watchId == expectedID else { throw WatchVaultError.invalidPacket }
        let sender = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephemeralPublicKey)
        let binding = Data("v1:\(watchId):\(sequence)".utf8)
        let sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: sender)
        let key = sharedSecret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data("KeynivoWatch.v1".utf8),
            sharedInfo: binding,
            outputByteCount: 32
        )
        let box = try AES.GCM.SealedBox(combined: sealedBox)
        let plaintext = try AES.GCM.open(box, using: key, authenticating: binding)
        let snapshot = try JSONDecoder().decode(WatchVaultSnapshot.self, from: plaintext)
        guard snapshot.entries.count <= 500, snapshot.sentAt.isFinite, snapshot.sentAt > 0,
              snapshot.kind == .snapshot || (snapshot.entries.isEmpty && snapshot.cloud == nil && snapshot.owner == nil),
              snapshot.cloud?.isValid != false, snapshot.owner.map(WatchVaultSnapshot.isOwner) != false,
              Set(snapshot.entries.map(\.id)).count == snapshot.entries.count,
              snapshot.entries.allSatisfy(\.isValid) else {
            throw WatchVaultError.invalidPacket
        }
        return snapshot
    }
}

struct WatchVaultSnapshot: Decodable {
    enum Kind: String, Decodable {
        case snapshot
        case revoke
    }

    let kind: Kind
    let entries: [WatchAuthenticator]
    let sentAt: Double
    let owner: String?
    let cloud: WatchCloudGrant?

    static func isOwner(_ owner: String) -> Bool {
        owner.utf8.count == 64 && owner.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    func displaying(_ entries: [WatchAuthenticator]) -> WatchVaultSnapshot {
        WatchVaultSnapshot(kind: kind, entries: entries, sentAt: sentAt, owner: nil, cloud: nil)
    }
}

struct WatchAuthenticator: Codable, Equatable, Identifiable {
    enum Algorithm: String, Codable {
        case sha1 = "SHA1"
        case sha256 = "SHA256"
        case sha512 = "SHA512"
    }

    let id: String
    let issuer: String
    let account: String
    let secret: String
    let algorithm: Algorithm
    let digits: Int
    let period: Int

    var isValid: Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } &&
            !account.isEmpty && issuer.utf16.count <= 120 && account.utf16.count <= 120 &&
            !(issuer + account).utf8.contains { $0 < 32 || $0 == 127 } &&
            (digits == 6 || digits == 8) && (1...86_400).contains(period) && secretBytes != nil
    }

    func code(at date: Date) -> WatchCode? {
        let timestamp = date.timeIntervalSince1970
        guard timestamp.isFinite, timestamp >= 0, timestamp < Double(Int64.max),
              period > 0, (digits == 6 || digits == 8), let secretBytes else { return nil }

        let elapsed = timestamp.truncatingRemainder(dividingBy: Double(period))
        let remaining = Double(period) - elapsed
        let counter = UInt64(timestamp / Double(period)).bigEndian
        let message = withUnsafeBytes(of: counter) { Data($0) }
        let key = SymmetricKey(data: secretBytes)
        let digest: [UInt8]

        switch algorithm {
        case .sha1:
            digest = Array(HMAC<Insecure.SHA1>.authenticationCode(for: message, using: key))
        case .sha256:
            digest = Array(HMAC<SHA256>.authenticationCode(for: message, using: key))
        case .sha512:
            digest = Array(HMAC<SHA512>.authenticationCode(for: message, using: key))
        }

        let offset = Int(digest[digest.count - 1] & 0x0f)
        let value = (UInt32(digest[offset] & 0x7f) << 24) |
            (UInt32(digest[offset + 1]) << 16) |
            (UInt32(digest[offset + 2]) << 8) |
            UInt32(digest[offset + 3])
        let truncated = String(value % (digits == 6 ? 1_000_000 : 100_000_000))
        let code = String(repeating: "0", count: digits - truncated.count) + truncated
        return WatchCode(value: code, secondsRemaining: Int(remaining.rounded(.up)), fractionRemaining: remaining / Double(period))
    }

    private var secretBytes: Data? {
        let length = secret.utf8.count
        guard (2...1_024).contains(length), [0, 2, 4, 5, 7].contains(length % 8) else { return nil }
        var bytes = Data(capacity: length * 5 / 8)
        var buffer = 0
        var bits = 0

        for character in secret.utf8 {
            let value: Int
            switch character {
            case 65...90:
                value = Int(character - 65)
            case 50...55:
                value = Int(character - 50) + 26
            default:
                return nil
            }
            buffer = (buffer << 5) | value
            bits += 5
            if bits >= 8 {
                bits -= 8
                bytes.append(UInt8(buffer >> bits))
                buffer &= (1 << bits) - 1
            }
        }
        return buffer == 0 ? bytes : nil
    }
}

struct WatchCode {
    let value: String
    let secondsRemaining: Int
    let fractionRemaining: Double
}
