import ExpoModulesCore
import UIKit

private struct WatchAuthenticatorRecord: Record {
  @Field var id: String
  @Field var issuer: String
  @Field var account: String
  @Field var secret: String
  @Field var algorithm: String
  @Field var digits: Int
  @Field var period: Int

  var authenticator: WatchAuthenticator {
    WatchAuthenticator(id: id, issuer: issuer, account: account, secret: secret,
                       algorithm: algorithm, digits: digits, period: period)
  }
}

private struct WatchCloudRecord: Record {
  @Field var enrollmentId: String
  @Field var sessionFingerprint: String
  @Field var origin: String
  @Field var accessToken: String?
  @Field var baseRevision: Int?

  var update: WatchCloudUpdate {
    WatchCloudUpdate(enrollmentID: enrollmentId, sessionFingerprint: sessionFingerprint,
                     origin: origin, accessToken: accessToken, baseRevision: baseRevision)
  }
}

public final class KeynivoWatchModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KeynivoWatch")
    Events("onWatchStatusChange")

    OnStartObserving { [weak self] in
      DispatchQueue.main.async {
        WatchSyncSession.shared.onStatusChange = { [weak self] in self?.sendEvent("onWatchStatusChange") }
        WatchSyncSession.shared.activate()
      }
    }

    OnStopObserving {
      DispatchQueue.main.async { WatchSyncSession.shared.onStatusChange = nil }
    }

    AsyncFunction("getStatus") { (owner: String?) in
      try WatchSyncSession.shared.status(owner: owner)
    }.runOnQueue(.main)

    AsyncFunction("approve") { (owner: String, watchID: String) in
      try WatchSyncSession.shared.approve(owner: owner, watchID: watchID)
    }.runOnQueue(.main)

    AsyncFunction("sync") { (owner: String, entries: [WatchAuthenticatorRecord], retry: Bool?) in
      try WatchSyncSession.shared.sync(owner: owner, entries: entries.map(\.authenticator), retry: retry ?? false)
    }.runOnQueue(.main)

    AsyncFunction("syncWithCloud") { (owner: String, entries: [WatchAuthenticatorRecord],
                                      retry: Bool, cloud: WatchCloudRecord) in
      try WatchSyncSession.shared.sync(owner: owner, entries: entries.map(\.authenticator), retry: retry, cloud: cloud.update)
    }.runOnQueue(.main)

    AsyncFunction("resetCloudEnrollment") { (owner: String, enrollmentID: String) in
      try WatchSyncSession.shared.resetCloudEnrollment(owner: owner, enrollmentID: enrollmentID)
    }.runOnQueue(.main)

    AsyncFunction("revoke") { (owner: String?) in
      try WatchSyncSession.shared.revoke(owner: owner)
    }.runOnQueue(.main)

    AsyncFunction("revokeOtherOwners") { (owner: String) in
      try WatchSyncSession.shared.revokeOtherOwners(owner: owner)
    }.runOnQueue(.main)
  }
}

public final class KeynivoWatchAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication,
                          didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    WatchSyncSession.shared.activate()
    return true
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    if let cache = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
      try? FileManager.default.removeItem(at: cache.appendingPathComponent("keynivo-watch-diagnostics-v1.json"))
    }
    WatchSyncSession.shared.resume()
  }
}
