package org.example.keynivo.wear

import java.nio.charset.StandardCharsets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class WatchVaultTest {
    @Test
    fun rfc6238VectorsAndRollover() {
        val sample = "1234567890".repeat(7)
        val timestamps = listOf(59L, 1_111_111_109L, 1_111_111_111L, 1_234_567_890L, 2_000_000_000L, 20_000_000_000L)
        val vectors = listOf(
            Triple("SHA1", 20, listOf("94287082", "07081804", "14050471", "89005924", "69279037", "65353130")),
            Triple("SHA256", 32, listOf("46119246", "68084774", "67062674", "91819424", "90698825", "77737706")),
            Triple("SHA512", 64, listOf("90693936", "25091201", "99943326", "93441116", "38618901", "47863826")),
        )
        for ((algorithm, length, expected) in vectors) {
            val secret = base32(sample.take(length).toByteArray(StandardCharsets.US_ASCII))
            assertEquals(expected, timestamps.map { totp(secret, algorithm, 8, 30, it) })
        }
        val secret = base32(sample.take(20).toByteArray(StandardCharsets.US_ASCII))
        assertEquals("287082", totp(secret, "SHA1", 6, 60, 119))
        assertEquals("359152", totp(secret, "SHA1", 6, 60, 120))
        assertThrows(IllegalArgumentException::class.java) { totp("MZ", "SHA1", 6, 30, 59) }
    }

    @Test
    fun scopesWatchBearerToAnExactHttpsEndpoint() {
        val grant = WatchGrant("ec4bc7d0-00d3-4abd-a2fb-f086551ffd1a", "node", "https://keynivo.example:8443", "kw1." + "A".repeat(43))
        assertEquals("https://keynivo.example:8443/public/api/v1/keynivo/account/watch/vault", grant.endpoint().toString())
        for (origin in listOf("http://keynivo.example", "https://user@keynivo.example", "https://keynivo.example/path",
            "https://keynivo.example?redirect=elsewhere", "https://keynivo.example#foo")) {
            assertThrows(IllegalArgumentException::class.java) { grant.copy(origin = origin).endpoint() }
        }
        assertThrows(IllegalArgumentException::class.java) { grant.copy(token = "A".repeat(43)).endpoint() }
    }

    private fun base32(bytes: ByteArray): String = buildString {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
        var buffer = 0
        var bits = 0
        for (byte in bytes) {
            buffer = (buffer shl 8) or (byte.toInt() and 0xff)
            bits += 8
            while (bits >= 5) {
                bits -= 5
                append(alphabet[(buffer shr bits) and 31])
            }
            buffer = buffer and ((1 shl bits) - 1)
        }
        if (bits > 0) append(alphabet[buffer shl (5 - bits)])
    }
}
