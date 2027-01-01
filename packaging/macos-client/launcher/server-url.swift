// The Pi Web server this app shows: the address typed the first time the app
// opened, kept in the app's defaults. An http address is accepted for a server
// on this Mac (an SSH tunnel to one that listens on 127.0.0.1); anywhere else
// the page should come over HTTPS, and the connect dialog says so.

import Foundation
import WebKit

enum ServerUrl {
    private static let key = "serverUrl"

    static var stored: URL? {
        UserDefaults.standard.string(forKey: key).flatMap { parse($0)?.url }
    }

    static func set(_ url: URL?) {
        if let url = url { UserDefaults.standard.set(url.absoluteString, forKey: key) }
        else { UserDefaults.standard.removeObject(forKey: key) }
    }

    struct Parsed {
        let url: URL
        /// http to a server that is not on this Mac.
        let insecure: Bool
    }

    /// The address the user typed, with https:// added when it has no scheme;
    /// nil when it does not name an http(s) server.
    static func parse(_ text: String) -> Parsed? {
        var text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              ["http", "https"].contains(scheme), let host = url.host, !host.isEmpty
        else { return nil }
        return Parsed(url: url, insecure: scheme == "http" && !isLoopback(host))
    }

    static func isLoopback(_ host: String) -> Bool {
        host == "localhost" || host == "::1" || host.hasPrefix("127.")
    }

    /// What the web view kept for every server: the sign-in cookie, and the
    /// theme, drafts and terminal colors it keeps in local storage. Removed
    /// when the address changes, so one server's sign-in never travels to
    /// another, and from the app menu.
    static func clearWebsiteData() {
        WKWebsiteDataStore.default().removeData(
            ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
}
