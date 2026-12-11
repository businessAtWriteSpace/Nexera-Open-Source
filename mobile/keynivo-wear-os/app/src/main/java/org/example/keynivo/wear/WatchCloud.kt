package org.example.keynivo.wear

import java.io.IOException
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

internal object WatchCloud {
    sealed interface Result {
        data class Current(val snapshot: WatchSnapshot) : Result
        data object Revoked : Result
    }

    fun fetch(grant: WatchGrant): Result = withRequest(grant, "GET") { connection ->
        when (connection.responseCode) {
            200 -> {
                if (connection.contentLengthLong > MaxVaultBytes) throw IOException("Wear vault response is too large")
                val body = connection.inputStream.use { it.readBounded(MaxVaultBytes) }
                try {
                    Result.Current(WatchSnapshot.from(JSONObject(body.decodeToString(throwOnInvalidSequence = true))))
                } finally {
                    body.fill(0)
                }
            }
            401 -> Result.Revoked
            else -> throw IOException("Wear vault sync is temporarily unavailable")
        }
    }

    fun revoke(grant: WatchGrant): Boolean = withRequest(grant, "DELETE") { connection ->
        connection.responseCode in setOf(204, 401)
    }

    private fun <T> withRequest(grant: WatchGrant, method: String, operation: (HttpsURLConnection) -> T): T {
        val connection = grant.endpoint().openConnection() as HttpsURLConnection
        connection.requestMethod = method
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 6_000
        connection.readTimeout = 8_000
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("Cache-Control", "no-store")
        connection.setRequestProperty("Authorization", "Bearer ${grant.token}")
        return try {
            operation(connection)
        } finally {
            connection.disconnect()
        }
    }
}
