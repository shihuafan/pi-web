# Pi Web Mac 窗口版

Pi Web.app 内置 Node.js 和完整的 Pi Web，直接在主窗口中使用。可以使用内置服务器，也可以连接远程服务器。如果你想使用菜单栏和默认浏览器，请参阅 [Mac 版 Pi Web](./macos-app.zh-CN.md)。

[English](./macos-client-app.md)

## 安装

1. 下载适合你的 Mac 的 zip：
   - [Apple 芯片（M1 及更新）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-arm64.zip)
   - [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-x64.zip)
2. 打开 zip，把 **Pi Web** 拖到**应用程序**文件夹。
3. 从“应用程序”中打开 Pi Web。第一次打开时 macOS 会拦下来一次，处理方式和带服务器的 App 相同，见[第一次打开](./macos-app.zh-CN.md#第一次打开)。

需要 macOS 13.5 或更新版本。在「应用程序」之外打开时，App 会提示一次，建议手动移动；也可以选「稍后」继续使用。

## 切换来源

欢迎页提供**启动本地 Pi Web**和**连接远程服务器**两个入口。如果上次选中了远程服务器，App 会自动重新连接。

列表首行是**本地 Pi Web**，打开 App 时默认不启动。点**启动**后固定监听 `http://127.0.0.1:31415`；点**暂停**会停止本地服务和正在运行的本地任务，但不会删除已保存的会话。端口被占用时会提示，不会换端口。

点击窗口左上角红黄绿按钮右边的**服务器**图标，即可打开下拉列表，不会离开当前页面。点列表里的服务器可以切换；点**添加服务器**会弹出地址和可选别名表单，已有服务器可用右边的铅笔图标修改别名。省略协议时自动补上 `https://`，使用非本机的 HTTP 地址会提示连接不加密。

别名只影响列表里的显示名称。垃圾桶按钮只会从列表删除保存的地址，不影响远程服务器。删除当前服务器会返回本地 Pi Web，但不会自动启动它。App 会记住地址和选中的来源。切换到远程不会停止已启动的本地服务；它会运行到你暂停或退出 App。

连接失败时，窗口会显示**重试**和**服务器**。本地服务日志可从服务器列表打开。「在浏览器中打开」和清除当前来源的站点数据仍在 Pi Web 菜单里。关闭窗口即退出 App 并停止内置服务。更新 App 后，如需使用本地服务，请重新点启动。远程服务器上正在运行的会话不受影响。

## 配置远程服务器

任何一个 pi-web 都可以，像允许其他设备访问那样启动：

```
PI_WEB_PASSWORD=<密码> pi-web -H 0.0.0.0 -p 30141
```

要通过 HTTPS 访问，在前面放一个反向代理（Caddy、nginx、Traefik），转发 `X-Forwarded-Proto: https`，pi-web 会据此把登录 cookie 标记为 secure。通过域名访问时，还要把这个域名告诉 pi-web，否则它会以 `403 Untrusted request` 拒绝请求：

```
PI_WEB_ALLOWED_HOSTS=pi.example.com
```

用 IP 地址访问不需要这项设置。

没有公网地址时，SSH 隧道可以让服务器继续只监听 `127.0.0.1`，也不需要密码：

```
ssh -N -L 30142:127.0.0.1:30141 user@server
```

然后在 App 的下拉菜单中选择**添加服务器**，填入 `http://127.0.0.1:30142`。

## 限制

主窗口使用网页视图，不支持 Web Push 或离线页面。在 macOS 13 上，本机来源和新添加的远程服务器的站点数据只保留到退出 App，从旧版迁移的远程地址仍保留原有站点数据。这不影响 Pi 保存的会话。

## 文件

| 路径 | 内容 |
| --- | --- |
| `/Applications/Pi Web.app` | App 本身 |
| `~/Library/Preferences/io.github.agegr.pi-web.client.plist` | 当前来源和已保存的远程地址 |
| `~/Library/WebKit/io.github.agegr.pi-web.client/` | 站点数据，例如登录状态和草稿 |
| `~/Library/Caches/Pi Web Desktop/runtime/` | 内置服务的可写副本 |
| `~/Library/Logs/Pi Web Desktop/server.log` | 本机服务器日志 |

卸载：退出 Pi Web，把 App 拖进废纸篓。`~/.pi/agent` 中的数据和 pi 命令行共用，通常应保留。

## 构建

`packaging/macos-client/build-app.sh` 构建 App 和它的 zip；每次发布时，`.github/workflows/macos-app.yml` 会同时构建窗口版和菜单栏版。构建选项见 [`packaging/macos/build-app.sh`](../packaging/macos/build-app.sh)。
