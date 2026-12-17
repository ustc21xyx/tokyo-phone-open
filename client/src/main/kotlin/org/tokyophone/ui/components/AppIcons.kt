package org.tokyophone.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.tokyophone.platform.appIconPainter
import org.tokyophone.ui.screens.PhoneAppRoute
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * 1:1 authentic custom-drawn mobile app icons (squircle geometry, brand palettes, custom vector glyphs).
 */
@Composable
fun AuthenticAppIcon(
    route: PhoneAppRoute,
    size: Dp = 60.dp,
) {
    val shape = RoundedCornerShape(size * 0.24f)
    Box(
        modifier = Modifier
            .size(size)
            .clip(shape),
        contentAlignment = Alignment.Center,
    ) {
        when (route) {
            PhoneAppRoute.LINE -> LineBrandIcon(size)
            PhoneAppRoute.X -> XBrandIcon(size)
            PhoneAppRoute.ONLYFANS -> OnlyFansBrandIcon(size)
            PhoneAppRoute.PRONHUB -> PronHubBrandIcon(size)
            PhoneAppRoute.DATING -> SparkBrandIcon(size)
            PhoneAppRoute.PURE -> PureBrandIcon(size)
            PhoneAppRoute.VELVET -> VelvetBrandIcon(size)
            PhoneAppRoute.OFFLINE -> OfflineBrandIcon(size)
            PhoneAppRoute.GALLERY -> PhotosBrandIcon(size)
            PhoneAppRoute.STUDIO -> StudioBrandIcon(size)
            PhoneAppRoute.SETTINGS -> SettingsBrandIcon(size)
            PhoneAppRoute.HOME -> Box(Modifier.fillMaxSize().background(Color(0xFF1C1C1E)))
        }
    }
}

@Composable
private fun LineBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(Color(0xFF07D35B), Color(0xFF06B84D)))),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize().padding(size * 0.14f)) {
            val w = this.size.width
            val h = this.size.height
            // Speech bubble body
            drawOval(
                color = Color.White,
                topLeft = Offset(0f, h * 0.04f),
                size = Size(w, h * 0.78f),
            )
            // Classic LINE bottom-center-right speech tail
            val tail = Path().apply {
                moveTo(w * 0.44f, h * 0.74f)
                lineTo(w * 0.40f, h * 0.96f)
                lineTo(w * 0.68f, h * 0.74f)
                close()
            }
            drawPath(tail, color = Color.White)
        }
        Text(
            text = "LINE",
            color = Color(0xFF06C755),
            fontWeight = FontWeight.Black,
            fontSize = (size.value * 0.21f).sp,
            letterSpacing = (-0.4).sp,
            modifier = Modifier.padding(bottom = size * 0.06f),
        )
    }
}

@Composable
fun XLogoGlyph(
    color: Color = Color.White,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val w = size.width
        val h = size.height
        // Authentic X double-stroke hollow left-to-right diagonal + solid right-to-left diagonal
        val mainDiag = Path().apply {
            moveTo(w * 0.06f, h * 0.06f)
            lineTo(w * 0.30f, h * 0.06f)
            lineTo(w * 0.94f, h * 0.94f)
            lineTo(w * 0.70f, h * 0.94f)
            close()
        }
        val innerCut = Path().apply {
            moveTo(w * 0.16f, h * 0.13f)
            lineTo(w * 0.25f, h * 0.13f)
            lineTo(w * 0.84f, h * 0.87f)
            lineTo(w * 0.75f, h * 0.87f)
            close()
        }
        // Cross slash (top-right to bottom-left)
        drawLine(
            color = color,
            start = Offset(w * 0.87f, h * 0.08f),
            end = Offset(w * 0.11f, h * 0.92f),
            strokeWidth = w * 0.105f,
            cap = StrokeCap.Butt,
        )
        drawPath(mainDiag, color = color)
        drawPath(innerCut, color = Color.Black)
    }
}

@Composable
private fun XBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF000000))
            .border(0.8.dp, Color(0xFF2B2E33), RoundedCornerShape(size * 0.24f)),
        contentAlignment = Alignment.Center,
    ) {
        XLogoGlyph(
            color = Color.White,
            modifier = Modifier.size(size * 0.56f),
        )
    }
}

@Composable
fun OnlyFansEmblem(
    size: Dp,
    bgColor: Color = Color(0xFF00AFF0),
    glyphColor: Color = Color.White,
) {
    Canvas(modifier = Modifier.size(size)) {
        val w = this.size.width
        val h = this.size.height
        val stroke = w * 0.15f
        // Iconic OnlyFans outer O ring + stylized keyhole/lock sweep
        drawCircle(
            color = glyphColor,
            radius = w * 0.34f,
            center = Offset(w * 0.44f, h * 0.52f),
            style = Stroke(width = stroke),
        )
        // Inner keyhole dot
        drawCircle(
            color = glyphColor,
            radius = w * 0.09f,
            center = Offset(w * 0.44f, h * 0.52f),
        )
        // Right stylized F sweep
        val fPath = Path().apply {
            moveTo(w * 0.62f, h * 0.24f)
            lineTo(w * 0.92f, h * 0.24f)
            moveTo(w * 0.60f, h * 0.48f)
            lineTo(w * 0.84f, h * 0.48f)
        }
        drawPath(
            path = fPath,
            color = glyphColor,
            style = Stroke(width = stroke * 0.82f, cap = StrokeCap.Round, join = StrokeJoin.Round),
        )
        // Small notch
        drawCircle(
            color = bgColor,
            radius = w * 0.055f,
            center = Offset(w * 0.63f, h * 0.72f),
        )
    }
}

@Composable
private fun OnlyFansBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Brush.linearGradient(listOf(Color(0xFF00B8FA), Color(0xFF0095D9)))),
        contentAlignment = Alignment.Center,
    ) {
        OnlyFansEmblem(size = size * 0.72f, bgColor = Color(0xFF00A5EA), glyphColor = Color.White)
    }
}

@Composable
private fun PronHubBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B0B0B))
            .border(0.8.dp, Color(0xFF262626), RoundedCornerShape(size * 0.24f)),
        contentAlignment = Alignment.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = "P",
                color = Color.White,
                fontWeight = FontWeight.Black,
                fontSize = (size.value * 0.42f).sp,
                modifier = Modifier.padding(end = 1.dp),
            )
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(size * 0.11f))
                    .background(Color(0xFFFF9000))
                    .padding(horizontal = size * 0.075f, vertical = size * 0.015f),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = "h",
                    color = Color.Black,
                    fontWeight = FontWeight.Black,
                    fontSize = (size.value * 0.39f).sp,
                    lineHeight = (size.value * 0.40f).sp,
                )
            }
        }
    }
}

@Composable
fun SparkFlameGlyph(
    color: Color = Color.White,
    brush: Brush? = null,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier) {
        val sx = size.width / 24f
        val sy = size.height / 24f
        // Canonical 1:1 Tinder flame geometry (24x24 viewBox)
        val flame = Path().apply {
            moveTo(11.7f * sx, 22.1f * sy)
            cubicTo(6.3f * sx, 22.1f * sy, 3.0f * sx, 18.3f * sy, 3.0f * sx, 13.5f * sy)
            cubicTo(3.0f * sx, 10.2f * sy, 4.7f * sx, 7.1f * sy, 7.2f * sx, 5.2f * sy)
            cubicTo(7.6f * sx, 4.9f * sy, 8.1f * sx, 5.2f * sy, 8.0f * sx, 5.7f * sy)
            cubicTo(7.9f * sx, 7.2f * sy, 8.5f * sx, 8.6f * sy, 9.5f * sx, 9.3f * sy)
            cubicTo(9.8f * sx, 9.5f * sy, 10.3f * sx, 9.2f * sy, 10.2f * sx, 8.8f * sy)
            cubicTo(9.9f * sx, 6.2f * sy, 10.9f * sx, 3.4f * sy, 13.1f * sx, 1.5f * sy)
            cubicTo(13.4f * sx, 1.2f * sy, 13.9f * sx, 1.4f * sy, 14.0f * sx, 1.9f * sy)
            cubicTo(15.0f * sx, 5.2f * sy, 17.9f * sx, 6.8f * sy, 19.6f * sx, 9.6f * sy)
            cubicTo(20.6f * sx, 11.1f * sy, 21.1f * sx, 12.6f * sy, 21.1f * sx, 14.2f * sy)
            cubicTo(21.1f * sx, 18.8f * sy, 17.3f * sx, 22.1f * sy, 11.7f * sx, 22.1f * sy)
            close()
        }
        if (brush != null) {
            drawPath(flame, brush = brush)
        } else {
            drawPath(flame, color = color)
        }
    }
}

@Composable
private fun SparkBrandIcon(size: Dp) {
    // Authentic modern Tinder icon: crisp pure-white squircle + vivid coral-to-magenta gradient flame
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.White),
        contentAlignment = Alignment.Center,
    ) {
        SparkFlameGlyph(
            brush = Brush.linearGradient(
                colors = listOf(Color(0xFFFF7854), Color(0xFFFE3C72), Color(0xFFEA1D63)),
                start = Offset(0f, Float.POSITIVE_INFINITY),
                end = Offset(Float.POSITIVE_INFINITY, 0f),
            ),
            modifier = Modifier.size(size * 0.72f),
        )
    }
}

@Composable
private fun VelvetBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .border(0.7.dp, Color(0x38E4C06E), RoundedCornerShape(size * 0.24f)),
    ) {
        Image(
            painter = appIconPainter("icon_velvet"),
            contentDescription = "Velvet",
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@Composable
private fun PhotosBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.White),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.fillMaxSize().padding(size * 0.13f)) {
            val w = this.size.width
            val h = this.size.height
            val cx = w / 2f
            val cy = h / 2f
            val colors = listOf(
                Color(0xFFFF9500),
                Color(0xFFFFCC00),
                Color(0xFF34C759),
                Color(0xFF30B0C7),
                Color(0xFF007AFF),
                Color(0xFFAF52DE),
                Color(0xFFFF2D55),
                Color(0xFFFF3B30),
            )
            colors.forEachIndexed { i, c ->
                rotate(degrees = i * 45f, pivot = Offset(cx, cy)) {
                    drawRoundRect(
                        color = c.copy(alpha = 0.82f),
                        topLeft = Offset(cx - w * 0.13f, h * 0.04f),
                        size = Size(w * 0.26f, h * 0.42f),
                        cornerRadius = CornerRadius(w * 0.13f, w * 0.13f),
                    )
                }
            }
        }
    }
}

@Composable
private fun StudioBrandIcon(size: Dp) {
    Image(
        painter = appIconPainter("icon_studio"),
        contentDescription = "工坊",
        contentScale = ContentScale.Crop,
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
private fun SettingsBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(Color(0xFF9EA5B0), Color(0xFF636A75)))),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(modifier = Modifier.size(size * 0.68f)) {
            val cx = this.size.width / 2f
            val cy = this.size.height / 2f
            val outerR = this.size.minDimension * 0.45f
            val innerR = this.size.minDimension * 0.34f
            // 12 precision gear teeth
            for (i in 0 until 12) {
                val angle = i * 30.0 * PI / 180.0
                val x1 = cx + (innerR * cos(angle)).toFloat()
                val y1 = cy + (innerR * sin(angle)).toFloat()
                val x2 = cx + (outerR * cos(angle)).toFloat()
                val y2 = cy + (outerR * sin(angle)).toFloat()
                drawLine(
                    color = Color(0xFF2C313A),
                    start = Offset(x1, y1),
                    end = Offset(x2, y2),
                    strokeWidth = this.size.minDimension * 0.11f,
                    cap = StrokeCap.Round,
                )
            }
            drawCircle(color = Color(0xFF2C313A), radius = innerR, center = Offset(cx, cy))
            drawCircle(color = Color(0xFFD5DAE1), radius = this.size.minDimension * 0.23f, center = Offset(cx, cy))
            drawCircle(color = Color(0xFF474E59), radius = this.size.minDimension * 0.12f, center = Offset(cx, cy))
        }
    }
}

@Composable
private fun OfflineBrandIcon(size: Dp) {
    Image(
        painter = appIconPainter("icon_offline"),
        contentDescription = "外出",
        contentScale = ContentScale.Crop,
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
private fun PureBrandIcon(size: Dp) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .border(0.8.dp, Color(0xFF282830), RoundedCornerShape(size * 0.24f)),
    ) {
        Image(
            painter = appIconPainter("icon_pure"),
            contentDescription = "Pure",
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
    }
}
