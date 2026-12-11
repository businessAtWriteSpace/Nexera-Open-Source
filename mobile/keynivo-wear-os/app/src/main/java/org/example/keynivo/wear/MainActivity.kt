package org.example.keynivo.wear

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.wear.remote.interactions.RemoteActivityHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private val repository by lazy { WatchRepository.get(this) }
    private val remoteActivity by lazy { RemoteActivityHelper(applicationContext) }
    private var refreshJob: Job? = null
    private var pairingJob: Job? = null
    private var connecting by mutableStateOf(false)
    private var failed by mutableStateOf(false)
    private var nowMillis by mutableLongStateOf(System.currentTimeMillis())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val preview = previewState(intent)
        if (preview != null) {
            setContent { KeynivoWearScreen(preview, {}, {}, {}) }
            return
        }

        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            val current = repository.changes.collectAsState().value
            val entries = remember(current) { current?.effectiveEntries }
            val cachedCodes = remember(entries) { mutableMapOf<String, Pair<Long, String>>() }
            val now = nowMillis
            val pending = current?.pending?.takeIf { it.current(now) }
            val screen = when {
                !entries.isNullOrEmpty() -> {
                    val seconds = (now / 1_000).coerceAtLeast(0)
                    WearScreenState.Vault(entries.map { entry ->
                        val counter = seconds / entry.period
                        val code = cachedCodes[entry.id]?.takeIf { it.first == counter }?.second
                            ?: entry.codeAt(seconds).also { cachedCodes[entry.id] = counter to it }
                        val remaining = entry.period - (seconds % entry.period).toInt()
                        WearCodeCard(entry.id, entry.issuer, entry.account, code, remaining, entry.period)
                    })
                }
                entries != null -> WearScreenState.Empty
                pending != null -> WearScreenState.Pairing(pending.code)
                connecting -> WearScreenState.Pairing()
                failed && current != null && current.grant == null -> WearScreenState.Setup(connectionFailed = true)
                failed -> WearScreenState.Unavailable
                current == null || current.grant != null -> WearScreenState.Loading
                else -> WearScreenState.Setup()
            }
            KeynivoWearScreen(screen, ::openPhone, ::cancelPairing, ::retry)
        }

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch {
                    while (true) {
                        nowMillis = System.currentTimeMillis()
                        delay(1_000 - Math.floorMod(nowMillis, 1_000L))
                    }
                }
                launch {
                    repository.changes.map { it?.grant }.distinctUntilChanged().collect { grant ->
                        if (grant != null) refresh()
                    }
                }
                launch(Dispatchers.IO) { attempt { repository.recoverPhoneSnapshot() } }
                refresh()
            }
        }
    }

    private fun refresh() {
        if (refreshJob?.isActive == true) return
        refreshJob = lifecycleScope.launch {
            failed = false
            failed = !withContext(Dispatchers.IO) { attempt { repository.refresh() } ?: false }
        }
    }

    private fun retry() {
        val current = repository.changes.value
        if (current != null && current.grant == null) openPhone() else refresh()
    }

    private fun openPhone() {
        if (pairingJob?.isActive == true) return
        val setup = Intent(Intent.ACTION_VIEW, Uri.parse("org.example.keynivo://wear-setup"))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        // Pairing still works when the user opens the phone app from the displayed instructions.
        runCatching { remoteActivity.startRemoteActivity(setup) }
        pair()
    }

    private fun pair() {
        if (pairingJob?.isActive == true) return
        pairingJob = lifecycleScope.launch {
            failed = false
            connecting = true
            try {
                failed = withContext(Dispatchers.IO) { attempt { repository.pair() } == null }
            } finally {
                connecting = false
            }
        }
    }

    private fun cancelPairing() {
        pairingJob?.cancel()
        lifecycleScope.launch {
            failed = withContext(Dispatchers.IO) { attempt { repository.clearPairing() } == null }
        }
    }

    private suspend fun <T : Any> attempt(operation: suspend () -> T): T? = try {
        operation()
    } catch (error: CancellationException) {
        throw error
    } catch (_: Exception) {
        null
    }
}
