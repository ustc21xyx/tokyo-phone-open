package org.tokyophone.platform

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.toComposeImageBitmap
import javax.imageio.ImageIO
import java.awt.FileDialog
import java.awt.Frame
import java.io.File
import java.util.Calendar
import javax.swing.JOptionPane
import javax.swing.JSpinner
import javax.swing.SpinnerDateModel

private val imageExtensions = setOf("jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif")

internal val LocalDesktopWindow = staticCompositionLocalOf<Frame?> { null }
internal val LocalWindowActions = staticCompositionLocalOf<WindowActions?> { null }

internal enum class WindowAction { Back, Refresh, LoadOlder }

internal class WindowActions {
    private class Entry(val action: WindowAction, val run: () -> Boolean)
    private val entries = mutableListOf<Entry>()

    fun register(action: WindowAction, run: () -> Boolean): () -> Unit {
        val entry = Entry(action, run)
        entries.add(entry)
        return { entries.remove(entry) }
    }

    fun dispatch(action: WindowAction): Boolean =
        entries.asReversed().any { it.action == action && it.run() }
}

@Composable
private fun WindowActionHandler(action: WindowAction, enabled: Boolean, invoke: () -> Unit) {
    val actions = LocalWindowActions.current ?: return
    val latest = rememberUpdatedState(invoke)
    val active = rememberUpdatedState(enabled)
    DisposableEffect(actions, action) {
        val unregister = actions.register(action) {
            if (active.value) {
                latest.value()
                true
            } else {
                false
            }
        }
        onDispose(unregister)
    }
}

@Composable
fun BackHandler(enabled: Boolean = true, onBack: () -> Unit) =
    WindowActionHandler(WindowAction.Back, enabled, onBack)

@Composable
fun DesktopListShortcuts(
    canRefresh: Boolean,
    refresh: () -> Unit,
    canLoadOlder: Boolean = false,
    loadOlder: (() -> Unit)? = null,
) {
    WindowActionHandler(WindowAction.Refresh, canRefresh, refresh)
    WindowActionHandler(WindowAction.LoadOlder, canLoadOlder && loadOlder != null) { loadOlder?.invoke() }
}

const val desktopUi = true

@Composable
fun SystemBarAppearance(@Suppress("UNUSED_PARAMETER") light: Boolean) = Unit

@Composable
fun appIconPainter(name: String): Painter = remember(name) {
    val bitmap = checkNotNull(WindowActions::class.java.getResourceAsStream("/$name.png")) {
        "Missing app image: $name"
    }.use { ImageIO.read(it).toComposeImageBitmap() }
    BitmapPainter(bitmap)
}

@Composable
fun rememberImagePicker(onSelected: (String?) -> Unit): () -> Unit {
    val parent = LocalDesktopWindow.current
    return {
        val picker = FileDialog(parent, "选择图片", FileDialog.LOAD)
        try {
            picker.setFilenameFilter { _, name ->
                name.substringAfterLast('.').lowercase() in imageExtensions
            }
            picker.isVisible = true
            onSelected(picker.files.firstOrNull()?.takeIf(File::isFile)?.toPath()?.toUri()?.toString())
        } finally {
            picker.dispose()
        }
    }
}

@Composable
fun rememberDateTimePicker(): DateTimePicker {
    val parent = LocalDesktopWindow.current
    return remember(parent) {
        object : DateTimePicker {
            override fun date(year: Int, month: Int, day: Int, onSelected: (Int, Int, Int) -> Unit) {
                val calendar = Calendar.getInstance().apply {
                    clear()
                    set(year, month, 1)
                    set(Calendar.DAY_OF_MONTH, day.coerceIn(1, getActualMaximum(Calendar.DAY_OF_MONTH)))
                }
                select(calendar, "yyyy-MM-dd", Calendar.DAY_OF_MONTH, "选择日期")?.let {
                    onSelected(it.get(Calendar.YEAR), it.get(Calendar.MONTH), it.get(Calendar.DAY_OF_MONTH))
                }
            }

            override fun time(hour: Int, minute: Int, onSelected: (Int, Int) -> Unit) {
                val calendar = Calendar.getInstance().apply {
                    set(Calendar.HOUR_OF_DAY, hour)
                    set(Calendar.MINUTE, minute)
                }
                select(calendar, "HH:mm", Calendar.MINUTE, "选择时间")?.let {
                    onSelected(it.get(Calendar.HOUR_OF_DAY), it.get(Calendar.MINUTE))
                }
            }

            private fun select(calendar: Calendar, format: String, field: Int, title: String): Calendar? {
                val spinner = JSpinner(SpinnerDateModel(calendar.time, null, null, field))
                spinner.editor = JSpinner.DateEditor(spinner, format)
                val result = JOptionPane.showConfirmDialog(
                    parent, spinner, title, JOptionPane.OK_CANCEL_OPTION, JOptionPane.PLAIN_MESSAGE,
                )
                if (result != JOptionPane.OK_OPTION) return null
                if (runCatching { spinner.commitEdit() }.isFailure) return null
                return calendar.apply { time = (spinner.model as SpinnerDateModel).date }
            }
        }
    }
}
