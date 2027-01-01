# Pi Web for Mac, the windowed app

Pi Web.app bundles Node.js and the entire Pi Web application. It opens its own window and can use either the bundled server or a remote server. For the version that opens in your browser and lives in the menu bar, see [Pi Web for Mac](./macos-app.md).

[简体中文](./macos-client-app.zh-CN.md)

## Install

1. Download the zip for your Mac:
   - [Apple silicon (M1 and later)](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-arm64.zip)
   - [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-client-x64.zip)
2. Open the zip and drag **Pi Web** to the **Applications** folder.
3. Open Pi Web from Applications. The first time, macOS asks you to confirm once, as for the server app; see [First open](./macos-app.md#the-first-launch).

Needs macOS 13.5 or later. Opening the app outside Applications shows a one-time hint to move it in Finder; you can choose **Later** to keep using it where it is.

## Choose a source

The welcome screen lets you start Local Pi Web or connect to a remote server. If a remote server was already selected, the app reconnects to it automatically.

The first row in the source list is **Local Pi Web**. It is off when the app launches. Click **Start** to serve on `http://127.0.0.1:31415`, or **Pause** to stop the local server and any running local tasks. Saved sessions remain. If the port is occupied, the app reports the conflict rather than choosing another port.

Click **Servers** next to the red, yellow, and green window buttons to open the dropdown without leaving the current page. Click a saved server to switch. **Add Server** opens a dialog for the address and an optional alias. Use the pencil next to a saved server to change its alias. If you omit the scheme, the app adds `https://`; unencrypted HTTP outside this Mac prompts a warning.

Aliases change only the name shown in the dropdown. The trash button removes a saved address from the list without affecting the remote server. Removing the selected server returns you to Local Pi Web without starting it. The app remembers your addresses and selection. Switching sources does not move sessions or sign you out. A running local server stays on when you switch to a remote server, until you pause it or quit.

If a page cannot be reached, the window offers **Retry** and **Servers**. Open the local server log from the source list. The Pi Web menu still offers **Open in Browser** and **Clear Sign-in and Site Data…** for the current source. Closing the window quits the app and stops the bundled server. After an app update, start the local server again if you need it. Remote sessions keep running.

## Set up a remote server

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
ssh -N -L 30142:127.0.0.1:30141 user@server
```

Choose **Add Server** in the dropdown and enter `http://127.0.0.1:30142`.

## Limits

The window is a web view, not Safari. It does not support Web Push or the offline page. On macOS 13, website data for the local source and newly added remote servers lasts until the app quits. Website data from a migrated legacy remote address is kept. This does not affect Pi’s saved sessions.

## Files

| Path | Contents |
| --- | --- |
| `/Applications/Pi Web.app` | The app |
| `~/Library/Preferences/io.github.agegr.pi-web.client.plist` | Selected source and saved remote addresses |
| `~/Library/WebKit/io.github.agegr.pi-web.client/` | Website data, including sign-in and drafts |
| `~/Library/Caches/Pi Web Desktop/runtime/` | Writable copy of the bundled server |
| `~/Library/Logs/Pi Web Desktop/server.log` | Local server log |

Uninstall: quit Pi Web and drag the app to the Trash. The local server’s data in `~/.pi/agent` is shared with the pi CLI and should normally be kept.

## Build

`packaging/macos-client/build-app.sh` builds the app and its zip; `.github/workflows/macos-app.yml` builds it alongside the menu-bar app for each release. Build options are documented in [`packaging/macos/build-app.sh`](../packaging/macos/build-app.sh).
