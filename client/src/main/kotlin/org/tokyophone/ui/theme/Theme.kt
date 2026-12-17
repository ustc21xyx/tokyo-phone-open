package org.tokyophone.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

object AppColors {
    // OS Midnight Glass
    val OsBg = Color(0xFF000000)
    val OsSurface = Color(0xFF1C1C1E)
    val OsGlass = Color(0xCC1C1C1E)
    val OsAccentPink = Color(0xFFFF375F)
    val OsAccentCyan = Color(0xFF64D2FF)

    // LINE Authentic
    val LineGreen = Color(0xFF06C755)
    val LineChatBg = Color(0xFF7B9BC3)
    val LineBubbleSelf = Color(0xFF8DE055)
    val LineBubbleOther = Color(0xFFFFFFFF)
    val LineHeaderBg = Color(0xFFFFFFFF)
    val LineTextDark = Color(0xFF1A1D21)
    val LineSubText = Color(0xFF6B7280)

    // X (Twitter) Authentic OLED Black
    val XBg = Color(0xFF000000)
    val XCard = Color(0xFF0D0F12)
    val XBorder = Color(0xFF2F3336)
    val XBlue = Color(0xFF1D9BF0)
    val XSub = Color(0xFF71767B)
    val XHeart = Color(0xFFF91880)
    val XRepost = Color(0xFF00BA7C)

    // OnlyFans Authentic Crisp White + Sky Blue
    val OfBg = Color(0xFFF7F9FC)
    val OfCard = Color(0xFFFFFFFF)
    val OfBlue = Color(0xFF00AFF0)
    val OfDark = Color(0xFF182230)
    val OfMuted = Color(0xFF6B7A90)

    // PronHub Authentic Black + Orange
    val PhBg = Color(0xFF000000)
    val PhSurface = Color(0xFF151515)
    val PhCard = Color(0xFF1E1E1E)
    val PhOrange = Color(0xFFFF9000)
    val PhSub = Color(0xFF9E9E9E)

    // Spark Dating Authentic Dark Flame
    val SparkBg = Color(0xFF0C0B10)
    val SparkPink = Color(0xFFFE3C72)
    val SparkCoral = Color(0xFFFF7854)
    val SparkLike = Color(0xFF21D07A)
    val SparkSuper = Color(0xFF29B6F6)

    // Velvet Concierge Authentic Obsidian + Champagne Gold
    val VelvetBg = Color(0xFF000000)
    val VelvetCard = Color(0xFF1C1C1E)
    val VelvetGold = Color(0xFFE8588C)
    val VelvetGoldSoft = Color(0xFFF7B5CC)
    val VelvetMuted = Color(0xFF8E8E93)

    // Pure Hookup Authentic Midnight + Neon Crimson
    val PureBg = Color(0xFF09070E)
    val PureCard = Color(0xFF14101C)
    val PureCrimson = Color(0xFFFF245F)
    val PureMagenta = Color(0xFFD946EF)
    val PureMuted = Color(0xFF968FA6)

    // Studio Workshop
    val StudioBg = Color(0xFF000000)
    val StudioCard = Color(0xFF1C1C1E)
    val StudioViolet = Color(0xFF0A84FF)
    val StudioRose = Color(0xFF0A84FF)
}

// One system palette so that stock Material pieces (dialogs, menus, fields, switches) match everywhere.
private val TokyoPhoneColorScheme = darkColorScheme(
    primary = Color(0xFF0A84FF),
    onPrimary = Color.White,
    primaryContainer = Color(0xFF0A3A66),
    onPrimaryContainer = Color.White,
    secondary = Color(0xFF64D2FF),
    onSecondary = Color.Black,
    secondaryContainer = Color(0xFF2C2C2E),
    onSecondaryContainer = Color.White,
    background = Color.Black,
    onBackground = Color.White,
    surface = Color(0xFF1C1C1E),
    onSurface = Color.White,
    surfaceVariant = Color(0xFF2C2C2E),
    onSurfaceVariant = Color(0xFFC7C7CC),
    surfaceContainerLowest = Color.Black,
    surfaceContainerLow = Color(0xFF1C1C1E),
    surfaceContainer = Color(0xFF1C1C1E),
    surfaceContainerHigh = Color(0xFF2C2C2E),
    surfaceContainerHighest = Color(0xFF38383A),
    outline = Color(0xFF48484A),
    outlineVariant = Color(0xFF38383A),
    error = Color(0xFFFF453A),
    onError = Color.White,
)

private val TokyoPhoneShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(14.dp),
    extraLarge = RoundedCornerShape(14.dp),
)

@Composable
fun TokyoPhoneTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = TokyoPhoneColorScheme,
        shapes = TokyoPhoneShapes,
        content = content,
    )
}
