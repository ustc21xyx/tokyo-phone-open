# 部署 Tokyo Phone Open 后端

单台主机即可运行。Node.js 服务监听本机回环地址，由同一台主机上的反向代理提供 HTTPS。账号和工作区使用 SQLite，媒体与存档保存在本地持久化目录。

**所有能完成该实例 Google 验证的用户都能注册。** 无需录入邮箱或运行管理员命令。部署到公网前请确认你接受这一范围，并阅读[数据与隐私说明](../SECURITY.md)。

## 1. 配置 Google 登录

在 [Google Cloud](https://developers.google.com/identity/protocols/oauth2/web-server) 中为自己的项目配置受众及 OAuth 同意屏幕，创建 Web 应用类型的 OAuth 客户端。将下列地址中的域名替换为自己的域名，添加到已获授权的重定向 URI。

```text
https://phone.example.org/auth/google/callback
```

回调地址必须与 `TOKYO_PUBLIC_BASE_URL` 加上 `/auth/google/callback` 完全一致。若配置了子路径，需要一并填写。Google 项目自身的测试用户或组织限制仍然有效。

Mac 使用浏览器登录。若要使用 Android 原生登录，请在同一个 Google Cloud 项目中添加 Android OAuth 客户端，填写包名 `org.tokyophone.open` 和所用签名证书的 SHA-1。调试版和发布版可能使用不同证书。服务端始终填写 Web 客户端的 ID 和密钥。Android 原生登录不可用时可通过系统浏览器继续。

## 2. 安装和配置

使用 Node.js 22.16 或更新版本及 npm。从仓库根目录进入后端目录，用普通服务账号执行。

```sh
cd backend
npm ci
npm test
install -m 600 .env.example .env
openssl rand -base64 32
```

仅在第一次初始化时创建 `.env`。将最后一条命令生成的值填入 `TOKYO_SECRETS_KEY`，并分别保存好数据库和密钥的私密备份。请勿在更新时重新生成密钥，否则原有模型凭据将无法解密。

| 变量 | 设置 |
| --- | --- |
| `TOKYO_PUBLIC_BASE_URL` | 客户端能访问的完整 HTTPS 根地址，不带查询参数或末尾斜杠 |
| `GOOGLE_CLIENT_ID` | Google Web OAuth 客户端 ID |
| `GOOGLE_CLIENT_SECRET` | Google Web OAuth 客户端密钥，仅在服务器配置 |
| `TOKYO_SECRETS_KEY` | 32 字节随机数的 Base64 编码 |
| `PORT` | 本地 HTTP 端口，默认 18793 |
| `TOKYO_DATA_DIR` | 持久化目录，默认相对于启动目录的 `./data`。生产部署建议使用仓库外的绝对路径 |
| `TOKYO_MAX_WORKERS` | 同时驻留的账号工作进程上限，默认 24 |

每个使用工作区的账号会启动一个独立进程。当前版本的进程会持续驻留，达到上限时新工作区会暂时无法启动。请按可用内存规划容量，账号数量和调用费用需单独管理。

## 3. 启动并提供 HTTPS

```sh
npm start
```

在另一个终端检查本地进程。

```sh
curl -fsS http://127.0.0.1:18793/api/health
```

以下为独立域名的 [Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy) 配置示例。请将域名解析到你的主机，并确保代理能提供有效的 HTTPS 证书。

```caddyfile
phone.example.org {
    reverse_proxy 127.0.0.1:18793
}
```

如果使用 `https://example.org/phone`，代理转发时要去掉 `/phone` 前缀，并把它保留在 Google 回调地址和客户端设置中。请避免记录登录请求的查询参数、授权头和正文。

## 4. 验收

- 从外网访问自己实例的 `/api/health`，应收到带有 `"ok":true` 的 JSON。
- 在[客户端](../README.md)登录，创建角色并重新打开角色列表。这一步还会验证工作区进程及存储可用。
- 在第二台设备用同一账号登录，确认能看到同一角色。另一个 Google 账号应获得独立的空工作区。
- 在账号页自行填写模型 API。普通账号使用可公开解析的 HTTPS 接口。绘图凭据为可选项。

## 数据和可选内容

账号库在数据目录的 `accounts.db`。各账号的数据库、媒体、存档位于各自的 `workspaces/<id>/` 目录。备份时先等待生成结束，再关闭服务并复制完整数据目录。恢复时配合原有加密密钥使用。

新部署无需额外的角色池或剧情预设。需要自定义时，可在数据目录的 `shared/` 下放入自己的 `faceclaim_pool.json` 和 `st_offline_preset.json`。这些文件对该实例的工作区共享。请勿把个人数据、上游凭据或未获授权的素材放入共享文件。
