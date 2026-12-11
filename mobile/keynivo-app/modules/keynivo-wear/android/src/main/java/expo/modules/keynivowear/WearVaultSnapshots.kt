package expo.modules.keynivowear

import android.content.Context
import android.net.Uri
import android.util.Base64
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.Asset
import com.google.android.gms.wearable.DataClient
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.PutDataMapRequest
import com.google.android.gms.wearable.Wearable
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

internal object WearVaultSnapshots {
  private const val PATH_PREFIX = "/keynivo/wear/v1/vault/"
  private const val ASSOCIATED_DATA_PREFIX = "keynivo.wear.vault.v1:"
  private const val MAX_ENTRIES_BYTES = 1_048_576
  private const val MAX_PLAINTEXT_BYTES = 2_000_000 - 12 - 16
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
  private const val BASE64_FLAGS = Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
  private val random = SecureRandom()
  private val uploads = mutableMapOf<String, Task<DataItem>>()

  fun newKey(): String {
    val bytes = ByteArray(32).also(random::nextBytes)
    return try { Base64.encodeToString(bytes, BASE64_FLAGS) } finally { bytes.fill(0) }
  }

  @Synchronized
  fun sync(context: Context, owner: String, entriesJson: String, baseRevision: Double?) {
    val currentGrants = WearPairingStore.read(context) { state -> state.grants.values.filter { it.owner == owner } }
    if (currentGrants.isEmpty()) return
    require(entriesJson.length <= MAX_ENTRIES_BYTES && entriesJson.encodeToByteArray().size <= MAX_ENTRIES_BYTES)
    val entries = JSONArray(entriesJson)
    require(entries.length() <= 500 && (0 until entries.length()).all { entries.optJSONObject(it) != null })
    val revision = baseRevision?.let {
      require(it.isFinite() && it in 0.0..MAX_SAFE_INTEGER.toDouble() && it == it.toLong().toDouble())
      it.toLong()
    }
    val content = JSONObject().put("entries", entries).put("baseRevision", revision)
    val digest = MessageDigest.getInstance("SHA-256").digest(content.toString().encodeToByteArray())
      .joinToString("") { "%02x".format(it) }
    var failure: Exception? = null
    for (current in currentGrants) {
      try {
        publish(context, current, digest, content)
      } catch (error: InterruptedException) {
        throw error
      } catch (error: Exception) {
        failure = error
      }
    }
    failure?.let { throw it }
  }

  private fun publish(context: Context, original: WearGrant, digest: String, content: JSONObject) {
    val id = original.enrollmentId
    waitForUpload(id)
    val reserved = WearPairingStore.change(context) { state ->
      val current = state.grants[id]?.takeIf { it.owner == original.owner && it.accessToken == original.accessToken }
        ?: return@change null
      if (current.snapshotKey != null && current.snapshotDigest == digest) return@change null
      require(current.snapshotSequence in 0 until MAX_SAFE_INTEGER)
      // Reserve before publishing so retries and process restarts never reuse an earlier sequence.
      current.copy(snapshotKey = current.snapshotKey ?: newKey(), snapshotSequence = current.snapshotSequence + 1,
        snapshotDigest = null).also { state.grants[id] = it }
    } ?: return
    if (original.snapshotKey == null) WearPairing.trySendGrant(context, reserved)
    val plaintext = content.put("sequence", reserved.snapshotSequence).toString().encodeToByteArray()
    val ciphertext = try {
      require(plaintext.size <= MAX_PLAINTEXT_BYTES)
      encrypt(reserved, plaintext)
    } finally {
      plaintext.fill(0)
    }

    // Recheck after encryption and coordinate puts/deletes for this path with the transport lock.
    val stillEnrolled = WearPairingStore.read(context) { state ->
      val current = state.grants[id]
      current != null && current.snapshotKey == reserved.snapshotKey && current.snapshotSequence == reserved.snapshotSequence
    }
    if (!stillEnrolled) return
    val request = PutDataMapRequest.create("$PATH_PREFIX$id").apply {
      dataMap.putAsset("payload", Asset.createFromBytes(ciphertext))
    }.asPutDataRequest().setUrgent()
    uploads[id] = Wearable.getDataClient(context).putDataItem(request)
    waitForUpload(id)
    WearPairingStore.change(context) { state ->
      val current = state.grants[id] ?: return@change
      if (current.snapshotKey == reserved.snapshotKey && current.snapshotSequence == reserved.snapshotSequence) {
        state.grants[id] = current.copy(snapshotDigest = digest)
      }
    }
  }

  @Synchronized
  fun remove(context: Context, id: String) {
    waitForUpload(id)
    val node = Tasks.await(Wearable.getNodeClient(context).localNode, 10, TimeUnit.SECONDS)
    val uri = Uri.Builder().scheme("wear").authority(node.id).path("$PATH_PREFIX$id").build()
    Tasks.await(Wearable.getDataClient(context).deleteDataItems(uri, DataClient.FILTER_LITERAL), 10, TimeUnit.SECONDS)
  }

  private fun waitForUpload(id: String) {
    val pending = uploads[id] ?: return
    try {
      Tasks.await(pending, 10, TimeUnit.SECONDS)
    } finally {
      // The Play Services task may outlive a local timeout. Order later puts/deletes after it.
      if (pending.isComplete) uploads.remove(id)
    }
  }

  private fun encrypt(grant: WearGrant, plaintext: ByteArray): ByteArray {
    val key = Base64.decode(requireNotNull(grant.snapshotKey), BASE64_FLAGS)
    try {
      val nonce = ByteArray(12).also(random::nextBytes)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
      cipher.updateAAD("$ASSOCIATED_DATA_PREFIX${grant.enrollmentId}".encodeToByteArray())
      return nonce + cipher.doFinal(plaintext)
    } finally {
      key.fill(0)
    }
  }
}
