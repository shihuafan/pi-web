// The windowed app can start a bundled server or open a remote server from
// the source list (docs/macos-client-app.md).
// Each source serves its own page, API and session streams from one origin.
//
// The updater is shared with the server app (packaging/macos/launcher/
// updater.swift) and finds this app's zip by its own name.

import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private let updater = Updater(zipStem: "Pi-Web-macos-client")
    private var serverWindow: ServerWindowController?
    private var updateItem: NSMenuItem?
    private var updating = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        let controller = ServerWindowController()
        serverWindow = controller
        controller.showWindow(nil)
        controller.showSavedServer()
        NSApp.activate(ignoringOtherApps: true)
        offerInstallationHint(in: controller)
        updater.onAvailable = { [weak self] update in self?.updateAvailable(update) }
        updater.start()
    }

    private func offerInstallationHint(in controller: ServerWindowController) {
        guard ApplicationLocation.shouldShowHint(for: Bundle.main.bundleURL) else { return }
        ApplicationLocation.markHintShown()
        controller.confirm(title: L("install.moveTitle"), detail: L("install.moveDetail"),
                           accept: L("install.openApplications"), cancel: L("update.later")) { accepted in
            if accepted { NSWorkspace.shared.open(ApplicationLocation.applications) }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if serverWindow?.stopLocalServerForQuit(then: { sender.reply(toApplicationShouldTerminate: true) }) == true {
            return .terminateLater
        }
        return .terminateNow
    }

    /// Opening the app again (Finder, Launchpad, Spotlight) while it runs
    /// brings its window back.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { serverWindow?.showWindow(nil) }
        return false
    }

    // MARK: Connect

    @objc private func openInBrowser() {
        if let server = serverWindow?.server { NSWorkspace.shared.open(server) }
    }

    @objc private func clearData() {
        serverWindow?.confirm(title: L("clear.title"), detail: L("clear.detail"), accept: L("clear.button"),
                              cancel: L("button.cancel")) { [weak self] accepted in
            if accepted { self?.serverWindow?.clearSiteData() }
        }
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
        case #selector(updateClicked):
            return !updating
        case #selector(openInBrowser), #selector(clearData), #selector(reload):
            return !updating && serverWindow?.canUseServer == true
        default:
            return true
        }
    }

    private func offerUpdate(_ update: AvailableUpdate) {
        serverWindow?.confirm(title: L("update.title", update.version), detail: L("update.clientDetail"),
                              accept: L("update.install"), cancel: L("update.later")) { [weak self] accepted in
            if accepted { self?.install(update) }
        }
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
        serverWindow?.confirm(title: title, detail: detail, accept: L("button.ok"))
    }

    // MARK: Menu

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu(title: appName)
        appItem.submenu = appMenu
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

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
