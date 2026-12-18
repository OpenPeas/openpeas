// One background program at a time, of this app's version. An update replaces the app while its core
// goes on running (the core outlives the window side on purpose), and that core answers the new app
// with 409. Starting a second one beside it makes the two take the relay from each other every minute,
// with the same identity, so no phone gets through: the old one is stopped first.

import Darwin
import Foundation

enum CoreKeeper {
    /// What answers on the core's socket.
    enum Found: Equatable { case ours, otherVersion, nothing }

    static func found(_ client: CoreClient) async -> Found {
        do {
            _ = try await client.state()
            return .ours
        } catch CoreError.versionMismatch {
            return .otherVersion
        } catch {
            return .nothing
        }
    }

    @MainActor private static var busy = false

    /// Leaves exactly one core running, this version's. Cores left by earlier versions are stopped, also one
    /// whose socket a later core took over (nothing reaches it any more, but it still holds the relay).
    /// Returns what answered at first.
    @MainActor @discardableResult
    static func ensure(_ client: CoreClient) async -> Found? {
        guard CoreLauncher.shouldLaunch(), !busy else { return nil }
        busy = true
        defer { busy = false }
        let found = await clear(client, config: CoreLauncher.dataDir.appendingPathComponent("config.json").path)
        if found != .ours { CoreLauncher.launch() }
        return found
    }

    /// Stops every core on this config but a working one of this version.
    static func clear(_ client: CoreClient, config: String) async -> Found {
        let found = await found(client)
        if found == .ours {
            // Without knowing which one answers, none is stopped.
            if let keep = await Task.detached(operation: { owner(of: client.socketPath) }).value {
                await stop(cores(config: config).filter { $0 != keep })
            }
            return found
        }
        let old = cores(config: config)
        // 「restart」 keeps the cards windows wait on for the next core. Without the version header: a core
        // refuses everything from another version.
        if found == .otherVersion {
            _ = try? await CoreClient.http(socket: client.socketPath, method: "POST", path: "/v1/action", headers: [:],
                                           body: Data(#"{"type":"restart"}"#.utf8), timeout: 3)
            _ = await gone(old, within: 5)
        }
        await stop(old)
        return found
    }

    /// Ends these processes: asked first (the core hands its cards over on SIGTERM), forced after 10 s.
    static func stop(_ pids: [pid_t], patience: TimeInterval = 10) async {
        for p in pids where alive(p) { kill(p, SIGTERM) }
        if await gone(pids, within: patience) { return }
        for p in pids where alive(p) { kill(p, SIGKILL) }
        _ = await gone(pids, within: 2)
    }

    private static func gone(_ pids: [pid_t], within: TimeInterval) async -> Bool {
        let end = Date().addingTimeInterval(within)
        while pids.contains(where: alive) {
            if Date() >= end { return false }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return true
    }

    private static func alive(_ pid: pid_t) -> Bool { kill(pid, 0) == 0 }

    /// This user's running cores on this config file. The whole command line must match: a core on
    /// another data folder (development, tests) is not ours to stop.
    static func cores(config: String) -> [pid_t] {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_UID, Int32(getuid())]
        var size = 0
        guard sysctl(&mib, 4, nil, &size, nil, 0) == 0 else { return [] }
        // Some room for processes started in between.
        var list = [kinfo_proc](repeating: kinfo_proc(), count: size / MemoryLayout<kinfo_proc>.stride + 32)
        size = list.count * MemoryLayout<kinfo_proc>.stride
        guard sysctl(&mib, 4, &list, &size, nil, 0) == 0 else { return [] }
        return list.prefix(size / MemoryLayout<kinfo_proc>.stride).map(\.kp_proc.p_pid)
            .filter { $0 > 0 && isCore(arguments($0), config: config) }
    }

    static func isCore(_ args: [String], config: String) -> Bool {
        args.count == 4 && (args[0] as NSString).lastPathComponent == "couchship-core"
            && args[1] == "run" && args[2] == "--config" && args[3] == config
    }

    /// A process's command line (KERN_PROCARGS2: the count, the program's path, zeros, then the arguments).
    static func arguments(_ pid: pid_t) -> [String] {
        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4 else { return [] }
        var buf = [UInt8](repeating: 0, count: size)
        guard sysctl(&mib, 3, &buf, &size, nil, 0) == 0, size > 4 else { return [] }
        let count = Int(buf.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
        var i = 4
        while i < size, buf[i] != 0 { i += 1 }
        while i < size, buf[i] == 0 { i += 1 }
        var args: [String] = []
        while i < size, args.count < count {
            let start = i
            while i < size, buf[i] != 0 { i += 1 }
            args.append(String(decoding: buf[start..<i], as: UTF8.self))
            i += 1
        }
        return args
    }

    /// The process listening on a Unix socket.
    static func owner(of socket: String) -> pid_t? {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { close(fd) }
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(socket.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { return nil }
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: bytes) }
        let ok = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard ok == 0 else { return nil }
        var pid: pid_t = 0
        var n = socklen_t(MemoryLayout<pid_t>.size)
        guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &n) == 0, pid > 0 else { return nil }
        return pid
    }
}
