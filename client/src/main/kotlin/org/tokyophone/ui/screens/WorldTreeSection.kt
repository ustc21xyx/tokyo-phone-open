package org.tokyophone.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import org.tokyophone.data.ApiClient
import org.tokyophone.model.SaveCharBrief
import org.tokyophone.model.SaveSlot
import org.tokyophone.model.WorldlineState
import org.tokyophone.ui.components.AsyncImage
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val WtCanvasBg = Color(0xFF0A0C12)
private val WtGridDot = Color(0xFF1F2433)
private val WtBgCard = Color(0xFF181A20)
private val WtBgElevated = Color(0xFF232630)
private val WtSub = Color(0xFF8E8E93)
private val WtSep = Color(0xFF2C2C2E)
private val WtBlue = Color(0xFF0A84FF)
private val WtCyan = Color(0xFF32ADE6)
private val WtPurple = Color(0xFFBF5AF2)
private val WtGreen = Color(0xFF30D158)
private val WtAmber = Color(0xFFFF9F0A)
private val WtRed = Color(0xFFFF453A)
private val WtPink = Color(0xFFFF375F)

private val BranchPalette = listOf(WtCyan, WtPurple, WtGreen, WtAmber, WtPink, WtBlue)
private const val LIVE_NODE_ID = "__live_current__"

private fun branchColorFor(worldlineId: String): Color {
    val num = worldlineId.substringAfter("wl_", "").toIntOrNull()
    if (num != null && num > 0) return BranchPalette[(num - 1) % BranchPalette.size]
    val h = (worldlineId.hashCode() and 0x7FFFFFFF)
    return BranchPalette[h % BranchPalette.size]
}

private fun kindShortTag(kind: String): Pair<String, Color> = when (kind) {
    "live" -> "当前实时" to WtGreen
    "world_origin" -> "世界起点" to WtCyan
    "manual" -> "手动" to WtBlue
    "clear_memory_backup" -> "清空记忆" to WtAmber
    "clear_world_backup" -> "清空世界" to WtRed
    "load_backup" -> "读档备份" to WtPurple
    else -> "自动备份" to WtSub
}

private data class GraphNode(
    val id: String,
    val parentId: String?,
    val title: String,
    val kind: String,
    val worldlineId: String,
    val worldlineLabel: String,
    val worldTimeLabel: String,
    val createdAt: Long,
    val charactersCount: Int,
    val lineMessagesCount: Int,
    val topCharacters: List<SaveCharBrief>,
    val isLive: Boolean,
    val slot: SaveSlot?,
)

private data class PositionedNode(
    val node: GraphNode,
    val xDp: Dp,
    val yDp: Dp,
    val depth: Int,
)

private data class TreeEdge(
    val parent: PositionedNode,
    val child: PositionedNode,
    val isActivePath: Boolean,
    val isLiveEdge: Boolean,
)

private data class TreeLayoutResult(
    val nodes: List<PositionedNode>,
    val edges: List<TreeEdge>,
    val canvasWidthDp: Dp,
    val canvasHeightDp: Dp,
    val nodeWidthDp: Dp,
    val nodeHeightDp: Dp,
    val activePathIds: Set<String>,
)

private fun computeTreeLayout(
    saves: List<SaveSlot>,
    currentWorldline: WorldlineState?,
    compact: Boolean,
): TreeLayoutResult {
    val nodeW = if (compact) 128.dp else 158.dp
    val nodeH = if (compact) 68.dp else 84.dp
    val hGap = if (compact) 18.dp else 24.dp
    val vGap = if (compact) 38.dp else 48.dp
    val padX = 24.dp
    val padY = 24.dp

    val allNodes = mutableListOf<GraphNode>()
    val byId = HashMap<String, GraphNode>()

    for (s in saves) {
        val gn = GraphNode(
            id = s.id,
            parentId = s.parentSaveId,
            title = s.name,
            kind = s.kind,
            worldlineId = s.worldlineId,
            worldlineLabel = s.worldlineLabel,
            worldTimeLabel = s.worldTimeLabel,
            createdAt = s.createdAt,
            charactersCount = s.charactersCount,
            lineMessagesCount = s.lineMessagesCount,
            topCharacters = s.topCharacters,
            isLive = false,
            slot = s,
        )
        allNodes.add(gn)
        byId[gn.id] = gn
    }

    // Attach live current world node to activeSaveId (or newest save if none)
    val liveParentId = currentWorldline?.activeSaveId?.takeIf { byId.containsKey(it) }
        ?: saves.maxByOrNull { it.createdAt }?.id
    val liveNode = GraphNode(
        id = LIVE_NODE_ID,
        parentId = liveParentId,
        title = "当前世界（实时）",
        kind = "live",
        worldlineId = currentWorldline?.worldlineId ?: "wl_1",
        worldlineLabel = currentWorldline?.worldlineLabel ?: "主世界线 α",
        worldTimeLabel = currentWorldline?.worldTimeLabel ?: "",
        createdAt = System.currentTimeMillis(),
        charactersCount = currentWorldline?.charactersCount ?: 0,
        lineMessagesCount = currentWorldline?.lineMessagesCount ?: 0,
        topCharacters = currentWorldline?.topCharacters ?: emptyList(),
        isLive = true,
        slot = null,
    )
    allNodes.add(liveNode)
    byId[LIVE_NODE_ID] = liveNode

    // Build adjacency (parent -> children)
    val childrenMap = HashMap<String, MutableList<GraphNode>>()
    val roots = mutableListOf<GraphNode>()
    for (n in allNodes) {
        val pid = n.parentId
        if (pid != null && pid != n.id && byId.containsKey(pid)) {
            childrenMap.getOrPut(pid) { mutableListOf() }.add(n)
        } else {
            roots.add(n)
        }
    }
    roots.sortBy { it.createdAt }
    childrenMap.values.forEach { kids ->
        kids.sortWith(compareBy<GraphNode> { it.isLive }.thenBy { it.createdAt })
    }

    // Compute active path from root down to LIVE_NODE_ID
    val activePathIds = HashSet<String>()
    var cur: String? = LIVE_NODE_ID
    var guard = 0
    while (cur != null && guard++ < 500) {
        activePathIds.add(cur)
        val p = byId[cur]?.parentId
        cur = if (p != null && p != cur && byId.containsKey(p)) p else null
    }

    // Recursive leaf-column tree layout (Reingold-Tilford style)
    val visited = HashSet<String>()
    val positionedMap = LinkedHashMap<String, PositionedNode>()
    var nextLeafCol = 0f
    var maxDepth = 0

    fun layoutSubtree(node: GraphNode, depth: Int): Float {
        if (!visited.add(node.id)) return nextLeafCol
        if (depth > maxDepth) maxDepth = depth
        val kids = childrenMap[node.id].orEmpty().filter { it.id !in visited }
        val colX = if (kids.isEmpty()) {
            val c = nextLeafCol
            nextLeafCol += 1f
            c
        } else {
            val childCols = kids.map { layoutSubtree(it, depth + 1) }
            (childCols.first() + childCols.last()) / 2f
        }
        val xDp = padX + (nodeW + hGap) * colX
        val yDp = padY + (nodeH + vGap) * depth
        positionedMap[node.id] = PositionedNode(node = node, xDp = xDp, yDp = yDp, depth = depth)
        return colX
    }

    for (r in roots) {
        layoutSubtree(r, 0)
    }
    for (n in allNodes) {
        if (n.id !in visited) layoutSubtree(n, 0)
    }

    val positionedList = positionedMap.values.toList()
    val edges = mutableListOf<TreeEdge>()
    for (pNode in positionedList) {
        val pid = pNode.node.parentId ?: continue
        val parentPos = positionedMap[pid] ?: continue
        edges.add(
            TreeEdge(
                parent = parentPos,
                child = pNode,
                isActivePath = (parentPos.node.id in activePathIds && pNode.node.id in activePathIds),
                isLiveEdge = pNode.node.isLive,
            )
        )
    }

    val totalCols = nextLeafCol.coerceAtLeast(1f)
    val canvasW = (padX * 2) + (nodeW + hGap) * totalCols - hGap
    val canvasH = (padY * 2) + (nodeH + vGap) * (maxDepth + 1) - vGap

    return TreeLayoutResult(
        nodes = positionedList,
        edges = edges,
        canvasWidthDp = canvasW.coerceAtLeast(360.dp),
        canvasHeightDp = canvasH.coerceAtLeast(320.dp),
        nodeWidthDp = nodeW,
        nodeHeightDp = nodeH,
        activePathIds = activePathIds,
    )
}

private fun formatNodeTime(ts: Long): String {
    if (ts <= 0L) return ""
    return SimpleDateFormat("MM/dd HH:mm", Locale.getDefault()).format(Date(ts))
}

@Composable
fun WorldTreeSection(
    api: ApiClient,
    saves: List<SaveSlot>,
    currentWorldline: WorldlineState?,
    onRefreshSaves: () -> Unit,
    onWorldMutated: () -> Unit,
    onToast: (String, String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var compactView by remember { mutableStateOf(false) }
    var selectedNodeId by remember { mutableStateOf(LIVE_NODE_ID) }

    // Dialog states
    var showCreateDialog by remember { mutableStateOf(false) }
    var createName by remember { mutableStateOf("") }
    var createNote by remember { mutableStateOf("") }

    var editingSlot by remember { mutableStateOf<SaveSlot?>(null) }
    var editName by remember { mutableStateOf("") }
    var editNote by remember { mutableStateOf("") }
    var editWorldlineLabel by remember { mutableStateOf("") }

    var confirmLoadSlot by remember { mutableStateOf<SaveSlot?>(null) }
    var backupBeforeLoad by remember { mutableStateOf(false) }

    var confirmDeleteSlot by remember { mutableStateOf<SaveSlot?>(null) }
    var showClearPicker by remember { mutableStateOf(false) }
    var confirmClearMode by remember { mutableStateOf<String?>(null) }
    var backupBeforeClear by remember { mutableStateOf(true) }

    val layout = remember(saves, currentWorldline, compactView) {
        computeTreeLayout(saves, currentWorldline, compactView)
    }

    // Keep selectedNodeId valid
    val selectedNode = remember(layout, selectedNodeId) {
        layout.nodes.find { it.node.id == selectedNodeId }?.node
            ?: layout.nodes.find { it.node.isLive }?.node
            ?: layout.nodes.lastOrNull()?.node
    }

    val hScroll = rememberScrollState()
    val vScroll = rememberScrollState()

    // Auto-scroll to the bottom (live node) on first load
    LaunchedEffect(layout.nodes.size) {
        vScroll.scrollTo(vScroll.maxValue)
    }

    Column(
        modifier = modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // 1. Compact Top Toolbar
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Zoom / View density toggle
            Surface(
                color = WtBgCard,
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(0.7.dp, WtSep),
                modifier = Modifier.clickable { compactView = !compactView },
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        if (compactView) Icons.Default.ZoomIn else Icons.Default.ZoomOut,
                        contentDescription = null,
                        tint = WtCyan,
                        modifier = Modifier.size(15.dp),
                    )
                    Text(
                        if (compactView) "全景" else "标准",
                        color = Color.White,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }

            Spacer(Modifier.weight(1f))

            // Record current node button
            Button(
                onClick = {
                    createName = ""
                    createNote = ""
                    showCreateDialog = true
                },
                enabled = !busy,
                colors = ButtonDefaults.buttonColors(containerColor = WtBlue),
                shape = RoundedCornerShape(10.dp),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                modifier = Modifier.height(34.dp),
            ) {
                Icon(Icons.Default.Add, contentDescription = null, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(4.dp))
                Text("记录节点", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }

            // Clear / Reset menu button
            OutlinedButton(
                onClick = { showClearPicker = true },
                enabled = !busy,
                border = BorderStroke(1.dp, WtRed.copy(alpha = 0.6f)),
                shape = RoundedCornerShape(10.dp),
                contentPadding = PaddingValues(horizontal = 11.dp, vertical = 6.dp),
                modifier = Modifier.height(34.dp),
            ) {
                Icon(Icons.Default.RestartAlt, contentDescription = null, tint = WtRed, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(4.dp))
                Text("清空", color = WtRed, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        // 2. Interactive 2D World Tree Canvas (fills main viewport!)
        Surface(
            color = WtCanvasBg,
            shape = RoundedCornerShape(18.dp),
            border = BorderStroke(1.dp, WtSep),
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .horizontalScroll(hScroll)
                    .verticalScroll(vScroll),
            ) {
                val density = LocalDensity.current
                Box(
                    modifier = Modifier
                        .width(layout.canvasWidthDp)
                        .height(layout.canvasHeightDp),
                ) {
                    // Background dot-grid + Bezier tree branch edges
                    Canvas(modifier = Modifier.fillMaxSize()) {
                        // Subtle dot grid
                        val stepPx = with(density) { 26.dp.toPx() }
                        var gx = stepPx
                        while (gx < size.width) {
                            var gy = stepPx
                            while (gy < size.height) {
                                drawCircle(color = WtGridDot, radius = 1.2f, center = Offset(gx, gy))
                                gy += stepPx
                            }
                            gx += stepPx
                        }

                        val wPx = with(density) { layout.nodeWidthDp.toPx() }
                        val hPx = with(density) { layout.nodeHeightDp.toPx() }

                        for (edge in layout.edges) {
                            val sx = with(density) { edge.parent.xDp.toPx() } + wPx / 2f
                            val sy = with(density) { edge.parent.yDp.toPx() } + hPx
                            val ex = with(density) { edge.child.xDp.toPx() } + wPx / 2f
                            val ey = with(density) { edge.child.yDp.toPx() }
                            val midY = (sy + ey) / 2f

                            val path = Path().apply {
                                moveTo(sx, sy)
                                cubicTo(sx, midY, ex, midY, ex, ey)
                            }
                            val edgeColor = branchColorFor(edge.child.node.worldlineId)

                            if (edge.isActivePath) {
                                // Soft glow under active worldline path
                                drawPath(
                                    path = path,
                                    color = edgeColor.copy(alpha = 0.24f),
                                    style = Stroke(width = 7.dp.toPx(), cap = StrokeCap.Round),
                                )
                            }
                            drawPath(
                                path = path,
                                color = if (edge.isActivePath) edgeColor else edgeColor.copy(alpha = 0.55f),
                                style = Stroke(
                                    width = if (edge.isActivePath) 2.6.dp.toPx() else 1.8.dp.toPx(),
                                    cap = StrokeCap.Round,
                                    pathEffect = if (edge.isLiveEdge) PathEffect.dashPathEffect(floatArrayOf(12f, 8f), 0f) else null,
                                ),
                            )
                            // Anchor dots at parent bottom and child top
                            drawCircle(color = edgeColor, radius = 3.dp.toPx(), center = Offset(sx, sy))
                            drawCircle(color = edgeColor, radius = 3.dp.toPx(), center = Offset(ex, ey))
                        }
                    }

                    // Render every node card at its exact 2D tree coordinates
                    for (pos in layout.nodes) {
                        val n = pos.node
                        val branchColor = branchColorFor(n.worldlineId)
                        val isSelected = selectedNode?.id == n.id
                        val isOnActivePath = n.id in layout.activePathIds
                        val (tagText, tagColor) = kindShortTag(n.kind)

                        Surface(
                            color = if (n.isLive) Color(0xFF14221C) else WtBgCard,
                            shape = RoundedCornerShape(13.dp),
                            border = BorderStroke(
                                width = when {
                                    isSelected -> 2.dp
                                    n.isLive -> 1.5.dp
                                    isOnActivePath -> 1.1.dp
                                    else -> 0.8.dp
                                },
                                color = when {
                                    isSelected -> Color.White
                                    n.isLive -> WtGreen
                                    isOnActivePath -> branchColor
                                    else -> branchColor.copy(alpha = 0.45f)
                                },
                            ),
                            modifier = Modifier
                                .offset(x = pos.xDp, y = pos.yDp)
                                .width(layout.nodeWidthDp)
                                .height(layout.nodeHeightDp)
                                .clickable { selectedNodeId = n.id },
                        ) {
                            Column(
                                modifier = Modifier.fillMaxSize().padding(horizontal = 9.dp, vertical = 7.dp),
                                verticalArrangement = Arrangement.SpaceBetween,
                            ) {
                                // Top row: color dot + title
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(8.dp)
                                            .clip(CircleShape)
                                            .background(if (n.isLive) WtGreen else branchColor),
                                    )
                                    Text(
                                        n.title,
                                        color = Color.White,
                                        fontSize = if (compactView) 11.5.sp else 12.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }

                                // Middle row: avatars + world time
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    if (n.topCharacters.isNotEmpty()) {
                                        Row(horizontalArrangement = Arrangement.spacedBy((-5).dp)) {
                                            for (c in n.topCharacters.take(3)) {
                                                if (c.avatarUrl.isNotBlank()) {
                                                    AsyncImage(
                                                        model = api.resolveThumbUrl(c.avatarUrl, 96),
                                                        contentDescription = null,
                                                        contentScale = ContentScale.Crop,
                                                        modifier = Modifier
                                                            .size(if (compactView) 16.dp else 20.dp)
                                                            .clip(CircleShape)
                                                            .border(1.dp, WtCanvasBg, CircleShape)
                                                            .background(WtSep),
                                                    )
                                                } else {
                                                    Box(
                                                        modifier = Modifier
                                                            .size(if (compactView) 16.dp else 20.dp)
                                                            .clip(CircleShape)
                                                            .border(1.dp, WtCanvasBg, CircleShape)
                                                            .background(WtSep),
                                                        contentAlignment = Alignment.Center,
                                                    ) {
                                                        Text(c.name.take(1), color = Color.White, fontSize = 8.sp)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    Text(
                                        n.worldTimeLabel.ifBlank { formatNodeTime(n.createdAt) },
                                        color = Color(0xFFC7C7CC),
                                        fontSize = if (compactView) 9.5.sp else 10.5.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                }

                                // Bottom row: tag + mini stats
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Surface(
                                        color = tagColor.copy(alpha = 0.2f),
                                        shape = RoundedCornerShape(5.dp),
                                    ) {
                                        Text(
                                            tagText,
                                            color = tagColor,
                                            fontSize = 9.5.sp,
                                            fontWeight = FontWeight.Medium,
                                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp),
                                        )
                                    }
                                    Text(
                                        "${n.charactersCount}人·${n.lineMessagesCount}讯",
                                        color = WtSub,
                                        fontSize = 9.5.sp,
                                        maxLines = 1,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        // 3. Bottom Selected Node Inspector Dock
        selectedNode?.let { node ->
            val branchColor = branchColorFor(node.worldlineId)
            val slot = node.slot
            Surface(
                color = WtBgCard,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, branchColor.copy(alpha = 0.55f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(7.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(Modifier.size(9.dp).clip(CircleShape).background(if (node.isLive) WtGreen else branchColor))
                        Text(
                            node.title,
                            color = Color.White,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Surface(color = branchColor.copy(alpha = 0.18f), shape = RoundedCornerShape(6.dp)) {
                            Text(
                                node.worldlineLabel,
                                color = branchColor,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }

                    val statsText = if (slot != null) {
                        "${slot.worldTimeLabel.ifBlank { formatNodeTime(slot.createdAt) }} · ${slot.charactersCount}人 · ${slot.lineMessagesCount}聊天 · ${slot.offlineSessionsCount}线下 · ${slot.memoriesCount}记忆 · ${slot.mediaCount}相册"
                    } else {
                        val wl = currentWorldline
                        "${wl?.worldTimeLabel.orEmpty().ifBlank { "当前实时状态" }} · ${wl?.charactersCount ?: 0}人 · ${wl?.lineMessagesCount ?: 0}聊天 · ${wl?.offlineSessionsCount ?: 0}线下 · ${wl?.memoriesCount ?: 0}记忆 · ${wl?.mediaCount ?: 0}相册"
                    }
                    Text(statsText, color = WtSub, fontSize = 11.5.sp, lineHeight = 16.sp)

                    val chars = slot?.topCharacters ?: currentWorldline?.topCharacters.orEmpty()
                    if (chars.isNotEmpty()) {
                        CharacterAvatarStrip(api = api, chars = chars)
                    }

                    val snippet = if (slot != null) {
                        slot.note.ifBlank { slot.latestSnippet }
                    } else {
                        currentWorldline?.latestSnippet.orEmpty()
                    }
                    if (snippet.isNotBlank()) {
                        Text(
                            if (slot != null && slot.note.isNotBlank()) "备注：$snippet" else snippet,
                            color = Color(0xFFD1D1D6),
                            fontSize = 12.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (slot != null) {
                            Button(
                                onClick = {
                                    backupBeforeLoad = false
                                    confirmLoadSlot = slot
                                },
                                enabled = !busy,
                                colors = ButtonDefaults.buttonColors(containerColor = WtBlue),
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                                modifier = Modifier.height(34.dp),
                            ) {
                                Icon(Icons.Default.History, contentDescription = null, modifier = Modifier.size(15.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("跃迁读档", fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                            }
                            OutlinedButton(
                                onClick = {
                                    editingSlot = slot
                                    editName = slot.name
                                    editNote = slot.note
                                    editWorldlineLabel = slot.worldlineLabel
                                },
                                enabled = !busy,
                                border = BorderStroke(0.8.dp, WtSep),
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                modifier = Modifier.height(34.dp),
                            ) {
                                Text("编辑备注", color = Color(0xFFE5E5EA), fontSize = 12.sp)
                            }
                            Spacer(Modifier.weight(1f))
                            IconButton(
                                onClick = { confirmDeleteSlot = slot },
                                enabled = !busy,
                                modifier = Modifier.size(32.dp),
                            ) {
                                Icon(Icons.Default.DeleteOutline, contentDescription = "删除", tint = WtSub, modifier = Modifier.size(19.dp))
                            }
                        } else {
                            Button(
                                onClick = {
                                    createName = ""
                                    createNote = ""
                                    showCreateDialog = true
                                },
                                enabled = !busy,
                                colors = ButtonDefaults.buttonColors(containerColor = WtGreen),
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                                modifier = Modifier.height(34.dp),
                            ) {
                                Icon(Icons.Default.Save, contentDescription = null, tint = Color.Black, modifier = Modifier.size(15.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("记录当前节点", color = Color.Black, fontSize = 12.5.sp, fontWeight = FontWeight.Bold)
                            }
                            OutlinedButton(
                                onClick = { backupBeforeClear = true; confirmClearMode = "clear_memory" },
                                enabled = !busy,
                                border = BorderStroke(0.8.dp, WtAmber.copy(alpha = 0.7f)),
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                modifier = Modifier.height(34.dp),
                            ) {
                                Text("清空记忆", color = WtAmber, fontSize = 12.sp)
                            }
                            OutlinedButton(
                                onClick = { backupBeforeClear = true; confirmClearMode = "clear_world" },
                                enabled = !busy,
                                border = BorderStroke(0.8.dp, WtRed.copy(alpha = 0.7f)),
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                                modifier = Modifier.height(34.dp),
                            ) {
                                Text("清空世界", color = WtRed, fontSize = 12.sp)
                            }
                        }
                    }
                }
            }
        }
    }

    // ─── Dialog: Choose Clear Memory vs Clear World ───
    if (showClearPicker) {
        AlertDialog(
            onDismissRequest = { showClearPicker = false },
            containerColor = WtBgCard,
            title = { Text("选择清空方式", color = Color.White, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        "两种清空都会先自动存一份备份节点到世界树，且保留相册图片与 API/模型设置，随时可读档恢复。",
                        color = WtSub,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                    Surface(
                        color = WtAmber.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth().clickable {
                            showClearPicker = false
                            backupBeforeClear = true; confirmClearMode = "clear_memory"
                        },
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text("清空记忆（重开本周目）", color = WtAmber, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            Text("保留全部角色与相册；清空聊天、线下、记忆、预约与帖子视频，重置关系状态与时钟。", color = Color(0xFFD1D1D6), fontSize = 12.sp, lineHeight = 17.sp)
                        }
                    }
                    Surface(
                        color = WtRed.copy(alpha = 0.14f),
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth().clickable {
                            showClearPicker = false
                            backupBeforeClear = true; confirmClearMode = "clear_world"
                        },
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text("清空世界（回到空白世界）", color = WtRed, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                            Text("清空全部角色、聊天、线下、记忆、预约与帖子视频，仅保留相册与 API/模型设置，开启全新空白世界线。", color = Color(0xFFD1D1D6), fontSize = 12.sp, lineHeight = 17.sp)
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { showClearPicker = false }) { Text("取消", color = WtSub) }
            },
        )
    }

    // ─── Dialog: Create Save Node ───
    if (showCreateDialog) {
        AlertDialog(
            onDismissRequest = { if (!busy) showCreateDialog = false },
            containerColor = WtBgCard,
            title = { Text("记录当前世界线节点", color = Color.White, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = createName,
                        onValueChange = { createName = it },
                        label = { Text("节点名称（留空按世界时间命名）", fontSize = 12.sp) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 14.sp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = WtBlue,
                            unfocusedBorderColor = WtSep,
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                        ),
                    )
                    OutlinedTextField(
                        value = createNote,
                        onValueChange = { createNote = it },
                        label = { Text("备注（可选，记一下这个档在干嘛）", fontSize = 12.sp) },
                        minLines = 2,
                        maxLines = 4,
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 13.sp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = WtBlue,
                            unfocusedBorderColor = WtSep,
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                        ),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        scope.launch {
                            runCatching {
                                val created = api.createSave(createName.trim(), createNote.trim())
                                showCreateDialog = false
                                selectedNodeId = created.id
                                onRefreshSaves()
                                onToast("节点已记录", "${created.worldlineLabel} · ${created.name}")
                            }.onFailure {
                                onToast("保存失败", it.message ?: "")
                            }
                            busy = false
                        }
                    },
                ) { Text(if (busy) "保存中…" else "保存节点", color = WtBlue, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { showCreateDialog = false }) { Text("取消", color = WtSub) }
            },
        )
    }

    // ─── Dialog: Edit Save Node Meta ───
    editingSlot?.let { target ->
        AlertDialog(
            onDismissRequest = { if (!busy) editingSlot = null },
            containerColor = WtBgCard,
            title = { Text("编辑节点信息", color = Color.White, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = editName,
                        onValueChange = { editName = it },
                        label = { Text("节点名称", fontSize = 12.sp) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 14.sp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = WtBlue,
                            unfocusedBorderColor = WtSep,
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                        ),
                    )
                    OutlinedTextField(
                        value = editWorldlineLabel,
                        onValueChange = { editWorldlineLabel = it },
                        label = { Text("所属世界线名", fontSize = 12.sp) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 13.sp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = WtBlue,
                            unfocusedBorderColor = WtSep,
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                        ),
                    )
                    OutlinedTextField(
                        value = editNote,
                        onValueChange = { editNote = it },
                        label = { Text("节点备注", fontSize = 12.sp) },
                        minLines = 2,
                        maxLines = 4,
                        modifier = Modifier.fillMaxWidth(),
                        textStyle = LocalTextStyle.current.copy(color = Color.White, fontSize = 13.sp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = WtBlue,
                            unfocusedBorderColor = WtSep,
                            focusedTextColor = Color.White,
                            unfocusedTextColor = Color.White,
                        ),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        scope.launch {
                            runCatching {
                                api.updateSaveMeta(
                                    saveId = target.id,
                                    name = editName.trim().ifBlank { target.name },
                                    note = editNote.trim(),
                                    worldlineLabel = editWorldlineLabel.trim().ifBlank { target.worldlineLabel },
                                )
                                editingSlot = null
                                onRefreshSaves()
                                onToast("节点已更新", editName.trim().ifBlank { target.name })
                            }.onFailure {
                                onToast("更新失败", it.message ?: "")
                            }
                            busy = false
                        }
                    },
                ) { Text(if (busy) "保存中…" else "保存", color = WtBlue, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { editingSlot = null }) { Text("取消", color = WtSub) }
            },
        )
    }

    // ─── Dialog: Confirm Load Save ───
    confirmLoadSlot?.let { slot ->
        AlertDialog(
            onDismissRequest = { if (!busy) confirmLoadSlot = null },
            containerColor = WtBgCard,
            title = { Text("跃迁至此节点？", color = Color.White, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        "${slot.worldlineLabel} · ${slot.name}",
                        color = Color.White,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        "读档会完整恢复该节点当时的角色、聊天、线下、记忆、帖子视频与相册，同时保留你的 API 与模型设置。",
                        color = WtSub,
                        fontSize = 12.sp,
                        lineHeight = 17.sp,
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { backupBeforeLoad = !backupBeforeLoad }
                            .padding(top = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Checkbox(
                            checked = backupBeforeLoad,
                            onCheckedChange = { backupBeforeLoad = it },
                            colors = CheckboxDefaults.colors(checkedColor = WtBlue),
                        )
                        Text("读档前先自动备份当前进度", color = Color(0xFFD1D1D6), fontSize = 12.5.sp)
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        scope.launch {
                            runCatching {
                                api.loadSave(slot.id, autoBackup = backupBeforeLoad)
                                api.clearCache()
                                launch { runCatching { api.preloadAll() } }
                                confirmLoadSlot = null
                                selectedNodeId = LIVE_NODE_ID
                                onRefreshSaves()
                                onToast("世界线已跃迁", "已切换到「${slot.name}」")
                                onWorldMutated()
                            }.onFailure {
                                onToast("读档失败", it.message ?: "")
                            }
                            busy = false
                        }
                    },
                ) { Text(if (busy) "跃迁中…" else "确认读档", color = WtBlue, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { confirmLoadSlot = null }) { Text("取消", color = WtSub) }
            },
        )
    }

    // ─── Dialog: Confirm Delete Save ───
    confirmDeleteSlot?.let { slot ->
        AlertDialog(
            onDismissRequest = { if (!busy) confirmDeleteSlot = null },
            containerColor = WtBgCard,
            title = { Text("删除此节点？", color = WtRed, fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    "确定删除「${slot.name}」吗？删除后无法找回该快照，其子节点会自动重新挂接到上级节点。",
                    color = Color(0xFFC7C7CC),
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        scope.launch {
                            runCatching {
                                api.deleteSave(slot.id)
                                confirmDeleteSlot = null
                                selectedNodeId = LIVE_NODE_ID
                                onRefreshSaves()
                                onToast("节点已删除", slot.name)
                            }.onFailure {
                                onToast("删除失败", it.message ?: "")
                            }
                            busy = false
                        }
                    },
                ) { Text(if (busy) "删除中…" else "确认删除", color = WtRed, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDeleteSlot = null }) { Text("取消", color = WtSub) }
            },
        )
    }

    // ─── Dialog: Confirm Clear Memory / Clear World ───
    confirmClearMode?.let { mode ->
        val isWorld = mode == "clear_world"
        val title = if (isWorld) "确认清空世界？" else "确认清空记忆？"
        val accent = if (isWorld) WtRed else WtAmber
        val body = if (isWorld) {
            "• 保留：相册里的全部图片、API 与模型设置。\n• 清空：清除全部角色，清空聊天、线下、记忆、预约与帖子视频，重置世界时钟并开启全新空白世界线。"
        } else {
            "• 保留：当前世界里的全部角色（立绘与 Pro 档案不变）、相册图片、API 与模型设置。\n• 清空：清空聊天、线下、记忆、预约与帖子视频，重置关系状态与世界时钟。"
        }
        AlertDialog(
            onDismissRequest = { if (!busy) confirmClearMode = null },
            containerColor = WtBgCard,
            title = { Text(title, color = accent, fontWeight = FontWeight.Bold) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(body, color = Color(0xFFC7C7CC), fontSize = 13.sp, lineHeight = 19.sp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { backupBeforeClear = !backupBeforeClear }
                            .padding(top = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Checkbox(
                            checked = backupBeforeClear,
                            onCheckedChange = { backupBeforeClear = it },
                            colors = CheckboxDefaults.colors(checkedColor = accent),
                        )
                        Text(
                            "清空前自动备份当前进度（如已手动存档可取消勾选）",
                            color = Color(0xFFE5E5EA),
                            fontSize = 12.5.sp,
                            lineHeight = 17.sp,
                        )
                    }
                }
            },
            confirmButton = {
                TextButton(
                    enabled = !busy,
                    onClick = {
                        busy = true
                        val doBackup = backupBeforeClear
                        scope.launch {
                            runCatching {
                                api.factoryReset(mode = mode, keepSettings = true, autoBackup = doBackup)
                                api.clearCache()
                                launch { runCatching { api.preloadAll() } }
                                confirmClearMode = null
                                selectedNodeId = LIVE_NODE_ID
                                onRefreshSaves()
                                onToast(
                                    if (isWorld) "已清空世界" else "已清空记忆",
                                    if (doBackup) "已自动保存重置前备份节点" else "已跳过额外备份",
                                )
                                onWorldMutated()
                            }.onFailure {
                                onToast("操作失败", it.message ?: "")
                            }
                            busy = false
                        }
                    },
                ) {
                    Text(
                        if (busy) "处理中…" else (if (isWorld) "确认清空世界" else "确认清空记忆"),
                        color = accent,
                        fontWeight = FontWeight.Bold,
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearMode = null }) { Text("取消", color = WtBlue) }
            },
        )
    }
}

@Composable
private fun CharacterAvatarStrip(api: ApiClient, chars: List<SaveCharBrief>) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
    ) {
        for (c in chars) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(WtBgElevated)
                    .padding(end = 8.dp, start = 3.dp, top = 3.dp, bottom = 3.dp),
            ) {
                if (c.avatarUrl.isNotBlank()) {
                    AsyncImage(
                        model = api.resolveThumbUrl(c.avatarUrl, 120),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.size(20.dp).clip(CircleShape).background(WtSep),
                    )
                } else {
                    Box(
                        modifier = Modifier.size(20.dp).clip(CircleShape).background(WtSep),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(c.name.take(1), color = Color.White, fontSize = 10.sp)
                    }
                }
                Text(c.name, color = Color(0xFFE5E5EA), fontSize = 11.5.sp, maxLines = 1)
            }
        }
    }
}
