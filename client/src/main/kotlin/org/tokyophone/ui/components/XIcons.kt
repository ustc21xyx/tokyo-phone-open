package org.tokyophone.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** Icons for the X screen, drawn on a 24-point grid. Colour comes from the Icon tint. */
object XIcons {
    private fun outline(name: String, path: String, width: Float = 1.75f): ImageVector =
        builder(name).addPath(
            pathData = addPathNodes(path),
            stroke = SolidColor(Color.Black),
            strokeLineWidth = width,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
        ).build()

    private fun solid(name: String, path: String): ImageVector =
        builder(name).addPath(
            pathData = addPathNodes(path),
            fill = SolidColor(Color.Black),
            pathFillType = PathFillType.EvenOdd,
        ).build()

    private fun builder(name: String) = ImageVector.Builder(
        name = "x_$name",
        defaultWidth = 24.dp,
        defaultHeight = 24.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
    )

    private const val HEART =
        "M12 20.4C12 20.4 3.4 15.4 3.4 9.3C3.4 6.7 5.4 4.7 7.9 4.7C9.6 4.7 11.2 5.6 12 7.1C12.8 5.6 14.4 4.7 16.1 4.7C18.6 4.7 20.6 6.7 20.6 9.3C20.6 15.4 12 20.4 12 20.4Z"
    private const val BOOKMARK = "M6.5 3.8H17.5V20.4L12 16.4L6.5 20.4Z"
    private const val MAGNIFIER = "M10.6 4A6.6 6.6 0 1 1 10.6 17.2A6.6 6.6 0 1 1 10.6 4ZM15.4 15.4L20.4 20.4"

    val Reply by lazy {
        outline("reply", "M11.2 4H13C17.3 4 20.5 7 20.5 10.9C20.5 15.2 16.4 17.8 12.4 20.4V17.3H11.2C6.9 17.3 3.5 14.4 3.5 10.6C3.5 6.9 6.9 4 11.2 4Z")
    }
    val Repost by lazy {
        outline("repost", "M4 9L7 6L10 9M7 6V15.5C7 16.6 7.9 17.5 9 17.5H13M20 15L17 18L14 15M17 18V8.500C17 7.4 16.100 6.500 15 6.500H11")
    }
    val Like by lazy { outline("like", HEART) }
    val LikeFilled by lazy { solid("like_filled", HEART) }
    val Views by lazy { outline("views", "M5 20V10.5M9.7 20V4M14.3 20V13M19 20V8", 1.9f) }
    val Bookmark by lazy { outline("bookmark", BOOKMARK) }
    val BookmarkFilled by lazy { solid("bookmark_filled", BOOKMARK) }
    val Share by lazy { outline("share", "M12 15V3.8M7.8 8L12 3.8L16.2 8M4.5 14.5V18.5C4.5 19.6 5.4 20.5 6.5 20.5H17.5C18.6 20.5 19.5 19.6 19.5 18.5V14.5") }
    val More by lazy {
        solid("more", "M3.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0ZM10.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0ZM17.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0 -3.6 0Z")
    }
    val Back by lazy { outline("back", "M20 12H4.5M11 5.5L4.5 12L11 18.5", 2f) }
    val Home by lazy { outline("home", "M3.8 10L12 3.6L20.2 10V19.4C20.2 20 19.7 20.4 19.2 20.4H4.8C4.3 20.4 3.8 20 3.8 19.4ZM9.4 20.4V15.6C9.4 14.2 10.6 13 12 13C13.4 13 14.6 14.2 14.6 15.6V20.4") }
    val HomeFilled by lazy {
        solid("home_filled", "M12 2.4L2.8 9.5V20C2.8 20.8 3.5 21.4 4.3 21.4H9V15.600C9 14 10.3 12.600 12 12.600C13.700 12.600 15 14 15 15.600V21.400H19.700C20.5 21.4 21.2 20.8 21.2 20V9.5Z")
    }
    val Search by lazy { outline("search", MAGNIFIER) }
    val SearchBold by lazy { outline("search_bold", MAGNIFIER, 2.8f) }
    val Communities by lazy {
        outline("communities", "M9 4.8A3.2 3.2 0 1 1 9 11.2A3.2 3.2 0 1 1 9 4.8ZM3.2 19.4C3.5 16.2 5.9 14 9 14C12.1 14 14.5 16.2 14.8 19.4ZM16.2 5.8A2.4 2.4 0 1 1 16.2 10.6A2.4 2.4 0 1 1 16.2 5.8ZM16.6 13.6C19 13.8 20.6 15.7 20.8 18.2H17.8")
    }
    val Notifications by lazy {
        outline("notifications", "M12 3.6C8.2 3.6 5.6 6.4 5.4 10L5 15L3.7 17.4H20.3L19 15L18.6 10C18.4 6.4 15.8 3.6 12 3.6ZM9.4 17.6C9.6 19.2 10.6 20.3 12 20.3C13.4 20.3 14.4 19.2 14.6 17.6")
    }
    val Messages by lazy {
        outline("messages", "M3.5 6.5C3.5 5.7 4.2 5 5 5H19C19.8 5 20.5 5.7 20.5 6.5V17.5C20.5 18.3 19.8 19 19 19H5C4.2 19 3.5 18.3 3.5 17.5ZM4 7L12 13L20 7")
    }
    val NotificationsFilled by lazy {
        solid("notifications_filled", "M12 3.6C8.2 3.6 5.6 6.4 5.4 10L5 15L3.7 17.4H20.3L19 15L18.6 10C18.4 6.4 15.8 3.6 12 3.6ZM9.2 18.6H14.8C14.5 20.2 13.4 21.2 12 21.2C10.6 21.2 9.5 20.2 9.2 18.6Z")
    }
    private const val CHAT =
        "M12 3.8C16.9 3.8 20.6 7.2 20.6 11.6C20.6 16 16.9 19.4 12 19.4C10.9 19.4 9.8 19.2 8.8 18.9L3.8 20.4L5.3 16C4.1 14.8 3.4 13.3 3.4 11.6C3.4 7.2 7.1 3.8 12 3.8Z"
    val Chat by lazy { outline("chat", CHAT) }
    val ChatFilled by lazy { solid("chat_filled", CHAT) }
    val Grok by lazy {
        outline("grok", "M15.8 6.2C14.7 5.4 13.4 5 12 5C8.1 5 5 8.1 5 12C5 13.8 5.7 15.4 6.7 16.6M8.4 17.9C9.5 18.6 10.7 19 12 19C15.900 19 19 15.900 19 12C19 10.4 18.5 9 17.6 7.8M3.8 20.4L20.2 3.6", 1.9f)
    }
    val Location by lazy {
        outline("location", "M12 20.8C12 20.8 5.6 15 5.6 9.9C5.6 6.4 8.5 3.6 12 3.6C15.5 3.6 18.4 6.4 18.4 9.9C18.4 15 12 20.8 12 20.8ZM12 7.6A2.3 2.3 0 1 1 12 12.2A2.3 2.3 0 1 1 12 7.6Z")
    }
}
