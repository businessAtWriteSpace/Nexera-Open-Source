import Foundation
import WatchConnectivity

private final class WatchGrantRevocationDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

/// WatchConnectivity delegates forward activity to the main queue, where all enrollment changes are serialized.
final class WatchSyncSession: NSObject, WCSessionDelegate {
  static let shared = WatchSyncSession()

  var onStatusChange: (() -> Void)?

  private let maximumMessageBytes = 32 * 1_024
  private let retryDelays: [Double] = [2, 5, 12, 30, 60]

  private var activationRequested = false
  private var authorizedOwner: String?
  private var knownWatch: PairedWatch?
  private var outstandingProbe: UUID?
  private var retry: DispatchWorkItem?
  private var delivery: Delivery?
  private var revokingGrants = Set<String>()
  private lazy var revocationSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.waitsForConnectivity = true
    configuration.timeoutIntervalForResource = 30
    return URLSession(configuration: configuration, delegate: WatchGrantRevocationDelegate(), delegateQueue: nil)
  }()

  private struct Delivery {
    let watch: PairedWatch
    let sequence: UInt64
    var attempts = 0
  }

  private var session: WCSession? {
    WCSession.isSupported() ? .default : nil
  }

  func activate() {
    guard let session, !activationRequested else { return }
    activationRequested = true
    session.delegate = self
    session.activate()
  }

  func resume() {
    revokePendingCloudGrants()
    activate()
    guard let session, session.activationState == .activated else { return }
    sessionChanged(session, restart: true)
  }

  func status(owner: String?) throws -> [String: Any] {
    activate()
    let paired = session?.activationState == .activated && session?.isPaired == true
    let installed = paired && session?.isWatchAppInstalled == true
    let watch = session.flatMap(activeWatch)
    var result: [String: Any] = [
      "supported": session != nil,
      "paired": paired,
      "installed": installed,
      "reachable": installed && session?.isReachable == true,
      "ready": watch != nil,
      "approved": false,
      "synced": false
    ]
    guard let watch else { return result }
    result["watchId"] = watch.id
    guard let owner else { return result }
    var store = try loadStore()
    if var enrollment = store.watches[watch.id],
       enrollment.owner == owner, enrollment.publicKey == watch.publicKey {
      result["approved"] = true
      result["synced"] = isConfirmed(enrollment, by: watch)
      result["lastSentAt"] = enrollment.sentAt
      if watch.supportsCloud {
        let grantRejected = enrollment.cloudGrant.map { $0.fingerprint == watch.rejectedCloudGrant } ?? false
        if enrollment.cloudEnrollmentID == nil || grantRejected {
          try renewCloudEnrollment(&enrollment, watchID: watch.id, store: &store)
        }
        result["cloudEnrollmentId"] = enrollment.cloudEnrollmentID
        result["cloudSessionFingerprint"] = enrollment.cloudSessionFingerprint
      }
    }
    return result
  }

  func approve(owner: String, watchID: String) throws -> [String: Any] {
    try verifyOwner(owner)
    guard let session, let watch = activeWatch(in: session), watch.id == watchID else {
      throw WatchSyncError.changedWatch
    }
    var store = try loadStore()
    if let existing = store.watches[watch.id], existing.owner == owner, existing.publicKey == watch.publicKey {
      return try status(owner: owner)
    }
    store.queueCloudRevocation(store.watches[watch.id]?.cloudGrant)
    store.watches[watch.id] = WatchEnrollment(publicKey: watch.publicKey, owner: owner)
    try saveStore(store)
    revokePendingCloudGrants()
    stopDelivery()
    cancelTransfers(for: [watch.id], in: session)
    clearPublishedSnapshot(in: session)
    onStatusChange?()
    return try status(owner: owner)
  }

  func sync(owner: String, entries: [WatchAuthenticator], retry requested: Bool = false,
            cloud update: WatchCloudUpdate? = nil) throws -> Bool {
    try verifyOwner(owner)
    guard let session, let watch = activeWatch(in: session) else { return false }
    var store = try loadStore()
    guard var enrollment = store.watches[watch.id], enrollment.owner == owner,
          enrollment.publicKey == watch.publicKey else { return false }
    if let update {
      guard watch.supportsCloud, update.enrollmentID == enrollment.cloudEnrollmentID else { return false }
      try verifyOwner(update.sessionFingerprint)
      if let token = update.accessToken {
        let grant = WatchCloudGrant(origin: update.origin, accessToken: token)
        guard grant.vaultURL != nil else { throw WatchSyncError.invalidOwner }
        if enrollment.cloudGrant != grant { store.queueCloudRevocation(enrollment.cloudGrant) }
        enrollment.cloudGrant = grant
        enrollment.cloudSessionFingerprint = update.sessionFingerprint
      }
    }
    let cloud = enrollment.cloudGrant.map {
      WatchTransfer.Cloud(origin: $0.origin, accessToken: $0.accessToken, baseRevision: update?.baseRevision)
    }

    authorizedOwner = owner
    let fingerprint = try WatchTransfer.fingerprint(entries, cloud: cloud)
    if enrollment.fingerprint == fingerprint, let sequence = enrollment.sequence {
      if !requested && isConfirmed(enrollment, by: watch) { return false }
      if !isConfirmed(enrollment, by: watch), let url = try? packetURL(sequence),
         FileManager.default.fileExists(atPath: url.path) {
        deliver(sequence, to: watch, in: session, restart: requested)
        return requested
      }
    }

    let now = Date().timeIntervalSince1970 * 1_000
    try queue(WatchTransfer(kind: .snapshot, entries: entries, sentAt: now, owner: owner, cloud: cloud),
              watch: watch, enrollment: enrollment, fingerprint: fingerprint, store: &store, session: session)
    revokePendingCloudGrants()
    onStatusChange?()
    return true
  }

  func revoke(owner: String?) throws {
    if let owner { try verifyOwner(owner) }
    if owner == nil || authorizedOwner == owner { authorizedOwner = nil }
    try removeEnrollments { owner == nil || $0 == owner }
  }

  func revokeOtherOwners(owner: String) throws {
    try verifyOwner(owner)
    if authorizedOwner != owner { authorizedOwner = nil }
    try removeEnrollments { $0 != owner }
  }

  func resetCloudEnrollment(owner: String, enrollmentID: String) throws {
    guard let session, let watch = activeWatch(in: session) else { return }
    var store = try loadStore()
    guard var enrollment = store.watches[watch.id], enrollment.owner == owner,
          enrollment.publicKey == watch.publicKey, enrollment.cloudEnrollmentID == enrollmentID else { return }
    try renewCloudEnrollment(&enrollment, watchID: watch.id, store: &store)
    onStatusChange?()
  }

  private func renewCloudEnrollment(_ enrollment: inout WatchEnrollment, watchID: String,
                                    store: inout WatchEnrollmentStore) throws {
    store.queueCloudRevocation(enrollment.cloudGrant)
    enrollment.cloudEnrollmentID = UUID().uuidString.lowercased()
    enrollment.cloudGrant = nil
    enrollment.cloudSessionFingerprint = nil
    store.watches[watchID] = enrollment
    try saveStore(store)
    revokePendingCloudGrants()
  }

  private func removeEnrollments(where shouldRemove: (String) -> Bool) throws {
    guard let session else { return }
    var store = try loadStore()
    let removing = Set(store.watches.keys.filter { id in
      store.watches[id]?.owner.map(shouldRemove) == true
    })
    guard !removing.isEmpty else {
      servicePending(in: session)
      return
    }
    for id in removing {
      store.queueCloudRevocation(store.watches[id]?.cloudGrant)
      store.watches[id]?.markForRemoval()
    }
    try saveStore(store)
    revokePendingCloudGrants()
    if let outgoing = delivery, removing.contains(outgoing.watch.id) { stopDelivery() }
    cancelTransfers(for: removing, in: session)
    if let publishedID = session.applicationContext["watchId"] as? String, removing.contains(publishedID) {
      clearPublishedSnapshot(in: session)
    }
    servicePending(in: session)
    cleanupPackets(in: session)
    onStatusChange?()
  }

  private func revokePendingCloudGrants() {
    guard let grants = try? loadStore().pendingCloudRevocations else { return }
    for grant in grants {
      guard let url = grant.vaultURL, revokingGrants.insert(grant.accessToken).inserted else { continue }
      var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
      request.httpMethod = "DELETE"
      request.setValue("Bearer \(grant.accessToken)", forHTTPHeaderField: "Authorization")
      revocationSession.dataTask(with: request) { [weak self] _, response, _ in
        let status = (response as? HTTPURLResponse)?.statusCode
        DispatchQueue.main.async {
          guard let self else { return }
          self.revokingGrants.remove(grant.accessToken)
          guard status == 204 || status == 401, var store = try? self.loadStore() else { return }
          store.pendingCloudRevocations?.removeAll { $0 == grant }
          try? self.saveStore(store)
        }
      }.resume()
    }
  }

  private func verifyOwner(_ owner: String) throws {
    let bytes = owner.utf8
    guard bytes.count == 64, bytes.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
      throw WatchSyncError.invalidOwner
    }
  }

  private func canConnect(in session: WCSession) -> Bool {
    session.activationState == .activated && session.isPaired && session.isWatchAppInstalled
  }

  private func activeWatch(in session: WCSession) -> PairedWatch? {
    guard canConnect(in: session) else { return nil }
    return knownWatch ?? PairedWatch(context: session.receivedApplicationContext)
  }

  private func isConfirmed(_ enrollment: WatchEnrollment, by watch: PairedWatch) -> Bool {
    guard let sequence = enrollment.sequence else { return false }
    return enrollment.confirmedSequence == sequence || watch.appliedSequence >= sequence
  }

  private func servicePending(in session: WCSession, restart: Bool = false) {
    guard let watch = activeWatch(in: session), var store = try? loadStore(),
          let enrollment = store.watches[watch.id], enrollment.publicKey == watch.publicKey else { return }
    if let sequence = enrollment.sequence {
      if isConfirmed(enrollment, by: watch) {
        _ = confirm(sequence, from: watch, in: session)
        return
      }
      if let owner = enrollment.owner, owner != authorizedOwner { return }
      if let url = try? packetURL(sequence), FileManager.default.fileExists(atPath: url.path) {
        deliver(sequence, to: watch, in: session, restart: restart)
        return
      }
      // A version 1.0.5 transfer may still have its original randomly named source file.
      if let transfer = pendingTransfer(watchID: watch.id, sequence: sequence, in: session),
         recoverPacket(transfer.file.fileURL, sequence: sequence) {
        deliver(sequence, to: watch, in: session, restart: restart)
        return
      }
    }
    if enrollment.owner == nil {
      let now = Date().timeIntervalSince1970 * 1_000
      try? queue(WatchTransfer(kind: .revoke, entries: [], sentAt: now),
                 watch: watch, enrollment: enrollment, fingerprint: nil, store: &store, session: session)
    }
  }

  private func queue(_ message: WatchTransfer, watch: PairedWatch, enrollment: WatchEnrollment, fingerprint: Data?,
                     store: inout WatchEnrollmentStore, session: WCSession) throws {
    // Persist a new sequence and the sealed packet before sending it on any path.
    guard store.sequence < UInt64(Int64.max) - 1 else { throw WatchSyncError.storage }
    let sequence = max(store.sequence + 1, watch.appliedSequence + 1, UInt64(max(0, message.sentAt)))
    let bytes = try message.encrypted(for: watch, sequence: sequence)
    let url = try packetURL(sequence)
    try bytes.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])

    var sending = enrollment
    sending.sequence = sequence
    sending.confirmedSequence = nil
    sending.fingerprint = fingerprint
    sending.sentAt = message.sentAt
    store.sequence = sequence
    store.watches[watch.id] = sending
    do {
      try saveStore(store)
    } catch {
      try? FileManager.default.removeItem(at: url)
      throw error
    }
    stopDelivery()
    cancelTransfers(for: [watch.id], in: session)
    deliver(sequence, to: watch, in: session)
    cleanupPackets(in: session)
  }

  private func deliver(_ sequence: UInt64, to watch: PairedWatch, in session: WCSession, restart: Bool = false) {
    if restart || delivery?.sequence != sequence || delivery?.watch.id != watch.id ||
        delivery?.watch.publicKey != watch.publicKey {
      stopDelivery()
      delivery = Delivery(watch: watch, sequence: sequence)
    }
    if delivery?.attempts == 0 { attemptDelivery(in: session) }
  }

  private func attemptDelivery(in session: WCSession) {
    retry = nil
    guard var sending = delivery,
          let active = activeWatch(in: session), active.id == sending.watch.id, active.publicKey == sending.watch.publicKey,
          let store = try? loadStore(), let enrollment = store.watches[active.id], enrollment.publicKey == active.publicKey,
          enrollment.sequence == sending.sequence,
          enrollment.owner == nil || enrollment.owner == authorizedOwner else {
      stopDelivery()
      return
    }
    let sequence = sending.sequence
    if isConfirmed(enrollment, by: active) {
      _ = confirm(sequence, from: active, in: session)
      stopDelivery()
      return
    }
    if sending.attempts > retryDelays.count { return }
    guard let url = try? packetURL(sequence), FileManager.default.fileExists(atPath: url.path) else {
      stopDelivery()
      onStatusChange?()
      return
    }

    let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize
    if pendingTransfer(watchID: active.id, sequence: sequence, in: session) == nil {
      session.transferFile(url, metadata: ["keynivoWatchId": active.id, "keynivoSequence": String(sequence)])
    }
    if let size, size <= maximumMessageBytes,
       let bytes = try? Data(contentsOf: url), bytes.count <= maximumMessageBytes {
      publish(bytes, to: active, in: session)
      sendImmediately(bytes, sequence: sequence, to: active, in: session)
    } else {
      clearPublishedSnapshot(in: session)
    }
    sending.attempts += 1
    delivery = sending
    if sending.attempts <= retryDelays.count {
      let work = DispatchWorkItem { [weak self] in self?.attemptDelivery(in: session) }
      retry = work
      let delay = retryDelays[sending.attempts - 1]
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }
  }

  private func stopDelivery() {
    retry?.cancel()
    retry = nil
    delivery = nil
  }

  private func publish(_ bytes: Data, to watch: PairedWatch, in session: WCSession) {
    try? session.updateApplicationContext([
      "keynivoWatchSnapshot": 1, "packet": bytes, "watchId": watch.id
    ])
  }

  private func clearPublishedSnapshot(in session: WCSession) {
    guard session.activationState == .activated, session.applicationContext["keynivoWatchSnapshot"] != nil else { return }
    try? session.updateApplicationContext([:])
  }

  private func sendImmediately(_ bytes: Data, sequence: UInt64, to watch: PairedWatch, in session: WCSession) {
    guard session.isReachable else { return }
    session.sendMessageData(bytes, replyHandler: { [weak self] response in
      DispatchQueue.main.async {
        guard let self, response == Data(String(sequence).utf8) else { return }
        if self.confirm(sequence, from: watch, in: session) {
          self.onStatusChange?()
        }
      }
    }, errorHandler: nil)
  }

  private func confirm(_ sequence: UInt64, from watch: PairedWatch, in session: WCSession) -> Bool {
    guard let active = activeWatch(in: session), active.id == watch.id, active.publicKey == watch.publicKey,
          var store = try? loadStore(), var enrollment = store.watches[watch.id],
          enrollment.publicKey == watch.publicKey, enrollment.sequence == sequence else { return false }
    guard enrollment.confirmedSequence != sequence else { return false }
    if enrollment.owner == nil {
      store.watches.removeValue(forKey: watch.id)
    } else {
      enrollment.confirmedSequence = sequence
      store.watches[watch.id] = enrollment
    }
    guard (try? saveStore(store)) != nil else { return false }
    if delivery?.sequence == sequence { stopDelivery() }
    pendingTransfer(watchID: watch.id, sequence: sequence, in: session)?.cancel()
    cleanupPackets(in: session)
    return true
  }

  private func pendingTransfer(watchID: String, sequence: UInt64, in session: WCSession) -> WCSessionFileTransfer? {
    session.outstandingFileTransfers.first {
      $0.file.metadata?["keynivoWatchId"] as? String == watchID &&
        $0.file.metadata?["keynivoSequence"] as? String == String(sequence)
    }
  }

  private func cancelTransfers(for watchIDs: Set<String>, in session: WCSession) {
    for transfer in session.outstandingFileTransfers {
      if let id = transfer.file.metadata?["keynivoWatchId"] as? String, watchIDs.contains(id) {
        transfer.cancel()
      }
    }
  }

  private func transferDirectory() throws -> URL {
    var folder = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: true).appendingPathComponent("KeynivoWatchTransfers")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    return folder
  }

  private func packetURL(_ sequence: UInt64) throws -> URL {
    try transferDirectory().appendingPathComponent("\(sequence).json")
  }

  private func recoverPacket(_ source: URL, sequence: UInt64) -> Bool {
    do {
      let destination = try packetURL(sequence)
      if FileManager.default.fileExists(atPath: destination.path) { return true }
      guard source != destination else { return false }
      try FileManager.default.copyItem(at: source, to: destination)
      return true
    } catch {
      return false
    }
  }

  private func cleanupPackets(in session: WCSession) {
    guard let store = try? loadStore(), let folder = try? transferDirectory(),
          let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return }
    var keep = Set(session.outstandingFileTransfers.map { $0.file.fileURL.lastPathComponent })
    for enrollment in store.watches.values {
      if let sequence = enrollment.sequence, enrollment.confirmedSequence != sequence { keep.insert("\(sequence).json") }
    }
    for file in files where !keep.contains(file.lastPathComponent) {
      try? FileManager.default.removeItem(at: file)
    }
  }

  private func loadStore() throws -> WatchEnrollmentStore {
    do {
      return try WatchEnrollmentStore.load()
    } catch {
      throw WatchSyncError.storage
    }
  }

  private func saveStore(_ store: WatchEnrollmentStore) throws {
    do {
      try store.save()
    } catch {
      throw WatchSyncError.storage
    }
  }

  private func probe(in session: WCSession) {
    guard canConnect(in: session), session.isReachable, outstandingProbe == nil else { return }
    let request = UUID()
    let watchBeforeProbe = activeWatch(in: session)
    let confirmedAtProbe = watchBeforeProbe.flatMap { watch in
      (try? loadStore().watches[watch.id]).flatMap { $0.publicKey == watch.publicKey ? $0.confirmedSequence : nil }
    }
    outstandingProbe = request
    session.sendMessage(["keynivoWatchControl": 1], replyHandler: { [weak self] context in
      DispatchQueue.main.async {
        guard let self, self.outstandingProbe == request else { return }
        self.outstandingProbe = nil
        if let watch = PairedWatch(context: context), self.canConnect(in: session) {
          let previous = self.activeWatch(in: session)
          self.knownWatch = watch
          if watchBeforeProbe?.id == watch.id, watchBeforeProbe?.publicKey == watch.publicKey,
             let sequence = confirmedAtProbe, context["appliedSequence"] is String, watch.appliedSequence < sequence {
            self.invalidateConfirmation(sequence, watch: watch)
          }
          self.servicePending(in: session, restart: previous?.id != watch.id)
          self.onStatusChange?()
        }
      }
    }, errorHandler: { [weak self] _ in
      DispatchQueue.main.async {
        guard let self, self.outstandingProbe == request else { return }
        self.outstandingProbe = nil
      }
    })
    DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
      guard let self, self.outstandingProbe == request else { return }
      self.outstandingProbe = nil
    }
  }

  private func invalidateConfirmation(_ sequence: UInt64, watch: PairedWatch) {
    guard var store = try? loadStore(), var enrollment = store.watches[watch.id],
          enrollment.publicKey == watch.publicKey, enrollment.sequence == sequence,
          enrollment.confirmedSequence == sequence else { return }
    enrollment.confirmedSequence = nil
    store.watches[watch.id] = enrollment
    try? saveStore(store)
  }

  private func sessionChanged(_ session: WCSession, restart: Bool = false) {
    if !canConnect(in: session) {
      knownWatch = nil
      outstandingProbe = nil
      stopDelivery()
    }
    servicePending(in: session, restart: restart)
    probe(in: session)
    onStatusChange?()
  }

  func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    DispatchQueue.main.async {
      self.activationRequested = error == nil && activationState == .activated
      if activationState == .activated {
        self.cleanupPackets(in: session)
      }
      self.sessionChanged(session, restart: true)
    }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {
    DispatchQueue.main.async {
      self.knownWatch = nil
      self.outstandingProbe = nil
      self.stopDelivery()
      self.sessionChanged(session)
    }
  }

  func sessionDidDeactivate(_ session: WCSession) {
    DispatchQueue.main.async {
      self.knownWatch = nil
      self.outstandingProbe = nil
      self.stopDelivery()
      self.activationRequested = false
      self.activate()
      self.sessionChanged(session)
    }
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    DispatchQueue.main.async {
      self.knownWatch = nil
      self.outstandingProbe = nil
      self.stopDelivery()
      self.sessionChanged(session, restart: true)
    }
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    DispatchQueue.main.async {
      self.sessionChanged(session, restart: session.isReachable)
    }
  }

  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    DispatchQueue.main.async {
      self.receiveWatchContext(applicationContext, in: session)
    }
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any],
               replyHandler: @escaping ([String: Any]) -> Void) {
    DispatchQueue.main.async {
      guard message["keynivoWatchControl"] as? Int == 1,
            PairedWatch(context: message) != nil, self.canConnect(in: session) else {
        replyHandler([:])
        return
      }
      self.receiveWatchContext(message, in: session)
      replyHandler(["accepted": true])
    }
  }

  private func receiveWatchContext(_ context: [String: Any], in session: WCSession) {
    let previous = activeWatch(in: session)
    let watch = PairedWatch(context: context)
    if let watch, canConnect(in: session) {
      // A background context can lag a newer live receipt for the same Watch.
      if previous?.id != watch.id || previous?.publicKey != watch.publicKey ||
          (previous?.appliedSequence ?? 0) <= watch.appliedSequence {
        knownWatch = watch
      }
    }
    servicePending(in: session, restart: previous?.id != activeWatch(in: session)?.id)
    onStatusChange?()
  }

  func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
    DispatchQueue.main.async {
      guard let watchID = fileTransfer.file.metadata?["keynivoWatchId"] as? String,
            let sequenceText = fileTransfer.file.metadata?["keynivoSequence"] as? String,
            let sequence = UInt64(sequenceText) else { return }
      if let enrollment = try? self.loadStore().watches[watchID], enrollment.sequence == sequence,
         enrollment.confirmedSequence != sequence {
        _ = self.recoverPacket(fileTransfer.file.fileURL, sequence: sequence)
      }
      self.servicePending(in: session)
      self.cleanupPackets(in: session)
    }
  }
}
