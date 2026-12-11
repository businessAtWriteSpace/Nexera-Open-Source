package org.example.keynivo.wear

import java.net.URI
import java.net.URL
import java.nio.ByteBuffer
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

internal const val MaxVaultBytes = 2_000_000
private const val MaxCloudRevision = 9_007_199_254_740_991L

internal object PairProtocol {
    private const val Prefix = "/keynivo/wear/v1/pair/"
    const val Request = Prefix + "request"
    const val Grant = Prefix + "grant"
    const val Ack = Prefix + "ack"
    const val Revoke = Prefix + "revoke"
    const val VaultKeyRequest = Prefix + "vault-key"
    const val VaultPrefix = "/keynivo/wear/v1/vault/"
    const val VaultAsset = "payload"
    const val PhoneCapability = "keynivo_phone"
    const val ValidForMillis = 5 * 60 * 1_000L
    val enrollmentId = Regex("[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
    val verificationCode = Regex("[0-9]{6}")
    val grantToken = Regex("kw1\\.[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]")
    val snapshotKey = Regex("[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]")

    fun enrollmentPayload(id: String): ByteArray = JSONObject().put("enrollmentId", id).toString().encodeToByteArray()
}

internal data class PendingWatchPairing(val id: String, val node: String, val code: String, val startedAt: Long) {
    fun current(now: Long) = now >= startedAt && now - startedAt < PairProtocol.ValidForMillis

    fun json() = JSONObject().put("enrollmentId", id).put("node", node).put("verificationCode", code).put("startedAt", startedAt)

    companion object {
        fun from(value: JSONObject) = PendingWatchPairing(
            value.getString("enrollmentId"), value.getString("node"), value.getString("verificationCode"), value.getLong("startedAt"),
        ).also { require(PairProtocol.enrollmentId.matches(it.id) && PairProtocol.verificationCode.matches(it.code) && it.node.isNotBlank()) }
    }
}

internal data class WatchGrant(
    val id: String,
    val node: String,
    val origin: String,
    val token: String,
    val snapshotKey: String? = null,
) {
    fun sameEnrollment(other: WatchGrant): Boolean =
        id == other.id && node == other.node && origin == other.origin && token == other.token

    fun acceptRetry(other: WatchGrant): WatchGrant? {
        if (!sameEnrollment(other)) return null
        if (snapshotKey == null) return other
        return takeIf { other.snapshotKey == null || other.snapshotKey == snapshotKey }
    }

    fun endpoint(): URL {
        require(origin.length <= 512 && PairProtocol.grantToken.matches(token))
        val uri = URI(origin)
        require(uri.scheme == "https" && uri.host != null && uri.rawUserInfo == null && uri.rawPath.isEmpty() &&
            uri.rawQuery == null && uri.rawFragment == null && (uri.port == -1 || uri.port in 1..65_535))
        return URI("https", null, uri.host, uri.port, "/public/api/v1/keynivo/account/watch/vault", null, null).toURL()
    }

    fun json() = JSONObject().put("enrollmentId", id).put("node", node).put("origin", origin).put("accessToken", token)
        .put("snapshotKey", snapshotKey)

    companion object {
        fun from(value: JSONObject, node: String) = WatchGrant(
            value.getString("enrollmentId"), node, value.getString("origin"), value.getString("accessToken"),
            snapshotKey = if (value.has("snapshotKey")) value.get("snapshotKey") as? String
                ?: throw IllegalArgumentException("Invalid watch snapshot key") else null,
        ).also {
            require(PairProtocol.enrollmentId.matches(it.id) && node.isNotBlank())
            require(it.snapshotKey == null || PairProtocol.snapshotKey.matches(it.snapshotKey))
            it.endpoint()
        }
    }
}

internal data class WatchSnapshot(val revision: Long, val entries: List<WatchAuthenticator>) {
    fun json() = JSONObject().put("revision", revision).put("entries", JSONArray(entries.map(WatchAuthenticator::json)))

    companion object {
        fun from(value: JSONObject): WatchSnapshot {
            val revision = value.integer("revision")
            val entries = value.authenticators()
            require(revision in 0..MaxCloudRevision && (revision != 0L || entries.isEmpty()))
            return WatchSnapshot(revision, entries)
        }
    }
}

internal data class WatchPhoneSnapshot(
    val sequence: Long,
    val baseRevision: Long?,
    val entries: List<WatchAuthenticator>,
) {
    fun json() = JSONObject().put("sequence", sequence).put("baseRevision", baseRevision)
        .put("entries", JSONArray(entries.map(WatchAuthenticator::json)))

    companion object {
        private const val IvBytes = 12
        private const val TagBytes = 16
        const val MaxWireBytes = MaxVaultBytes

        fun from(value: JSONObject): WatchPhoneSnapshot {
            val sequence = value.integer("sequence")
            val baseRevision = if (value.has("baseRevision")) value.integer("baseRevision") else null
            require(sequence in 1..MaxCloudRevision && (baseRevision == null || baseRevision in 0..MaxCloudRevision))
            return WatchPhoneSnapshot(sequence, baseRevision, value.authenticators())
        }

        fun decrypt(payload: ByteArray, grant: WatchGrant): WatchPhoneSnapshot {
            require(payload.size in (IvBytes + TagBytes + 1)..MaxWireBytes)
            val encodedKey = grant.snapshotKey ?: error("Phone vault key is unavailable")
            require(PairProtocol.snapshotKey.matches(encodedKey))
            val rawKey = Base64.getUrlDecoder().decode(encodedKey)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            try {
                cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(rawKey, "AES"), GCMParameterSpec(TagBytes * 8, payload, 0, IvBytes))
            } finally {
                rawKey.fill(0)
            }
            cipher.updateAAD("keynivo.wear.vault.v1:${grant.id}".encodeToByteArray())
            val plaintext = cipher.doFinal(payload, IvBytes, payload.size - IvBytes)
            return try {
                from(JSONObject(plaintext.decodeToString(throwOnInvalidSequence = true)))
            } finally {
                plaintext.fill(0)
            }
        }
    }
}

private fun JSONObject.authenticators(): List<WatchAuthenticator> {
    val entries = getJSONArray("entries")
    require(entries.length() <= 500)
    return List(entries.length()) { WatchAuthenticator.from(entries.getJSONObject(it)) }.also { parsed ->
        require(parsed.map { it.id }.toSet().size == parsed.size)
    }
}

internal data class WatchAuthenticator(
    val id: String,
    val issuer: String,
    val account: String,
    val secret: String,
    val algorithm: String,
    val digits: Int,
    val period: Int,
) {
    fun json() = JSONObject().put("id", id).put("issuer", issuer).put("account", account).put("secret", secret)
        .put("algorithm", algorithm).put("digits", digits).put("period", period)

    fun codeAt(epochSeconds: Long): String = totp(secret, algorithm, digits, period, epochSeconds)

    companion object {
        private val idPattern = Regex("[a-f0-9]{32}")

        fun from(value: JSONObject): WatchAuthenticator {
            val digits = value.integer("digits")
            val period = value.integer("period")
            require(digits == 6L || digits == 8L)
            require(period in 1L..86_400L)
            return WatchAuthenticator(
                value.getString("id"), value.getString("issuer"), value.getString("account"), value.getString("secret"),
                value.getString("algorithm"), digits.toInt(), period.toInt(),
            ).also {
                require(idPattern.matches(it.id) && it.issuer.length <= 120 && it.account.length in 1..120)
                require((it.issuer + it.account).none { char -> char.code < 32 || char.code == 127 })
                require(it.algorithm in setOf("SHA1", "SHA256", "SHA512"))
                decodeSecret(it.secret).fill(0)
            }
        }
    }
}

internal fun totp(secret: String, algorithm: String, digits: Int, period: Int, epochSeconds: Long): String {
    require(epochSeconds >= 0 && period > 0 && (digits == 6 || digits == 8))
    val key = decodeSecret(secret)
    val mac = Mac.getInstance("Hmac$algorithm")
    try {
        mac.init(SecretKeySpec(key, mac.algorithm))
    } finally {
        key.fill(0)
    }
    val counter = ByteBuffer.allocate(Long.SIZE_BYTES).putLong(epochSeconds / period).array()
    val digest = mac.doFinal(counter)
    val offset = digest.last().toInt() and 0x0f
    val truncated = ByteBuffer.wrap(digest, offset, Int.SIZE_BYTES).int and Int.MAX_VALUE
    val modulus = if (digits == 6) 1_000_000 else 100_000_000
    return (truncated % modulus).toString().padStart(digits, '0')
}

private fun decodeSecret(secret: String): ByteArray {
    require(secret.length in 2..1024 && secret.length % 8 in setOf(0, 2, 4, 5, 7))
    val decoded = ByteArray(secret.length * 5 / 8)
    var buffer = 0
    var bits = 0
    var index = 0
    for (char in secret) {
        val value = when (char) {
            in 'A'..'Z' -> char - 'A'
            in '2'..'7' -> char - '2' + 26
            else -> throw IllegalArgumentException("Invalid authenticator secret")
        }
        buffer = (buffer shl 5) or value
        bits += 5
        if (bits >= 8) {
            bits -= 8
            decoded[index++] = (buffer shr bits).toByte()
            buffer = buffer and ((1 shl bits) - 1)
        }
    }
    require(buffer == 0)
    return decoded
}

private fun JSONObject.integer(key: String): Long = when (val value = get(key)) {
    is Int -> value.toLong()
    is Long -> value
    else -> throw IllegalArgumentException("Expected an integer")
}
