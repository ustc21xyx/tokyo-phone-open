package org.tokyophone.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Collections
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import org.tokyophone.data.ApiClient
import org.tokyophone.model.MediaItem
import org.tokyophone.model.RenderJob
import org.tokyophone.platform.BackHandler
import org.tokyophone.ui.components.AsyncImage
import org.tokyophone.ui.components.LightboxImage
import org.tokyophone.ui.components.LightboxState
import org.tokyophone.ui.components.PhoneHomeGesturePill
import org.tokyophone.ui.components.rememberPersistedLazyGridState

private enum class GalleryTab(val title: String, val icon: ImageVector) {
    PHOTOS("图库", Icons.Default.PhotoLibrary),
    ALBUMS("相簿", Icons.Default.Collections),
}

private data class Load<T>(val data: T, val loading: Boolean = true, val failed: Boolean = false)

// Keep cached items visible on refresh. Queue and photos are independent requests.
@Composable
private fun <T> rememberLoad(api: ApiClient, refresh: Int, initial: T, fetch: suspend () -> T): Load<T> {
    var result by remember(api) { mutableStateOf(Load(initial)) }
    LaunchedEffect(api, refresh) {
        result = Load(result.data)
        result = try {
            Load(fetch(), loading = false)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            Load(result.data, loading = false, failed = true)
        }
    }
    return result
}

@Composable
private fun rememberPhotos(api: ApiClient, refresh: Int) =
    rememberLoad(api, refresh, api.cachedMedia) { api.getMedia() }

@Composable
internal fun GalleryScreen(
    api: ApiClient,
    onBack: () -> Unit,
    onBackHome: () -> Unit,
    onPreview: (LightboxState) -> Unit,
) {
    var tab by remember { mutableStateOf(GalleryTab.PHOTOS) }
    var album by remember { mutableStateOf<String?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    val library = rememberPhotos(api, refresh)
    val albums = remember(library.data) {
        library.data.groupBy { it.appSource }.entries.sortedByDescending { it.value.size }
    }
    val selected = album
    val shown = if (selected == null) library.data else albums.firstOrNull { it.key == selected }?.value.orEmpty()
    val browsingAlbums = tab == GalleryTab.ALBUMS && selected == null
    BackHandler(enabled = selected != null) { album = null }

    Column(Modifier.fillMaxSize().background(SetBg).statusBarsPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IosBackButton(if (selected == null) "桌面" else GalleryTab.ALBUMS.title) {
                if (selected == null) onBack() else album = null
            }
            Spacer(Modifier.weight(1f))
            RefreshButton(library.loading) { refresh++ }
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, bottom = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                selected?.let(::albumTitle) ?: tab.title, color = Color.White, fontSize = 32.sp,
                fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (library.data.isNotEmpty()) {
                Text(
                    if (browsingAlbums) "${albums.size} 个相簿" else "${shown.size} 张照片",
                    color = SetSub, fontSize = 14.sp,
                )
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                shown.isEmpty() && library.loading -> CircularProgressIndicator(
                    modifier = Modifier.align(Alignment.Center), color = SetBlue,
                )
                shown.isEmpty() -> Column(
                    Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Icon(tab.icon, contentDescription = null, tint = SetSub, modifier = Modifier.size(42.dp))
                    Text(
                        if (library.failed) "无法加载照片" else if (selected == null) "还没有照片" else "相簿已清空",
                        color = Color.White, fontSize = 18.sp, fontWeight = FontWeight.SemiBold,
                    )
                    if (library.failed) TextButton(onClick = { refresh++ }) { Text("重新加载") }
                }
                browsingAlbums -> AlbumGrid(api, albums) { album = it }
                else -> PhotoGrid(
                    api, shown, onPreview, scrollKey = if (selected == null) "gallery:grid" else "gallery:album:$selected",
                )
            }
        }
        if (library.failed && shown.isNotEmpty()) {
            Text("刷新失败，仍显示缓存照片", color = SetSub, fontSize = 13.sp, modifier = Modifier.padding(12.dp))
        }
        Row(
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp).align(Alignment.CenterHorizontally)
                .widthIn(max = 340.dp).fillMaxWidth().clip(RoundedCornerShape(50)).background(SetGroup).padding(4.dp),
        ) {
            GalleryTab.entries.forEach { item ->
                val active = item == tab
                Row(
                    Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(50))
                        .background(if (active) SetPanelOutline else Color.Transparent)
                        .selectable(selected = active, role = Role.Tab) { tab = item; album = null },
                    horizontalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(item.icon, contentDescription = null, tint = if (active) SetBlue else SetSub, modifier = Modifier.size(19.dp))
                    Text(item.title, color = if (active) Color.White else SetSub, fontSize = 14.sp)
                }
            }
        }
        PhoneHomeGesturePill(lightTheme = false, onGoHome = onBackHome)
    }
}

@Composable
private fun RefreshButton(loading: Boolean, onRefresh: () -> Unit) {
    IconButton(enabled = !loading, onClick = onRefresh) {
        if (loading) CircularProgressIndicator(Modifier.size(18.dp), color = SetBlue, strokeWidth = 2.dp)
        else Icon(Icons.Default.Refresh, contentDescription = "刷新", tint = SetBlue)
    }
}

@Composable
private fun AlbumGrid(
    api: ApiClient,
    albums: List<Map.Entry<String, List<MediaItem>>>,
    select: (String) -> Unit,
) {
    LazyVerticalGrid(
        state = rememberPersistedLazyGridState(api, "gallery:albums", albums.size),
        columns = GridCells.Adaptive(138.dp),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        items(albums, key = { it.key }) { (source, photos) ->
            Column(Modifier.clip(RoundedCornerShape(16.dp)).clickable { select(source) }) {
                Box(Modifier.fillMaxWidth().aspectRatio(1f), contentAlignment = Alignment.TopCenter) {
                    val frame = RoundedCornerShape(16.dp)
                    Box(Modifier.fillMaxWidth(0.85f).height(22.dp).background(SetPanelOutline, frame))
                    AsyncImage(
                        model = api.resolveThumbUrl(photos.first().fileUrl, 400),
                        contentDescription = null, contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().padding(top = 6.dp).clip(frame).background(SetGroup),
                    )
                }
                Row(Modifier.padding(horizontal = 6.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        albumTitle(source), color = Color.White, fontSize = 15.sp, fontWeight = FontWeight.Medium,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
                    )
                    Text(photos.size.toString(), color = SetSub, fontSize = 13.sp)
                }
            }
        }
    }
}

@Composable
private fun PhotoGrid(
    api: ApiClient,
    photos: List<MediaItem>,
    onPreview: (LightboxState) -> Unit,
    scrollKey: String,
    showModel: Boolean = false,
) {
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val columns = (maxWidth / 116.dp).toInt().coerceAtLeast(3)
        LazyVerticalGrid(
            state = rememberPersistedLazyGridState(api, scrollKey, photos.size),
            columns = GridCells.Fixed(columns),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
            modifier = Modifier.fillMaxSize(),
        ) {
            itemsIndexed(photos, key = { _, item -> item.id }) { index, item ->
                AsyncImage(
                    model = api.resolveThumbUrl(item.fileUrl, 360),
                    contentDescription = item.title.ifBlank { "照片 ${index + 1}" },
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.aspectRatio(if (showModel) 0.78f else 1f)
                        .clip(RoundedCornerShape(if (showModel) 8.dp else 3.dp)).background(SetGroup)
                        .clickable {
                            val images = photos.map {
                                val caption = if (showModel && it.model.isNotBlank()) "${it.title} · ${it.model}" else it.title
                                LightboxImage(api.resolveMediaUrl(it.fileUrl), caption)
                            }
                            onPreview(LightboxState(images, index))
                        },
                )
            }
        }
    }
}

@Composable
internal fun RenderQueueSection(
    api: ApiClient,
    onPreview: (LightboxState) -> Unit,
    modifier: Modifier = Modifier,
) {
    var refresh by remember { mutableIntStateOf(0) }
    val jobs = rememberLoad(api, refresh, 0 to emptyList<RenderJob>()) { api.getRenderQueue() }
    val photos = rememberPhotos(api, refresh)
    val (active, recent) = jobs.data
    Column(
        modifier = modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        IosSettingsGroup {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    when {
                        jobs.failed -> "队列加载失败"
                        jobs.loading -> "正在读取队列…"
                        active > 0 -> "$active 个任务进行中"
                        else -> "队列空闲"
                    },
                    color = if (jobs.failed) SetRed else Color.White, fontWeight = FontWeight.SemiBold,
                    fontSize = 15.sp, modifier = Modifier.weight(1f),
                )
                RefreshButton(jobs.loading || photos.loading) { refresh++ }
            }
            recent.take(5).forEach { job ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${job.title.ifBlank { albumTitle(job.appSource) }} (${job.status})",
                        color = if (job.status == "error") SetRed else Color(0xFFC7C7CC),
                        fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (job.fileUrl.isNotBlank()) {
                        Text(
                            "查看", color = SetBlue, fontSize = 13.sp,
                            modifier = Modifier.clickable {
                                onPreview(LightboxState(listOf(LightboxImage(api.resolveMediaUrl(job.fileUrl), job.title))))
                            }.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
            }
        }
        if (photos.failed) Text("照片刷新失败", color = SetSub, fontSize = 13.sp)
        if (photos.data.isNotEmpty()) {
            PhotoGrid(api, photos.data, onPreview, scrollKey = "settings:queue", showModel = true)
        } else if (!photos.loading && !photos.failed) {
            Text("还没有照片", color = SetSub, fontSize = 14.sp, modifier = Modifier.align(Alignment.CenterHorizontally))
        }
    }
}
