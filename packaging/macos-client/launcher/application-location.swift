import Foundation

/// The installation hint is advisory. Moving or replacing a bundle is left
/// to Finder, especially when Gatekeeper opened a translocated copy.
enum ApplicationLocation {
    private static let hintShown = "applicationLocationHintShown"

    static var applications: URL {
        FileManager.default.urls(for: .applicationDirectory, in: .localDomainMask).first
            ?? URL(fileURLWithPath: "/Applications", isDirectory: true)
    }

    static var installedRoots: [URL] {
        [applications] + FileManager.default.urls(for: .applicationDirectory, in: .userDomainMask)
    }

    static func shouldShowHint(for bundle: URL, roots: [URL] = installedRoots,
                               defaults: UserDefaults = .standard) -> Bool {
        guard bundle.pathExtension == "app", !defaults.bool(forKey: hintShown) else { return false }
        let path = pathComponents(of: bundle)
        return !roots.contains { root in
            let rootPath = pathComponents(of: root)
            return path.count > rootPath.count && path.starts(with: rootPath)
        }
    }

    static func markHintShown(in defaults: UserDefaults = .standard) {
        defaults.set(true, forKey: hintShown)
    }

    private static func pathComponents(of url: URL) -> [String] {
        url.standardizedFileURL.resolvingSymlinksInPath().pathComponents
    }
}
