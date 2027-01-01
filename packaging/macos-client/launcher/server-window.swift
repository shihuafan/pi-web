// One window hosts the server page and, separately, the bundled Pi Web-styled
// shell for settings, progress, errors and confirmation. The server page
// keeps its own origin for API requests and streams and gets no shell bridge.

import AppKit
import WebKit

final class ServerWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private struct Confirmation {
        let page: [String: Any]
        let respond: (Bool) -> Void
    }

    private struct RemoteEditor {
        enum Mode {
            case add, rename(UUID), confirmHTTP(RemoteServer), remove(RemoteServer)
        }

        var mode: Mode = .add
        var address = ""
        var alias = ""
        var error: String?
    }

    private enum DocumentState {
        case loading, ready, failed(String)
    }

    private(set) var server: URL?
    private let shell = DesktopShell()
    private let chrome = WindowChrome()
    private let localServer = LocalServer()
    private let overlays = ServerSourceOverlays()
    private var editor: RemoteEditor?
    private var confirmation: Confirmation?
    private var sources = ServerSources.load()
    private var source: ServerSource { sources.selected }
    private var transientRemoteStores: [UUID: WKWebsiteDataStore] = [:]
    private lazy var localDataStore: WKWebsiteDataStore = {
        // Keep local cookies and drafts separate even when the remote source
        // is reached via SSH on the same loopback host (cookies ignore ports).
        if #available(macOS 14.0, *) {
            return WKWebsiteDataStore(forIdentifier: UUID(uuidString: "7175E9C1-9672-4EF6-8FB9-6B0BD17F84BA")!)
        }
        return .nonPersistent()
    }()
    private var webView: WKWebView?
    private var titleObservation: NSKeyValueObservation?
    private var documentState = DocumentState.loading
    private var welcomeDismissed = false
    private var clearingData = false

    private var canShowSettings: Bool { confirmation == nil && editor == nil && !clearingData }
    var canUseServer: Bool { server != nil && canShowSettings }
    private var hasDocument: Bool {
        if case .ready = documentState { return true }
        return false
    }

    init() {
        super.init(window: nil)

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.title = appName
        window.minSize = NSSize(width: 480, height: 320)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        self.window = window

        shell.isHidden = true
        shell.onAction = { [weak self] in self?.handleShellAction($0) }
        localServer.onChange = { [weak self] in self?.showLocalState($0) }
        fill(shell)
        chrome.install(on: window)
        chrome.onSources = { [weak self] in self?.toggleSources() }
        chrome.onDocumentReady = { [weak self] in self?.showDocument($0) }
        chrome.onThemeChanged = { [weak self] theme in
            self?.shell.setTheme(theme)
            self?.overlays.setTheme(theme)
        }
        overlays.onMenuAction = { [weak self] in self?.handleMenuAction($0) }
        overlays.onEditorAction = { [weak self] in self?.handleEditorAction($0) }
        overlays.onMenuClosed = { [weak self] in self?.updateChrome() }
    }

    required init?(coder: NSCoder) {
        fatalError("not loaded from a nib")
    }

    func showSavedServer() {
        showSource()
    }

    func showSettings() {
        guard canShowSettings, window?.attachedSheet == nil else { return }
        let (page, hasError) = menuPage()
        overlays.showMenu(at: chrome, page: page, rows: sources.remotes.count + 1, hasError: hasError)
        updateChrome()
    }

    private func toggleSources() {
        if overlays.isMenuOpen { overlays.dismissMenu() }
        else { showSettings() }
    }

    func confirm(title: String, detail: String, accept: String, cancel: String? = nil,
                 respond: @escaping (Bool) -> Void = { _ in }) {
        guard confirmation == nil, editor == nil else { respond(false); return }
        overlays.dismissMenu()
        var page: [String: Any] = ["kind": "confirm", "title": title, "detail": detail,
                                   "primary": ["label": accept, "action": "accept"]]
        if let cancel { page["secondary"] = ["label": cancel, "action": "dismiss"] }
        confirmation = Confirmation(page: page, respond: respond)
        render()
    }

    private func handleShellAction(_ message: [String: Any]) {
        guard !shell.isHidden, let action = message["action"] as? String else { return }
        if let confirmation {
            guard action == "accept" || action == "dismiss" else { return }
            self.confirmation = nil
            render()
            confirmation.respond(action == "accept")
        } else {
            if action == "settings" { showSettings() }
            if action == "connectRemote", source == .local && webView == nil {
                if sources.remotes.isEmpty { showEditor(nil) }
                else { showSettings() }
            }
            if action == "retry", case .failed = documentState { reload() }
            if action == "startLocal", source == .local && webView == nil { localServer.start() }
        }
    }

    private func handleMenuAction(_ message: [String: Any]) {
        guard let action = message["action"] as? String else { return }
        switch action {
        case "local": select(.local)
        case "startLocal": localServer.start()
        case "pauseLocal": localServer.pause()
        case "remote", "editAlias", "removeRemote":
            guard let id = (message["id"] as? String).flatMap(UUID.init(uuidString:)),
                  let profile = sources.remotes.first(where: { $0.id == id }) else { return }
            if action == "remote" { select(.remote(profile)) }
            else if action == "editAlias" { showEditor(profile) }
            else { presentEditor(RemoteEditor(mode: .remove(profile))) }
        case "addRemote": showEditor(nil)
        case "closeSources": overlays.dismissMenu()
        case "showLocalLog":
            overlays.dismissMenu()
            if let log = localServer.logURL { NSWorkspace.shared.activateFileViewerSelecting([log]) }
        default: break
        }
    }

    private func showEditor(_ profile: RemoteServer?) {
        if let profile {
            presentEditor(RemoteEditor(mode: .rename(profile.id), alias: profile.alias ?? ""))
        } else {
            presentEditor(RemoteEditor())
        }
    }

    private func presentEditor(_ state: RemoteEditor) {
        guard canShowSettings, let window, overlays.showEditor(on: window) else { return }
        editor = state
        renderEditor()
        updateChrome()
    }

    private func closeEditor() {
        editor = nil
        overlays.dismissEditor()
        updateChrome()
    }

    private func handleEditorAction(_ message: [String: Any]) {
        guard var editor, let action = message["action"] as? String else { return }
        switch editor.mode {
        case .remove(let profile):
            guard action == "accept" || action == "dismiss" else { return }
            closeEditor()
            if action == "accept" { removeRemote(profile.id) }
            showSettings()
            return
        case .confirmHTTP(let profile):
            if action == "accept" { closeEditor(); select(.remote(profile)) }
            if action == "dismiss" { self.editor?.mode = .add; renderEditor() }
            return
        case .add, .rename: break
        }
        if action == "cancelEditor" { closeEditor(); return }
        guard action == "saveEditor", let alias = message["alias"] as? String else { return }
        let name = RemoteServer.normalizedAlias(alias)
        if case .rename(let id) = editor.mode {
            sources.rename(id, to: name)
            sources.save()
            closeEditor()
            showSettings()
            return
        }
        guard let address = message["address"] as? String else { return }
        editor.address = address
        editor.alias = alias
        editor.error = nil
        guard let parsed = ServerUrl.parse(address) else {
            editor.error = L("connect.invalid")
            self.editor = editor
            renderEditor()
            return
        }
        if let existing = sources.remotes.first(where: { ServerUrl.parse($0.url.absoluteString)?.url == parsed.url }) {
            let profile = name.flatMap { sources.rename(existing.id, to: $0) } ?? existing
            closeEditor()
            select(.remote(profile))
            return
        }
        let next = RemoteServer(id: UUID(), url: parsed.url, alias: name)
        if parsed.insecure {
            editor.mode = .confirmHTTP(next)
            self.editor = editor
            renderEditor()
        } else {
            closeEditor()
            select(.remote(next))
        }
    }

    private func removeRemote(_ id: UUID) {
        let wasSelected = sources.selectedID == id
        sources.remove(id)
        sources.save()
        transientRemoteStores.removeValue(forKey: id)
        if wasSelected {
            welcomeDismissed = true
            showSource()
        }
    }

    private func renderEditor() {
        guard let editor else { return }
        switch editor.mode {
        case .remove(let removing):
            overlays.renderEditor(["kind": "confirm", "overlay": true, "title": L("settings.removeRemote"),
                "detail": L("settings.removeDetail", removing.label),
                "primary": ["label": L("settings.removeRemote"), "action": "accept", "danger": true],
                "secondary": ["label": L("button.cancel"), "action": "dismiss"]])
        case .confirmHTTP:
            overlays.renderEditor(["kind": "confirm", "overlay": true, "title": L("connect.insecureTitle"),
                "detail": L("connect.insecureDetail"),
                "primary": ["label": L("connect.insecureContinue"), "action": "accept"],
                "secondary": ["label": L("button.cancel"), "action": "dismiss"]])
        case .add, .rename:
            let rename: Bool
            if case .rename = editor.mode { rename = true } else { rename = false }
            overlays.renderEditor(["kind": "editor", "overlay": true,
                "title": rename ? L("settings.editAlias") : L("settings.addRemote"), "rename": rename,
                "addressLabel": L("settings.remoteAddress"), "aliasLabel": L("settings.serverAlias"),
                "submit": rename ? L("settings.saveAlias") : L("settings.addRemote"), "cancel": L("button.cancel"),
                "placeholder": L("connect.placeholder"), "alias": editor.alias, "address": editor.address,
                "addressError": editor.error ?? ""])
        }
    }

    private func select(_ next: ServerSource) {
        let previous = sources.selectedID
        sources.select(next)
        sources.save()
        overlays.dismissMenu()
        if previous == sources.selectedID { render() }
        else {
            welcomeDismissed = true
            showSource()
        }
    }

    private func remoteDataStore(for profile: RemoteServer) -> WKWebsiteDataStore {
        if profile.id == RemoteServer.legacyID { return .default() }
        if #available(macOS 14.0, *) { return WKWebsiteDataStore(forIdentifier: profile.id) }
        if let store = transientRemoteStores[profile.id] { return store }
        let store = WKWebsiteDataStore.nonPersistent()
        transientRemoteStores[profile.id] = store
        return store
    }

    private func showSource() {
        switch source {
        case .local:
            showLocalState(localServer.state)
        case .remote(let profile):
            open(profile.url)
        }
    }

    private func showLocalState(_ state: LocalServer.State) {
        guard source == .local else { refreshMenu(); return }
        switch state {
        case .ready(let url):
            open(url)
        case .idle, .starting, .stopping, .failed:
            closePage()
            render()
        }
    }

    private func open(_ url: URL) {
        closePage()
        server = url
        let configuration = WKWebViewConfiguration()
        chrome.configure(configuration)
        switch source {
        case .local: configuration.websiteDataStore = localDataStore
        case .remote(let profile): configuration.websiteDataStore = remoteDataStore(for: profile)
        }
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        self.webView = webView
        fill(webView, below: shell)
        chrome.setPage(webView)
        titleObservation = webView.observe(\.title) { [weak self] _, _ in self?.refreshTitle() }
        render()
        webView.load(URLRequest(url: url))
    }

    private func closePage() {
        chrome.setPage(nil)
        titleObservation = nil
        webView?.navigationDelegate = nil
        webView?.uiDelegate = nil
        webView?.stopLoading()
        webView?.removeFromSuperview()
        webView = nil
        server = nil
        documentState = .loading
    }

    private func menuPage() -> ([String: Any], Bool) {
        let power: [String: String]
        let error: String
        switch localServer.state {
        case .idle: power = ["label": L("local.start"), "action": "startLocal"]; error = ""
        case .failed(let message): power = ["label": L("local.start"), "action": "startLocal"]; error = message
        case .starting: power = ["label": L("local.starting")]; error = ""
        case .ready: power = ["label": L("local.pause"), "action": "pauseLocal"]; error = ""
        case .stopping: power = ["label": L("local.pausing")]; error = ""
        }
        var page: [String: Any] = ["kind": "sources", "overlay": true, "title": L("settings.source"),
            "local": L("settings.local"), "addRemote": L("settings.addRemote"), "editAlias": L("settings.editAlias"),
            "removeRemote": L("settings.removeRemote"), "profiles": sources.remotes.map { ["id": $0.id.uuidString, "address": $0.url.absoluteString, "name": $0.label] },
            "selected": sources.selectedID?.uuidString ?? "local", "power": power, "localError": error]
        if localServer.logURL != nil { page["log"] = L("menu.showLog") }
        return (page, !error.isEmpty)
    }

    private func refreshMenu() {
        guard overlays.isMenuOpen else { return }
        let (page, hasError) = menuPage()
        overlays.renderMenu(page, rows: sources.remotes.count + 1, hasError: hasError)
    }

    private func connectionPage() -> [String: Any] {
        if webView != nil { return connectingPage(L("welcome.connecting")) }
        switch localServer.state {
        case .starting: return connectingPage(L("local.starting"))
        case .stopping: return connectingPage(L("local.pausing"))
        case .idle, .failed, .ready:
            var page: [String: Any] = ["kind": "status", "title": L("settings.local"),
                                       "primary": ["label": L("local.start"), "action": "startLocal"]]
            if !welcomeDismissed {
                page["kind"] = "welcome"
                page["title"] = L("welcome.title")
                page["primary"] = ["label": L("welcome.local"), "action": "startLocal"]
                page["secondary"] = ["label": L("welcome.remote"), "action": "connectRemote"]
            }
            if case .failed(let message) = localServer.state { page["detail"] = message }
            return page
        }
    }

    private func connectingPage(_ message: String) -> [String: Any] {
        if welcomeDismissed { return ["kind": "connecting", "title": message] }
        return ["kind": "welcome", "title": L("welcome.title"), "detail": message]
    }

    private func render() {
        let panel: [String: Any]?
        if let confirmation {
            panel = confirmation.page
        } else if case .failed(let detail) = documentState {
            panel = ["kind": "status", "title": L("failure.title"), "detail": detail,
                     "primary": ["label": L("failure.retry"), "action": "retry"],
                     "secondary": ["label": L("settings.source"), "action": "settings"]]
        } else if webView == nil || !hasDocument {
            panel = connectionPage()
        } else {
            panel = nil
        }
        shell.isHidden = panel == nil
        // Keep WebKit laying out and running the document behind the loading
        // surface, rather than loading it in a hidden browsing context.
        webView?.setAccessibilityHidden(panel != nil)
        shell.render(panel ?? ["kind": "hidden"])
        updateChrome()
        if !overlays.isMenuOpen && editor == nil { window?.makeFirstResponder(panel == nil ? webView : shell) }
        refreshTitle()
        refreshMenu()
    }

    private func updateChrome() {
        chrome.show(shell.isHidden ? webView : shell, sourcesAvailable: canShowSettings,
                    sourcesExpanded: overlays.isMenuOpen)
    }

    private func refreshTitle() {
        let title = shell.isHidden ? webView?.title : nil
        window?.title = title.flatMap { $0.isEmpty ? nil : $0 } ?? appName
    }

    private func fill(_ view: NSView, below sibling: NSView? = nil) {
        guard let container = window?.contentView else { return }
        view.frame = container.bounds
        view.autoresizingMask = [.width, .height]
        if let sibling { container.addSubview(view, positioned: .below, relativeTo: sibling) }
        else { container.addSubview(view) }
    }

    func reload() {
        guard canShowSettings, let webView, let server else { return }
        if hasDocument { webView.reload() }
        else {
            documentState = .loading
            render()
            webView.load(URLRequest(url: server))
        }
    }

    func clearSiteData() {
        guard canUseServer, let store = webView?.configuration.websiteDataStore else { return }
        clearingData = true
        Task { @MainActor in
            await clearData(in: store)
            clearingData = false
            reload()
        }
    }

    private func clearData(in store: WKWebsiteDataStore) async {
        await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }

    func stopLocalServerForQuit(then next: @escaping () -> Void) -> Bool {
        closePage()
        return localServer.stop(then: next)
    }

    // MARK: Window and navigation

    func windowDidEnterFullScreen(_ notification: Notification) { chrome.windowModeChanged() }
    func windowDidExitFullScreen(_ notification: Notification) { chrome.windowModeChanged() }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        chrome.resetLayout()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard webView === self.webView, let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if navigationAction.shouldPerformDownload, isWebScheme(url) || scheme == "blob" {
            decisionHandler(.download)
        } else if navigationAction.targetFrame?.isMainFrame == false {
            // Pi Web's sandboxed previews and extension cards are subframes.
            // Leave rendering to WebKit instead of treating them as links.
            decisionHandler(isWebScheme(url) || ["about", "blob", "data"].contains(scheme) ? .allow : .cancel)
        } else if navigationAction.targetFrame == nil || !isWebScheme(url)
            || (source == .local && navigationAction.targetFrame?.isMainFrame == true && !isLocalPage(url)) {
            openExternal(navigationAction)
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard webView === self.webView else { decisionHandler(.cancel); return }
        if let server, let http = navigationResponse.response as? HTTPURLResponse, navigationResponse.isForMainFrame {
            if http.statusCode == 403 {
                decisionHandler(.cancel)
                showFailure(L("failure.untrusted", server.absoluteString))
                return
            }
            if !hasDocument && [204, 205].contains(http.statusCode) {
                decisionHandler(.cancel)
                showFailure(L("failure.noPage", server.absoluteString))
                return
            }
        }
        if navigationResponse.canShowMIMEType { decisionHandler(.allow) }
        else { decisionHandler(navigationResponse.isForMainFrame ? .download : .cancel) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === self.webView { showFailure(error) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if webView === self.webView { showFailure(error) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        showDocument(webView)
    }

    private func showDocument(_ view: WKWebView) {
        guard view === webView, view.url != nil, case .loading = documentState else { return }
        welcomeDismissed = true
        documentState = .ready
        render()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView else { return }
        showFailure(L("failure.contentStopped"))
    }

    private func showFailure(_ error: Error) {
        guard let server else { return }
        let failure = error as NSError
        // The policy decisions above cancel the navigation themselves.
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        // WKWebView also reports policy cancellations as WebKitErrorFrameLoadInterruptedByPolicyChange.
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        showFailure(L("failure.detail", server.absoluteString, failure.localizedDescription))
    }

    private func showFailure(_ detail: String) {
        documentState = .failed(detail)
        if confirmation == nil { render() }
    }

    private func isWebScheme(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "")
    }

    private func isLocalPage(_ url: URL) -> Bool {
        url.scheme == server?.scheme && url.host == server?.host && url.port == server?.port
    }

    private func openExternal(_ action: WKNavigationAction) {
        guard let url = action.request.url else { return }
        // Do not pass file URLs or arbitrary application schemes from server content to Launch Services.
        if isWebScheme(url) || (action.navigationType == .linkActivated && ["mailto", "tel"].contains(url.scheme?.lowercased() ?? "")) {
            NSWorkspace.shared.open(url)
        }
    }

    // MARK: Page UI

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard webView === self.webView, shell.isHidden, let window, window.attachedSheet == nil else {
            completionHandler(nil)
            return
        }
        // On macOS, WKWebView cancels <input type="file"> if nobody presents a picker.
        let panel = NSOpenPanel()
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { [weak self, weak webView] response in
            completionHandler(response == .OK && webView != nil && self?.webView === webView ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        confirm(title: appName, detail: message, accept: L("button.ok")) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        openExternal(navigationAction)
        return nil
    }

    // MARK: Downloads

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let fm = FileManager.default
        let name = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        guard !name.isEmpty, ![".", "..", "/"].contains(name),
              let folder = fm.urls(for: .downloadsDirectory, in: .userDomainMask).first else {
            completionHandler(nil)
            return
        }
        let file = folder.appendingPathComponent(name)
        if !fm.fileExists(atPath: file.path) {
            completionHandler(file)
        } else {
            let alternate = file.deletingPathExtension().lastPathComponent + "-" + UUID().uuidString.prefix(8)
            let destination = folder.appendingPathComponent(String(alternate))
            completionHandler(file.pathExtension.isEmpty ? destination : destination.appendingPathExtension(file.pathExtension))
        }
    }
}
