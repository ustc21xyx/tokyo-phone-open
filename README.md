# 东京手机 · Tokyo Phone Open

用一部虚拟手机和角色聊 LINE、浏览动态、安排外出，或让世界时间向前走。Android 和 macOS 客户端共用同一套界面与后端，登录同一台服务器就能继续之前的会话。

**自部署，首次 Google 登录自动注册。** 每个账号都有独立的角色、聊天、存档和媒体空间。仓库包含客户端和完整服务端源码。使用者自行部署服务，或连接自己信任的实例。

[部署后端](backend/README.md) · [构建客户端](#构建客户端) · [数据与隐私](SECURITY.md) · [AGPL-3.0](LICENSE)

## 第一次运行

1. 准备一个 HTTPS 域名、Google OAuth Web 客户端和 Node.js 22.16 或更高版本。按[部署说明](backend/README.md)启动服务。
2. 构建客户端，启动后在登录页填入实例的 HTTPS 根地址，例如 `https://phone.example.org`。如果实例部署在子路径下，地址要包含该前缀。
3. 选择「使用 Google 登录」。首次验证成功会创建账号，以后在其他设备上用同一 Google 账号登录该实例即可继续使用。
4. 在账号页填写 OpenAI 兼容接口的公网 HTTPS Base URL 和自己的 API Key，测试连通性，再到设置中选择模型。需要绘图时另行配置 NovelAI Token。
5. 创建角色，开始第一段聊天。新实例从空工作区开始，无需导入旧数据库。

模型和绘图服务可能产生费用。服务器运营者有能力接触该实例上的数据和模型凭据，请只连接可信实例。

## 构建客户端

先克隆仓库并安装 JDK 17。以下命令在仓库根目录运行。

```sh
git clone https://github.com/ustc21xyx/tokyo-phone-open.git
cd tokyo-phone-open
```

### Android

安装 Android SDK 36，并设置 `ANDROID_HOME`。以下命令构建供本地测试的调试包。

```sh
./android/gradlew -p android :app:assembleDebug
```

安装包在 `android/app/build/outputs/apk/debug/app-debug.apk`，应用 ID 为 `org.tokyophone.open`。对外分发时请使用自己的[发布签名](https://developer.android.com/studio/publish/app-signing)，妥善备份签名密钥。

### macOS

在 Mac 上执行以下命令。安装包在 `desktop/build/compose/binaries/main/dmg/`。

```sh
./desktop/gradlew -p desktop test packageDmg
```

### 为固定实例构建

默认构建会在登录页提供地址输入框。要让客户端只使用指定的实例，可以给上面的 Gradle 命令添加 `-PtokyoPhone.defaultBaseUrl=https://phone.example.org`，或在构建前设置环境变量 `TOKYO_PUBLIC_BASE_URL`。地址会写进安装包，请勿在其中放入密钥或登录信息。

## 项目结构

| 目录 | 内容 |
| --- | --- |
| [android](android) | Android 入口、Google 原生登录、文件与系统集成 |
| [desktop](desktop) | macOS 入口、钥匙串、窗口与客户端测试 |
| [client](client) | Kotlin / Compose 共享界面、网络请求、草稿和跨端同步 |
| [backend/src/accounts](backend/src/accounts) | Google 身份验证、账号会话、凭据和工作区分发 |
| [backend/src/engine](backend/src/engine) | 角色、记忆、世界时间、剧情、社交、绘图与存档 |
| [backend/test](backend/test) | 使用隔离环境的 Node.js 测试 |

## 参与贡献

报告问题或讨论想法无需签署协议。提交代码或文档前，请阅读[贡献指南](CONTRIBUTING.md)和[贡献者许可协议 v1.0](CLA.md)。贡献者保留版权，同时额外授权项目所有者将贡献用于私人、闭源及商业版本并再许可。每位贡献者在各自参与的 PR 中单独确认。

## 许可

Tokyo Phone Open 的项目代码按 [GNU AGPL v3.0 only](LICENSE) 提供。修改后通过网络提供服务时，请在服务界面向远程用户提供获取所运行版本完整对应源码的入口。第三方依赖和工具保留各自的许可证。请使用自己有权使用和分发的预设、角色素材和媒体。
