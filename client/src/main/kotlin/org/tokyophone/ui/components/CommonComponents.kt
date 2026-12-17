package org.tokyophone.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.*
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.ZoomIn
import androidx.compose.material.icons.filled.ZoomOut
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.tokyophone.ui.screens.PhoneAppRoute
import androidx.compose.ui.draw.shadow
import org.tokyophone.data.ApiClient
import org.tokyophone.platform.desktopUi
import org.tokyophone.ui.theme.AppColors
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.*

fun formatShortTime(ts: Long): String {
    if (ts <= 0L) return ""
    val diff = System.currentTimeMillis() - ts
    return when {
        diff < 60_000 -> "刚刚"
        diff < 3_600_000 -> "${diff / 60_000}分钟前"
        diff < 86_400_000 -> SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ts))
        else -> SimpleDateFormat("MM/dd", Locale.getDefault()).format(Date(ts))
    }
}

fun formatClockTime(ts: Long): String {
    if (ts <= 0L) return ""
    return SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ts))
}

fun formatWorldClockHm(worldMs: Long, fallbackRealMs: Long = 0L): String {
    if (worldMs <= 0L) return formatClockTime(fallbackRealMs)
    val sdf = SimpleDateFormat("HH:mm", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
    return sdf.format(Date(worldMs))
}

fun formatWorldShortTime(worldMs: Long, fallbackRealMs: Long = 0L): String {
    if (worldMs <= 0L) return formatShortTime(fallbackRealMs)
    val sdf = SimpleDateFormat("MM/dd HH:mm", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
    return sdf.format(Date(worldMs))
}

private fun isSameUtcYear(msA: Long, msB: Long): Boolean {
    if (msA <= 0L || msB <= 0L) return true
    val utc = TimeZone.getTimeZone("UTC")
    val calA = Calendar.getInstance(utc).apply { timeInMillis = msA }
    val calB = Calendar.getInstance(utc).apply { timeInMillis = msB }
    return calA.get(Calendar.YEAR) == calB.get(Calendar.YEAR)
}

fun formatWorldSocialRelative(
    worldMs: Long,
    nowWorldMs: Long,
    fallbackRealMs: Long = 0L,
    compact: Boolean = false,
): String {
    val minSuffix = if (compact) "分钟" else "分钟前"
    val hrSuffix = if (compact) "小时" else "小时前"
    if (worldMs <= 0L) {
        if (fallbackRealMs <= 0L) return ""
        val diff = (System.currentTimeMillis() - fallbackRealMs).coerceAtLeast(0L)
        return when {
            diff < 60_000L -> "刚刚"
            diff < 3_600_000L -> "${diff / 60_000L}$minSuffix"
            diff < 86_400_000L -> "${diff / 3_600_000L}$hrSuffix"
            else -> SimpleDateFormat("M月d日", Locale.CHINA).format(Date(fallbackRealMs))
        }
    }
    val utc = TimeZone.getTimeZone("UTC")
    if (nowWorldMs <= 0L) {
        return SimpleDateFormat("M月d日", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
    }
    val diff = nowWorldMs - worldMs
    return when {
        diff in -300_000L until 60_000L -> "刚刚"
        diff in 60_000L until 3_600_000L -> "${diff / 60_000L}$minSuffix"
        diff in 3_600_000L until 86_400_000L -> "${diff / 3_600_000L}$hrSuffix"
        isSameUtcYear(worldMs, nowWorldMs) -> SimpleDateFormat("M月d日", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
        else -> SimpleDateFormat("yyyy年M月d日", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
    }
}

fun formatWorldXDetailTime(worldMs: Long, fallbackRealMs: Long = 0L): String {
    if (worldMs > 0L) {
        val utc = TimeZone.getTimeZone("UTC")
        return SimpleDateFormat("a h:mm · yy/M/d", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
    }
    if (fallbackRealMs > 0L) {
        return SimpleDateFormat("a h:mm · yy/M/d", Locale.CHINA).format(Date(fallbackRealMs))
    }
    return ""
}

fun formatWorldFeedTimestamp(worldMs: Long, nowWorldMs: Long, fallbackRealMs: Long = 0L): String {
    if (worldMs <= 0L) return formatShortTime(fallbackRealMs)
    val utc = TimeZone.getTimeZone("UTC")
    val hm = SimpleDateFormat("HH:mm", Locale.US).apply { timeZone = utc }.format(Date(worldMs))
    if (nowWorldMs <= 0L) {
        return SimpleDateFormat("M月d日 HH:mm", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
    }
    val diff = nowWorldMs - worldMs
    return when {
        diff in -300_000L until 60_000L -> "刚刚"
        diff in 60_000L until 3_600_000L -> "${diff / 60_000L}分钟前"
        diff in 3_600_000L until 86_400_000L -> "${diff / 3_600_000L}小时前 · $hm"
        isSameUtcYear(worldMs, nowWorldMs) -> SimpleDateFormat("M月d日 HH:mm", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
        else -> SimpleDateFormat("yyyy/M/d HH:mm", Locale.CHINA).apply { timeZone = utc }.format(Date(worldMs))
    }
}

fun formatCount(n: Int): String = when {
    n >= 10_000 -> String.format(Locale.US, "%.1f万", n / 10000.0)
    else -> n.toString()
}

fun formatJpy(amount: Int): String = "¥${NumberFormat.getNumberInstance(Locale.US).format(amount)}"

@Composable
fun CharacterAvatar(
    name: String,
    avatarUrl: String,
    api: ApiClient,
    size: Dp = 44.dp,
    borderColor: Color = Color.Transparent,
    onClick: (() -> Unit)? = null,
) {
    val fullUrl = remember(avatarUrl, api.baseUrl) { api.resolveThumbUrl(avatarUrl, 220) }
    val initial = name.trim().firstOrNull()?.toString() ?: "?"
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(Brush.verticalGradient(listOf(Color(0xFFA7ADBA), Color(0xFF80868F))))
            .then(if (borderColor != Color.Transparent) Modifier.border(2.dp, borderColor, CircleShape) else Modifier)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        if (fullUrl.isNotEmpty()) {
            AsyncImage(
                model = fullUrl,
                contentDescription = name,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            Text(
                text = initial,
                color = Color.White,
                fontWeight = FontWeight.Bold,
                fontSize = (size.value * 0.4f).sp,
            )
        }
    }
}
/**
 * 1:1 immersive blurred-aspect-ratio media slot (like real X sensitive media / OnlyFans preview / LINE photo).
 * Displays a Gaussian-blurred real photographic preview at exact aspect ratio; tapping triggers smooth on-demand load.
 * ZERO immersion-breaking AI/NAI wording!
 */
@Composable
fun BlurredPhotoSlot(
    previewImageUrl: String,
    aspectRatio: Float,
    isBusy: Boolean,
    label: String = "点击查看原图",
    subLabel: String = "",
    isLocked: Boolean = false,
    accentColor: Color = Color.White,
    cornerRadius: Dp = 14.dp,
    onClick: () -> Unit,
) {
    val pulse = rememberInfiniteTransition(label = "blur_pulse")
    val alpha by pulse.animateFloat(
        initialValue = 0.55f,
        targetValue = 0.95f,
        animationSpec = infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse),
        label = "pulse_alpha",
    )

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .aspectRatio(aspectRatio)
            .clip(RoundedCornerShape(cornerRadius))
            .background(
                Brush.linearGradient(
                    listOf(Color(0xFF2C2C2E), Color(0xFF1C1C1E), Color(0xFF1C1C1E)),
                ),
            )
            .clickable(enabled = !isBusy, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (previewImageUrl.isNotBlank()) {
            AsyncImage(
                model = previewImageUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .graphicsLayer(scaleX = 1.18f, scaleY = 1.18f)
                    .blur(30.dp),
            )
        }
        // Subtle frosted photographic veil
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        listOf(
                            Color.Black.copy(alpha = 0.30f),
                            Color.Black.copy(alpha = 0.48f),
                            Color.Black.copy(alpha = 0.36f),
                        ),
                    ),
                ),
        )

        if (isBusy) {
            Surface(
                color = Color.Black.copy(alpha = 0.52f),
                shape = RoundedCornerShape(99.dp),
                border = BorderStroke(0.5.dp, Color(0xFF38383A)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        color = accentColor.copy(alpha = alpha),
                        strokeWidth = 2.dp,
                    )
                    Text(
                        "加载中…",
                        color = Color.White,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        } else {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(horizontal = 18.dp),
            ) {
                Surface(
                    color = if (isLocked) accentColor else Color.Black.copy(alpha = 0.56f),
                    shape = RoundedCornerShape(99.dp),
                    border = BorderStroke(0.8.dp, Color.White.copy(alpha = if (isLocked) 0.35f else 0.28f)),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp),
                    ) {
                        Icon(
                            imageVector = if (isLocked) Icons.Default.Lock else Icons.Default.Visibility,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            label,
                            color = Color.White,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                if (subLabel.isNotBlank()) {
                    Text(
                        subLabel,
                        color = Color.White.copy(alpha = 0.82f),
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
/**
 * Subtle phone home gesture bar (replaces heavy top "返回桌面" strip).
 */
@Composable
fun PhoneHomeGesturePill(
    lightTheme: Boolean,
    onGoHome: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (WindowInsets.ime.getBottom(LocalDensity.current) > 0) return
    Box(
        modifier = modifier
            .fillMaxWidth()
            .background(if (lightTheme) Color.White else Color.Transparent)
            .navigationBarsPadding()
            .clickable(onClick = onGoHome)
            .padding(top = 5.dp, bottom = 7.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier
                .width(124.dp)
                .height(4.5.dp)
                .clip(RoundedCornerShape(99.dp))
                .background(if (lightTheme) Color.Black.copy(alpha = 0.22f) else Color.White.copy(alpha = 0.36f)),
        )
    }
}

data class LightboxImage(
    val url: String,
    val caption: String = "",
)

data class LightboxState(
    val images: List<LightboxImage>,
    val initialIndex: Int = 0,
)

@Composable
fun FullScreenImageLightbox(
    images: List<LightboxImage>,
    initialIndex: Int = 0,
    saving: Boolean = false,
    onSave: ((LightboxImage) -> Unit)? = null,
    onDismiss: () -> Unit,
    onSetWallpaper: ((LightboxImage) -> Unit)? = null,
) {
    if (images.isEmpty()) return
    val safeInitial = initialIndex.coerceIn(0, images.lastIndex)
    val pagerState = rememberPagerState(initialPage = safeInitial, pageCount = { images.size })
    var scale by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }

    LaunchedEffect(pagerState.currentPage) {
        scale = 1f
        offset = Offset.Zero
    }

    val currentImage = images.getOrElse(pagerState.currentPage) { images.first() }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black.copy(alpha = 0.98f)),
    ) {
        HorizontalPager(
            state = pagerState,
            userScrollEnabled = scale <= 1.01f,
            modifier = Modifier.fillMaxSize(),
        ) { pageIdx ->
            val item = images[pageIdx]
            val isCurrent = pageIdx == pagerState.currentPage
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(pageIdx) {
                        awaitEachGesture {
                            awaitFirstDown(requireUnconsumed = false)
                            do {
                                val event = awaitPointerEvent()
                                val pressedCount = event.changes.count { it.pressed }
                                if (pressedCount >= 2 || scale > 1.01f) {
                                    val zoom = event.calculateZoom()
                                    val pan = event.calculatePan()
                                    val nextScale = (scale * zoom).coerceIn(1f, 4f)
                                    scale = nextScale
                                    offset = if (nextScale > 1.01f) offset + pan else Offset.Zero
                                    event.changes.forEach { change ->
                                        if (change.positionChanged()) change.consume()
                                    }
                                }
                            } while (event.changes.any { it.pressed })
                        }
                    },
                contentAlignment = Alignment.Center,
            ) {
                AsyncImage(
                    model = item.url,
                    contentDescription = item.caption,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .graphicsLayer(
                            scaleX = if (isCurrent) scale else 1f,
                            scaleY = if (isCurrent) scale else 1f,
                            translationX = if (isCurrent) offset.x else 0f,
                            translationY = if (isCurrent) offset.y else 0f,
                        ),
                )
            }
        }

        if (images.size > 1) {
            Surface(
                color = Color.Black.copy(alpha = 0.62f),
                shape = RoundedCornerShape(99.dp),
                border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .statusBarsPadding()
                    .padding(14.dp),
            ) {
                Text(
                    text = "${pagerState.currentPage + 1} / ${images.size}",
                    color = Color.White,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                )
            }
        }

        Row(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .statusBarsPadding()
                .padding(14.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (desktopUi) {
                IconButton(onClick = {
                    scale = (scale / 1.35f).coerceAtLeast(1f)
                    if (scale == 1f) offset = Offset.Zero
                }, enabled = scale > 1f) {
                    Icon(Icons.Default.ZoomOut, contentDescription = "缩小", tint = Color.White)
                }
                IconButton(onClick = {
                    scale = (scale * 1.35f).coerceAtMost(4f)
                }, enabled = scale < 4f) {
                    Icon(Icons.Default.ZoomIn, contentDescription = "放大", tint = Color.White)
                }
            }

            if (onSave != null) {
                Surface(
                    color = Color.Black.copy(alpha = 0.62f),
                    shape = RoundedCornerShape(99.dp),
                    border = BorderStroke(0.5.dp, Color(0xFF38383A)),
                    modifier = Modifier.clickable(enabled = !saving) { onSave(currentImage) },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 13.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        if (saving) {
                            CircularProgressIndicator(
                                color = Color.White,
                                strokeWidth = 1.8.dp,
                                modifier = Modifier.size(15.dp),
                            )
                            Text("保存中", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        } else {
                            Icon(Icons.Default.Download, contentDescription = "保存原图", tint = Color.White, modifier = Modifier.size(16.dp))
                            Text("保存原图", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            if (onSetWallpaper != null) {
                Row(
                    modifier = Modifier.height(36.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.62f))
                        .clickable { onSetWallpaper(currentImage) }.padding(horizontal = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("设为壁纸", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                }
            }

            IconButton(
                onClick = onDismiss,
                modifier = Modifier
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.62f)),
            ) {
                Icon(Icons.Default.Close, contentDescription = "关闭", tint = Color.White)
            }
        }

        if (currentImage.caption.isNotBlank()) {
            Surface(
                color = Color.Black.copy(alpha = 0.65f),
                shape = RoundedCornerShape(14.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(16.dp),
            ) {
                Text(
                    text = currentImage.caption,
                    color = Color.White.copy(alpha = 0.92f),
                    fontSize = 13.sp,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                )
            }
        }
    }
}
@Composable
fun TopPushBanner(
    visible: Boolean,
    title: String,
    body: String,
    accent: Color = AppColors.LineGreen,
    onDismiss: () -> Unit,
) {
    AnimatedVisibility(
        visible = visible,
        enter = slideInVertically(initialOffsetY = { -it }) + fadeIn(),
        exit = slideOutVertically(targetOffsetY = { -it }) + fadeOut(),
    ) {
        // Looks like a system notification: app icon, name, time and two lines of text.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 10.dp, vertical = 6.dp)
                .shadow(10.dp, RoundedCornerShape(20.dp))
                .clip(RoundedCornerShape(20.dp))
                .background(Color(0xF52C2C2E))
                .clickable(onClick = onDismiss)
                .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val route = bannerRoute(title)
            if (route != null) {
                AuthenticAppIcon(route, 38.dp)
            } else {
                Box(Modifier.size(38.dp).clip(RoundedCornerShape(9.dp)).background(accent))
            }
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        title,
                        color = Color.White,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Text("现在", color = Color(0xFF8E8E93), fontSize = 12.sp)
                }
                if (body.isNotBlank()) {
                    Text(
                        body,
                        color = Color(0xFFE5E5EA),
                        fontSize = 14.sp,
                        lineHeight = 19.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

private fun bannerRoute(title: String): PhoneAppRoute? = listOf(
    "LINE" to PhoneAppRoute.LINE,
    "OnlyFans" to PhoneAppRoute.ONLYFANS,
    "PornHub" to PhoneAppRoute.PRONHUB,
    "Tinder" to PhoneAppRoute.DATING,
    "Pure" to PhoneAppRoute.PURE,
    "Velvet" to PhoneAppRoute.VELVET,
    "外出" to PhoneAppRoute.OFFLINE,
    "工坊" to PhoneAppRoute.STUDIO,
    "相册" to PhoneAppRoute.GALLERY,
    "X" to PhoneAppRoute.X,
).firstOrNull { (prefix, _) -> title == prefix || title.startsWith("$prefix ") || title.startsWith("$prefix·") || title.startsWith("$prefix ·") }?.second

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareToLineBottomSheet(
    payload: org.tokyophone.model.ShareablePostPayload,
    api: ApiClient,
    onDismiss: () -> Unit,
    onSharedStay: (String) -> Unit,
    onSharedOpenChat: (String) -> Unit,
    onSharedOpenPlatformDm: ((String, String) -> Unit)? = null,
) {
    var contacts by remember {
        mutableStateOf(
            api.cachedLineChats.map { it.character }.ifEmpty {
                api.cachedCharacters.filter { it.lineUnlocked && it.isEnabled }
            },
        )
    }
    var allChars by remember { mutableStateOf(api.cachedCharacters) }
    var filterQuery by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        runCatching {
            val freshChats = api.getLineChats()
            val freshChars = api.getCharacters()
            contacts = freshChats.map { it.character }
            allChars = freshChars
        }
    }

    val platBadge = when (payload.itemType.lowercase()) {
        "x_alt" -> "X 小号" to Color(0xFFBF5AF2)
        "x" -> "X 推文" to AppColors.XBlue
        "onlyfans", "of" -> "OnlyFans" to AppColors.OfBlue
        "pure" -> "Pure 闪约" to AppColors.PureCrimson
        else -> "PornHub" to AppColors.PhOrange
    }

    val defaultAuthorDmChannel = when (payload.itemType.lowercase()) {
        "x_alt" -> "x_alt"
        "x" -> "x"
        "onlyfans", "of" -> "onlyfans"
        "pure" -> "pure"
        "phub", "pornhub" -> "phub"
        else -> "line"
    }

    data class ShareTargetEntry(
        val id: String,
        val name: String,
        val avatarUrl: String,
        val sub: String,
        val roleTag: String = "",
        val channel: String = "line",
    )

    val targets = remember(contacts, allChars, payload, filterQuery) {
        val out = LinkedHashMap<String, ShareTargetEntry>()
        if (payload.authorCharId.isNotBlank()) {
            val hit = allChars.find { it.id == payload.authorCharId } ?: contacts.find { it.id == payload.authorCharId }
            val hasLine = hit?.lineUnlocked == true || contacts.any { it.id == payload.authorCharId }
            val ch = if (hasLine) "line" else defaultAuthorDmChannel
            val displayName = if (!hasLine && ch == "pure") payload.authorName.ifBlank { "匿名发布者" } else (hit?.name ?: payload.authorName.ifBlank { "作者本人" })
            out[payload.authorCharId] = ShareTargetEntry(
                id = payload.authorCharId,
                name = displayName,
                avatarUrl = hit?.avatarUrl ?: payload.authorAvatar,
                sub = if (!hasLine && ch == "pure") payload.handle else (hit?.let { "${it.tokyoWard} · ${it.occupation}" } ?: payload.handle),
                roleTag = if (hasLine) "本人·LINE" else "本人·站内私信",
                channel = ch,
            )
        }
        payload.coCreators.forEach { (coId, coName) ->
            if (coId.isNotBlank() && !out.containsKey(coId)) {
                val hit = allChars.find { it.id == coId } ?: contacts.find { it.id == coId }
                val hasLine = hit?.lineUnlocked == true || contacts.any { it.id == coId }
                val ch = if (hasLine) "line" else defaultAuthorDmChannel
                out[coId] = ShareTargetEntry(
                    id = coId,
                    name = hit?.name ?: coName,
                    avatarUrl = hit?.avatarUrl.orEmpty(),
                    sub = hit?.let { "${it.tokyoWard} · ${it.occupation}" } ?: "同片联动创作者",
                    roleTag = if (hasLine) "搭档·LINE" else "搭档·站内私信",
                    channel = ch,
                )
            }
        }
        contacts.forEach { c ->
            if (!out.containsKey(c.id)) {
                out[c.id] = ShareTargetEntry(
                    id = c.id,
                    name = c.name,
                    avatarUrl = c.avatarUrl,
                    sub = listOf(c.tokyoWard, c.occupation).filter { it.isNotBlank() }.joinToString(" · "),
                    roleTag = "LINE好友",
                    channel = "line",
                )
            }
        }
        val q = filterQuery.trim().lowercase()
        if (q.isEmpty()) out.values.toList()
        else out.values.filter { it.name.lowercase().contains(q) || it.sub.lowercase().contains(q) }
    }

    fun send(target: ShareTargetEntry) = api.shareItemToLineInBackground(
        targetCharId = target.id,
        targetCharName = target.name,
        targetCharAvatar = target.avatarUrl,
        payload = payload,
        channel = target.channel,
    )
    val ink = Color(0xFF111111)
    val sub = Color(0xFF8C9097)
    val field = Color(0xFFF3F4F5)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = Color.White,
        dragHandle = {
            Box(
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 2.dp),
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.width(36.dp).height(4.dp).clip(CircleShape).background(Color(0xFFD4D6DA)))
            }
        },
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.fillMaxWidth().height(36.dp), contentAlignment = Alignment.Center) {
                Text("分享到 LINE", color = ink, fontWeight = FontWeight.Bold, fontSize = 17.sp)
            }
            // What is being forwarded.
            Row(
                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(field).padding(10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (payload.previewUrl.isNotBlank()) {
                    AsyncImage(
                        model = api.resolveThumbUrl(payload.previewUrl, 200),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.size(46.dp).clip(RoundedCornerShape(8.dp)),
                    )
                } else {
                    CharacterAvatar(payload.authorName.ifBlank { "?" }, payload.authorAvatar, api, size = 40.dp)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        payload.title.ifBlank { payload.authorName },
                        color = ink,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        listOf(platBadge.first, payload.subtitle).filter { it.isNotBlank() }.joinToString(" · "),
                        color = sub,
                        fontSize = 12.sp,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            if (targets.size > 6 || filterQuery.isNotBlank()) {
                androidx.compose.foundation.text.BasicTextField(
                    value = filterQuery,
                    onValueChange = { filterQuery = it },
                    singleLine = true,
                    textStyle = LocalTextStyle.current.copy(color = ink, fontSize = 14.sp),
                    decorationBox = { inner ->
                        Box(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(field)
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                        ) {
                            if (filterQuery.isEmpty()) Text("搜索", color = sub, fontSize = 14.sp)
                            inner()
                        }
                    },
                )
            }

            if (targets.isEmpty()) {
                Box(Modifier.fillMaxWidth().padding(vertical = 24.dp), contentAlignment = Alignment.Center) {
                    Text("没有匹配的好友", color = sub, fontSize = 14.sp)
                }
            } else {
                androidx.compose.foundation.lazy.LazyColumn(
                    modifier = Modifier.fillMaxWidth().heightIn(max = 340.dp),
                    contentPadding = PaddingValues(bottom = 12.dp),
                ) {
                    items(targets.size, key = { idx -> targets[idx].id }) { idx ->
                        val t = targets[idx]
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CharacterAvatar(t.name, t.avatarUrl, api, size = 44.dp)
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    if (t.roleTag.isNotBlank()) "${t.name}（${t.roleTag}）" else t.name,
                                    color = ink,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 15.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (t.sub.isNotBlank()) {
                                    Text(t.sub, color = sub, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                            // Send and stay here, or send and jump into that chat.
                            Box(
                                modifier = Modifier.height(32.dp).clip(RoundedCornerShape(6.dp))
                                    .border(1.dp, Color(0xFFD5D7DB), RoundedCornerShape(6.dp))
                                    .clickable {
                                        send(t)
                                        onSharedStay(t.name)
                                    }.padding(horizontal = 12.dp),
                                contentAlignment = Alignment.Center,
                            ) { Text("发送", color = ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
                            Box(
                                modifier = Modifier.height(32.dp).clip(RoundedCornerShape(6.dp)).background(if (t.channel == "line") AppColors.LineGreen else platBadge.second)
                                    .clickable {
                                        send(t)
                                        if (t.channel != "line" && onSharedOpenPlatformDm != null) {
                                            onSharedOpenPlatformDm(t.id, t.channel)
                                        } else {
                                            onSharedOpenChat(t.id)
                                        }
                                    }.padding(horizontal = 12.dp),
                                contentAlignment = Alignment.Center,
                            ) { Text("去聊天", color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold) }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Universal persisted LazyListState across Home, Studio Dossier jumps, sub-views, and app restarts.
 * Strict empty-list / pre-layout guard prevents 0-item frames from ever clobbering saved (index, offset) back to (0, 0).
 */
@Composable
fun rememberPersistedLazyListState(
    api: ApiClient,
    scrollKey: String,
    itemCount: Int,
): LazyListState {
    val hasItems = itemCount > 0
    val saved = remember(scrollKey, hasItems) {
        if (scrollKey.isNotBlank() && hasItems) api.getUiScrollPosition(scrollKey) else null
    }
    val state = key(scrollKey, hasItems) {
        rememberLazyListState(
            initialFirstVisibleItemIndex = (saved?.first ?: 0).coerceAtLeast(0),
            initialFirstVisibleItemScrollOffset = (saved?.second ?: 0).coerceAtLeast(0),
        )
    }
    LaunchedEffect(scrollKey, hasItems, state) {
        if (!hasItems || scrollKey.isBlank()) return@LaunchedEffect
        snapshotFlow {
            Triple(
                state.layoutInfo.totalItemsCount,
                state.firstVisibleItemIndex,
                state.firstVisibleItemScrollOffset,
            )
        }.collect { (totalCount, idx, off) ->
            if (totalCount > 0) {
                api.saveUiScrollPosition(scrollKey, idx, off)
            }
        }
    }
    DisposableEffect(scrollKey) {
        onDispose {
            api.flushUiScrollPrefs()
        }
    }
    return state
}

@Composable
fun rememberPersistedLazyGridState(
    api: ApiClient,
    scrollKey: String,
    itemCount: Int,
): LazyGridState {
    val hasItems = itemCount > 0
    val saved = remember(scrollKey, hasItems) {
        if (scrollKey.isNotBlank() && hasItems) api.getUiScrollPosition(scrollKey) else null
    }
    val state = key(scrollKey, hasItems) {
        rememberLazyGridState(
            initialFirstVisibleItemIndex = (saved?.first ?: 0).coerceAtLeast(0),
            initialFirstVisibleItemScrollOffset = (saved?.second ?: 0).coerceAtLeast(0),
        )
    }
    LaunchedEffect(scrollKey, hasItems, state) {
        if (!hasItems || scrollKey.isBlank()) return@LaunchedEffect
        snapshotFlow {
            Triple(
                state.layoutInfo.totalItemsCount,
                state.firstVisibleItemIndex,
                state.firstVisibleItemScrollOffset,
            )
        }.collect { (totalCount, idx, off) ->
            if (totalCount > 0) {
                api.saveUiScrollPosition(scrollKey, idx, off)
            }
        }
    }
    DisposableEffect(scrollKey) {
        onDispose {
            api.flushUiScrollPrefs()
        }
    }
    return state
}

@Composable
fun rememberPersistedScrollState(
    api: ApiClient,
    scrollKey: String,
): ScrollState {
    val saved = remember(scrollKey) {
        if (scrollKey.isNotBlank()) api.getUiScrollPosition(scrollKey)?.second ?: 0 else 0
    }
    val state = key(scrollKey) {
        rememberScrollState(initial = saved.coerceAtLeast(0))
    }
    LaunchedEffect(scrollKey, state) {
        if (scrollKey.isBlank()) return@LaunchedEffect
        snapshotFlow { state.maxValue to state.value }
            .collect { (maxVal, px) ->
                if (maxVal > 0 || px > 0) {
                    api.saveUiScrollPosition(scrollKey, 0, px)
                }
            }
    }
    DisposableEffect(scrollKey) {
        onDispose {
            api.flushUiScrollPrefs()
        }
    }
    return state
}
