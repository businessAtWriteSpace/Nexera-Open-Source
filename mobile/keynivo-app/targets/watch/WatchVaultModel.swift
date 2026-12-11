import Combine
import Foundation
import WatchConnectivity
import WatchKit

@MainActor
final class WatchVaultModel: NSObject, ObservableObject, WCSessionDelegate {
    enum State {
        case loading
        case setup
        case locked
        case unavailable
        case vault([WatchAuthenticator])
    }

    @Published private(set) var state: State = .loading
    static let cloudRefreshID = "keynivo.watch.cloud.refresh"
    private nonisolated static let maximumContextBytes = 32 * 1024
    private nonisolated let storage = WatchVaultStorage()
    private var visible = false
    private var activationRequested = false
    private var activationAttempts = 0
    private var activationRetry: Task<Void, Never>?
    private var cloudRequest: WatchCloudEnrollment?
    private var lastCloudRequest: WatchCloudRefreshAnchor?
    private var scheduledCloudRefresh: Date?

    override init() {
        super.init()
        UserDefaults.standard.removeObject(forKey: "keynivoWatchSyncAuditV1")
    }

    func setVisible(_ isVisible: Bool) {
        if isVisible && !visible {
            activationAttempts = 0
            lastCloudRequest = nil
        }
        visible = isVisible
        if isVisible {
            activateSession()
            if WCSession.isSupported() { synchronizeContext(on: .default, sendHello: true) }
            refreshVisibleVault()
            considerCloudRefresh()
        } else {
            activationRetry?.cancel()
            state = .loading
        }
    }

    func finishBackgroundDelivery() async {
        guard WCSession.isSupported() else { return }
        activateSession()
        let session = WCSession.default
        let deadline = ContinuousClock.now + .seconds(8)
        // Watch Connectivity calls the delegate to deliver incoming files while this task runs.
        var settled = false
        while ContinuousClock.now < deadline {
            let drained = session.activationState == .activated && !session.hasContentPending
            if drained && settled { break }
            settled = drained
            do {
                try await Task.sleep(for: .milliseconds(100))
            } catch {
                return
            }
        }
        synchronizeContext(on: session)
    }

    func finishCloudRefresh() async {
        scheduledCloudRefresh = nil
        await refreshCloud()
        scheduleCloudRefresh()
    }

    private func considerCloudRefresh() {
        scheduleCloudRefresh()
        guard visible, cloudRequest == nil, let anchor = try? storage.cloudRefreshAnchor(),
              anchor != lastCloudRequest else { return }
        Task { await refreshCloud() }
    }

    private func refreshCloud() async {
        guard !Task.isCancelled, cloudRequest == nil, let anchor = try? storage.cloudRefreshAnchor() else { return }
        let enrollment = anchor.enrollment
        cloudRequest = enrollment
        lastCloudRequest = anchor
        defer {
            cloudRequest = nil
            if !Task.isCancelled { considerCloudRefresh() }
        }
        do {
            let result = try await WatchCloudClient.fetch(enrollment.credential)
            try Task.checkCancellation()
            switch result {
            case .vault(let vault):
                if try storage.applyCloud(vault, for: enrollment) { refreshVisibleVault() }
            case .rejected:
                if try storage.rejectCloud(enrollment) {
                    refreshVisibleVault()
                    activateSession()
                    if WCSession.isSupported() { announce(on: .default, sendHello: true) }
                }
            }
        } catch {
            // Preserve the last authenticated offline vault during a connection failure.
        }
    }

    private func scheduleCloudRefresh() {
        if let scheduledCloudRefresh, scheduledCloudRefresh > Date() { return }
        do {
            guard try storage.cloudRefreshAnchor() != nil else { return }
        } catch WatchVaultError.protectedData {
            // A locked watch may not open the vault during this wake. Try again later.
        } catch {
            return
        }
        let preferredDate = Date(timeIntervalSinceNow: 20 * 60)
        scheduledCloudRefresh = preferredDate
        WKApplication.shared().scheduleBackgroundRefresh(withPreferredDate: preferredDate,
                                                         userInfo: Self.cloudRefreshID as NSString) { [weak self] error in
            guard error != nil else { return }
            Task { @MainActor in
                if self?.scheduledCloudRefresh == preferredDate { self?.scheduledCloudRefresh = nil }
            }
        }
    }

    private func activateSession() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        guard !activationRequested, session.activationState != .activated else { return }
        activationRequested = true
        activationAttempts += 1
        session.activate()
    }

    private func retryActivation() {
        activationRequested = false
        guard visible, activationAttempts < 3 else { return }
        activationRetry?.cancel()
        activationRetry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, let self, self.visible else { return }
            self.activateSession()
        }
    }

    private func refreshVisibleVault() {
        guard visible else { return }
        do {
            if let snapshot = try storage.load(), snapshot.kind == .snapshot {
                state = .vault(snapshot.entries)
            } else {
                state = .setup
            }
        } catch WatchVaultError.protectedData {
            state = .locked
        } catch {
            state = .unavailable
        }
    }

    private nonisolated func announce(on session: WCSession, sendHello: Bool = false) {
        guard WCSession.isSupported(), session.activationState == .activated else { return }
        guard var context = try? storage.applicationContext() else {
            // Remove beta diagnostics from the queued context even while the vault is locked.
            var lastContext = session.applicationContext
            if lastContext.removeValue(forKey: "watchAudit") != nil {
                try? session.updateApplicationContext(lastContext)
            }
            return
        }
        try? session.updateApplicationContext(context)
        if sendHello && session.isReachable {
            context["keynivoWatchControl"] = 1
            session.sendMessage(context, replyHandler: { _ in }, errorHandler: nil)
        }
    }

    private nonisolated func synchronizeContext(on session: WCSession, sendHello: Bool = false) {
        guard session.activationState == .activated else { return }
        consumeContext(session.receivedApplicationContext)
        announce(on: session, sendHello: sendHello)
    }

    private nonisolated func consumeContext(_ context: [String: Any]) {
        guard context["keynivoWatchSnapshot"] as? Int == 1,
              let bytes = context["packet"] as? Data, bytes.count <= Self.maximumContextBytes else { return }
        _ = receive(bytes)
    }

    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState,
                             error: Error?) {
        if activationState == .activated {
            synchronizeContext(on: session, sendHello: true)
            Task { @MainActor in
                activationRequested = false
                activationRetry?.cancel()
                refreshVisibleVault()
            }
        } else {
            Task { @MainActor in retryActivation() }
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable { synchronizeContext(on: session, sendHello: true) }
    }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        // The transfer file is available only for the duration of the delegate callback.
        guard let size = try? file.fileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size <= WatchVaultPacket.maximumPacketSize,
              let data = try? Data(contentsOf: file.fileURL) else {
            announce(on: session)
            return
        }
        _ = receive(data)
        announce(on: session)
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        guard applicationContext["keynivoWatchSnapshot"] as? Int == 1 else { return }
        consumeContext(applicationContext)
        announce(on: session)
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any],
                             replyHandler: @escaping ([String: Any]) -> Void) {
        guard message["keynivoWatchControl"] as? Int == 1 else { replyHandler([:]); return }
        var response: [String: Any]
        do {
            response = try storage.applicationContext()
            Task { @MainActor in refreshVisibleVault() }
        } catch {
            response = [:]
        }
        response["keynivoWatchControl"] = 1
        replyHandler(response)
    }

    nonisolated func session(_ session: WCSession, didReceiveMessageData messageData: Data,
                             replyHandler: @escaping (Data) -> Void) {
        let applied = receive(messageData)
        replyHandler(applied.map { Data(String($0).utf8) } ?? Data())
        announce(on: session)
    }

    private nonisolated func receive(_ data: Data) -> UInt64? {
        guard let applied = try? storage.receive(data) else { return nil }
        Task { @MainActor in
            refreshVisibleVault()
            considerCloudRefresh()
        }
        return applied
    }
}
