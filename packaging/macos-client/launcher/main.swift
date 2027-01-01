// Pi Web.app, the client: one window with the page of a Pi Web server the
// user names the first time the app opens (connect.* in packaging/locales).
// The address is kept, and the next launch goes straight to the page.
//
// Nothing of pi-web runs on this Mac. The server is any pi-web reached over
// HTTP or HTTPS: one started with PI_WEB_PASSWORD behind HTTPS, or one on a
// remote machine reached through an SSH tunnel (docs/macos-client-app.md).
// The page, its API and the session streams all come from that server in its
// own origin, so pi-web's request checks (proxy.ts) apply unchanged, and a
// server update shows the next time the page loads, with no app update.
//
// The updater is shared with the server app (packaging/macos/launcher/
// updater.swift) and finds this app's zip by its own name.

import AppKit

let appName = "Pi Web"
let appZipName = "Pi-Web-macos-client-\(appArch)"

/// Text in the user's macOS language, from the bundle's <lang>.lproj/Localizable.strings
/// (the languages of Pi Web's own interface). The app name is never translated.
func L(_ key: String, _ args: String...) -> String {
    let format = NSLocalizedString(key, comment: "")
    return args.isEmpty ? format : String(format: format, arguments: args)
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private let updater = Updater()
    private var serverWindow: ServerWindowController?
    private var updateItem: NSMenuItem?
    private var updating = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        if let url = ServerUrl.stored {
            show(url)
        } else {
            // Nothing to show without an address.
            if !askForServer(firstLaunch: true) { NSApp.terminate(nil) }
        }
        updater.onAvailable = { [weak self] update in self?.updateAvailable(update) }
        updater.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    /// Opening the app again (Finder, Launchpad, Spotlight) while it runs
    /// brings its window back.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { serverWindow?.showWindow(nil) }
        return false
    }

    // MARK: Connect

    /// Asks for the server's address and shows it. False when the user
    /// cancels, which only the change-address dialog offers.
    @discardableResult
    private func askForServer(firstLaunch: Bool) -> Bool {
        var text = ServerUrl.stored?.absoluteString ?? "https://"
        var problem: String?
        while true {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.messageText = L("connect.title")
            alert.informativeText = problem.map { L("connect.detail") + "\n\n" + $0 } ?? L("connect.detail")
            let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
            field.placeholderString = L("connect.placeholder")
            field.stringValue = text
            alert.accessoryView = field
            alert.addButton(withTitle: L("connect.button"))
            alert.addButton(withTitle: firstLaunch ? L("button.quit") : L("button.cancel"))
            alert.window.initialFirstResponder = field
            guard alert.runModal() == .alertFirstButtonReturn else { return false }
            text = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let parsed = ServerUrl.parse(text) else {
                problem = L("connect.invalid")
                continue
            }
            if parsed.insecure && !confirmInsecure() { continue }
            connect(to: parsed.url)
            return true
        }
    }

    private func confirmInsecure() -> Bool {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = L("connect.insecureTitle")
        alert.informativeText = L("connect.insecureDetail")
        alert.addButton(withTitle: L("connect.insecureContinue"))
        alert.addButton(withTitle: L("button.cancel"))
        return alert.runModal() == .alertFirstButtonReturn
    }

    private func connect(to url: URL) {
        // Another server: the old one's sign-in, theme and drafts stay behind.
        if ServerUrl.stored != url { ServerUrl.clearWebsiteData() }
        ServerUrl.set(url)
        show(url)
    }

    private func show(_ url: URL) {
        // The new window is shown before the old one closes: with nothing
        // visible, the last closed window would end the app.
        let previous = serverWindow
        let controller = ServerWindowController(server: url)
        controller.onChangeAddress = { [weak self] in _ = self?.askForServer(firstLaunch: false) }
        serverWindow = controller
        controller.showWindow(nil)
        controller.load()
        previous?.window?.close()
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func changeServer() {
        askForServer(firstLaunch: false)
    }

    @objc private func openInBrowser() {
        if let server = serverWindow?.server { NSWorkspace.shared.open(server) }
    }

    @objc private func clearData() {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = L("clear.title")
        alert.informativeText = L("clear.detail")
        alert.addButton(withTitle: L("clear.button"))
        alert.addButton(withTitle: L("button.cancel"))
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        ServerUrl.clearWebsiteData()
        serverWindow?.reload()
    }

    @objc private func reload() {
        serverWindow?.reload()
    }

    // MARK: Update

    private func updateAvailable(_ update: AvailableUpdate) {
        guard let menu = NSApp.mainMenu?.item(at: 0)?.submenu else { return }
        if updateItem == nil {
            let item = NSMenuItem(title: "", action: #selector(updateClicked), keyEquivalent: "")
            item.target = self
            let quit = menu.items.lastIndex(where: { $0.action == #selector(NSApplication.terminate(_:)) }) ?? menu.items.count
            menu.insertItem(item, at: quit)
            menu.insertItem(.separator(), at: quit)
            updateItem = item
        }
        updateItem?.title = L("update.menu", update.version)
        // A mark on the Dock icon, not an alert: nothing interrupts.
        NSApp.dockTile.badgeLabel = "!"
    }

    @objc private func updateClicked() {
        if let update = updater.available { offerUpdate(update) }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(updateClicked), #selector(changeServer):
            return !updating
        case #selector(openInBrowser), #selector(clearData), #selector(reload):
            return serverWindow != nil && !updating
        default:
            return true
        }
    }

    private func offerUpdate(_ update: AvailableUpdate) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = L("update.title", update.version)
        alert.informativeText = L("update.clientDetail")
        alert.addButton(withTitle: L("update.install"))
        alert.addButton(withTitle: L("update.later"))
        if alert.runModal() == .alertFirstButtonReturn { install(update) }
    }

    private func install(_ update: AvailableUpdate) {
        guard !updating else { return }
        let appURL = Bundle.main.bundleURL
        // Opened where it was downloaded, the app runs from a read-only
        // translocated copy that cannot be replaced.
        guard !appURL.path.contains("/AppTranslocation/") else {
            return notice(L("update.failed"), L("update.moveFirst"))
        }
        updating = true
        updateItem?.title = L("update.downloading")
        Task {
            do {
                let newApp = try await updater.prepare(replacing: appURL)
                await MainActor.run { self.swap(to: newApp, at: appURL) }
            } catch {
                await MainActor.run { self.updateFailed(error, update) }
            }
        }
    }

    private func swap(to newApp: URL, at appURL: URL) {
        do {
            _ = try FileManager.default.replaceItemAt(appURL, withItemAt: newApp)
        } catch {
            return updateFailed(error, updater.available)
        }
        relaunch(appURL)
    }

    /// Starts the new app once this one is gone. It runs the new binary
    /// directly so it keeps this process's environment.
    private func relaunch(_ appURL: URL) {
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath: "/bin/sh")
        helper.arguments = [
            "-c", "while kill -0 \"$0\" 2>/dev/null; do sleep 0.2; done; exec \"$1\"",
            String(getpid()), appURL.appendingPathComponent("Contents/MacOS/PiWeb").path,
        ]
        helper.standardInput = FileHandle.nullDevice
        helper.standardOutput = FileHandle.nullDevice
        helper.standardError = FileHandle.nullDevice
        try? helper.run()
        NSApp.terminate(nil)
    }

    private func updateFailed(_ error: Error, _ update: AvailableUpdate?) {
        updating = false
        updateItem?.title = update.map { L("update.menu", $0.version) } ?? ""
        notice(L("update.failed"), error.localizedDescription)
    }

    private func notice(_ title: String, _ detail: String) {
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        alert.addButton(withTitle: L("button.ok"))
        alert.runModal()
    }

    // MARK: Menu

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu(title: appName)
        appItem.submenu = appMenu
        appMenu.addItem(withTitle: L("menu.changeServer"), action: #selector(changeServer), keyEquivalent: ",").target = self
        let open = appMenu.addItem(withTitle: L("menu.openInBrowser"), action: #selector(openInBrowser), keyEquivalent: "o")
        open.keyEquivalentModifierMask = [.command, .shift]
        open.target = self
        appMenu.addItem(withTitle: L("menu.clearData"), action: #selector(clearData), keyEquivalent: "").target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: L("menu.quit"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        // Copy and paste in the page need these items: the web view answers
        // their selectors, and a shortcut finds its target through the menu.
        let editItem = NSMenuItem()
        main.addItem(editItem)
        let edit = NSMenu(title: L("menu.edit"))
        editItem.submenu = edit
        edit.addItem(withTitle: L("menu.undo"), action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: L("menu.redo"), action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: L("menu.cut"), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: L("menu.copy"), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: L("menu.paste"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: L("menu.selectAll"), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")

        let viewItem = NSMenuItem()
        main.addItem(viewItem)
        let view = NSMenu(title: L("menu.view"))
        viewItem.submenu = view
        view.addItem(withTitle: L("menu.reload"), action: #selector(reload), keyEquivalent: "r").target = self

        let windowItem = NSMenuItem()
        main.addItem(windowItem)
        let windows = NSMenu(title: L("menu.window"))
        windowItem.submenu = windows
        windows.addItem(withTitle: L("menu.minimize"), action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: L("menu.zoom"), action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows

        NSApp.mainMenu = main
    }
}

struct LaunchError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
