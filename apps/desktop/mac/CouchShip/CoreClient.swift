// The core's UI socket: HTTP/1.1 and JSON over
// `~/Library/Application Support/CouchShip/run/ui.sock` (or `$COUCHSHIP_DATA_DIR/run/ui.sock`).
// `GET /v1/state?since=&wait=` (long poll), `POST /v1/action`. Every request carries
// `X-CouchShip-Version`; a core of another version answers 409 and the UI shows "updating".
// The UI only draws: it never decides from what it has, it shows the state it is given.

import Foundation

enum CoreError: Error, Equatable {
    /// The core is not there (no socket, nobody listening).
    case unreachable(String)
    /// The core is another version (an update half done).
    case versionMismatch
    /// An answer that is not HTTP or not JSON.
    case badAnswer(String)
}

struct CoreClient: Sendable {
    let socketPath: String
    let version: String

    /// The socket the core listens on, as the core works it out (daemon.rs).
    static func defaultSocket(env: [String: String] = ProcessInfo.processInfo.environment) -> String {
        if let dir = env["COUCHSHIP_DATA_DIR"], !dir.isEmpty { return dir + "/run/ui.sock" }
        // Tests that relaunch the app (the update test) keep it on a test folder this way;
        // the environment variable above wins.
        if let dir = UserDefaults.standard.string(forKey: "CouchShipDataDir"), !dir.isEmpty { return dir + "/run/ui.sock" }
        let home = env["HOME"] ?? NSHomeDirectory()
        return home + "/Library/Application Support/CouchShip/run/ui.sock"
    }

    /// This app's version (the core and the app ship together).
    static var appVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    }

    /// The whole state; with `since`, waits up to `wait` seconds for a newer one.
    func state(since: UInt64? = nil, wait: Int = 25) async throws -> [String: Any] {
        var path = "/v1/state"
        if let since { path += "?since=\(since)&wait=\(wait)" }
        return try await call("GET", path, body: nil, timeout: Double(wait) + 5)
    }

    /// The state in parts (StateDelta.swift): what changed since
    /// `since` of the core process `boot`, as the bytes came (decoded off the main thread).
    /// `gather`: how long changes may be put together before they come (a card comes at once).
    func stateParts(since: UInt64?, boot: UInt64?, wait: Int = 25, gather: Int = 400) async throws -> Data {
        var path = "/v1/state?parts=1&gather=\(gather)&wait=\(since == nil ? 0 : wait)"
        if let since, let boot { path += "&since=\(since)&boot=\(boot)" }
        let (status, data) = try await Self.http(socket: socketPath, method: "GET", path: path,
                                                 headers: ["X-CouchShip-Version": version], body: nil,
                                                 timeout: Double(wait) + 5)
        if status == 409 { throw CoreError.versionMismatch }
        guard status == 200 else { throw CoreError.badAnswer("status \(status)") }
        return data
    }

    /// Hands an action to the core: `{ "type": …, … }` → `{ "ok": … }`.
    @discardableResult
    func action(json body: Data, timeout: Double = 30) async throws -> [String: Any] {
        try await call("POST", "/v1/action", body: body, timeout: timeout)
    }

    /// A page the core wants drawn (SnapshotRenderer.swift), waited for; empty when there is none.
    func snapshotJob(wait: Int = 25) async throws -> [String: Any] {
        try await call("GET", "/v1/snapshot?wait=\(wait)", body: nil, timeout: Double(wait) + 5)
    }

    private func call(_ method: String, _ path: String, body: Data?, timeout: Double) async throws -> [String: Any] {
        let (status, data) = try await Self.http(socket: socketPath, method: method, path: path,
                                                 headers: ["X-CouchShip-Version": version], body: body, timeout: timeout)
        if status == 409 { throw CoreError.versionMismatch }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw CoreError.badAnswer("status \(status)")
        }
        return obj
    }

    /// One HTTP/1.1 request over a Unix socket, `Connection: close`, on a background thread.
    static func http(socket: String, method: String, path: String, headers: [String: String],
                     body: Data?, timeout: Double) async throws -> (Int, Data) {
        try await withCheckedThrowingContinuation { cont in
            DispatchQueue.global(qos: .userInitiated).async {
                do { cont.resume(returning: try blockingHTTP(socket, method, path, headers, body, timeout)) }
                catch { cont.resume(throwing: error) }
            }
        }
    }

    private static func blockingHTTP(_ socket: String, _ method: String, _ path: String,
                                     _ headers: [String: String], _ body: Data?, _ timeout: Double) throws -> (Int, Data) {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw CoreError.unreachable("socket") }
        defer { close(fd) }
        var tv = timeval(tv_sec: Int(timeout), tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(socket.utf8)
        guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { throw CoreError.unreachable("path too long") }
        withUnsafeMutableBytes(of: &addr.sun_path) { p in
            for (i, b) in bytes.enumerated() { p[i] = b }
            p[bytes.count] = 0
        }
        let ok = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard ok == 0 else { throw CoreError.unreachable(String(cString: strerror(errno))) }
        var head = "\(method) \(path) HTTP/1.1\r\nHost: couchship\r\nConnection: close\r\n"
        for (k, v) in headers { head += "\(k): \(v)\r\n" }
        if let body { head += "Content-Type: application/json\r\nContent-Length: \(body.count)\r\n" }
        head += "\r\n"
        var out = Data(head.utf8)
        if let body { out.append(body) }
        try out.withUnsafeBytes { p in
            var sent = 0
            while sent < p.count {
                let n = write(fd, p.baseAddress! + sent, p.count - sent)
                if n <= 0 { throw CoreError.unreachable("write") }
                sent += n
            }
        }
        var answer = Data()
        var buf = [UInt8](repeating: 0, count: 64 * 1024)
        while true {
            let n = read(fd, &buf, buf.count)
            if n < 0 { throw CoreError.unreachable("read") }
            if n == 0 { break }
            answer.append(buf, count: n)
        }
        return try parse(answer)
    }

    /// Status and body of an HTTP/1.1 answer (plain or chunked).
    static func parse(_ answer: Data) throws -> (Int, Data) {
        guard let split = answer.range(of: Data("\r\n\r\n".utf8)) else { throw CoreError.badAnswer("no header end") }
        let head = String(decoding: answer[..<split.lowerBound], as: UTF8.self)
        var body = Data(answer[split.upperBound...])
        let lines = head.components(separatedBy: "\r\n")
        let parts = lines.first?.split(separator: " ") ?? []
        guard parts.count >= 2, let status = Int(parts[1]) else { throw CoreError.badAnswer("no status") }
        if lines.contains(where: { $0.lowercased().hasPrefix("transfer-encoding:") && $0.lowercased().contains("chunked") }) {
            body = try dechunk(body)
        }
        return (status, body)
    }

    private static func dechunk(_ data: Data) throws -> Data {
        var out = Data()
        var rest = data[...]
        while let lineEnd = rest.range(of: Data("\r\n".utf8)) {
            let sizeText = String(decoding: rest[..<lineEnd.lowerBound], as: UTF8.self)
            guard let size = Int(sizeText.split(separator: ";").first ?? "", radix: 16) else { throw CoreError.badAnswer("chunk") }
            if size == 0 { break }
            let start = lineEnd.upperBound
            guard rest.distance(from: start, to: rest.endIndex) >= size else { throw CoreError.badAnswer("short chunk") }
            let end = rest.index(start, offsetBy: size)
            out.append(rest[start..<end])
            rest = rest[rest.index(end, offsetBy: min(2, rest.distance(from: end, to: rest.endIndex)))...]
        }
        return out
    }
}
