# Pi Web for Mac, the client

Pi Web.app opens one window with the Pi Web page of a server you name the first time it opens. The server runs pi-web; the Mac only shows it.

[简体中文](./macos-client-app.zh-CN.md)

The app with the server inside is [Pi Web for Mac](./macos-app.md). The client is for a Pi Web that already runs somewhere else: a machine on your network, a VM, or a container (see [docker.md](./docker.md)). Nothing of pi-web is installed on the Mac, and the server's updates show the next time the page loads, with no app update.

## Install

1. Download the zip for your Mac:
   - [Apple silicon (M1 and later)](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-arm64.zip)
   - [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-x64.zip)
2. Open the zip and drag **Pi Web** to the **Applications** folder.
3. Open Pi Web from Applications. The first time, macOS asks you to confirm once, as for the server app; see [First open](./macos-app.md#the-first-launch).

Needs macOS 13.5 or later.

## First open

The app asks for the server's address. Enter it as `https://pi.example.com` or `http://192.168.1.20:30141` (the `https://` is added when you leave it out) and click **Connect**. The address is kept; the next time the app opens it goes straight to the page.

An `http://` address on another computer gets a warning: the password and everything you send travel unencrypted. Use it on a network you trust, or give the server an HTTPS address. An address on this Mac (`127.0.0.1`, `localhost`) is fine over http: that is what an SSH tunnel gives you.

The server's own sign-in page opens in the window. Sign in once; the app keeps the session, the theme and the drafts it keeps, as a browser would.

## Use

- The page is Pi Web as in a browser: sessions, files, terminals and settings all act on the server. Links to other sites (pi's docs, an OAuth sign-in) open in your default browser.
- If the server cannot be reached, the window says so with **Retry** and **Change Address**. A `403` means the server did not recognize the address you used for it; see below.
- The Pi Web menu has **Change Server Address…**, **Open in Browser**, **Clear Sign-in and Site Data…** (signs out on this Mac and resets its theme and drafts; sessions on the server stay), and **Reload** (⌘R). Closing the window quits the app.
- Updates: a red badge on the Dock icon and **Update to <version>…** in the Pi Web menu, as for the server app. The update reopens the app; sessions on the server keep running and the page reconnects.

## The server

Any pi-web works, started as for access from another device:

```
PI_WEB_PASSWORD=<password> pi-web -H 0.0.0.0 -p 30141
```

Through HTTPS, put a reverse proxy in front of it (Caddy, nginx, Traefik) that forwards `X-Forwarded-Proto: https`; pi-web then marks the sign-in cookie secure. When the server is reached by a domain name, also tell pi-web that name, or it refuses the request with `403 Untrusted request`:

```
PI_WEB_ALLOWED_HOSTS=pi.example.com
```

An IP address needs no such setting.

Without a public address, an SSH tunnel keeps the server on `127.0.0.1` with no password to expose:

```
ssh -N -L 30141:127.0.0.1:30141 user@server
```

Then connect the app to `http://127.0.0.1:30141`.

## Limits

The window is a web view, not Safari. It has no service worker, so Pi Web cannot be installed as an app from it, show its offline page, or receive Web Push. The completion sound and the unread badge in the sidebar work; the browser notification and push do not.

## Files

| Path | Contents |
| --- | --- |
| `/Applications/Pi Web.app` | The app |
| `~/Library/Preferences/io.github.agegr.pi-web.client.plist` | The server address |
| `~/Library/WebKit/io.github.agegr.pi-web.client/` | The page's storage: sign-in cookie, theme, drafts |

Uninstall: quit Pi Web and drag the app to the Trash. To remove the address and the page's storage too, delete the two files above.

## Build

`packaging/macos-client/build-app.sh` builds the app and its zip; `.github/workflows/macos-client-app.yml` runs it for each release. The options are at the top of the script.
