// A picture Claude drew for the person (“A picture Claude drew”): the Claude desktop app's drawing tool shows a piece of SVG or HTML in its
// conversation; the core passes it on as it was written (`kind: drawing`) and it is drawn here in the same place, the
// question that follows right under it. Same rules as the phone (apps/mobile/src/screens/task/Drawing.tsx, drawing/page.ts)
// and the same page (`DrawingShell`, written by packages/drawing/build.py):
// - as wide as the conversation, as high as what is in it once measured, nothing scrolling inside;
// - it is Claude's writing, not ours: shown in a web view that keeps nothing (no cookies, no storage), loads only from
//   the few public places the page's own policy names, and never goes anywhere: a link is asked about first, then opened
//   in the browser. Its scripts run (charts need them);
// - looking only: a button that would send words for you does not, and the page says so;
// - too big, not sent by an older plugin, could not be drawn: a sentence, never a blank.

import SwiftUI
import WebKit

/// What the computer sent for a picture.
enum DrawingState: Equatable {
    /// The picture itself.
    case ok(String)
    /// Too big to send: only that there is one.
    case tooBig
    /// The window's plugin is from before the pictures.
    case missing
}

enum DrawingPage {
    /// Before it is measured: a whole SVG by its own proportions, an HTML fragment a middling height.
    static let guess: CGFloat = 220
    static let maxHeight: CGFloat = 12_000

    static func isSVG(_ code: String) -> Bool {
        code.range(of: "^\\s*<svg[\\s>]", options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// The whole page: the shell's blanks filled with our own values first, what Claude wrote last, so that nothing
    /// in it is ever taken for a blank.
    static func html(code: String, dark: Bool, lang: String) -> String {
        var page = DrawingShell.html
        let fill: [(String, String)] = [
            ("{{MODE}}", dark ? "dark" : "light"),
            ("{{CLASS}}", ""),
            ("{{LANG}}", lang.range(of: "^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$", options: .regularExpression) != nil ? lang : "en"),
            ("{{VIEWPORT}}", "width=device-width, initial-scale=1"),
            // The conversation's own ground (`Color.csPage`).
            ("{{PAGE_BG}}", dark ? "#1C1C1E" : "#F6F3EE"),
        ]
        for (blank, value) in fill {
            if let r = page.range(of: blank) { page.replaceSubrange(r, with: value) }
        }
        if let r = page.range(of: "{{BODY}}") { page.replaceSubrange(r, with: code) }
        return page
    }

    static func estimate(_ code: String, width: CGFloat) -> CGFloat {
        guard width > 0, isSVG(code), let end = code.firstIndex(of: ">") else { return guess }
        let tag = String(code[...end])
        let pattern = "viewBox\\s*=\\s*[\"']\\s*[-\\d.]+[\\s,]+[-\\d.]+[\\s,]+([\\d.]+)[\\s,]+([\\d.]+)\\s*[\"']"
        guard let re = try? NSRegularExpression(pattern: pattern, options: .caseInsensitive),
              let m = re.firstMatch(in: tag, range: NSRange(tag.startIndex..., in: tag)),
              let wr = Range(m.range(at: 1), in: tag), let hr = Range(m.range(at: 2), in: tag),
              let w = Double(tag[wr]), let h = Double(tag[hr]), w > 0, h > 0 else { return guess }
        return clamp(width * CGFloat(h / w))
    }

    static func clamp(_ h: CGFloat) -> CGFloat { max(1, min(maxHeight, h.rounded(.up))) }

    /// A button that would send words for you (the desktop app's `sendPrompt`) or a form to fill in and hand back.
    static func hasDeadButtons(_ code: String) -> Bool {
        code.range(of: "\\bsendPrompt\\s*\\(", options: .regularExpression) != nil
            || code.range(of: "class\\s*=\\s*[\"'][^\"']*\\belicit\\b", options: .regularExpression) != nil
    }

    /// An address the browser may be given: a web page, nothing else.
    static func webLink(_ s: String?) -> URL? {
        guard let s = s?.trimmingCharacters(in: .whitespacesAndNewlines), s.count <= 2000,
              s.range(of: "^https?://[^\\s/?#]+", options: [.regularExpression, .caseInsensitive]) != nil,
              s.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil else { return nil }
        return URL(string: s)
    }

    /// What the page says back: its height, a link, that a script it needs did not load, that it is all there.
    enum Said: Equatable { case height(CGFloat), link(URL), failed, ready }

    static func read(_ body: Any) -> Said? {
        guard let s = body as? String, s.utf8.count <= 4096, let data = s.data(using: .utf8),
              let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let type = o["type"] as? String else { return nil }
        switch type {
        case "height":
            guard let h = (o["height"] as? NSNumber)?.doubleValue, h.isFinite, h >= 0 else { return nil }
            return .height(CGFloat(h))
        case "link": return webLink(o["url"] as? String).map(Said.link)
        case "failed": return .failed
        case "ready": return .ready
        default: return nil
        }
    }
}

/// Heights measured so far, by what was drawn and how wide: opened again, nothing jumps.
@MainActor private enum DrawingHeights {
    static var known: [String: CGFloat] = [:]
    static func key(_ code: String, _ width: CGFloat, _ dark: Bool) -> String { "\(code.hashValue):\(code.utf8.count):\(Int(width.rounded())):\(dark ? "d" : "l")" }
}

struct DrawingView: View {
    let state: DrawingState

    var body: some View {
        switch state {
        case .ok(let code): Drawn(code: code)
        case .tooBig: DrawingSentence(text: L("drawing.tooBig"))
        case .missing: DrawingSentence(text: L("drawing.onPc"))
        }
    }
}

/// A picture that cannot be shown here: one line on a light ground, never a blank.
struct DrawingSentence: View {
    let text: String
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "photo").font(.system(size: 14)).foregroundStyle(Color.csSecondary)
            Text(text).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.csInset))
        .accessibilityElement(children: .combine)
    }
}

private struct Drawn: View {
    let code: String
    @Environment(\.colorScheme) private var scheme
    @State private var width: CGFloat = 0
    @State private var height: CGFloat?
    @State private var failed = false
    @State private var got = false
    @State private var asking: URL?

    var body: some View {
        if failed {
            DrawingSentence(text: L("drawing.failed"))
        } else {
            let dark = scheme == .dark
            let key = DrawingHeights.key(code, width, dark)
            let shown = height ?? DrawingHeights.known[key] ?? DrawingPage.estimate(code, width: width)
            VStack(alignment: .leading, spacing: 4) {
                DrawingWeb(html: DrawingPage.html(code: code, dark: dark, lang: Bundle.main.preferredLocalizations.first ?? "en")) { said in
                    switch said {
                    case .height(let h):
                        // Empty so far is not a height: its own scripts may still be drawing.
                        guard h >= 4 else { return }
                        let h = DrawingPage.clamp(h)
                        got = true
                        DrawingHeights.known[key] = h
                        if height != h { height = h }
                    case .link(let url): asking = url
                    case .failed: failed = true
                    case .ready:
                        // All of it loaded and still nothing to see: a while more (a script may be drawing), then it failed.
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { if !got { failed = true } }
                    }
                }
                .frame(height: shown)
                .overlay {
                    // Not drawn yet: the height held, a sentence in it, not a white block.
                    if height == nil, DrawingHeights.known[key] == nil {
                        Text(L("drawing.loading")).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.csPage).allowsHitTesting(false)
                    }
                }
                .accessibilityLabel(L("drawing.label"))
                // Looking only: a button that would send words for you does not, said plainly.
                if DrawingPage.hasDeadButtons(code) {
                    Text(L("drawing.deadButtons")).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(GeometryReader { g in
                Color.clear.onAppear { width = g.size.width }.onChange(of: g.size.width) { _, w in
                    // Another width: measured again.
                    if abs(w - width) > 0.5 { width = w; height = nil }
                }
            })
            // A link in the picture: asked first, then the browser, never inside the picture.
            .alert(L("drawing.linkTitle"), isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { url in
                Button(L("drawing.linkOpen")) { NSWorkspace.shared.open(url) }
                Button(L("inWindow.cancel"), role: .cancel) {}
            } message: { url in
                Text(verbatim: url.absoluteString.count > 120 ? String(url.absoluteString.prefix(119)) + "…" : url.absoluteString)
            }
        }
    }
}

/// The web view the picture is kept in. It scrolls nothing itself: the wheel goes on to the conversation.
private final class DrawingWebView: WKWebView {
    override func scrollWheel(with event: NSEvent) { nextResponder?.scrollWheel(with: event) }
}

private struct DrawingWeb: NSViewRepresentable {
    let html: String
    let said: (DrawingPage.Said) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        // Nothing kept, nothing shared with any other page: no cookies, no storage, no sign-in.
        cfg.websiteDataStore = .nonPersistent()
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = false
        cfg.defaultWebpagePreferences.allowsContentJavaScript = true
        cfg.userContentController.add(context.coordinator, name: "couchship")
        let v = DrawingWebView(frame: .zero, configuration: cfg)
        v.navigationDelegate = context.coordinator
        v.uiDelegate = context.coordinator
        v.allowsBackForwardNavigationGestures = false
        v.allowsMagnification = false
        v.allowsLinkPreview = false
        // The conversation's own ground shows through.
        v.setValue(false, forKey: "drawsBackground")
        v.underPageBackgroundColor = .clear
        return v
    }

    func updateNSView(_ v: WKWebView, context: Context) {
        context.coordinator.said = said
        guard context.coordinator.shown != html else { return }
        context.coordinator.shown = html
        // No address of its own: the page is what we hand it, and it may go nowhere else.
        v.loadHTMLString(html, baseURL: nil)
    }

    static func dismantleNSView(_ v: WKWebView, coordinator: Coordinator) {
        v.configuration.userContentController.removeScriptMessageHandler(forName: "couchship")
        v.navigationDelegate = nil
        v.uiDelegate = nil
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var said: (DrawingPage.Said) -> Void = { _ in }
        var shown: String?

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            // Only the few things the page's own script says, in the shape they have; anything else is not heard.
            if let s = DrawingPage.read(message.body) { said(s) }
        }

        /// The page stays the page it was given. A link, or a script that tries to leave: not followed; a web page is
        /// asked about, like a link.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            let url = action.request.url
            if url == nil || url?.absoluteString == "about:blank" { return .allow }
            if action.targetFrame?.isMainFrame != false, let link = DrawingPage.webLink(url?.absoluteString) { said(.link(link)) }
            return .cancel
        }

        /// No window of its own, ever.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                     windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let link = DrawingPage.webLink(action.request.url?.absoluteString) { said(.link(link)) }
            return nil
        }

        /// A load that really failed: not one we stopped ourselves (a link not followed).
        private func real(_ error: Error) -> Bool {
            let e = error as NSError
            return !(e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) && !(e.domain == "WebKitErrorDomain" && e.code == 102)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { if real(error) { said(.failed) } }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { if real(error) { said(.failed) } }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { said(.failed) }
    }
}
