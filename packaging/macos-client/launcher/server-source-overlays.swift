import AppKit

/// The source list and editor are system-positioned surfaces containing only
/// bundled Pi Web controls. Neither replaces or navigates the server page.
final class ServerSourceOverlays: NSObject, NSPopoverDelegate {
    private lazy var menuView = DesktopShell()
    private lazy var editorView = DesktopShell()
    private var menu: NSPopover?
    private var sheet: NSWindow?
    private var theme: String?
    var onMenuAction: (([String: Any]) -> Void)?
    var onEditorAction: (([String: Any]) -> Void)?
    var onMenuClosed: (() -> Void)?

    private func sourceMenu() -> NSPopover {
        if let menu { return menu }
        let controller = NSViewController()
        controller.view = menuView
        let popover = NSPopover()
        popover.contentViewController = controller
        popover.behavior = .transient
        // Source selection replaces the page immediately. Finish hiding the
        // popover synchronously rather than leaving its old controls on top.
        popover.animates = false
        popover.delegate = self
        menuView.onAction = { [weak self] message in
            guard let self, self.isMenuOpen else { return }
            self.onMenuAction?(message)
        }
        menu = popover
        return popover
    }

    var isMenuOpen: Bool { menu?.isShown == true }

    func showMenu(at chrome: WindowChrome, page: [String: Any], rows: Int, hasError: Bool) {
        let menu = sourceMenu()
        renderMenu(page, rows: rows, hasError: hasError)
        chrome.showSources(menu)
    }

    func renderMenu(_ page: [String: Any], rows: Int, hasError: Bool) {
        guard let menu else { return }
        // 32pt rows with 2pt gaps, capped at six; the list itself scrolls.
        menu.contentSize = NSSize(width: 316, height: CGFloat(62 + min(rows, 6) * 34 + (hasError ? 44 : 0)))
        menuView.setTheme(theme)
        menuView.render(page)
    }

    func dismissMenu() { if isMenuOpen { menu?.close() } }

    func popoverDidClose(_ notification: Notification) {
        menuView.render(["kind": "hidden"])
        onMenuClosed?()
    }

    func showEditor(on window: NSWindow) -> Bool {
        guard sheet == nil, window.attachedSheet == nil else { return false }
        dismissMenu()
        let sheet = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 260),
                             styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        sheet.titleVisibility = .hidden
        sheet.titlebarAppearsTransparent = true
        sheet.isReleasedWhenClosed = false
        sheet.contentView = editorView
        sheet.initialFirstResponder = editorView
        editorView.onAction = { [weak self] message in
            guard let self, self.sheet != nil else { return }
            self.onEditorAction?(message)
        }
        self.sheet = sheet
        window.beginSheet(sheet)
        return true
    }

    func renderEditor(_ page: [String: Any]) {
        guard sheet != nil else { return }
        editorView.setTheme(theme)
        editorView.render(page)
    }

    func dismissEditor() {
        guard let sheet else { return }
        self.sheet = nil
        sheet.sheetParent?.endSheet(sheet)
        sheet.contentView = nil
        editorView.render(["kind": "hidden"])
    }

    func setTheme(_ value: String?) {
        theme = value
        if isMenuOpen { menuView.setTheme(value) }
        if sheet != nil { editorView.setTheme(value) }
    }
}
