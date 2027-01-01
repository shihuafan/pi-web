import AppKit
import WebKit

/// Keep AppKit's traffic lights, but let the open Pi Web sidebar supply the
/// titlebar's background and space. Other pages get a small untitled inset.
final class WindowChrome: NSObject, WKScriptMessageHandler {
    private static let height: CGFloat = 32
    private let dragRegion = DragRegion()
    private let toolbar = DesktopShell()
    private let world = WKContentWorld.world(name: "piWebWindowChrome")
    private weak var page: WKWebView?
    private weak var visibleView: WKWebView?
    private var backgroundObservation: NSKeyValueObservation?
    private var hasSidebar = false
    private var sourcesExpanded = false
    private var sourcesAvailable = false
    private var toolbarInSidebar = false
    var onSources: (() -> Void)?
    var onDocumentReady: ((WKWebView) -> Void)?
    var onThemeChanged: ((String?) -> Void)?

    func install(on window: NSWindow) {
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.contentView?.addSubview(dragRegion)
        window.contentView?.addSubview(toolbar, positioned: .above, relativeTo: dragRegion)
        toolbar.autoresizingMask = [.minYMargin]
        toolbar.isHidden = true
        toolbar.onAction = { [weak self] action in
            guard let self, !self.toolbar.isHidden, action["action"] as? String == "toggleSources" else { return }
            self.onSources?()
        }
        renderToolbar()
    }

    func configure(_ configuration: WKWebViewConfiguration) {
        let controller = configuration.userContentController
        controller.add(self, contentWorld: world, name: "sidebarLayout")
        controller.add(self, contentWorld: world, name: "documentReady")
        controller.addUserScript(WKUserScript(source: Self.sidebarScript, injectionTime: .atDocumentStart,
                                              forMainFrameOnly: true, in: world))
        controller.addUserScript(WKUserScript(source: "webkit.messageHandlers.documentReady.postMessage(true)",
                                              injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: world))
    }

    func setPage(_ view: WKWebView?) {
        // The configuration retains its script handler. Neither the chrome
        // nor its drag region owns any page or window.
        page = view
        applyPageTheme(nil)
        resetLayout()
    }

    func resetLayout() {
        hasSidebar = false
        layout()
    }

    func show(_ view: WKWebView?, sourcesAvailable: Bool, sourcesExpanded: Bool) {
        self.sourcesAvailable = sourcesAvailable
        if self.sourcesExpanded != sourcesExpanded {
            self.sourcesExpanded = sourcesExpanded
            renderToolbar()
        }
        if visibleView !== view {
            visibleView = view
            backgroundObservation = view?.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak self] view, _ in
                guard let self, self.visibleView === view else { return }
                self.dragRegion.window?.backgroundColor = view.underPageBackgroundColor
            }
        }
        layout()
    }

    func windowModeChanged() { layout() }

    func showSources(_ popover: NSPopover) {
        guard !toolbar.isHidden else { return }
        popover.show(relativeTo: toolbar.bounds, of: toolbar, preferredEdge: .minY)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let page, message.webView === page else { return }
        if message.name == "documentReady" { onDocumentReady?(page); return }
        guard message.name == "sidebarLayout", let appearance = message.body as? [String: Any],
              let sidebar = appearance["sidebar"] as? Bool else { return }
        hasSidebar = sidebar
        applyPageTheme(appearance["theme"] as? String)
        layout()
    }

    private func applyPageTheme(_ theme: String?) {
        toolbar.setTheme(theme)
        onThemeChanged?(theme)
    }

    private func renderToolbar() {
        toolbar.render(["kind": "chrome", "title": L("settings.source"),
                        "expanded": sourcesExpanded, "sidebar": toolbarInSidebar])
    }

    private func layout() {
        guard let container = dragRegion.superview, let window = container.window else { return }
        let bounds = container.bounds
        let fullscreen = window.styleMask.contains(.fullScreen)
        let height = fullscreen && !sourcesAvailable ? 0 : Self.height
        let integrated = page != nil && visibleView === page && hasSidebar
        if let page {
            page.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - (hasSidebar ? 0 : height)))
        }
        if !integrated, visibleView !== page {
            visibleView?.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - height))
        }
        dragRegion.isHidden = fullscreen
        // Keep the drag target in the sidebar, not over the chat toolbar.
        let top = bounds.height - height
        dragRegion.frame = NSRect(x: 0, y: top, width: integrated ? min(168, bounds.width) : bounds.width, height: height)
        dragRegion.autoresizingMask = integrated ? [.minYMargin] : [.width, .minYMargin]
        toolbar.isHidden = !sourcesAvailable
        let lightsEnd = window.standardWindowButton(.zoomButton).map { $0.convert($0.bounds, to: container).maxX } ?? 69
        toolbar.frame = NSRect(x: fullscreen ? 8 : lightsEnd + 8, y: top, width: 42, height: height)
        if toolbarInSidebar != integrated {
            toolbarInSidebar = integrated
            renderToolbar()
        }
    }

    private static let sidebarScript = """
    (() => {
      const selector = '#session-sidebar.sidebar-container.sidebar-open:not([inert])';
      const desktop = matchMedia('(min-width: 641px)');
      const canIntegrate = 'adoptedStyleSheets' in document;
      // Don't add nodes to Next's document or change server-rendered attributes.
      if (canIntegrate) {
        const style = new CSSStyleSheet();
        style.replaceSync(`@media ${desktop.media} {
          ${selector} { padding-top: max(env(safe-area-inset-top), \(height)px) !important; }
        }`);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
      }
      let sidebar = null;
      let previous;
      function report() {
        const integrated = canIntegrate && desktop.matches && !!sidebar?.matches(selector);
        const theme = document.documentElement?.dataset.theme || '';
        const key = `${integrated}:${theme}`;
        if (previous === key) return;
        previous = key;
        webkit.messageHandlers.sidebarLayout.postMessage({ sidebar: integrated, theme });
      }
      const attributes = new MutationObserver(report);
      const size = new ResizeObserver(() => { if (!sidebar?.isConnected) findSidebar(); });
      const mount = new MutationObserver(findSidebar);
      const themeWatcher = new MutationObserver(report);
      let root;
      function findSidebar() {
        if (root !== document.documentElement) {
          themeWatcher.disconnect();
          root = document.documentElement;
          if (root) themeWatcher.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
        }
        const next = document.getElementById('session-sidebar');
        if (sidebar !== next) {
          attributes.disconnect();
          size.disconnect();
          sidebar = next;
          if (sidebar) {
            mount.disconnect();
            attributes.observe(sidebar, { attributes: true, attributeFilter: ['class', 'inert'] });
            size.observe(sidebar);
          }
        }
        if (!sidebar) mount.observe(document, { subtree: true, childList: true });
        report();
      }
      desktop.addEventListener('change', report);
      findSidebar();
    })();
    """
}

private final class DragRegion: NSView {
    override var mouseDownCanMoveWindow: Bool { false }

    override func mouseDown(with event: NSEvent) {
        guard let window else { return }
        if event.clickCount == 2 {
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
            case "Minimize": window.miniaturize(nil)
            case "None": break
            default: window.zoom(nil)
            }
        } else {
            window.performDrag(with: event)
        }
    }
}
