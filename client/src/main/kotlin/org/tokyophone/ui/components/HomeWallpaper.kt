package org.tokyophone.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.layout.ContentScale
import kotlin.random.Random

/** A dusk skyline sized to the viewport. Cache the paths so clock updates do not regenerate it. */
@Composable
internal fun HomeWallpaper(photo: String) {
    Box(Modifier.fillMaxSize().drawWithCache {
        if (size.width <= 0f || size.height <= 0f) return@drawWithCache onDrawBehind { }
        val sky = Brush.verticalGradient(
            0f to Color(0xFF0C1935), .34f to Color(0xFF243D68), .62f to Color(0xFF665B89),
            .79f to Color(0xFFC17990), .88f to Color(0xFFF9AA83), 1f to Color(0xFF39355D),
        )
        val glow = Brush.radialGradient(
            listOf(Color(0x70FFBC91), Color.Transparent), Offset(size.width * .29f, size.height * .88f),
            radius = size.minDimension * .57f,
        )
        val tower = Offset(size.width * .73f, size.height * .92f)
        val unit = minOf(size.width / 390f, size.height / 760f)
        // The same skyline reappears when returning home. All layers use a shared horizon.
        val skyline = Random(31)
        fun blocks(width: Float, height: Float): Pair<Path, Path> {
            val towers = Path()
            val lights = Path()
            var x = -unit
            while (x < size.width) {
                val w = unit * width * (.45f + skyline.nextFloat())
                val y = tower.y - unit * height * skyline.nextFloat()
                towers.addRect(Rect(x, y, x + w, size.height))
                if (skyline.nextBoolean()) towers.addRect(Rect(x + w / 3, y - 4 * unit, x + w * .8f, y))
                var row = y + 4 * unit
                while (row < size.height) {
                    var column = x + 2 * unit
                    while (column < x + w - 2 * unit) {
                        if (skyline.nextFloat() < .23f) lights.addRect(Rect(column, row, column + unit * 1.75f, row + unit))
                        column += unit * 4
                    }
                    row += 5 * unit
                }
                x += w - unit * .25f
            }
            return towers to lights
        }
        val far = blocks(13f, 55f)
        val near = blocks(25f, 76f)
        val foreground = blocks(41f, 31f)
        val fade = Brush.verticalGradient(listOf(Color.Transparent, Color(0xE40A1025)), tower.y, size.height)
        onDrawBehind {
            drawRect(sky)
            drawRect(glow)
            drawPath(far.first, Color(0x99766584))
            drawPath(far.second, Color(0x78F8DDCC))
            drawPath(near.first, Color(0xE139395D))
            drawPath(near.second, Color(0x99FED7B3))
            translate(tower.x, tower.y) { scale(unit, Offset.Zero) { drawTokyoTower() } }
            drawPath(foreground.first, Color(0xFF181F3F))
            drawPath(foreground.second, Color(0xACFFCC93))
            drawRect(fade)
        }
    })
    if (photo.isNotBlank()) {
        AsyncImage(
            model = photo,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
        Box(Modifier.fillMaxSize().background(Color(0x33000000)))
    }
}

private fun DrawScope.drawTokyoTower() {
    val lit = Color(0xFFFFB07A)
    val steel = Color(0xFF683F5E)
    val beacon = Color(0xFFFFF1D1)
    val sections = listOf(Offset(39f, 0f), Offset(12f, -57f), Offset(5f, -106f), Offset(2f, -129f))
    for ((a, b) in sections.zipWithNext()) {
        for (side in listOf(-1, 1)) {
            val start = Offset(a.x * side, a.y)
            val end = Offset(b.x * side, b.y)
            drawLine(steel, start, end, strokeWidth = 4f)
            drawLine(lit, start, end, strokeWidth = 1.8f)
            for (i in 0..3) {
                val p = start + (end - start) * (i / 4f)
                val q = start + (end - start) * ((i + 1) / 4f)
                drawLine(lit, p, Offset(-q.x, q.y), strokeWidth = .7f)
                drawLine(lit, p, Offset(-p.x, p.y), strokeWidth = .8f)
            }
        }
    }
    for (deck in listOf(Offset(16f, -57f), Offset(7f, -106f))) {
        val left = Offset(-deck.x, deck.y)
        drawLine(steel, left, deck, strokeWidth = 8f)
        drawLine(beacon, left, deck, strokeWidth = 3f)
    }
    drawLine(steel, Offset(0f, -128f), Offset(0f, -158f), strokeWidth = 2.3f)
    for (y in -158..-130 step 8) drawLine(lit, Offset(0f, y.toFloat()), Offset(0f, y + 5f), strokeWidth = 2f)
    drawCircle(Color(0x77FF664A), 5f, Offset(0f, -158f))
    drawCircle(beacon, 1.6f, Offset(0f, -158f))
}
