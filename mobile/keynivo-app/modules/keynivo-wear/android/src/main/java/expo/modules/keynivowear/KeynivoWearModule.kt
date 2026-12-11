package expo.modules.keynivowear

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KeynivoWearModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext).applicationContext
  private val changed: () -> Unit = { sendEvent("onWearPairingChanged") }

  override fun definition() = ModuleDefinition {
    Name("KeynivoWear")
    Events("onWearPairingChanged")
    OnActivityEntersForeground {
      appContext.reactContext?.applicationContext?.let { active ->
        runCatching { WearPairing.scheduleRevocations(active) }
      }
    }
    OnStartObserving { WearPairing.listeners.add(changed) }
    OnStopObserving { WearPairing.listeners.remove(changed) }
    OnDestroy { WearPairing.listeners.remove(changed) }

    AsyncFunction("getStatus") { owner: String ->
      WearPairing.getStatus(context, owner)
    }
    AsyncFunction("claim") { owner: String, code: String ->
      WearPairing.claim(context, owner, code)
    }
    AsyncFunction("approve") { owner: String, id: String, origin: String, token: String ->
      WearPairing.approve(context, owner, id, origin, token)
    }
    AsyncFunction("discard") { id: String, origin: String, token: String ->
      WearPairing.discard(context, id, origin, token)
    }
    AsyncFunction("retry") { owner: String ->
      WearPairing.retry(context, owner)
    }
    AsyncFunction("syncVault") { owner: String, entriesJson: String, baseRevision: Double? ->
      WearPairing.syncVault(context, owner, entriesJson, baseRevision)
    }
    AsyncFunction("revoke") { owner: String? ->
      WearPairing.revoke(context) { owner == null || it == owner }
    }
    AsyncFunction("revokeOtherOwners") { owner: String ->
      WearPairing.revoke(context) { it != owner }
    }
  }
}
