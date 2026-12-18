// The pictures of what the clone makes for someone (architecture-people 9.8, step 4): the core has no way to draw, so it
// hands the page over (`GET /v1/snapshot`, waiting as the state is waited for) and gets a JPEG back (`snapshot.done`).
// The page was written by the model for a stranger: here it is drawn in a web view nobody sees, with scripts off, nothing
// kept, nothing loaded from anywhere, and it cannot lead anywhere else.

import AppKit
import WebKit

/// What the core wants drawn.
struct SnapshotJob: Equatable, Sendable {
    let id: String
    let html: String
    let width: Int
    /// The largest the picture may be.
    let most: Int

    init?(_ a: [String: Any]) {
        guard a["event"] as? String == "snapshot.render", let id = a["request_id"] as? String, !id.isEmpty, let html = a["html"] as? String else { return nil }
        self.id = id
        self.html = html
        width = min(1200, max(200, a["width"] as? Int ?? 720))
        most = min(600_000, max(20_000, a["max_bytes"] as? Int ?? 400_000))
    }
}

@MainActor
final class SnapshotRenderer: NSObject, WKNavigationDelegate, WKUIDelegate {
    /// A page taller than this is cut there: the first two screens or so say what it is.
    static let tallest: CGFloat = 1440
    /// The core stops waiting after 20 seconds.
    static let patience: Duration = .seconds(15)

    private let client: CoreClient
    private var task: Task<Void, Never>?

    init(client: CoreClient) { self.client = client }

    /// Waits for pages to draw, one after the other, as long as the app runs.
    func start() {
        guard task == nil else { return }
        task = Task { [weak self] in
            while !Task.isCancelled {
                guard let client = self?.client else { return }
                let began = ContinuousClock.now
                let got = try? await client.snapshotJob()
                if let got, let job = SnapshotJob(got) {
                    let picture = await self?.draw(job)
                    guard !Task.isCancelled else { return }
                    let answer: [String: Any] = ["type": "snapshot.done", "request_id": job.id, "jpeg_b64": picture?.base64EncodedString() ?? NSNull()]
                    if let body = try? JSONSerialization.data(withJSONObject: answer) { _ = try? await client.action(json: body) }
                } else if began.duration(to: .now) < .seconds(1) {
                    // Nobody there, or a core that does not know this: not asked again at once.
                    try? await Task.sleep(for: .seconds(got?.isEmpty == true ? 2 : 10))
                }
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    // ------------------------------------------------------------------ drawing

    private var loaded: CheckedContinuation<Bool, Never>?
    /// The one page it may show: its own.
    private var first = true

    /// Nothing is loaded from anywhere, whatever the page asks for.
    static let rules = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}},{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},{"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]"#
    /// Said to the page itself too, before anything in it.
    static let policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:"

    /// After the doctype when there is one (before it the page would be laid out by the old rules).
    static func withPolicy(_ html: String) -> String {
        let meta = "<meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\">"
        guard let m = html.prefixMatch(of: /\s*<!(?i:doctype)[^>]*>/) else { return meta + html }
        return html[..<m.range.upperBound] + meta + html[m.range.upperBound...]
    }

    static func rulesCompiled() async -> WKContentRuleList? {
        await withCheckedContinuation { c in
            // A folder of its own: the default store is in the app's Library and outlives it.
            let at = FileManager.default.temporaryDirectory.appendingPathComponent("couchship-snapshot-rules")
            try? FileManager.default.createDirectory(at: at, withIntermediateDirectories: true)
            guard let store = WKContentRuleListStore(url: at) ?? WKContentRuleListStore.default() else { return c.resume(returning: nil) }
            store.compileContentRuleList(forIdentifier: "nothing-loads", encodedContentRuleList: rules) { l, _ in c.resume(returning: l) }
        }
    }

    static func configuration(_ rules: WKContentRuleList) -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.defaultWebpagePreferences.allowsContentJavaScript = false
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        c.suppressesIncrementalRendering = true
        c.mediaTypesRequiringUserActionForPlayback = .all
        c.allowsAirPlayForMediaPlayback = false
        c.userContentController.add(rules)
        return c
    }

    /// The page as a JPEG; nil when it can't be drawn. Without the rules it is not drawn at all.
    func draw(_ job: SnapshotJob) async -> Data? {
        guard let rules = await Self.rulesCompiled() else { return nil }
        let w = CGFloat(job.width), view = WKWebView(frame: CGRect(x: 0, y: 0, width: w, height: 960), configuration: Self.configuration(rules))
        view.navigationDelegate = self
        view.uiDelegate = self
        // Laid out as in a window, which is never shown.
        let window = NSWindow(contentRect: view.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.appearance = NSAppearance(named: .aqua)
        defer {
            view.stopLoading()
            view.navigationDelegate = nil
            view.uiDelegate = nil
            window.contentView = nil
            window.close()
        }
        first = true
        let late = Task { [weak self] in
            try? await Task.sleep(for: Self.patience)
            if !Task.isCancelled { self?.finish(false) }
        }
        defer { late.cancel() }
        let ok = await withCheckedContinuation { c in
            loaded = c
            view.loadHTMLString(Self.withPolicy(job.html), baseURL: nil)
        }
        guard ok else { return nil }
        // Its height without asking the page: the scroll view knows it once it is laid out.
        let height = await Self.height(view)
        view.frame = CGRect(x: 0, y: 0, width: w, height: height)
        window.setContentSize(view.frame.size)
        let c = WKSnapshotConfiguration()
        c.rect = view.bounds
        c.snapshotWidth = NSNumber(value: Double(w))
        c.afterScreenUpdates = true
        guard let image = try? await view.takeSnapshot(configuration: c) else { return nil }
        return Self.jpeg(image, width: job.width, most: job.most)
    }

    /// As tall as the page is, from 400 to `tallest`. Our own script, in a world apart from the page's (whose scripts stay off).
    private static func height(_ v: WKWebView) async -> CGFloat {
        let h = try? await v.callAsyncJavaScript("return Math.max(document.body ? document.body.scrollHeight : 0, document.body ? document.body.offsetHeight : 0)", contentWorld: .defaultClient) as? Double
        return min(tallest, max(400, CGFloat(h ?? 960)))
    }

    /// `width` pixels wide whatever the screen is, under `most` bytes: less fine first, then smaller.
    static func jpeg(_ image: NSImage, width: Int, most: Int) -> Data? {
        guard let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil), cg.width > 0 else { return nil }
        var w = CGFloat(width)
        while w >= 200 {
            let h = (CGFloat(cg.height) * w / CGFloat(cg.width)).rounded()
            guard let c = CGContext(data: nil, width: Int(w), height: Int(h), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
            c.setFillColor(.white)
            c.fill(CGRect(x: 0, y: 0, width: w, height: h))
            c.interpolationQuality = .high
            c.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            guard let small = c.makeImage() else { return nil }
            for q in [0.82, 0.65, 0.45] {
                if let d = NSBitmapImageRep(cgImage: small).representation(using: .jpeg, properties: [.compressionFactor: q]), d.count <= most { return d }
            }
            w = (w * 0.75).rounded()
        }
        return nil
    }

    private func finish(_ ok: Bool) {
        loaded?.resume(returning: ok)
        loaded = nil
    }

    // ------------------------------------------------------------------ it goes nowhere

    func webView(_ v: WKWebView, decidePolicyFor action: WKNavigationAction, preferences: WKWebpagePreferences) async -> (WKNavigationActionPolicy, WKWebpagePreferences) {
        preferences.allowsContentJavaScript = false
        let its = first && action.targetFrame?.isMainFrame == true && action.request.url?.absoluteString == "about:blank"
        first = false
        return (its ? .allow : .cancel, preferences)
    }
    func webView(_ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
    func webView(_ v: WKWebView, didFinish n: WKNavigation!) { finish(true) }
    func webView(_ v: WKWebView, didFail n: WKNavigation!, withError e: Error) { finish(false) }
    func webView(_ v: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { finish(false) }
    func webViewWebContentProcessDidTerminate(_ v: WKWebView) { finish(false) }
}
