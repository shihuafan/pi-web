import Foundation

/// Runs the bundled Pi Web on a fixed loopback port, only after Start.
@MainActor
final class LocalServer {
    enum State {
        case idle, starting, ready(URL), stopping, failed(String)
    }

    private let port = "31415"
    private(set) var state: State = .idle {
        didSet { onChange?(state) }
    }
    var onChange: ((State) -> Void)?
    private(set) var logURL: URL?
    private var process: Process?
    private var afterStop: (() -> Void)?

    func start() {
        switch state {
        case .starting, .ready, .stopping: return
        case .idle, .failed: break
        }
        guard !Port.isInUse(port) else {
            state = .failed(L("local.noPort", port))
            return
        }
        state = .starting
        Task {
            do {
                let (runtime, env) = try await Task.detached(priority: .userInitiated) {
                    let runtime = try BundledRuntime.prepare(cacheName: "Pi Web Desktop")
                    return (runtime, BundledRuntime.environment(runtime: runtime))
                }.value
                try await launch(runtime: runtime, environment: env)
            } catch {
                state = .failed(error.localizedDescription)
            }
        }
    }

    private func launch(runtime: URL, environment: [String: String]) async throws {
        guard !Port.isInUse(port) else { throw LaunchError(L("local.noPort", port)) }
        let url = URL(string: "http://127.0.0.1:\(port)")!
        let logs = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Pi Web Desktop")
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        let logURL = logs.appendingPathComponent("server.log")
        try Data().write(to: logURL, options: .atomic)
        self.logURL = logURL
        let log = try FileHandle(forWritingTo: logURL)
        defer { try? log.close() }

        var env = environment
        env.removeValue(forKey: "PI_WEB_PASSWORD")
        env.removeValue(forKey: "PI_WEB_ALLOWED_HOSTS")
        env["PI_WEB_HOSTNAME"] = "127.0.0.1"
        let child = BundledRuntime.process(runtime: runtime,
            arguments: ["--port", port, "--hostname", "127.0.0.1", "--no-open"], environment: env, log: log)
        child.terminationHandler = { [weak self] child in
            DispatchQueue.main.async { self?.exited(child) }
        }
        try child.run()
        process = child

        // The child's own Ready line verifies it bound the selected port. Wait
        // for a complete GET as well: Next logs Ready before warming handlers.
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1
        config.timeoutIntervalForResource = 2
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let deadline = ContinuousClock.now + .seconds(45)
        var bound = false
        while ContinuousClock.now < deadline, child.isRunning, afterStop == nil {
            if !bound {
                bound = (try? String(contentsOf: logURL, encoding: .utf8).contains("Ready in ")) == true
            }
            if bound, let (_, response) = try? await session.data(from: url),
               let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
               http.url?.host == url.host, http.url?.port == url.port,
               child.isRunning, afterStop == nil {
                state = .ready(url)
                return
            }
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        if child.isRunning, afterStop == nil {
            stop(to: .failed(L("local.startTimeout")))
        }
    }

    private func exited(_ child: Process) {
        guard process === child else { return }
        process = nil
        if let next = afterStop {
            afterStop = nil
            next()
        } else {
            state = .failed(L("error.serverStopped", String(child.terminationStatus)))
        }
    }

    func pause() {
        guard case .ready = state else { return }
        stop(to: .idle)
    }

    private func stop(to state: State) {
        self.state = .stopping
        if !stop(then: { self.state = state }) { self.state = state }
    }

    /// pi-web forwards TERM and, if needed, kills Next. The preload watches
    /// this app's pid as a backup if the app crashes or is force-quit.
    func stop(then next: @escaping () -> Void) -> Bool {
        guard let process else { return false }
        let alreadyStopping = afterStop != nil
        afterStop = next
        // The process may have just exited, with its main-queue callback
        // still pending. Keep the requested outcome in that case too.
        if !alreadyStopping { BundledRuntime.terminate(process) }
        return true
    }
}
