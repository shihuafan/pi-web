import AppKit
import WebKit

/// A separate, offline document for the app's controls. Never install its
/// message handler or grant bundle file access to the server's web view.
final class DesktopShell: WKWebView, WKNavigationDelegate {
    private final class MessageHandler: NSObject, WKScriptMessageHandler {
        var receive: ((WKScriptMessage) -> Void)?
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            receive?(message)
        }
    }

    private let documentURL: URL
    private var ready = false
    private var state: [String: Any]?
    private var theme = ""
    var onAction: (([String: Any]) -> Void)?

    init() {
        let folder = Bundle.main.resourceURL!.appendingPathComponent("window-shell", isDirectory: true)
        documentURL = folder.appendingPathComponent("index.html")
        let configuration = WKWebViewConfiguration()
        let handler = MessageHandler()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(handler, name: "desktopShell")
        super.init(frame: .zero, configuration: configuration)
        handler.receive = { [weak self] message in
            guard let self, message.frameInfo.isMainFrame, self.isDocument(message.frameInfo.request.url),
                  let action = message.body as? [String: Any] else { return }
            self.onAction?(action)
        }
        navigationDelegate = self
        loadFileURL(documentURL, allowingReadAccessTo: folder)
    }

    required init?(coder: NSCoder) {
        fatalError("not loaded from a nib")
    }

    func render(_ state: [String: Any]) {
        var page = state
        page["language"] = Bundle.main.preferredLocalizations.first ?? "en"
        self.state = page
        if ready { send("showDesktopPage", value: page) }
    }

    func setTheme(_ value: String?) {
        // Transferred as data, not source code. Only theme identifiers apply.
        let theme = value.flatMap { $0.range(of: "^[a-z-]{1,32}$", options: .regularExpression) != nil ? $0 : nil } ?? ""
        guard self.theme != theme else { return }
        self.theme = theme
        if ready { send("setDesktopTheme", value: theme) }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        send("setDesktopTheme", value: theme)
        if let state { send("showDesktopPage", value: state) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.targetFrame?.isMainFrame == true && isDocument(action.request.url) ? .allow : .cancel)
    }

    private func isDocument(_ url: URL?) -> Bool {
        url?.standardizedFileURL == documentURL.standardizedFileURL
    }

    private func send(_ function: String, value: Any) {
        callAsyncJavaScript("window.\(function)(value)", arguments: ["value": value], in: nil, in: .page,
                            completionHandler: nil)
    }
}
