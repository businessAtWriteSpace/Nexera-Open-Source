import Foundation
import Security

struct WatchEnrollment: Codable {
  let publicKey: Data
  var owner: String?
  var sequence: UInt64?
  var confirmedSequence: UInt64?
  var fingerprint: Data?
  var sentAt: Double?
  var cloudEnrollmentID: String?
  var cloudSessionFingerprint: String?
  var cloudGrant: WatchCloudGrant?

  mutating func markForRemoval() {
    owner = nil
    sequence = nil
    confirmedSequence = nil
    fingerprint = nil
    sentAt = nil
    cloudEnrollmentID = nil
    cloudSessionFingerprint = nil
    cloudGrant = nil
  }
}

struct WatchEnrollmentStore: Codable {
  var sequence: UInt64 = 0
  var watches: [String: WatchEnrollment] = [:]
  var pendingCloudRevocations: [WatchCloudGrant]?

  mutating func queueCloudRevocation(_ grant: WatchCloudGrant?) {
    guard let grant, pendingCloudRevocations?.contains(grant) != true else { return }
    pendingCloudRevocations = (pendingCloudRevocations ?? []) + [grant]
  }

  private static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "org.example.keynivo.watch",
    kSecAttrAccount as String: "enrollments-v1"
  ]

  static func load() throws -> WatchEnrollmentStore {
    var query = Self.query
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let result = SecItemCopyMatching(query as CFDictionary, &item)
    if result == errSecItemNotFound { return WatchEnrollmentStore() }
    guard result == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(result)) }
    guard let bytes = item as? Data,
          let store = try? JSONDecoder().decode(Self.self, from: bytes) else { throw WatchSyncError.storage }
    return store
  }

  func save() throws {
    let query = Self.query
    let bytes = try JSONEncoder().encode(self)
    let hasCloudGrants = pendingCloudRevocations?.isEmpty == false || watches.values.contains { $0.cloudGrant != nil }
    let accessibility = hasCloudGrants ? kSecAttrAccessibleWhenUnlockedThisDeviceOnly : kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let changes: [String: Any] = [kSecValueData as String: bytes, kSecAttrAccessible as String: accessibility]
    var result = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    if result == errSecItemNotFound {
      var item = query
      item[kSecValueData as String] = bytes
      item[kSecAttrAccessible as String] = accessibility
      result = SecItemAdd(item as CFDictionary, nil)
    }
    guard result == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(result)) }
  }
}
