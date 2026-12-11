package org.example.keynivo.wear

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray
import org.json.JSONObject

internal data class WatchState(
    val pending: PendingWatchPairing? = null,
    val grant: WatchGrant? = null,
    val snapshot: WatchSnapshot? = null,
    val phoneSnapshot: WatchPhoneSnapshot? = null,
    val revocations: List<WatchGrant> = emptyList(),
) {
    val effectiveEntries: List<WatchAuthenticator>?
        get() {
            val cloud = snapshot
            val phone = phoneSnapshot ?: return cloud?.entries
            val phoneRevision = phone.baseRevision ?: 0L
            if (cloud == null || cloud.revision == 0L) return phone.entries
            if (phoneRevision < cloud.revision) return cloud.entries

            // Keep the confirmed order while showing edits and deletions made offline on the phone.
            val remaining = phone.entries.associateByTo(linkedMapOf(), WatchAuthenticator::id)
            return cloud.entries.mapNotNull { remaining.remove(it.id) } + remaining.values
        }

    fun withPhoneSnapshot(expectedGrant: WatchGrant, candidate: WatchPhoneSnapshot): WatchState? {
        if (grant != expectedGrant || expectedGrant.snapshotKey == null) return null
        if (candidate.sequence <= (phoneSnapshot?.sequence ?: 0L)) return null
        return copy(phoneSnapshot = candidate)
    }

    fun withoutGrant(queueRevocation: Boolean): WatchState {
        val active = requireNotNull(grant)
        val pendingRevocations = if (queueRevocation) revocations + active.copy(snapshotKey = null) else revocations
        return copy(grant = null, snapshot = null, phoneSnapshot = null, revocations = pendingRevocations)
    }

    fun json() = JSONObject().put("pending", pending?.json()).put("grant", grant?.json())
        .put("snapshot", snapshot?.json()).put("phoneSnapshot", phoneSnapshot?.json())
        .put("revocations", JSONArray(revocations.map(WatchGrant::json)))

    companion object {
        fun from(value: JSONObject): WatchState {
            val revocations = value.getJSONArray("revocations")
            val result = WatchState(
                pending = value.optJSONObject("pending")?.let(PendingWatchPairing::from),
                grant = value.optJSONObject("grant")?.let { WatchGrant.from(it, it.getString("node")) },
                snapshot = value.optJSONObject("snapshot")?.let(WatchSnapshot::from),
                phoneSnapshot = value.optJSONObject("phoneSnapshot")?.let(WatchPhoneSnapshot::from),
                revocations = List(revocations.length()) {
                    val grant = revocations.getJSONObject(it)
                    WatchGrant.from(grant, grant.getString("node"))
                },
            )
            require(result.grant != null || result.snapshot == null)
            require(result.grant?.snapshotKey != null || result.phoneSnapshot == null)
            require(result.pending == null || result.grant == null)
            return result
        }
    }
}

internal class WatchStorage(context: Context) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "keynivo-wear-vault-v1"))

    fun load(): WatchState {
        val ciphertext = try {
            file.openRead().use { it.readBounded(MaxFileBytes) }
        } catch (_: FileNotFoundException) {
            return WatchState()
        }
        require(ciphertext.size >= 1 + IvBytes + 16 && ciphertext.first() == Version)
        val cipher = Cipher.getInstance(Transformation)
        val iv = ciphertext.copyOfRange(1, 1 + IvBytes)
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, iv))
        cipher.updateAAD(AssociatedData)
        val plaintext = cipher.doFinal(ciphertext, 1 + IvBytes, ciphertext.size - 1 - IvBytes)
        return try {
            WatchState.from(JSONObject(plaintext.decodeToString(throwOnInvalidSequence = true)))
        } finally {
            plaintext.fill(0)
        }
    }

    fun save(state: WatchState) {
        val cipher = Cipher.getInstance(Transformation)
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        require(cipher.iv.size == IvBytes)
        cipher.updateAAD(AssociatedData)
        val plaintext = state.json().toString().encodeToByteArray()
        val encrypted = try {
            cipher.doFinal(plaintext)
        } finally {
            plaintext.fill(0)
        }
        val payload = byteArrayOf(Version) + cipher.iv + encrypted
        require(payload.size <= MaxFileBytes)
        val output = file.startWrite()
        try {
            output.write(payload)
            file.finishWrite(output)
        } catch (error: Exception) {
            file.failWrite(output)
            throw error
        }
    }

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance(AndroidKeyStore).apply { load(null) }
        (store.getKey(KeyAlias, null) as? SecretKey)?.let { return it }
        check(create) { "Wear vault key is unavailable" }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, AndroidKeyStore)
        generator.init(KeyGenParameterSpec.Builder(KeyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build())
        return generator.generateKey()
    }

    private companion object {
        const val AndroidKeyStore = "AndroidKeyStore"
        const val KeyAlias = "keynivo-wear-vault-v1"
        const val Transformation = "AES/GCM/NoPadding"
        const val MaxFileBytes = 2 * MaxVaultBytes + 131_072
        const val IvBytes = 12
        const val Version: Byte = 1
        val AssociatedData = "Keynivo Wear vault v1".encodeToByteArray()
    }
}

internal fun InputStream.readBounded(limit: Int): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8_192)
    while (true) {
        val size = read(buffer)
        if (size == -1) return output.toByteArray()
        require(size <= limit - output.size()) { "Wear response is too large" }
        output.write(buffer, 0, size)
    }
}
