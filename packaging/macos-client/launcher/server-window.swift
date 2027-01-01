// The app's one window: Pi Web's page in a WKWebView. Everything it loads
// comes from the server in a single origin (the page, /api and the session
// streams), so pi-web's request checks (proxy.ts) see the same-origin browser
// they were written for, and nothing of pi-web runs on this Mac.
//
// Links to other sites (pi's docs, an OAuth sign-in) and window.open go to
// the default browser. A response the web view cannot show (a download) goes
// to Downloads. A page it cannot reach is replaced by a view with Retry and
// Change Address: quitting, as the server app does on failure, would help
// nobody whose server is simply on another network.

import AppKit
import WebKit

final class ServerWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let server: URL
    private let webView: WKWebView
    private let failureView = FailureView()
    private var titleObservation: NSKeyValueObservation?
    /// Whether a page of this server was shown: Retry reloads it then, and
    /// asks for the address again otherwise.
    private var loaded = false
    /// The user chose another address: the delegate replaces this window.
    var onChangeAddress: (() -> Void)?

    init(server: URL) {
        self.server = server
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init(window: nil)

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = appName
        window.minSize = NSSize(width: 480, height: 320)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        self.window = window

        webView.navigationDelegate = self
        webView.uiDelegate = self
        failureView.isHidden = true
        failureView.onRetry = { [weak self] in self?.retry() }
        failureView.onChange = { [weak self] in self?.onChangeAddress?() }
        for view in [webView, failureView] {
            view.frame = window.contentView!.bounds
            view.autoresizingMask = [.width, .height]
            window.contentView!.addSubview(view)
        }
        titleObservation = webView.observe(\.title) { [weak self] webView, _ in
            self?.window?.title = webView.title.flatMap { $0.isEmpty ? nil : $0 } ?? appName
        }
    }

    required init?(coder: NSCoder) {
        fatalError("not loaded from a nib")
    }

    func load() {
        webView.load(URLRequest(url: server))
    }

    func reload() {
        loaded ? webView.reload() : load()
    }

    private func retry() {
        webView.isHidden = false
        failureView.isHidden = true
        reload()
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        // A new window (target=_blank, window.open), or a scheme the web view
        // does not show (mailto:, an OAuth provider's app link): the browser's.
        if let url = url, navigationAction.targetFrame == nil || !isWebScheme(url) {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // pi-web's proxy answers a page whose Host it was not told about with
        // this (lib/request-security.ts): a server reached by a domain name
        // needs PI_WEB_ALLOWED_HOSTS.
        if let http = navigationResponse.response as? HTTPURLResponse,
           http.statusCode == 403, navigationResponse.isForMainFrame {
            decisionHandler(.cancel)
            showFailure(L("failure.untrusted", server.absoluteString))
            return
        }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showFailure(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showFailure(error)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        webView.isHidden = false
        failureView.isHidden = true
    }

    private func showFailure(_ error: Error) {
        let failure = error as NSError
        // The policy decisions above cancel the navigation themselves.
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        if failure.domain == WKErrorDomain && failure.code == WKError.frameLoadInterrupted.rawValue { return }
        showFailure(L("failure.detail", server.absoluteString, failure.localizedDescription))
    }

    private func showFailure(_ detail: String) {
        webView.isHidden = true
        failureView.show(title: L("failure.title"), detail: detail)
    }

    private func isWebScheme(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "")
    }

    // MARK: Scripts and new windows

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: L("button.ok"))
        alert.runModal()
        completionHandler()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    // MARK: Downloads

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        completionHandler(downloads.appendingPathComponent(suggestedFilename))
    }
}

/// What the window shows instead of the page when the server cannot be
/// reached: the reason, Retry, and Change Address.
private final class FailureView: NSView {
    var onRetry: (() -> Void)?
    var onChange: (() -> Void)?
    private let heading = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")

    init() {
        super.init(frame: .zero)
        heading.font = NSFont.systemFont(ofSize: NSFont.systemFontSize(for: .largeTitle), weight: .semibold)
        heading.alignment = .center
        detail.textColor = .secondaryLabelColor
        detail.alignment = .center
        detail.preferredMaxLayoutWidth = 380
        detail.maximumNumberOfLines = 0

        let retry = NSButton(title: L("failure.retry"), target: self, action: #selector(retryClicked))
        retry.bezelStyle = .rounded
        retry.keyEquivalent = "\r"
        let change = NSButton(title: L("failure.changeAddress"), target: self, action: #selector(changeClicked))
        change.bezelStyle = .rounded
        let buttons = NSStackView(views: [retry, change])
        buttons.orientation = .horizontal
        buttons.spacing = 8

        let stack = NSStackView(views: [heading, detail, buttons])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 420),
        ])
    }

    required init?(coder: NSCoder) {
        fatalError("not loaded from a nib")
    }

    func show(title: String, detail text: String) {
        heading.stringValue = title
        detail.stringValue = text
        isHidden = false
    }

    @objc private func retryClicked() { onRetry?() }
    @objc private func changeClicked() { onChange?() }
}
