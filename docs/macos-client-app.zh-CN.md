# Pi Web Mac 客户端

Pi Web.app 打开后只有一个窗口，显示你指定的 Pi Web 服务器的页面。pi-web 运行在服务器上，这台 Mac 只负责显示。

[English](./macos-client-app.md)

自带服务器的 Mac 版见 [Mac 版 Pi Web](./macos-app.zh-CN.md)。客户端适合已经在别处运行 Pi Web 的情况：局域网里的机器、一台虚拟机或一个容器（见 [docker.md](./docker.md)）。这台 Mac 上不安装 pi-web 的任何部分；服务器升级后，下次加载页面就是新版，App 不需要更新。

## 安装

1. 下载适合你的 Mac 的 zip：
   - [Apple 芯片（M1 及更新）](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-arm64.zip)
   - [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-x64.zip)
2. 打开 zip，把 **Pi Web** 拖到**应用程序**文件夹。
3. 从“应用程序”中打开 Pi Web。第一次打开时 macOS 会拦下来一次，处理方式和带服务器的 App 相同，见[第一次打开](./macos-app.zh-CN.md#第一次打开)。

需要 macOS 13.5 或更新版本。

## 第一次打开

App 会询问服务器的地址。按 `https://pi.example.com` 或 `http://192.168.1.20:30141` 的格式输入（省略 `https://` 会自动补上），点**连接**。地址会保存下来；下次打开 App 时直接进入页面。

对另一台机器使用 `http://` 地址时会提示：密码和你发送的内容都不加密。请只在可信的网络中这样使用，或者给服务器配一个 HTTPS 地址。本机的地址（`127.0.0.1`、`localhost`）用 http 没有问题，SSH 隧道给出的就是这种地址。

接着窗口里会打开服务器自己的登录页。登录一次即可；App 会像浏览器一样保留登录状态、主题和草稿。

## 使用

- 页面就是浏览器里的 Pi Web：会话、文件、终端和设置都作用在服务器上。指向其他站点的链接（pi 的文档、OAuth 登录）在默认浏览器中打开。
- 连不上服务器时，窗口会显示原因，并给出**重试**和**更改地址**。出现 `403` 表示服务器不认识你访问它用的地址，见下文。
- Pi Web 菜单里有**更改服务器地址…**、**在浏览器中打开**、**清除登录与站点数据…**（在这台 Mac 上退出登录并重置主题和草稿；服务器上的会话不受影响）和**重新加载**（⌘R）。关闭窗口即退出 App。
- 更新：Dock 图标上的红色标记和 Pi Web 菜单里的**更新到 <版本>…**，与带服务器的 App 相同。更新会重新打开 App；服务器上的会话继续运行，页面会自动重新连接。

## 服务器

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
ssh -N -L 30141:127.0.0.1:30141 user@server
```

然后在 App 里连接 `http://127.0.0.1:30141`。

## 限制

这个窗口是网页视图，不是 Safari。它没有 Service Worker，所以不能从中把 Pi Web 安装成应用、显示离线页面或接收 Web Push。完成提示音和侧边栏的未读标记可用；浏览器通知和推送不可用。

## 文件

| 路径 | 内容 |
| --- | --- |
| `/Applications/Pi Web.app` | App 本身 |
| `~/Library/Preferences/io.github.agegr.pi-web.client.plist` | 服务器地址 |
| `~/Library/WebKit/io.github.agegr.pi-web.client/` | 页面的存储：登录状态、主题、草稿 |

卸载：退出 Pi Web，把 App 拖进废纸篓。想连同地址和页面存储一起删除，再删掉上面两个文件。

## 构建

`packaging/macos-client/build-app.sh` 构建 App 和它的 zip；`.github/workflows/macos-client-app.yml` 在每次发布时运行它。可用选项见脚本开头的说明。
