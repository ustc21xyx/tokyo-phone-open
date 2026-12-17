package org.tokyophone.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.pullToRefresh
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.tokyophone.platform.DesktopListShortcuts

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DeliberatePullRefreshBox(
    isRefreshing: Boolean,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    accentColor: Color = Color(0xFF64D2FF),
    lightTheme: Boolean = false,
    threshold: Dp = 84.dp,
    onLoadOlder: (() -> Unit)? = null,
    canLoadOlder: Boolean = false,
    isLoadingOlder: Boolean = false,
    reachedOlderEnd: Boolean = false,
    pullUpThreshold: Dp = 88.dp,
    content: @Composable BoxScope.() -> Unit,
) {
    DesktopListShortcuts(enabled && !isRefreshing, onRefresh, canLoadOlder && !isLoadingOlder, onLoadOlder)
    val state = rememberPullToRefreshState()
    val progress = state.distanceFraction
    val density = LocalDensity.current
    val pullUpThresholdPx = with(density) { pullUpThreshold.toPx() }
    var pullUpPx by remember { mutableFloatStateOf(0f) }

    val latestOnLoadOlder by rememberUpdatedState(onLoadOlder)
    val latestCanLoadOlder by rememberUpdatedState(canLoadOlder)
    val latestIsLoadingOlder by rememberUpdatedState(isLoadingOlder)
    val latestReachedOlderEnd by rememberUpdatedState(reachedOlderEnd)

    val pullUpConnection = remember(pullUpThresholdPx) {
        object : NestedScrollConnection {
            override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
                // If user reverses direction back down while holding bottom pull-up, smoothly unwind indicator first
                if (source == NestedScrollSource.UserInput && pullUpPx > 0f && available.y > 0f) {
                    val consume = minOf(pullUpPx, available.y)
                    pullUpPx = (pullUpPx - consume).coerceAtLeast(0f)
                    return Offset(0f, consume)
                }
                return Offset.Zero
            }

            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                val hasBottomFeature = latestOnLoadOlder != null || latestReachedOlderEnd
                if (!hasBottomFeature || source != NestedScrollSource.UserInput) return Offset.Zero
                // Reset immediately whenever list is still scrolling normally!
                if (consumed.y != 0f) {
                    if (pullUpPx != 0f) pullUpPx = 0f
                    return Offset.Zero
                }
                if (available.y < 0f) {
                    // User dragged upward past the bottom edge of LazyColumn
                    val delta = -available.y * 0.52f
                    pullUpPx = (pullUpPx + delta).coerceAtMost(pullUpThresholdPx * 1.45f)
                    return Offset(0f, available.y)
                } else if (available.y > 0f && pullUpPx > 0f) {
                    pullUpPx = 0f
                }
                return Offset.Zero
            }

            override suspend fun onPreFling(available: Velocity): Velocity {
                if (pullUpPx >= pullUpThresholdPx && latestCanLoadOlder && !latestIsLoadingOlder) {
                    latestOnLoadOlder?.invoke()
                }
                pullUpPx = 0f
                return Velocity.Zero
            }
        }
    }

    val pullUpFraction = (pullUpPx / pullUpThresholdPx).coerceIn(0f, 1.5f)

    Box(
        modifier = modifier
            .nestedScroll(pullUpConnection)
            .pullToRefresh(
                isRefreshing = isRefreshing,
                state = state,
                enabled = enabled && !isRefreshing,
                threshold = threshold,
                onRefresh = onRefresh,
            ),
    ) {
        content()

        // Top pull-down refresh indicator + live cue pill
        Column(
            modifier = Modifier.align(Alignment.TopCenter),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            PullToRefreshDefaults.Indicator(
                isRefreshing = isRefreshing,
                state = state,
                threshold = threshold,
            )
            if (enabled && !isRefreshing && progress > 0.18f) {
                val ready = progress >= 1f
                val bg = if (lightTheme) {
                    if (ready) accentColor else Color(0xEEFFFFFF)
                } else {
                    if (ready) accentColor.copy(alpha = 0.92f) else Color(0xDD1C1C1E)
                }
                val fg = if (ready) {
                    if (lightTheme) Color.White else Color(0xFF000000)
                } else {
                    if (lightTheme) Color(0xFF636366) else Color(0xFFC7C7CC)
                }
                Surface(
                    color = bg,
                    shape = RoundedCornerShape(99.dp),
                    border = BorderStroke(
                        0.8.dp,
                        if (ready) accentColor else if (lightTheme) Color(0xFF0A84FF) else Color(0xFF48484A),
                    ),
                    modifier = Modifier.padding(top = 4.dp),
                ) {
                    Text(
                        text = if (ready) "松手立即刷新" else "继续下拉刷新",
                        color = fg,
                        fontSize = 12.sp,
                        fontWeight = if (ready) FontWeight.Bold else FontWeight.Medium,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                    )
                }
            }
        }

        // Bottom pull-up older archive cue pill (zero bounce/false triggers!)
        if ((onLoadOlder != null || reachedOlderEnd) && !isLoadingOlder && pullUpFraction > 0.22f) {
            val ready = pullUpFraction >= 1f && canLoadOlder
            val text = when {
                reachedOlderEnd || !canLoadOlder -> "已翻到最早一条 · 到底了"
                ready -> "松手翻看更早内容"
                else -> "继续上拉翻看更早内容"
            }
            val bg = if (lightTheme) {
                if (ready) accentColor else Color(0xEEFFFFFF)
            } else {
                if (ready) accentColor.copy(alpha = 0.92f) else Color(0xDD1C1C1E)
            }
            val fg = if (ready) {
                if (lightTheme) Color.White else Color(0xFF000000)
            } else {
                if (lightTheme) Color(0xFF636366) else Color(0xFFC7C7CC)
            }
            Surface(
                color = bg,
                shape = RoundedCornerShape(99.dp),
                border = BorderStroke(
                    0.8.dp,
                    if (ready) accentColor else if (lightTheme) Color(0xFF0A84FF) else Color(0xFF48484A),
                ),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 18.dp),
            ) {
                Text(
                    text = text,
                    color = fg,
                    fontSize = 12.sp,
                    fontWeight = if (ready) FontWeight.Bold else FontWeight.Medium,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                )
            }
        }
    }
}
