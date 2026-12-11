package org.example.keynivo.wear

import android.content.Context
import android.net.Uri
import com.google.android.gms.tasks.Tasks
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.DataEvent
import com.google.android.gms.wearable.DataEventBuffer
import com.google.android.gms.wearable.DataItem
import com.google.android.gms.wearable.DataMapItem
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONObject

internal class WatchRepository private constructor(private val context: Context) {
    private val storage = WatchStorage(context)
    private val stateLock = Any()
    private val syncLock = ReentrantLock()
    private val keyRequestLock = ReentrantLock()
    private var requestedVaultKeyFor: String? = null
    private val state = MutableStateFlow<WatchState?>(null)
    private val random = SecureRandom()
    val changes = state.asStateFlow()

    fun initialize(): WatchState = synchronized(stateLock) { currentState() }

    suspend fun pair() {
        val capabilities = Tasks.await(
            Wearable.getCapabilityClient(context).getCapability(PairProtocol.PhoneCapability, CapabilityClient.FILTER_REACHABLE),
            6, TimeUnit.SECONDS,
        )
        val phone = capabilities.nodes.sortedWith(compareByDescending<com.google.android.gms.wearable.Node> { it.isNearby }
            .thenBy { it.id }).firstOrNull() ?: error("A paired Keynivo phone is unavailable")
        currentCoroutineContext().ensureActive()
        val now = System.currentTimeMillis()
        val request = synchronized(stateLock) {
            val current = currentState()
            if (current.grant != null) return
            val pending = current.pending?.takeIf { it.node == phone.id && it.current(now) }
                ?: PendingWatchPairing(UUID.randomUUID().toString(), phone.id, random.nextInt(1_000_000).toString().padStart(6, '0'), now)
            save(current.copy(pending = pending))
            pending
        }
        val message = JSONObject().put("enrollmentId", request.id).put("verificationCode", request.code)
            .toString().encodeToByteArray()
        try {
            Tasks.await(Wearable.getMessageClient(context).sendMessage(phone.id, PairProtocol.Request, message), 6, TimeUnit.SECONDS)
        } catch (error: Exception) {
            clearPairing(request)
            throw error
        }
    }

    fun clearPairing(expected: PendingWatchPairing? = null) = synchronized(stateLock) {
        val current = currentState()
        val pending = current.pending ?: return@synchronized
        if (expected != null && pending != expected) return@synchronized
        save(current.copy(pending = null))
    }

    fun receive(event: MessageEvent) {
        if (event.path != PairProtocol.Grant && event.path != PairProtocol.Revoke) return
        if (event.data.size !in 1..1_024) return
        val body = JSONObject(event.data.decodeToString(throwOnInvalidSequence = true))
        val id = body.getString("enrollmentId")
        if (!PairProtocol.enrollmentId.matches(id)) return
        if (event.path == PairProtocol.Grant) {
            val grant = WatchGrant.from(body, event.sourceNodeId)
            val accepted = synchronized(stateLock) {
                val current = currentState()
                current.grant?.let { previous ->
                    val retry = previous.acceptRetry(grant) ?: return@synchronized false
                    if (retry != previous) save(current.copy(grant = retry))
                    return@synchronized true
                }
                val pending = current.pending ?: return@synchronized false
                if (pending.id != id || pending.node != grant.node || !pending.current(System.currentTimeMillis())) return@synchronized false
                save(current.copy(grant = grant, pending = null))
                WatchSyncWorker.reconcile(context, paired = true, immediate = true)
                true
            }
            if (accepted) {
                send(grant.node, PairProtocol.Ack, id)
                if (grant.snapshotKey != null) {
                    // A DataItem may have arrived before the grant. A later event or launch can retry.
                    runCatching { recoverPhoneSnapshot() }
                }
            }
        } else {
            synchronized(stateLock) {
                val current = currentState()
                if (current.grant?.id == id && current.grant.node == event.sourceNodeId) {
                    save(current.withoutGrant(queueRevocation = true))
                    WatchSyncWorker.reconcile(context, paired = false, immediate = true)
                } else if (current.pending?.id == id && current.pending.node == event.sourceNodeId) {
                    save(current.copy(pending = null))
                }
            }
        }
    }

    fun recoverPhoneSnapshot() {
        val grant = initialize().grant ?: return
        if (grant.snapshotKey == null) {
            requestVaultKey(grant)
            return
        }
        // Address the exact creator and path so recovery never scans other enrollments.
        val uri = Uri.Builder().scheme("wear").authority(grant.node).path(PairProtocol.VaultPrefix + grant.id).build()
        val item = Tasks.await(Wearable.getDataClient(context).getDataItem(uri), 6, TimeUnit.SECONDS) ?: return
        receivePhoneSnapshot(item, grant)
    }

    fun receivePhoneSnapshot(item: DataItem) {
        val grant = initialize().grant ?: return
        receivePhoneSnapshot(item, grant)
    }

    private fun receivePhoneSnapshot(item: DataItem, grant: WatchGrant) {
        val uri = item.uri
        if (grant.snapshotKey == null || uri.scheme != "wear" || uri.host != grant.node ||
            uri.encodedPath != PairProtocol.VaultPrefix + grant.id || uri.query != null || uri.fragment != null) return
        val metadata = item.data ?: return
        if (metadata.size !in 1..2_048) return
        val asset = DataMapItem.fromDataItem(item).dataMap.getAsset(PairProtocol.VaultAsset) ?: return
        val descriptor = Tasks.await(Wearable.getDataClient(context).getFdForAsset(asset), 6, TimeUnit.SECONDS)
        val payload = descriptor.inputStream.use { it.readBounded(WatchPhoneSnapshot.MaxWireBytes) }
        val decoded = WatchPhoneSnapshot.decrypt(payload, grant)
        synchronized(stateLock) {
            val current = currentState()
            val next = current.withPhoneSnapshot(grant, decoded) ?: return
            save(next)
            val previousBase = maxOf(current.phoneSnapshot?.baseRevision ?: 0L, current.snapshot?.revision ?: 0L)
            if ((decoded.baseRevision ?: 0L) > previousBase) {
                WatchSyncWorker.reconcile(context, paired = true, immediate = true)
            }
        }
    }

    private fun requestVaultKey(grant: WatchGrant) {
        if (!keyRequestLock.tryLock()) return
        try {
            if (requestedVaultKeyFor == grant.id || initialize().grant != grant) return
            // Keep a failed/unreachable request eligible when the app is opened near the phone.
            Tasks.await(
                Wearable.getMessageClient(context).sendMessage(grant.node, PairProtocol.VaultKeyRequest,
                    PairProtocol.enrollmentPayload(grant.id)),
                6, TimeUnit.SECONDS,
            )
            requestedVaultKeyFor = grant.id
        } finally {
            keyRequestLock.unlock()
        }
    }

    fun refresh(): Boolean {
        if (!syncLock.tryLock()) return false
        return try {
            val active = initialize()
            val revoked = active.revocations.filter { runCatching { WatchCloud.revoke(it) }.getOrDefault(false) }
            if (revoked.isNotEmpty()) synchronized(stateLock) {
                val current = currentState()
                save(current.copy(revocations = current.revocations - revoked.toSet()))
            }
            active.grant?.let { grant ->
                val result = WatchCloud.fetch(grant)
                synchronized(stateLock) {
                    val current = currentState()
                    if (current.grant?.sameEnrollment(grant) == true) applyCloudResult(current, result)
                }
            }
            initialize().revocations.isEmpty()
        } finally {
            syncLock.unlock()
        }
    }

    private fun applyCloudResult(current: WatchState, result: WatchCloud.Result) {
        when (result) {
            is WatchCloud.Result.Current -> if (result.snapshot.revision > (current.snapshot?.revision ?: -1)) {
                save(current.copy(snapshot = result.snapshot))
            }
            WatchCloud.Result.Revoked -> {
                val grant = current.grant ?: return
                save(current.withoutGrant(queueRevocation = false))
                WatchSyncWorker.reconcile(context, paired = false, immediate = false)
                send(grant.node, PairProtocol.Revoke, grant.id)
            }
        }
    }

    private fun currentState(): WatchState = state.value ?: storage.load().also { state.value = it }

    private fun save(next: WatchState) {
        storage.save(next)
        state.value = next
    }

    private fun send(node: String, path: String, id: String) {
        Wearable.getMessageClient(context).sendMessage(node, path, PairProtocol.enrollmentPayload(id))
    }

    companion object {
        @Volatile private var instance: WatchRepository? = null

        fun get(context: Context): WatchRepository = instance ?: synchronized(this) {
            instance ?: WatchRepository(context.applicationContext).also { instance = it }
        }
    }
}

class WearMessageService : WearableListenerService() {
    override fun onMessageReceived(event: MessageEvent) {
        try {
            WatchRepository.get(this).receive(event)
        } catch (_: Exception) {
            // An unaccepted or unpersisted enrollment stays pending on the phone.
        }
    }

    override fun onDataChanged(events: DataEventBuffer) {
        val repository = WatchRepository.get(this)
        for (event in events) {
            if (event.type == DataEvent.TYPE_CHANGED) {
                try {
                    repository.receivePhoneSnapshot(event.dataItem)
                } catch (_: Exception) {
                    // Keep the preceding valid snapshot on unavailable or invalid delivery.
                }
            }
        }
    }
}
