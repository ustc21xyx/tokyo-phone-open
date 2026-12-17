package org.tokyophone

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.KeyShortcut
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.MenuBar
import androidx.compose.ui.window.Window
import androidx.compose.ui.window.application
import androidx.compose.ui.window.rememberWindowState
import java.awt.Dimension
import org.tokyophone.account.AccountAwareApp
import org.tokyophone.platform.LocalDesktopWindow
import org.tokyophone.platform.LocalWindowActions
import org.tokyophone.platform.MacPlatform
import org.tokyophone.platform.WindowAction
import org.tokyophone.platform.WindowActions
import org.tokyophone.platform.appIconPainter
import org.tokyophone.ui.theme.TokyoPhoneTheme

fun main() {
    val platform = MacPlatform()
    application {
        val actions = remember { WindowActions() }
        Window(
            onCloseRequest = {
                runCatching { platform.flushPreferences() }
                exitApplication()
            },
            title = "Tokyo Phone Open",
            state = rememberWindowState(width = 470.dp, height = 830.dp),
            icon = appIconPainter("ic_launcher_fg"),
            onPreviewKeyEvent = { event ->
                event.type == KeyEventType.KeyDown &&
                    event.key == Key.Escape && actions.dispatch(WindowAction.Back)
            },
        ) {
            SideEffect { window.minimumSize = Dimension(360, 560) }
            MenuBar {
                Menu("导航") {
                    Item("返回", shortcut = KeyShortcut(Key.LeftBracket, meta = true)) {
                        actions.dispatch(WindowAction.Back)
                    }
                    Item("刷新当前页面", shortcut = KeyShortcut(Key.R, meta = true)) {
                        actions.dispatch(WindowAction.Refresh)
                    }
                    Item("加载更早内容", shortcut = KeyShortcut(Key.R, meta = true, shift = true)) {
                        actions.dispatch(WindowAction.LoadOlder)
                    }
                }
            }
            CompositionLocalProvider(LocalDesktopWindow provides window, LocalWindowActions provides actions) {
                TokyoPhoneTheme {
                    Box(Modifier.fillMaxSize().background(Color(0xFF0E0E12)), contentAlignment = Alignment.Center) {
                        Box(Modifier.widthIn(max = 620.dp).fillMaxWidth().fillMaxHeight()) {
                            AccountAwareApp(platform)
                        }
                    }
                }
            }
        }
    }
}
