import Foundation

@main
struct LauncherChecks {
    @MainActor static func main() {
        checkAddresses()
        checkApplicationLocation()
        checkProfiles()
        checkUpdater()
    }

    static func checkAddresses() {
        precondition(ServerUrl.parse(" HTTP://Example.TEST:80/ ")?.url.absoluteString == "http://example.test")
        precondition(ServerUrl.parse("example.test:443/path%20name?q=a%2Bb")?.url.absoluteString == "https://example.test/path%20name?q=a%2Bb")
        precondition(ServerUrl.parse("http://[::1]:30141/")?.insecure == false)
        precondition(ServerUrl.parse("http://127.0.0.2")?.insecure == false)
        precondition(ServerUrl.parse("http://127.example.test")?.insecure == true)
        for input in ["", "https://", "file:///tmp", "https://a:b@example.test", "https://example.test:70000"] {
            precondition(ServerUrl.parse(input) == nil, "accepted \(input)")
        }
    }

    static func checkApplicationLocation() {
        let domain = "pi-web-location-tests.\(UUID())"
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        let global = URL(fileURLWithPath: "/Applications", isDirectory: true)
        let personal = URL(fileURLWithPath: "/tmp/user/Applications", isDirectory: true)
        let roots = [global, personal]
        func hint(_ path: String) -> Bool {
            ApplicationLocation.shouldShowHint(for: URL(fileURLWithPath: path), roots: roots, defaults: defaults)
        }
        precondition(!hint("/Applications/Pi Web.app"))
        precondition(!hint("/tmp/user/Applications/Tools/Pi Web.app"))
        precondition(hint("/tmp/user/Downloads/Pi Web.app"))
        precondition(hint("/Applications Backup/Pi Web.app"))
        precondition(!hint("/tmp/tool-binary"))
        ApplicationLocation.markHintShown(in: defaults)
        precondition(!hint("/tmp/user/Downloads/Pi Web.app"))
    }

    static func checkProfiles() {
        let domain = "pi-web-launcher-tests.\(UUID())"
        let defaults = UserDefaults(suiteName: domain)!
        defer { defaults.removePersistentDomain(forName: domain) }
        precondition(ServerSources.load(from: defaults).selected == .local)
        defaults.set("http://127.0.0.1:30141", forKey: "serverUrl")
        var sources = ServerSources.load(from: defaults)
        guard case .remote(let legacy) = sources.selected else { fatalError("lost the previous source") }
        precondition(legacy.id == RemoteServer.legacyID)
        let other = RemoteServer(id: UUID(), url: URL(string: "https://second.test")!)
        sources.select(.remote(other))
        sources.select(.remote(other))
        precondition(sources.remotes.count == 2)
        sources.rename(other.id, to: RemoteServer.normalizedAlias("  Work  "))
        sources.remove(legacy.id)
        sources.save(to: defaults)
        var restored = ServerSources.load(from: defaults)
        guard case .remote(let selected) = restored.selected else { fatalError("lost the selected server") }
        precondition(selected.id == other.id && selected.label == "Work")
        precondition(restored.remotes.count == 1 && defaults.string(forKey: "serverUrl") == nil)
        restored.remove(selected.id)
        precondition(restored.remotes.isEmpty && restored.selected == .local)
        precondition(RemoteServer.normalizedAlias("  ") == nil)
        precondition(RemoteServer.normalizedAlias(String(repeating: "字", count: 65))?.count == 64)
    }

    @MainActor static func checkUpdater() {
        for (stem, path) in [("Pi-Web-macos", "/menu-bar"), ("Pi-Web-macos-client", "/client")] {
            let updater = Updater(zipStem: stem)
            var result: AvailableUpdate?
            updater.onAvailable = { result = $0 }
            updater.start()
            let deadline = Date().addingTimeInterval(4)
            while result == nil && Date() < deadline {
                _ = RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
            }
            precondition(result?.version == "99.0.0" && result?.url.path == path, "selected the wrong zip for \(stem)")
        }
    }
}
