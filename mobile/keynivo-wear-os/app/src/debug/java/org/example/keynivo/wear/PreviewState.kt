package org.example.keynivo.wear

import android.content.Intent

internal fun previewState(intent: Intent): WearScreenState? {
    return when (intent.getStringExtra("keynivo_listing_preview")) {
        "normal" -> WearScreenState.Vault(listOf(workspace, vault))
        "expiring" -> WearScreenState.Vault(listOf(vault, workspace))
        "empty" -> WearScreenState.Empty
        "pagination" -> {
            val count = intent.getIntExtra("keynivo_demo_services", 6).coerceIn(0, 20)
            WearScreenState.Vault(List(count) { index ->
                workspace.copy(id = "demo-${index + 1}", issuer = "Demo service ${index + 1}")
            })
        }
        else -> null
    }
}

private val workspace = WearCodeCard(
    id = "demo-workspace",
    issuer = "Demo Workspace",
    account = "demo@example.com",
    code = "482731",
    secondsRemaining = 18,
    period = 30,
)

private val vault = WearCodeCard(
    id = "demo-vault",
    issuer = "Demo Vault",
    account = "demo@example.com",
    code = "753204",
    secondsRemaining = 4,
    period = 30,
)
