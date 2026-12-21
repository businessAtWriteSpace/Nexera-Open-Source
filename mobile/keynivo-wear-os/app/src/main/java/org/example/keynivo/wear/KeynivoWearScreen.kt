package org.example.keynivo.wear

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.BoxWithConstraintsScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.pager.HorizontalPager
import androidx.wear.compose.foundation.pager.rememberPagerState
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ButtonDefaults
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScrollIndicator
import androidx.wear.compose.material3.Text
import kotlinx.coroutines.flow.first

sealed interface WearScreenState {
    data object Loading : WearScreenState
    data class Setup(val connectionFailed: Boolean = false) : WearScreenState
    data object Empty : WearScreenState
    data object Unavailable : WearScreenState
    data class Pairing(val verificationCode: String? = null) : WearScreenState
    data class Vault(val cards: List<WearCodeCard>) : WearScreenState
}

data class WearCodeCard(
    val id: String,
    val issuer: String,
    val account: String,
    val code: String,
    val secondsRemaining: Int,
    val period: Int,
)

private val Mint = Color(0xFF54EBB2)
private val Quiet = Color(0xFFA8ACAE)
private val Surface = Color(0xFF25292A)
private val ExpiringColors = listOf(
    Color(0xFFFF425F), Color(0xFFFF6179), Color(0xFFFF8295), Color(0xFFFFA2AE), Color(0xFFFFC0C7),
)

@Composable
fun KeynivoWearScreen(
    state: WearScreenState,
    onOpenPhone: () -> Unit,
    onCancelPairing: () -> Unit,
    onRetry: () -> Unit,
) {
    MaterialTheme {
        BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black)) {
            when (state) {
                WearScreenState.Loading -> StatusPage(title = stringResource(R.string.wear_loading))

                is WearScreenState.Setup -> StatusPage(
                    title = stringResource(R.string.wear_connect_title),
                    detail = stringResource(
                        if (state.connectionFailed) R.string.wear_connect_retry else R.string.wear_connect_detail,
                    ),
                ) {
                    WatchButton(stringResource(R.string.wear_connect_action), primary = true, onClick = onOpenPhone)
                }

                is WearScreenState.Pairing -> StatusPage(
                    title = stringResource(
                        if (state.verificationCode == null) R.string.wear_connecting else R.string.wear_match_title,
                    ),
                    detail = stringResource(R.string.wear_pairing_detail),
                    verificationCode = state.verificationCode,
                ) {
                    WatchButton(stringResource(R.string.wear_cancel), onClick = onCancelPairing)
                }

                WearScreenState.Empty -> EmptyVaultPage()

                WearScreenState.Unavailable -> StatusPage(
                    title = stringResource(R.string.wear_unavailable),
                    detail = stringResource(R.string.wear_unavailable_detail),
                ) {
                    WatchButton(stringResource(R.string.wear_retry), primary = true, onClick = onRetry)
                }

                is WearScreenState.Vault -> {
                    if (state.cards.isEmpty()) EmptyVaultPage()
                    else VaultPages(state.cards)
                }
            }
        }
    }
}

@Composable
private fun BoxWithConstraintsScope.EmptyVaultPage() {
    StatusPage(
        title = stringResource(R.string.wear_empty_title),
        detail = stringResource(R.string.wear_empty_detail),
        showKey = true,
    )
}

@Composable
private fun BoxWithConstraintsScope.StatusPage(
    title: String,
    detail: String? = null,
    showKey: Boolean = false,
    verificationCode: String? = null,
    actions: (@Composable () -> Unit)? = null,
) {
    val screenHeight = maxHeight
    val scrollState = rememberScrollState()
    Column(
        modifier = Modifier.fillMaxSize()
            .verticalScroll(scrollState)
            .padding(top = screenHeight * .20f, bottom = screenHeight * .12f),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (showKey) {
            Image(
                painterResource(R.drawable.wear_key),
                contentDescription = null,
                modifier = Modifier.size(32.dp),
                colorFilter = ColorFilter.tint(Mint),
            )
            Spacer(Modifier.height(7.dp))
        }

        Text(
            text = title,
            modifier = Modifier.fillMaxWidth(.78f).semantics { heading() },
            color = Color.White,
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center,
        )
        if (verificationCode != null) {
            Text(
                text = verificationCode,
                modifier = Modifier.padding(top = 6.dp),
                color = Mint,
                fontFamily = FontFamily.Monospace,
                fontWeight = FontWeight.Bold,
                fontSize = 25.sp,
                textAlign = TextAlign.Center,
            )
        }
        if (detail != null) {
            Text(
                text = detail,
                modifier = Modifier.fillMaxWidth(.72f).padding(top = 5.dp),
                color = Quiet,
                fontSize = 13.sp,
                lineHeight = 17.sp,
                textAlign = TextAlign.Center,
            )
        }
        if (actions != null) {
            Column(
                modifier = Modifier.fillMaxWidth(.64f).padding(top = 6.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                actions()
            }
        }
    }
    WearScrollIndicator(scrollState)
}

@Composable
private fun BoxScope.WearScrollIndicator(scrollState: ScrollState) {
    if (scrollState.viewportSize > 0 && (scrollState.canScrollForward || scrollState.canScrollBackward)) {
        ScrollIndicator(state = scrollState, modifier = Modifier.align(Alignment.CenterEnd))
    }
}

@Composable
private fun WatchButton(
    label: String,
    primary: Boolean = false,
    onClick: () -> Unit,
) {
    val background = if (primary) Mint else Surface
    val foreground = if (primary) Color.Black else Color.White
    Button(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
        colors = ButtonDefaults.buttonColors(containerColor = background, contentColor = foreground),
    ) {
        Text(label, modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center, fontSize = 13.sp)
    }
}

@Composable
private fun BoxWithConstraintsScope.VaultPages(cards: List<WearCodeCard>) {
    val screenWidth = maxWidth
    val screenHeight = maxHeight
    val compact = screenHeight <= 205.dp
    val pager = rememberPagerState { cards.size }
    val pageIds = cards.map(WearCodeCard::id)
    var previousIds by remember { mutableStateOf(pageIds) }
    val replacement = if (previousIds != pageIds) {
        nearestVaultPage(previousIds, pageIds, pager.currentPage)
    } else null
    LaunchedEffect(pageIds) {
        if (replacement != null) {
            // An authenticator can move outside the pager's nearby key lookup range.
            snapshotFlow { pager.isScrollInProgress }.first { !it }
            pager.scrollToPage(replacement)
        }
        previousIds = pageIds
    }

    HorizontalPager(state = pager, modifier = Modifier.fillMaxSize(), key = { cards[it].id }) { index ->
        val card = cards[index]
        val code = card.code.chunked(card.code.length.coerceAtLeast(2) / 2).joinToString(" ")
        val color = if (card.secondsRemaining in 1..5 && card.secondsRemaining < card.period) {
            ExpiringColors[card.secondsRemaining - 1]
        } else Mint
        val digitsFontSize = with(LocalDensity.current) {
            (screenWidth * .83f / (code.length.coerceAtLeast(7) * .62f)).toSp().value.coerceAtMost(44f).sp
        }

        val scrollState = rememberScrollState()
        Box(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                Column(
                    modifier = Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(scrollState)
                        .padding(top = screenHeight * .20f, bottom = screenHeight * .02f),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(.77f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = card.issuer.ifBlank { stringResource(R.string.wear_authenticator) },
                                color = Color.White,
                                fontSize = 16.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(
                                text = card.account,
                                color = Quiet,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        CountdownRing(card.secondsRemaining, card.period, color)
                    }
                    Spacer(Modifier.height(screenHeight * if (compact) .03f else .055f))
                    Spacer(Modifier.fillMaxWidth(.76f).height(1.dp).background(Surface))
                    Spacer(Modifier.height(screenHeight * if (compact) .025f else .045f))
                    val spokenCode = card.code.toList().joinToString(" ")
                    Text(
                        text = code,
                        modifier = Modifier.fillMaxWidth(.89f).clearAndSetSemantics { contentDescription = spokenCode },
                        color = color,
                        fontSize = digitsFontSize,
                        fontFamily = FontFamily.Monospace,
                        fontWeight = FontWeight.Bold,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                    )
                }
                if (cards.size > 1) {
                    Box(Modifier.padding(top = screenHeight * .02f, bottom = screenHeight * .09f)) {
                        VaultPageIndicator(index, cards.size)
                    }
                }
            }
            WearScrollIndicator(scrollState)
        }
    }
}

@Composable
private fun CountdownRing(seconds: Int, period: Int, color: Color) {
    val durationLabel = stringResource(R.string.wear_countdown_accessibility, seconds)
    val progress = (seconds.toFloat() / period.coerceAtLeast(1)).coerceIn(0f, 1f)
    val label = when {
        seconds >= 3600 -> stringResource(R.string.wear_countdown_hours, (seconds + 3599) / 3600)
        seconds >= 60 -> stringResource(R.string.wear_countdown_minutes, (seconds + 59) / 60)
        else -> stringResource(R.string.wear_countdown_seconds, seconds)
    }

    Box(
        modifier = Modifier.size(39.dp).clearAndSetSemantics { contentDescription = durationLabel },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val ringWidth = 2.5.dp.toPx()
            val inset = ringWidth / 2
            val arcSize = Size(size.width - ringWidth, size.height - ringWidth)
            drawArc(Mint.copy(alpha = .24f), -90f, 360f, false, Offset(inset, inset), arcSize, style = Stroke(ringWidth))
            if (progress > 0f) {
                drawArc(color, -90f, 360f * progress, false, Offset(inset, inset), arcSize, style = Stroke(ringWidth, cap = StrokeCap.Round))
            }
        }

        Text(label, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun VaultPageIndicator(index: Int, count: Int) {
    val pageLabel = stringResource(R.string.wear_page_accessibility, index + 1, count)
    val accessibility = Modifier.clearAndSetSemantics { contentDescription = pageLabel }
    if (count >= 6) {
        Text(
            text = stringResource(R.string.wear_page_counter, index + 1, count),
            modifier = accessibility,
            color = Quiet,
            fontSize = 12.sp,
            maxLines = 1,
        )
    } else {
        Row(modifier = accessibility, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            repeat(count) {
                Box(Modifier.size(4.dp).background(if (it == index) Quiet else Surface, CircleShape))
            }
        }
    }
}
