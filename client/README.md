# 共享客户端

Android 和 macOS 共用这里的 Kotlin 与 Jetpack Compose 代码。两端分别从 [Android 入口](../android/app/src/main/java/org/tokyophone/MainActivity.kt) 和 [macOS 入口](../desktop/src/main/kotlin/org/tokyophone/Main.kt) 启动，登录成功后进入 [TokyoPhoneApp](src/main/kotlin/org/tokyophone/TokyoPhoneApp.kt)。

| 要修改的功能 | 代码位置 |
| --- | --- |
| 登录、账号设置和跨设备同步 | [account](src/main/kotlin/org/tokyophone/account) |
| 桌面、聊天、外出、相册和设置页面 | [ui/screens](src/main/kotlin/org/tokyophone/ui/screens) |
| 图标、消息气泡和通用控件 | [ui/components](src/main/kotlin/org/tokyophone/ui/components) |
| 角色、消息和世界时钟的数据结构 | [model](src/main/kotlin/org/tokyophone/model) |
| 业务接口请求和返回结果处理 | [ApiClient.kt](src/main/kotlin/org/tokyophone/data/ApiClient.kt) |
| 文件、偏好设置等系统功能的接口 | [ClientPlatform.kt](src/main/kotlin/org/tokyophone/platform/ClientPlatform.kt) |

两个平台的 Gradle 工程都直接编译这份源码。构建命令见[客户端构建说明](../README.md#构建客户端)。
