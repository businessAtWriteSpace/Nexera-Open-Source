package org.example.keynivo.wear

import java.io.ByteArrayInputStream
import java.util.Base64
import javax.crypto.AEADBadTagException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class WatchPhoneSnapshotTest {
    private val legacyGrant = WatchGrant(
        "ec4bc7d0-00d3-4abd-a2fb-f086551ffd1a", "paired-phone", "https://keynivo.example", "kw1." + "A".repeat(43),
    )
    private val grant = legacyGrant.copy(snapshotKey = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8")
    private val entry = WatchAuthenticator("a".repeat(32), "Test", "demo@example.com", "JBSWY3DPEHPK3PXP", "SHA1", 6, 30)

    @Test
    fun decryptsAesGcmWireVectorBoundToEnrollment() {
        // Produced independently with Node crypto using the phone wire format.
        val wire = Base64.getDecoder().decode(
            "gIGCg4SFhoeIiYqLG4cdfjBnhP/97jcKckGGB8U/xppY1XtjXpTvppTGBNgL6PpjwtDMUac8/RAitz2iMZBNaxLRtuOIukF3bg==",
        )
        assertEquals(WatchPhoneSnapshot(42, 9, emptyList()), WatchPhoneSnapshot.decrypt(wire, grant))
        val wrongEnrollment = grant.copy(id = "cc4bc7d0-00d3-4abd-a2fb-f086551ffd1a")
        assertThrows(AEADBadTagException::class.java) { WatchPhoneSnapshot.decrypt(wire, wrongEnrollment) }
        val wrongKey = grant.copy(snapshotKey = "A".repeat(43))
        assertThrows(AEADBadTagException::class.java) { WatchPhoneSnapshot.decrypt(wire, wrongKey) }
        wire[wire.lastIndex] = (wire.last().toInt() xor 1).toByte()
        assertThrows(AEADBadTagException::class.java) { WatchPhoneSnapshot.decrypt(wire, grant) }
        assertThrows(IllegalArgumentException::class.java) { WatchPhoneSnapshot.decrypt(byteArrayOf(1), grant) }
        assertThrows(IllegalArgumentException::class.java) {
            WatchPhoneSnapshot.decrypt(ByteArray(WatchPhoneSnapshot.MaxWireBytes + 1), grant)
        }
    }

    @Test
    fun validatesOptionalBaseAndSafeSequences() {
        assertEquals(WatchPhoneSnapshot(1, null, listOf(entry)), WatchPhoneSnapshot.from(
            WatchPhoneSnapshot(1, null, listOf(entry)).json(),
        ))
        for (body in listOf(
            """{"sequence":0,"entries":[]}""",
            """{"sequence":9007199254740992,"entries":[]}""",
            """{"sequence":1,"baseRevision":-1,"entries":[]}""",
            """{"sequence":1,"baseRevision":"2","entries":[]}""",
        )) {
            assertThrows(IllegalArgumentException::class.java) { WatchPhoneSnapshot.from(JSONObject(body)) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            WatchPhoneSnapshot.from(WatchPhoneSnapshot(2, 0, listOf(entry, entry)).json())
        }
    }

    @Test
    fun readsAnOldGrantAndAcceptsOnlyTheSameEnrollmentKeyUpgrade() {
        val oldJson = JSONObject().put("grant", legacyGrant.json()).put("revocations", JSONArray())
        val oldState = WatchState.from(oldJson)
        assertEquals(legacyGrant, oldState.grant)
        assertNull(oldState.effectiveEntries)
        assertEquals(grant, oldState.grant?.acceptRetry(grant))
        assertEquals(grant, grant.acceptRetry(legacyGrant))
        assertNull(grant.acceptRetry(grant.copy(snapshotKey = "A".repeat(43))))
        assertNull(legacyGrant.acceptRetry(grant.copy(node = "another-phone")))
        assertNull(legacyGrant.acceptRetry(grant.copy(token = "kw1." + "B".repeat(42) + "A")))
        assertThrows(IllegalArgumentException::class.java) {
            WatchGrant.from(grant.json().put("snapshotKey", "A".repeat(42) + "B"), grant.node)
        }
    }

    @Test
    fun newerCloudDeletesWinUntilThePhoneHasCaughtUp() {
        val cache = WatchState(grant = grant, snapshot = WatchSnapshot(7, listOf(entry)))
        val pendingLocalDeletion = cache.withPhoneSnapshot(grant, WatchPhoneSnapshot(5, 7, emptyList()))!!
        assertEquals(emptyList<WatchAuthenticator>(), pendingLocalDeletion.effectiveEntries)

        val cloudDeletion = cache.copy(snapshot = WatchSnapshot(8, emptyList()))
        val olderPhone = cloudDeletion.withPhoneSnapshot(grant, WatchPhoneSnapshot(6, 7, listOf(entry)))!!
        assertEquals(emptyList<WatchAuthenticator>(), olderPhone.effectiveEntries)
        assertEquals(olderPhone, WatchState.from(olderPhone.json()))

        val matchingPhone = olderPhone.withPhoneSnapshot(grant, WatchPhoneSnapshot(7, 8, listOf(entry)))!!
        assertEquals(listOf(entry), matchingPhone.effectiveEntries)

        val emptyCloud = cloudDeletion.copy(snapshot = WatchSnapshot(0, emptyList()))
        assertEquals(listOf(entry), emptyCloud.withPhoneSnapshot(grant, WatchPhoneSnapshot(1, null, listOf(entry)))?.effectiveEntries)
        assertEquals(emptyList<WatchAuthenticator>(), cloudDeletion.withPhoneSnapshot(grant,
            WatchPhoneSnapshot(1, null, listOf(entry)))?.effectiveEntries)
    }

    @Test
    fun newerCloudAppliesItsOwnOrderAndValues() {
        val first = entry.copy(id = "b".repeat(32))
        val edited = first.copy(issuer = "Updated in cloud")
        val deleted = entry.copy(id = "c".repeat(32))
        val added = entry.copy(id = "d".repeat(32))
        val state = WatchState(
            grant = grant,
            snapshot = WatchSnapshot(8, listOf(added, entry, edited)),
            phoneSnapshot = WatchPhoneSnapshot(1, 7, listOf(deleted, first, entry)),
        )
        assertEquals(listOf(added, entry, edited), state.effectiveEntries)
        assertEquals(state.effectiveEntries, WatchState.from(state.json()).effectiveEntries)
    }

    @Test
    fun phoneUpdatesCannotOverrideConfirmedOrder() {
        val first = entry.copy(id = "b".repeat(32))
        val edited = first.copy(issuer = "Edited on the phone")
        val deleted = entry.copy(id = "c".repeat(32))
        val added = entry.copy(id = "d".repeat(32))
        val cloud = WatchSnapshot(8, listOf(first, entry, deleted))
        val phone = WatchPhoneSnapshot(1, 8, listOf(added, entry, edited))
        val state = WatchState(grant = grant, snapshot = cloud, phoneSnapshot = phone)
        val expected = listOf(edited, entry, added)
        assertEquals(expected, state.effectiveEntries)
        assertEquals(expected, state.copy(phoneSnapshot = phone.copy(baseRevision = 9)).effectiveEntries)

        val reordered = state.copy(snapshot = WatchSnapshot(9, listOf(entry, first, deleted)))
        assertEquals(listOf(entry, first, deleted), reordered.effectiveEntries)
        assertEquals(listOf(entry, edited, added), reordered.copy(phoneSnapshot = phone.copy(baseRevision = 9)).effectiveEntries)
    }

    @Test
    fun replayAndRevokedOwnerSnapshotsCannotRestoreCodes() {
        val candidate = WatchPhoneSnapshot(20, null, listOf(entry))
        val cached = WatchState(grant = grant).withPhoneSnapshot(grant, candidate)!!
        assertNull(cached.withPhoneSnapshot(grant, candidate.copy(entries = emptyList())))
        assertNull(cached.withPhoneSnapshot(grant, candidate.copy(sequence = 19)))
        val revoked = cached.withoutGrant(queueRevocation = true)
        assertNull(revoked.effectiveEntries)
        assertEquals(listOf(legacyGrant), revoked.revocations)
        assertFalse(revoked.json().toString().contains(grant.snapshotKey!!))
        assertNull(revoked.withPhoneSnapshot(grant, candidate.copy(sequence = 21)))

        val otherOwner = grant.copy(id = "cc4bc7d0-00d3-4abd-a2fb-f086551ffd1a")
        assertNull(revoked.copy(grant = otherOwner).withPhoneSnapshot(grant, candidate))
    }

    @Test
    fun readsPhoneDataWithAnEnforcedSizeLimit() {
        assertEquals(8, ByteArrayInputStream(ByteArray(8)).readBounded(8).size)
        assertThrows(IllegalArgumentException::class.java) {
            ByteArrayInputStream(ByteArray(9)).readBounded(8)
        }
    }
}
