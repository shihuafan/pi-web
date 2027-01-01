import Foundation

let appName = "Pi Web"

/// The display name is never translated; UI strings come from the bundle.
func L(_ key: String, _ args: String...) -> String {
    let format = NSLocalizedString(key, comment: "")
    return args.isEmpty ? format : String(format: format, arguments: args)
}

struct LaunchError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

/// The signed bundle stays read-only. Both Mac launchers use a writable copy
/// of its payload for Next.js's per-run preview secrets and runtime cache.
enum BundledRuntime {
    static func prepare(cacheName: String, removeLegacyCopy: Bool = false) throws -> URL {
        let fm = FileManager.default
        guard let payload = Bundle.main.resourceURL?.appendingPathComponent("payload"),
              let id = try? String(contentsOf: payload.appendingPathComponent("payload-id"), encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines),
              !id.isEmpty
        else { throw LaunchError(L("error.payloadMissing")) }

        let support = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent(cacheName).appendingPathComponent("runtime")
        // Earlier builds of the menu-bar app kept a copy in Application Support.
        if removeLegacyCopy, let old = try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: false)
            .appendingPathComponent(cacheName).appendingPathComponent("runtime") {
            try? fm.removeItem(at: old)
        }
        let target = support.appendingPathComponent(id)
        let marker = target.appendingPathComponent(".complete")
        let needed = ["exit-with-app.cjs", "app/node_modules/@agegr/pi-web/bin/pi-web.js",
                      "app/node_modules/@agegr/pi-web/.next/BUILD_ID"]
        if fm.fileExists(atPath: marker.path),
           fm.isExecutableFile(atPath: target.appendingPathComponent("node/bin/node").path),
           needed.allSatisfy({ fm.fileExists(atPath: target.appendingPathComponent($0).path) }) {
            return target
        }

        try fm.createDirectory(at: support, withIntermediateDirectories: true)
        let staging = support.appendingPathComponent(".staging-\(UUID())")
        defer { try? fm.removeItem(at: staging) }
        // APFS clones the files, so this costs little disk and little time.
        try fm.copyItem(at: payload, to: staging)
        clearQuarantine(staging)
        try Data().write(to: staging.appendingPathComponent(".complete"))
        if fm.fileExists(atPath: target.path) { try fm.removeItem(at: target) }
        try fm.moveItem(at: staging, to: target)

        for entry in (try? fm.contentsOfDirectory(atPath: support.path)) ?? []
            where entry != id && !entry.hasPrefix(".staging-") {
            try? fm.removeItem(at: support.appendingPathComponent(entry))
        }
        return target
    }

    /// Open Anyway covered the bundle whose signature seals the payload, not
    /// the copied native modules that will be loaded individually by Node.
    private static func clearQuarantine(_ root: URL) {
        let attribute = "com.apple.quarantine"
        removexattr(root.path, attribute, XATTR_NOFOLLOW)
        guard let entries = FileManager.default.enumerator(atPath: root.path) else { return }
        while let relative = entries.nextObject() as? String {
            removexattr(root.appendingPathComponent(relative).path, attribute, XATTR_NOFOLLOW)
        }
    }

    /// Finder supplies a bare environment, not what pi's shell and terminal
    /// tools get from a login shell. The bundled Node goes last in PATH.
    static func environment(runtime: URL) -> [String: String] {
        let node = runtime.appendingPathComponent("node/bin/node")
        var env = ProcessInfo.processInfo.environment
        if let shellEnv = userShellEnvironment(node: node) {
            env.merge(shellEnv) { _, shell in shell }
        }
        env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin") + ":" + node.deletingLastPathComponent().path
        if env["LANG"] == nil { env["LANG"] = "en_US.UTF-8" }
        return env
    }

    static func process(runtime: URL, arguments: [String], environment: [String: String], log: FileHandle) -> Process {
        let process = Process()
        process.executableURL = runtime.appendingPathComponent("node/bin/node")
        process.arguments = [
            "-r", runtime.appendingPathComponent("exit-with-app.cjs").path,
            runtime.appendingPathComponent("app/node_modules/@agegr/pi-web/bin/pi-web.js").path,
        ] + arguments
        process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
        var env = environment
        env["PI_WEB_APP_PID"] = String(getpid())
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = log
        process.standardError = log
        return process
    }

    /// The launcher handles its Next child on TERM; the parent watcher is
    /// a backup for crashes, and the hard limit handles a stuck launcher.
    static func terminate(_ process: Process) {
        guard process.isRunning else { return }
        process.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
    }

    /// `-l` reads the profile (~/.zprofile), `-i` the rc file (~/.zshrc).
    /// Node prints JSON so values with newlines survive.
    private static func userShellEnvironment(node: URL) -> [String: String]? {
        let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
        let marker = "__PI_WEB_ENV__"
        let quotedNode = "'" + node.path.replacingOccurrences(of: "'", with: "'\\''") + "'"
        let script = "process.stdout.write(\"\(marker)\"+JSON.stringify(process.env)+\"\(marker)\")"
        let process = Process()
        process.executableURL = URL(fileURLWithPath: shell)
        process.arguments = ["-i", "-l", "-c", "\(quotedNode) -e '\(script)'"]
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice

        // Done at the closing marker, not at EOF: a job started from the
        // profile might hold the pipe open. Give the shell at most 5 seconds.
        let lock = NSLock()
        var buffer = Data()
        var finished = false
        let done = DispatchSemaphore(value: 0)
        func parsed() -> String? {
            guard let text = String(data: buffer, encoding: .utf8) else { return nil }
            let parts = text.components(separatedBy: marker)
            return parts.count >= 3 && !parts[1].isEmpty ? parts[1] : nil
        }
        out.fileHandleForReading.readabilityHandler = { handle in
            let chunk = handle.availableData
            lock.lock()
            defer { lock.unlock() }
            guard !finished else { return }
            buffer.append(chunk)
            if chunk.isEmpty || parsed() != nil {
                finished = true
                done.signal()
            }
        }
        do { try process.run() } catch {
            out.fileHandleForReading.readabilityHandler = nil
            return nil
        }
        _ = done.wait(timeout: .now() + 5)
        out.fileHandleForReading.readabilityHandler = nil
        if process.isRunning { process.terminate() }
        lock.lock()
        defer { lock.unlock() }
        finished = true
        guard let json = parsed()?.data(using: .utf8),
              var env = (try? JSONSerialization.jsonObject(with: json)) as? [String: String]
        else { return nil }
        for name in ["PWD", "OLDPWD", "SHLVL", "_"] { env.removeValue(forKey: name) }
        return env
    }
}
