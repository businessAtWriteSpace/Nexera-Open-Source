package expo.modules.keynivowear

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class WearRequest(
  val enrollmentId: String,
  val nodeId: String,
  val code: String,
  val expiresAt: Long,
  val owner: String? = null,
) {
  constructor(json: JSONObject) : this(
    json.getString("id"), json.getString("node"), json.getString("code"), json.getLong("expires"),
    json.optString("owner").ifEmpty { null },
  )

  fun json(): JSONObject = JSONObject().put("id", enrollmentId).put("node", nodeId).put("code", code)
    .put("expires", expiresAt).put("owner", owner)
}

internal data class WearGrant(
  val enrollmentId: String,
  val nodeId: String,
  val owner: String,
  val code: String,
  val origin: String,
  val accessToken: String,
  val confirmed: Boolean = false,
  val snapshotKey: String? = null,
  val snapshotSequence: Long = 0,
  val snapshotDigest: String? = null,
) {
  constructor(json: JSONObject) : this(
    json.getString("id"), json.getString("node"), json.getString("owner"), json.getString("code"),
    json.getString("origin"), json.getString("token"), json.getBoolean("confirmed"),
    json.optString("snapshotKey").ifEmpty { null }, json.optLong("snapshotSequence"),
    json.optString("snapshotDigest").ifEmpty { null },
  )

  fun json(): JSONObject = JSONObject().put("id", enrollmentId).put("node", nodeId).put("owner", owner)
    .put("code", code).put("origin", origin).put("token", accessToken).put("confirmed", confirmed)
    .put("snapshotKey", snapshotKey).put("snapshotSequence", snapshotSequence).put("snapshotDigest", snapshotDigest)
}

internal data class WearRevocation(
  val enrollmentId: String,
  val nodeId: String?,
  val origin: String,
  val accessToken: String?,
  val notifyUntil: Long,
  val snapshotRemoved: Boolean = false,
) {
  constructor(json: JSONObject) : this(
    json.getString("id"), json.optString("node").ifEmpty { null }, json.getString("origin"),
    json.optString("token").ifEmpty { null }, json.getLong("notifyUntil"), json.optBoolean("snapshotRemoved"),
  )

  fun json(): JSONObject = JSONObject().put("id", enrollmentId).put("node", nodeId).put("origin", origin)
    .put("token", accessToken).put("notifyUntil", notifyUntil).put("snapshotRemoved", snapshotRemoved)
}

internal class WearPairingState(json: JSONObject = JSONObject()) {
  val requests = json.rows("requests", ::WearRequest).associateByTo(mutableMapOf(), WearRequest::enrollmentId)
  val grants = json.rows("grants", ::WearGrant).associateByTo(mutableMapOf(), WearGrant::enrollmentId)
  val revocations = json.rows("revocations", ::WearRevocation).associateByTo(mutableMapOf(), WearRevocation::enrollmentId)

  fun trimExpiredRequests() {
    val now = System.currentTimeMillis()
    requests.values.removeAll { it.expiresAt <= now }
  }

  fun json(): JSONObject = JSONObject()
    .put("requests", JSONArray(requests.values.map(WearRequest::json)))
    .put("grants", JSONArray(grants.values.map(WearGrant::json)))
    .put("revocations", JSONArray(revocations.values.map(WearRevocation::json)))

  private fun <T> JSONObject.rows(name: String, decode: (JSONObject) -> T): List<T> {
    val array = optJSONArray(name) ?: return emptyList()
    return List(array.length()) { decode(array.getJSONObject(it)) }
  }
}

internal object WearPairingStore {
  private const val KEY_ALIAS = "keynivo-wear-pairings-v1"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"

  @Synchronized
  fun <T> read(context: Context, operation: (WearPairingState) -> T): T = operation(load(file(context)))

  @Synchronized
  fun <T> change(context: Context, operation: (WearPairingState) -> T): T {
    val file = file(context)
    val state = load(file)
    val previous = state.json().toString()
    val result = operation(state)
    val updated = state.json().toString()
    if (updated != previous) save(file, updated)
    return result
  }

  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, "wear-pairings.enc"))

  private fun load(file: AtomicFile): WearPairingState {
    if (!file.baseFile.exists()) return WearPairingState()
    val data = file.readFully()
    require(data.size >= 28)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data.copyOfRange(0, 12)))
    val plaintext = cipher.doFinal(data, 12, data.size - 12)
    return WearPairingState(JSONObject(plaintext.decodeToString()))
  }

  private fun save(file: AtomicFile, data: String) {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    check(cipher.iv.size == 12)
    val encrypted = cipher.iv + cipher.doFinal(data.toByteArray())
    val stream = file.startWrite()
    try {
      stream.write(encrypted)
      file.finishWrite(stream)
    } catch (error: Exception) {
      file.failWrite(stream)
      throw error
    }
  }

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build())
    return generator.generateKey()
  }
}
