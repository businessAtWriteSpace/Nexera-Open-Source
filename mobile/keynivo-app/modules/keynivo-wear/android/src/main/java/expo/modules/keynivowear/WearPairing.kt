package expo.modules.keynivowear

import android.content.Context
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

internal object WearPairing {
  private const val PREFIX = "/keynivo/wear/v1/pair/"
  private const val REQUEST = "${PREFIX}request"
  private const val GRANT = "${PREFIX}grant"
  private const val ACK = "${PREFIX}ack"
  private const val REVOKE = "${PREFIX}revoke"
  private const val VAULT_KEY = "${PREFIX}vault-key"
  private const val REQUEST_LIFETIME = 5 * 60_000L
  private const val REVOKE_LIFETIME = 30 * 24 * 60 * 60_000L
  private val enrollmentPattern = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
  private val codePattern = Regex("[0-9]{6}")
  private val ownerPattern = Regex("[a-f0-9]{64}")
  private val tokenPattern = Regex("kw1\\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]")
  val listeners = CopyOnWriteArraySet<() -> Unit>()

  fun getStatus(context: Context, owner: String): Map<String, Any> {
    val supported = GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS
    val grants = WearPairingStore.read(context) { state -> state.grants.values.filter { it.owner == owner } }
    return mapOf("supported" to supported, "paired" to grants.count { it.confirmed },
      "awaitingWatch" to grants.count { !it.confirmed })
  }

  fun claim(context: Context, owner: String, code: String): String? {
    require(ownerPattern.matches(owner) && codePattern.matches(code))
    return WearPairingStore.change(context) { state ->
      state.trimExpiredRequests()
      val request = state.requests.values.singleOrNull { it.code == code && (it.owner == null || it.owner == owner) }
        ?: return@change null
      state.requests[request.enrollmentId] = request.copy(owner = owner)
      request.enrollmentId
    }
  }

  fun approve(context: Context, owner: String, enrollmentId: String, origin: String, token: String): Boolean {
    require(ownerPattern.matches(owner) && enrollmentPattern.matches(enrollmentId))
    checkGrant(origin, token)
    val grant = WearPairingStore.change(context) { state ->
      state.trimExpiredRequests()
      val existing = state.grants[enrollmentId]
      if (existing?.owner == owner && existing.accessToken == token) return@change existing
      val request = state.requests[enrollmentId]?.takeIf { it.owner == owner } ?: return@change null
      val result = WearGrant(enrollmentId, request.nodeId, owner, request.code, origin, token,
        snapshotKey = WearVaultSnapshots.newKey())
      state.grants.values.filter { it.nodeId == request.nodeId && it.enrollmentId != enrollmentId }
        .forEach { state.queueRevocation(it) }
      state.requests.remove(enrollmentId)
      state.grants[enrollmentId] = result
      result
    } ?: return false
    scheduleRevocations(context)
    // A transient connection failure leaves the approval available for retry.
    trySendGrant(context, grant)
    changed()
    return true
  }

  fun retry(context: Context, owner: String) {
    val grants = WearPairingStore.read(context) { state -> state.grants.values.filter { it.owner == owner && !it.confirmed } }
    grants.forEach { trySendGrant(context, it) }
  }

  fun syncVault(context: Context, owner: String, entriesJson: String, baseRevision: Double?) {
    require(ownerPattern.matches(owner))
    WearVaultSnapshots.sync(context, owner, entriesJson, baseRevision)
  }

  fun discard(context: Context, enrollmentId: String, origin: String, token: String) {
    require(enrollmentPattern.matches(enrollmentId))
    checkGrant(origin, token)
    WearPairingStore.change(context) { state ->
      // A previous attempt may already have persisted this idempotently issued grant.
      if (state.grants[enrollmentId]?.accessToken == token || state.revocations.containsKey(enrollmentId)) return@change
      state.requests.remove(enrollmentId)
      state.revocations[enrollmentId] = WearRevocation(enrollmentId, null, origin, token, 0, snapshotRemoved = true)
    }
    scheduleRevocations(context)
  }

  fun revoke(context: Context, remove: (String) -> Boolean) {
    WearPairingStore.change(context) { state ->
      state.requests.values.removeAll { it.owner?.let(remove) == true }
      state.grants.values.filter { remove(it.owner) }.forEach { state.queueRevocation(it) }
    }
    scheduleRevocations(context)
    changed()
  }

  fun receive(context: Context, event: MessageEvent) {
    if (event.data.size !in 1..1024) return
    val payload = JSONObject(event.data.decodeToString())
    val enrollmentId = payload.opt("enrollmentId") as? String ?: return
    if (!enrollmentPattern.matches(enrollmentId)) return
    val nodeId = event.sourceNodeId
    when (event.path) {
      REQUEST -> {
        val code = payload.opt("verificationCode") as? String ?: return
        if (codePattern.matches(code)) receiveRequest(context, enrollmentId, nodeId, code)
      }
      ACK -> {
        val acknowledged = WearPairingStore.change(context) { state ->
          val grant = state.grants[enrollmentId]?.takeIf { it.nodeId == nodeId && !it.confirmed }
            ?: return@change false
          state.grants[enrollmentId] = grant.copy(confirmed = true)
          true
        }
        if (acknowledged) changed()
      }
      VAULT_KEY -> {
        val grant = WearPairingStore.change(context) { state ->
          val current = state.grants[enrollmentId]?.takeIf { it.nodeId == nodeId } ?: return@change null
          if (current.snapshotKey != null) current else current.copy(snapshotKey = WearVaultSnapshots.newKey())
            .also { state.grants[enrollmentId] = it }
        } ?: return
        trySendGrant(context, grant)
        changed()
      }
      REVOKE -> {
        WearPairingStore.change(context) { state ->
          if (state.requests[enrollmentId]?.nodeId == nodeId) state.requests.remove(enrollmentId)
          state.grants[enrollmentId]?.takeIf { it.nodeId == nodeId }?.let { state.queueRevocation(it, notify = false) }
          val revocation = state.revocations[enrollmentId]
          if (revocation?.nodeId == nodeId) state.revocations[enrollmentId] = revocation.copy(nodeId = null)
        }
        scheduleRevocations(context)
        changed()
      }
    }
  }

  private fun receiveRequest(context: Context, enrollmentId: String, nodeId: String, code: String) {
    val resend = WearPairingStore.change(context) { state ->
      state.trimExpiredRequests()
      if (state.revocations.containsKey(enrollmentId)) return@change null
      val existing = state.grants[enrollmentId]
      if (existing != null) return@change existing.takeIf { it.nodeId == nodeId && it.code == code }
      if (state.requests.containsKey(enrollmentId)) return@change null
      state.requests.values.removeAll { it.nodeId == nodeId }
      if (state.requests.size < 16) {
        state.requests[enrollmentId] = WearRequest(enrollmentId, nodeId, code, System.currentTimeMillis() + REQUEST_LIFETIME)
      }
      null
    }
    if (resend != null) trySendGrant(context, resend)
  }

  private fun WearPairingState.queueRevocation(grant: WearGrant, notify: Boolean = true) {
    grants.remove(grant.enrollmentId)
    revocations[grant.enrollmentId] = WearRevocation(grant.enrollmentId, grant.nodeId.takeIf { notify }, grant.origin,
      grant.accessToken, System.currentTimeMillis() + REVOKE_LIFETIME)
  }

  internal fun trySendGrant(context: Context, grant: WearGrant) {
    val current = WearPairingStore.read(context) { it.grants[grant.enrollmentId] }
      ?.takeIf { it.accessToken == grant.accessToken } ?: return
    val payload = JSONObject().put("enrollmentId", current.enrollmentId).put("origin", current.origin)
      .put("accessToken", current.accessToken).put("snapshotKey", current.snapshotKey)
    runCatching { send(context, current.nodeId, GRANT, payload) }
  }

  private fun changed() = listeners.forEach { it() }

  private fun checkGrant(origin: String, token: String) {
    require(tokenPattern.matches(token))
    vaultUrl(origin)
  }

  private fun vaultUrl(origin: String): URI {
    val uri = URI(origin)
    require(uri.scheme == "https" && !uri.host.isNullOrEmpty() && uri.rawUserInfo == null &&
      uri.rawPath.isEmpty() && uri.rawQuery == null && uri.rawFragment == null && (uri.port == -1 || uri.port in 1..65535))
    return uri.resolve("/public/api/v1/keynivo/account/watch/vault")
  }

  private fun send(context: Context, nodeId: String, path: String, payload: JSONObject) {
    Tasks.await(Wearable.getMessageClient(context).sendMessage(nodeId, path, payload.toString().toByteArray()),
      10, TimeUnit.SECONDS)
  }

  fun scheduleRevocations(context: Context) {
    if (WearPairingStore.read(context) { it.revocations.isEmpty() }) return
    WorkManager.getInstance(context).enqueueUniqueWork("keynivo-wear-revoke", ExistingWorkPolicy.REPLACE,
      OneTimeWorkRequestBuilder<WearRevokeWorker>().build())
  }

  fun finishRevocations(context: Context): Boolean {
    val toRevoke = WearPairingStore.read(context) { it.revocations.values.toList() }
    for (record in toRevoke) {
      val notification = JSONObject().put("enrollmentId", record.enrollmentId)
      val notified = record.nodeId == null || record.notifyUntil <= System.currentTimeMillis() ||
        runCatching { send(context, record.nodeId, REVOKE, notification) }.isSuccess
      val removed = record.accessToken == null || runCatching { deleteGrant(record.origin, record.accessToken) }.getOrDefault(false)
      val snapshotRemoved = record.snapshotRemoved || runCatching { WearVaultSnapshots.remove(context, record.enrollmentId) }.isSuccess
      WearPairingStore.change(context) { state ->
        if (state.revocations[record.enrollmentId] != record) return@change
        if (notified && removed && snapshotRemoved) {
          state.revocations.remove(record.enrollmentId)
        } else {
          state.revocations[record.enrollmentId] = record.copy(nodeId = record.nodeId.takeUnless { notified },
            accessToken = record.accessToken.takeUnless { removed }, snapshotRemoved = snapshotRemoved)
        }
      }
    }
    return WearPairingStore.read(context) { it.revocations.isEmpty() }
  }

  private fun deleteGrant(origin: String, token: String): Boolean {
    val connection = (vaultUrl(origin).toURL().openConnection() as HttpsURLConnection).apply {
      requestMethod = "DELETE"
      instanceFollowRedirects = false
      connectTimeout = 8_000
      readTimeout = 8_000
      useCaches = false
      setRequestProperty("Authorization", "Bearer $token")
    }
    return try {
      val status = connection.responseCode
      status == 204 || status == 401
    } finally {
      connection.disconnect()
    }
  }
}

class KeynivoWearListener : WearableListenerService() {
  override fun onMessageReceived(event: MessageEvent) {
    runCatching { WearPairing.receive(applicationContext, event) }
  }
}

class WearRevokeWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result = if (runCatching { WearPairing.finishRevocations(applicationContext) }.getOrDefault(false)) {
    Result.success()
  } else {
    Result.retry()
  }
}
