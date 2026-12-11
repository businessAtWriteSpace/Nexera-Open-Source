import CryptoKit
import Foundation

enum WatchSyncError: LocalizedError {
  case changedWatch
  case invalidOwner
  case invalidEntries
  case storage

  var errorDescription: String? {
    switch self {
    case .changedWatch: return "Open Keynivo on the paired Apple Watch and try again."
    case .invalidOwner: return "Sign in to Keynivo to sync with Apple Watch."
    case .invalidEntries: return "Keynivo could not prepare this vault for Apple Watch."
    case .storage: return "Keynivo could not save the Apple Watch sync settings. Try again."
    }
  }
}

struct WatchAuthenticator: Codable {
  let id: String
  let issuer: String
  let account: String
  let secret: String
  let algorithm: String
  let digits: Int
  let period: Int

  var valid: Bool {
    id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } &&
      issuer.utf16.count <= 120 && !account.isEmpty && account.utf16.count <= 120 &&
      (issuer + account).utf16.allSatisfy { $0 >= 32 && $0 != 127 } &&
      secret.utf8.count <= 1_024 && !secret.isEmpty &&
      secret.utf8.allSatisfy { (65...90).contains($0) || (50...55).contains($0) } &&
      ["SHA1", "SHA256", "SHA512"].contains(algorithm) &&
      (digits == 6 || digits == 8) && (1...86_400).contains(period)
  }
}

struct PairedWatch: Equatable {
  let id: String
  let publicKey: Data
  let appliedSequence: UInt64
  let supportsCloud: Bool
  let rejectedCloudGrant: String?

  init?(context: [String: Any]) {
    guard context["keynivoWatch"] as? Int == 1,
          let id = context["watchId"] as? String,
          UUID(uuidString: id)?.uuidString.lowercased() == id,
          let publicKey = context["publicKey"] as? Data,
          (try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: publicKey)) != nil else { return nil }
    self.id = id
    self.publicKey = publicKey
    let sequence = (context["appliedSequence"] as? String).flatMap(UInt64.init) ?? 0
    appliedSequence = sequence < UInt64(Int64.max) ? sequence : 0
    supportsCloud = context["cloudProtocol"] as? Int == 1
    rejectedCloudGrant = context["rejectedCloudGrant"] as? String
  }
}

struct WatchCloudGrant: Codable, Equatable {
  let origin: String
  let accessToken: String

  var fingerprint: String {
    SHA256.hash(data: Data(accessToken.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  var vaultURL: URL? {
    guard var components = URLComponents(string: origin), components.scheme == "https",
          let host = components.host, !host.isEmpty, components.user == nil, components.password == nil,
          components.path.isEmpty, components.query == nil, components.fragment == nil,
          accessToken.utf8.count == 47,
          accessToken.range(of: #"^kw1\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$"#, options: .regularExpression) != nil
    else { return nil }
    components.path = "/public/api/v1/keynivo/account/watch/vault"
    return components.url
  }
}

struct WatchCloudUpdate {
  let enrollmentID: String
  let sessionFingerprint: String
  let origin: String
  let accessToken: String?
  let baseRevision: Int?
}

struct WatchTransfer: Encodable {
  enum Kind: String, Encodable {
    case snapshot
    case revoke
  }

  private struct Envelope: Encodable {
    let version = 1
    let watchId: String
    let sequence: String
    let ephemeralPublicKey: Data
    let sealedBox: Data
  }

  struct Cloud: Encodable {
    let origin: String
    let accessToken: String
    let baseRevision: Int?
  }

  let kind: Kind
  let entries: [WatchAuthenticator]
  let sentAt: Double
  var owner: String? = nil
  var cloud: Cloud? = nil

  func encrypted(for watch: PairedWatch, sequence: UInt64) throws -> Data {
    let privateKey = Curve25519.KeyAgreement.PrivateKey()
    let watchKey = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: watch.publicKey)
    let sharedSecret = try privateKey.sharedSecretFromKeyAgreement(with: watchKey)
    let associatedData = Data("v1:\(watch.id):\(sequence)".utf8)
    let key = sharedSecret.hkdfDerivedSymmetricKey(
      using: SHA256.self,
      salt: Data("KeynivoWatch.v1".utf8),
      sharedInfo: associatedData,
      outputByteCount: 32
    )
    let payload = try JSONEncoder().encode(self)
    guard payload.count <= 1_048_576 else { throw WatchSyncError.invalidEntries }
    let sealed = try AES.GCM.seal(payload, using: key, authenticating: associatedData)
    guard let combined = sealed.combined else { throw WatchSyncError.storage }
    return try JSONEncoder().encode(Envelope(
      watchId: watch.id,
      sequence: String(sequence),
      ephemeralPublicKey: privateKey.publicKey.rawRepresentation,
      sealedBox: combined
    ))
  }

  static func fingerprint(_ entries: [WatchAuthenticator], cloud: Cloud?) throws -> Data {
    guard entries.count <= 500, entries.allSatisfy(\.valid),
          Set(entries.map(\.id)).count == entries.count else { throw WatchSyncError.invalidEntries }
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    struct Content: Encodable {
      let entries: [WatchAuthenticator]
      let cloud: Cloud?
    }
    return Data(SHA256.hash(data: try encoder.encode(Content(entries: entries, cloud: cloud))))
  }
}
