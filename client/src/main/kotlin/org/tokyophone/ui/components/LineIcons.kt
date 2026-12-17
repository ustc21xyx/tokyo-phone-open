package org.tokyophone.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** Thin-line icons for the LINE screens on a 24-point grid. Colour comes from the Icon tint. */
object LineIcons {
    private fun icon(name: String, stroke: String = "", fill: String = "", width: Float = 1.6f): ImageVector {
        val builder = ImageVector.Builder("line_$name", 24.dp, 24.dp, 24f, 24f)
        if (stroke.isNotEmpty()) {
            builder.addPath(
                pathData = addPathNodes(stroke),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = width,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        if (fill.isNotEmpty()) {
            builder.addPath(pathData = addPathNodes(fill), fill = SolidColor(Color.Black), pathFillType = PathFillType.EvenOdd)
        }
        return builder.build()
    }

    private const val HOME = "M4 10.5L12 4L20 10.5V20H14.5V14.5H9.5V20H4Z"
    private const val BUBBLE =
        "M12 4C16.8 4 20.5 7.1 20.5 11.2C20.5 15.3 16.8 18.4 12 18.4C11.2 18.4 10.4 18.3 9.7 18.1L5.5 20.5L6.3 16.8C4.6 15.4 3.5 13.4 3.5 11.2C3.5 7.1 7.2 4 12 4Z"
    private const val DOTS =
        "M7 11.2a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0 -2.4 0ZM10.8 11.2a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0 -2.4 0ZM14.6 11.2a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0 -2.4 0Z"
    private const val PLAY =
        "M6 5.5C6 4.4 7.2 3.8 8.1 4.4L19 10.9C19.9 11.4 19.9 12.6 19 13.1L8.1 19.6C7.2 20.2 6 19.6 6 18.5Z"
    private const val WALLET = "M4 7C4 6 4.7 5.5 5.5 5.5H17V8.500H20V19H4Z"

    val Home by lazy { icon("home", stroke = HOME) }
    val HomeFilled by lazy { icon("home_filled", stroke = HOME, fill = HOME) }
    val Chat by lazy { icon("chat", stroke = BUBBLE, fill = DOTS) }
    val ChatFilled by lazy { icon("chat_filled", fill = BUBBLE + DOTS) }
    val Voom by lazy { icon("voom", stroke = PLAY) }
    val VoomFilled by lazy { icon("voom_filled", stroke = PLAY, fill = PLAY) }
    val Today by lazy {
        icon("today", stroke = "M13 4.1C12.7 4 12.3 4 12 4C7.600 4 4 7.600 4 12C4 16.400 7.600 20 12 20C16.400 20 20 16.400 20 12M17 3.600A3 3 0 1 1 17 9.600A3 3 0 1 1 17 3.600ZM8.500 12.500H12V8.500")
    }
    val Wallet by lazy { icon("wallet", stroke = WALLET + "M15 13.800H17") }
    val SearchClock by lazy {
        icon("search_clock", stroke = "M10.5 4A6.5 6.5 0 1 1 10.5 17A6.5 6.5 0 1 1 10.5 4ZM15.300 15.300L20 20M10.500 7.500V10.800L12.800 12")
    }
    val Search by lazy { icon("search", stroke = "M10.5 4A6.5 6.5 0 1 1 10.5 17A6.5 6.5 0 1 1 10.5 4ZM15.300 15.300L20 20") }
    val Phone by lazy {
        icon("phone", stroke = "M6.6 4H9.3L10.8 8.2L8.8 9.6C9.9 12 12 14.1 14.4 15.2L15.8 13.2L20 14.7V17.4C20 18.8 18.8 20 17.4 19.8C10.4 18.9 5.1 13.6 4.2 6.6C4 5.2 5.2 4 6.6 4Z")
    }
    val Menu by lazy { icon("menu", stroke = "M4 6.5H20M4 12H20M4 17.5H20") }
    val Back by lazy { icon("back", stroke = "M15 4.5L7.5 12L15 19.5", width = 1.9f) }
    val Close by lazy { icon("close", stroke = "M5.500 5.500L18.500 18.500M18.500 5.500L5.500 18.500") }
    val Plus by lazy { icon("plus", stroke = "M12 4V20M4 12H20") }
    val Photo by lazy { icon("photo", stroke = "M4 5H20V19H4ZM4 16L9 11L13 15L16 12.500L20 16") }
    val Smile by lazy {
        icon(
            "smile",
            stroke = "M12 3.500A8.500 8.500 0 1 1 12 20.500A8.500 8.500 0 1 1 12 3.500ZM8.500 14C9.300 15.400 10.500 16.100 12 16.100C13.500 16.100 14.700 15.400 15.500 14",
            fill = "M8 9.800a1.100 1.100 0 1 0 2.200 0a1.100 1.100 0 1 0 -2.200 0ZM13.800 9.800a1.100 1.100 0 1 0 2.200 0a1.100 1.100 0 1 0 -2.200 0Z",
        )
    }
    val Mic by lazy {
        icon("mic", stroke = "M12 3.5C10.3 3.5 9 4.8 9 6.5V11.5C9 13.2 10.3 14.5 12 14.5C13.7 14.5 15 13.2 15 11.5V6.5C15 4.8 13.7 3.5 12 3.5ZM5.8 11.5C5.8 15 8.6 17.7 12 17.7C15.4 17.7 18.2 15 18.2 11.5M12 17.7V20.5")
    }
    val Send by lazy { icon("send", fill = "M3.500 20.500L21.500 12L3.500 3.500V10L15 12L3.500 14Z") }
    val AddFriend by lazy {
        icon("add_friend", stroke = "M10 4.500A3.700 3.700 0 1 1 10 11.900A3.700 3.700 0 1 1 10 4.500ZM3.500 20C3.800 16.300 6.500 14 10 14C13.500 14 16.200 16.300 16.500 20M18.500 7V13M15.500 10H21.500")
    }
    val Outing by lazy {
        icon(
            "outing",
            stroke = "M12 3.8C8.4 3.8 5.5 6.6 5.5 10.2C5.5 14.9 12 20.5 12 20.5C12 20.5 18.5 14.9 18.5 10.2C18.5 6.6 15.6 3.8 12 3.8ZM12 7.8A2.4 2.4 0 1 1 12 12.6A2.4 2.4 0 1 1 12 7.8Z",
        )
    }
}
