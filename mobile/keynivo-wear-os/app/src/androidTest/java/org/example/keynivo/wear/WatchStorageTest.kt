package org.example.keynivo.wear

import android.content.ContextWrapper
import androidx.test.platform.app.InstrumentationRegistry
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Test

class WatchStorageTest {
    @Test
    fun restoresPairingAndOfflineCodesWithAndroidKeyStore() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        // Exercise the real Android Keystore without touching the installed app's vault file.
        val directory = Files.createTempDirectory(app.cacheDir.toPath(), "wear-test").toFile()
        val context = object : ContextWrapper(app) {
            override fun getNoBackupFilesDir() = directory
        }
        try {
            val id = "ec4bc7d0-00d3-4abd-a2fb-f086551ffd1a"
            val pending = PendingWatchPairing(id, "phone", "123456", 1_000L)
            val storage = WatchStorage(context)
            storage.save(WatchState(pending = pending))
            assertEquals(pending, WatchStorage(context).load().pending)

            val grant = WatchGrant(id, "phone", "https://keynivo.example", "kw1." + "A".repeat(43))
            val entry = WatchAuthenticator("a".repeat(32), "Test", "demo@example.com",
                "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "SHA1", 8, 30)
            val paired = WatchState(grant = grant, snapshot = WatchSnapshot(1, listOf(entry)))
            storage.save(paired)
            val restored = WatchStorage(context).load()
            assertEquals(paired, restored)
            assertEquals("94287082", restored.effectiveEntries?.single()?.codeAt(59))
        } finally {
            directory.deleteRecursively()
        }
    }
}
