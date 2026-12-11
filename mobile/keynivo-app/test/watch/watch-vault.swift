import CryptoKit
import Foundation

@main
enum WatchVaultTest {
    static func main() throws {
        try verifyCodes()
        try verifyPackets()
        print("Watch vault and RFC 6238 vectors passed.")
    }

    static func verifyCodes() throws {
        let times: [TimeInterval] = [59, 1_111_111_109, 1_111_111_111, 1_234_567_890, 2_000_000_000, 20_000_000_000]
        let vectors = [
            ("SHA1", 20, ["94287082", "07081804", "14050471", "89005924", "69279037", "65353130"]),
            ("SHA256", 32, ["46119246", "68084774", "67062674", "91819424", "90698825", "77737706"]),
            ("SHA512", 64, ["90693936", "25091201", "99943326", "93441116", "38618901", "47863826"])
        ]
        for (algorithm, length, expected) in vectors {
            let key = String(String(repeating: "1234567890", count: 7).prefix(length))
            let secret = base32(Data(key.utf8))
            let entry = try decodeEntry(fixture(algorithm: algorithm, secret: secret, digits: 8))
            precondition(entry.isValid)
            let dates = times.map(Date.init(timeIntervalSince1970:))
            let codes = dates.map { entry.code(at: $0)?.value }
            precondition(codes == expected.map(Optional.some), "RFC 6238 \(algorithm)")
        }

        let entry = try decodeEntry(fixture(period: 60))
        let nearRollover = entry.code(at: Date(timeIntervalSince1970: 119.9))
        precondition(nearRollover?.value == "287082" && nearRollover?.secondsRemaining == 1)
        let rollover = entry.code(at: Date(timeIntervalSince1970: 120))
        precondition(rollover?.secondsRemaining == 60 && rollover?.fractionRemaining == 1)
        let invalid = try decodeEntry(fixture(secret: "MZ"))
        precondition(!invalid.isValid, "Base32 padding bits must be canonical")
    }

    static func verifyPackets() throws {
        let receiver = Curve25519.KeyAgreement.PrivateKey()
        let otherWatch = Curve25519.KeyAgreement.PrivateKey()
        let id = "12345678-1234-1234-1234-123456789012"

        let payload = try JSONSerialization.data(withJSONObject: [
            "kind": "snapshot", "sentAt": 59_000, "entries": [fixture()]
        ])
        var envelope = try seal(payload, for: receiver.publicKey, watchId: id, sequence: "12")
        let data = try JSONSerialization.data(withJSONObject: envelope)
        let decoded = try WatchVaultPacket.decode(data)
        let vault = try decoded.open(watchId: id, privateKey: receiver)
        precondition(decoded.sequenceNumber == 12)
        precondition(vault.kind == .snapshot && vault.entries.first?.account == "Demo")

        requireFailure("Different Watch cannot open the snapshot") {
            _ = try decoded.open(watchId: id, privateKey: otherWatch)
        }
        envelope["sequence"] = "13"
        let modified = try JSONSerialization.data(withJSONObject: envelope)
        requireFailure("Sequence is authenticated") {
            _ = try WatchVaultPacket.decode(modified).open(watchId: id, privateKey: receiver)
        }

        let tombstone = try JSONSerialization.data(withJSONObject: ["kind": "revoke", "sentAt": 60_000, "entries": [] as [String]])
        let revoked = try JSONSerialization.data(withJSONObject: seal(tombstone, for: receiver.publicKey, watchId: id, sequence: "14"))
        let cleared = try WatchVaultPacket.decode(revoked).open(watchId: id, privateKey: receiver)
        precondition(cleared.kind == .revoke && cleared.entries.isEmpty)
    }

    static func requireFailure(_ message: String, _ operation: () throws -> Void) {
        do {
            try operation()
        } catch {
            return
        }
        preconditionFailure(message)
    }

    static func seal(_ plaintext: Data, for receiver: Curve25519.KeyAgreement.PublicKey,
                     watchId: String, sequence: String) throws -> [String: Any] {
        let sender = Curve25519.KeyAgreement.PrivateKey()
        let binding = Data("v1:\(watchId):\(sequence)".utf8)
        let agreement = try sender.sharedSecretFromKeyAgreement(with: receiver)
        let key = agreement.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data("KeynivoWatch.v1".utf8),
                                                  sharedInfo: binding, outputByteCount: 32)
        let box = try AES.GCM.seal(plaintext, using: key, authenticating: binding)
        return [
            "version": 1, "watchId": watchId, "sequence": sequence,
            "ephemeralPublicKey": sender.publicKey.rawRepresentation.base64EncodedString(),
            "sealedBox": box.combined!.base64EncodedString()
        ]
    }

    static func fixture(algorithm: String = "SHA1", secret: String = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
                        digits: Int = 6, period: Int = 30) -> [String: Any] {
        ["id": String(repeating: "1", count: 32), "issuer": "Keynivo", "account": "Demo", "secret": secret,
         "algorithm": algorithm, "digits": digits, "period": period]
    }

    static func decodeEntry(_ data: [String: Any]) throws -> WatchAuthenticator {
        try JSONDecoder().decode(WatchAuthenticator.self, from: JSONSerialization.data(withJSONObject: data))
    }

    static func base32(_ data: Data) -> String {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        var output = ""
        var next = 0
        var bits = 0
        for byte in data {
            next = (next << 8) | Int(byte)
            bits += 8
            while bits >= 5 {
                bits -= 5
                output.append(alphabet[(next >> bits) & 31])
            }
            next &= (1 << bits) - 1
        }
        if bits > 0 { output.append(alphabet[next << (5 - bits)]) }
        return output
    }
}
