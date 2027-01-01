import Foundation

struct RemoteServer: Codable, Equatable {
    // The migrated address keeps the pre-existing WebKit login and drafts.
    static let legacyID = UUID(uuidString: "D6B0E2F5-642B-4B1B-B297-4562D22DAAC5")!
    let id: UUID
    let url: URL
    var alias: String? = nil

    var label: String { alias ?? url.absoluteString }

    static func normalizedAlias(_ text: String) -> String? {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : String(value.prefix(64))
    }
}

enum ServerSource: Equatable {
    case local
    case remote(RemoteServer)
}

struct ServerSources: Codable {
    private static let key = "serverSources"
    var remotes: [RemoteServer] = []
    var selectedID: UUID?

    var selected: ServerSource {
        if let selectedID, let remote = remotes.first(where: { $0.id == selectedID }) { return .remote(remote) }
        return .local
    }

    mutating func select(_ source: ServerSource) {
        switch source {
        case .local: selectedID = nil
        case .remote(let profile):
            if !remotes.contains(where: { $0.id == profile.id }) { remotes.append(profile) }
            selectedID = profile.id
        }
    }

    @discardableResult
    mutating func rename(_ id: UUID, to alias: String?) -> RemoteServer? {
        guard let index = remotes.firstIndex(where: { $0.id == id }) else { return nil }
        remotes[index].alias = alias
        return remotes[index]
    }

    mutating func remove(_ id: UUID) {
        remotes.removeAll { $0.id == id }
        if selectedID == id { selectedID = nil }
    }

    static func load(from defaults: UserDefaults = .standard) -> Self {
        if let data = defaults.data(forKey: key), let saved = try? JSONDecoder().decode(Self.self, from: data) { return saved }
        guard let address = defaults.string(forKey: "serverUrl"), let url = ServerUrl.parse(address)?.url else { return Self() }
        let remote = RemoteServer(id: RemoteServer.legacyID, url: url)
        let selectedID = defaults.string(forKey: "serverSource") == "local" ? nil : remote.id
        return Self(remotes: [remote], selectedID: selectedID)
    }

    func save(to defaults: UserDefaults = .standard) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        defaults.set(data, forKey: Self.key)
        defaults.removeObject(forKey: "serverUrl")
        defaults.removeObject(forKey: "serverSource")
    }
}

enum ServerUrl {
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
        guard var parts = URLComponents(string: text), let scheme = parts.scheme?.lowercased(),
              ["http", "https"].contains(scheme), parts.user == nil, parts.password == nil,
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.port.map({ (1...65535).contains($0) }) ?? true else { return nil }
        parts.scheme = scheme
        parts.host = host
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
        if parts.percentEncodedPath == "/" { parts.percentEncodedPath = "" }
        guard let url = parts.url else { return nil }
        return Parsed(url: url, insecure: scheme == "http" && !isLoopback(host))
    }

    private static func isLoopback(_ host: String) -> Bool {
        if ["localhost", "::1", "[::1]"].contains(host.lowercased()) { return true }
        var address = in_addr()
        return inet_pton(AF_INET, host, &address) == 1 && UInt32(bigEndian: address.s_addr) >> 24 == 127
    }
}
