// Swap in the text when a contact's message arrives as a push.
// The server push carries no content and no sender: only pp.kind, pp.seq, pp.ask; aps carries mutable-content: 1 and a default line.
// Here: read the small encrypted catalog the main app wrote into the App Group (same format as src/people/notify.ts) → fetch that one item with the single-item token in it
// → verify the signature, decrypt with the precomputed session key → set the title to the sender and the body to the text / [image] / [file] name;
// if it cannot be decrypted write "{name} sent a message"; if the fetch fails, the catalog is missing, or the sender is unknown: leave the server's default text untouched.
// Read-only; this device's decryption private key is not here (the catalog holds only the session key from each contact device to this one).
// Item exchanges (people_decide, people_event) and cards sent from my own computer: what to write and whether to make a sound follows the rules in src/people/askNotice.ts (AskNotice),
// and all three copies are tested against the same table, docs/protocol/notify-cases.zh-CN.json (test.sh in this directory, runs on the computer).
// [Real push not tested] This package does not build the whole app; for how to add this extension to the project see README.md in this directory.
import CryptoKit
import Foundation
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private var handler: ((UNNotificationContent) -> Void)?
  private var best: UNMutableNotificationContent?
  private var task: URLSessionDataTask?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    handler = contentHandler
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return contentHandler(request.content) }
    best = content
    guard let pp = content.userInfo["pp"] as? [String: Any], ["people_msg", "people_decide", "people_event"].contains((pp["kind"] as? String) ?? ""),
          let seq = (pp["seq"] as? String) ?? (pp["seq"] as? NSNumber)?.stringValue,
          let cat = Catalog.load(), let token = cat.token, cat.tokenExp > Date().timeIntervalSince1970 * 1000,
          var url = URLComponents(string: cat.api + "/v1/people/inbox/item")
    else { return finish() }
    url.queryItems = [URLQueryItem(name: "seq", value: seq)]
    guard let u = url.url else { return finish() }
    var req = URLRequest(url: u, timeoutInterval: 12)
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    task = URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
      guard let self else { return }
      if let data, (resp as? HTTPURLResponse)?.statusCode == 200, let env = Envelope.from(data), let p = cat.preview(env) {
        content.title = p.title
        content.body = p.body
        if !p.peer.isEmpty { content.threadIdentifier = "people:\(p.peer)" }
        // Tapping opens the conversation with them (src/push/logic.ts openTarget: pp.peer)
        var info = content.userInfo
        var ppOut = pp
        if !p.peer.isEmpty { ppOut["peer"] = p.peer }
        if let id = p.askId { ppOut["ask_id"] = id }
        info["pp"] = ppOut
        content.userInfo = info
        if p.quiet {
          content.sound = nil
          if #available(iOS 15.0, *) { content.interruptionLevel = .passive }
        }
      }
      self.finish()
    }
    task?.resume()
  }

  override func serviceExtensionTimeWillExpire() {
    task?.cancel()
    finish()
  }

  private func finish() {
    guard let h = handler, let c = best else { return }
    handler = nil
    h(c)
  }
}

// MARK: - Small catalog (src/people/notify.ts NotifyCatalog; base64(nonce12 ‖ ciphertext ‖ tag16), AAD "couchship:notify-v1")

private let appGroup = "group.com.contrarian.couchship"
private let keyService = "pp.people.notify-key"

struct Preview {
  let title: String
  let body: String
  let peer: String
  let quiet: Bool
  var askId: String? = nil
}

struct Catalog {
  struct Key {
    let k: Data
    let sign: Data
    let account: String
  }
  let account: String
  let device: String
  /// This device's own id dk_…: the recipient device written in version 2 envelopes
  let deviceKey: String
  let keys: [String: Key]
  let names: [String: String]
  let notify: [String: String]
  let msgFrom: String
  let image: String
  let file: String
  let token: String?
  let tokenExp: Double
  let api: String
  /// Profanity word list (words in the small catalog; same as catalogWords in src/people/moderation/words.ts)
  let latin: [String]
  let cjk: [String]
  /// What item notifications need: templates, unfinished items, and which tier currently applies to each person (ask in the small catalog; absent in old ones)
  let ask: [String: Any]?

  /// The key in the shared keychain (react-native-keychain stores it as a base64 string, service = pp.people.notify-key, access group = App Group)
  static func key() -> SymmetricKey? {
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keyService,
      kSecAttrAccessGroup as String: appGroup,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data,
          let s = String(data: d, encoding: .utf8), let raw = Data(base64Encoded: s), raw.count == 32 else { return nil }
    return SymmetricKey(data: raw)
  }

  static func load() -> Catalog? {
    guard let dir = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup),
          let text = try? String(contentsOf: dir.appendingPathComponent("people-notify/catalog.bin"), encoding: .utf8),
          let raw = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)), raw.count > 28,
          let key = key() else { return nil }
    do {
      let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: raw.prefix(12)), ciphertext: raw.dropFirst(12).dropLast(16), tag: raw.suffix(16))
      let plain = try AES.GCM.open(box, using: key, authenticating: Data("couchship:notify-v1".utf8))
      guard let j = try JSONSerialization.jsonObject(with: plain) as? [String: Any] else { return nil }
      return Catalog.from(j)
    } catch {
      return nil
    }
  }

  static func from(_ j: [String: Any]) -> Catalog? {
      guard (j["v"] as? NSNumber)?.intValue == 1 else { return nil }
      var keys: [String: Key] = [:]
      for (dev, v) in (j["keys"] as? [String: [String: String]]) ?? [:] {
        if let k = v["k"].flatMap({ Data(base64Encoded: $0) }), let s = v["sign"].flatMap({ Data(base64Encoded: $0) }), let a = v["account"] { keys[dev] = Key(k: k, sign: s, account: a) }
      }
      let strings = (j["strings"] as? [String: String]) ?? [:]
      let words = (j["words"] as? [String: [String]]) ?? [:]
      return Catalog(
        account: (j["account"] as? String) ?? "",
        device: (j["device"] as? String) ?? "",
        deviceKey: (j["device_key"] as? String) ?? "",
        keys: keys,
        names: (j["names"] as? [String: String]) ?? [:],
        notify: (j["notify"] as? [String: String]) ?? [:],
        msgFrom: strings["msgFrom"] ?? "",
        image: strings["image"] ?? "",
        file: strings["file"] ?? "",
        token: j["token"] as? String,
        tokenExp: (j["token_exp"] as? NSNumber)?.doubleValue ?? 0,
        api: (j["api"] as? String) ?? "",
        latin: words["latin"] ?? [],
        cjk: words["cjk"] ?? [],
        ask: j["ask"] as? [String: Any]
      )
  }

  /// Same as preview() in src/people/notify.ts
  func preview(_ e: Envelope) -> Preview? {
    guard e.toDevice == (e.v == 2 ? deviceKey : device), let k = keys[e.fromDevice], k.account == e.fromAccount else { return nil }
    guard let pub = try? Curve25519.Signing.PublicKey(rawRepresentation: k.sign), pub.isValidSignature(e.sig, for: e.sigInput) else { return nil }
    if e.kind == "ask" || e.kind == "self" { return previewAsk(e, k) }
    // Copies sent by my other devices make no sound
    guard e.kind == "chat", e.fromAccount != account else { return nil }
    let name = names[e.fromAccount] ?? ""
    let quiet = (notify[e.fromAccount] ?? "all") != "all"
    let fallback = Preview(title: name.isEmpty ? "OpenPeas" : name, body: msgFrom.replacingOccurrences(of: "{name}", with: name), peer: e.fromAccount, quiet: quiet)
    guard let p = Catalog.open(e, k), (p["type"] as? String) == "chat.say" else { return fallback }
    let text = ((p["text"] as? String) ?? "").components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    // Hits the profanity list: the lock screen does not show the original text; fall back to "{name} sent a message"
    if !text.isEmpty && maskHit(text) { return fallback }
    var body = String(text.prefix(200))
    if body.isEmpty, let f = (p["files"] as? [[String: Any]])?.first {
      body = ((f["mime"] as? String) ?? "").hasPrefix("image/") ? image : file.replacingOccurrences(of: "{name}", with: (f["name"] as? String) ?? "")
    }
    return Preview(title: fallback.title, body: body.isEmpty ? fallback.body : body, peer: e.fromAccount, quiet: quiet)
  }

  static func open(_ e: Envelope, _ k: Key) -> [String: Any]? {
    guard e.body.count > 16,
          let box = try? AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: e.nonce), ciphertext: e.body.dropLast(16), tag: e.body.suffix(16)),
          let plain = try? AES.GCM.open(box, using: SymmetricKey(data: k.k), authenticating: Data(e.aad.utf8))
    else { return nil }
    return (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any]
  }

  /// Same as previewAsk() in src/people/notify.ts: item exchanges and cards from my computer. Unknown or undecryptable ones return nil (the server's default text is used)
  func previewAsk(_ e: Envelope, _ k: Key) -> Preview? {
    let mine = e.fromAccount == account
    guard let ask, mine == (e.kind == "self"), let p = Catalog.open(e, k), mine == ((p["type"] as? String) == "self.notice") else { return nil }
    let peer = mine ? ((p["peer"] as? String) ?? (p["web_thread_id"] as? String).map { "web:\($0)" } ?? "") : e.fromAccount
    let id = p["ask_id"] as? String
    let name = names[peer] ?? ""
    let s = (ask["strings"] as? [String: String]) ?? [:]
    let one = id.flatMap { (ask["asks"] as? [String: Any])?[$0] as? [String: Any] }
    guard let n = AskNotice.of(p, me: account, name: name, tier: (ask["tiers"] as? [String: String])?[peer] ?? "me", ask: one, s: s) else { return nil }
    // The other side's text hits the profanity list: the lock screen does not show it, only that something happened
    if !mine && maskHit("\(n.title) \(n.body)") { return Preview(title: name.isEmpty ? "OpenPeas" : name, body: s["otherBody"] ?? "", peer: peer, quiet: n.quiet, askId: id) }
    return Preview(title: n.title, body: n.body, peer: peer, quiet: n.quiet, askId: id)
  }

  /// Same as maskHit() in src/people/moderation/words.ts: NFKC, lowercase; Latin text is split into words and compared whole-word; CJK text has whitespace, punctuation and symbols removed and is compared by containment
  func maskHit(_ text: String) -> Bool {
    let n = text.precomposedStringWithCompatibilityMapping.lowercased()
    var toks: [String] = []
    var cur = String.UnicodeScalarView()
    var sq = String.UnicodeScalarView()
    for s in n.unicodeScalars {
      if Catalog.isLetterOrNumber(s) {
        cur.append(s)
      } else if !cur.isEmpty {
        toks.append(String(cur))
        cur = String.UnicodeScalarView()
      }
      if !Catalog.isSqueezed(s) { sq.append(s) }
    }
    if !cur.isEmpty { toks.append(String(cur)) }
    let padded = " " + toks.joined(separator: " ") + " "
    if latin.contains(where: { !$0.isEmpty && (padded.contains(" \($0) ") || ($0.contains(" ") && padded.contains(" \($0.replacingOccurrences(of: " ", with: "")) "))) }) { return true }
    let squeezed = String(sq)
    return cjk.contains(where: { !$0.isEmpty && squeezed.contains($0) })
  }

  /// JS's \p{L}\p{N}
  static func isLetterOrNumber(_ s: Unicode.Scalar) -> Bool {
    switch s.properties.generalCategory {
    case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber: return true
    default: return false
    }
  }

  /// JS's [\s\p{P}\p{S}_]
  static func isSqueezed(_ s: Unicode.Scalar) -> Bool {
    if s.properties.isWhitespace { return true }
    switch s.properties.generalCategory {
    case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation, .initialPunctuation, .finalPunctuation, .otherPunctuation,
         .mathSymbol, .currencySymbol, .modifierSymbol, .otherSymbol: return true
    default: return false
    }
  }
}

// MARK: - What item notifications say and whether they make a sound (same as src/people/askNotice.ts, change all three together; tested with docs/protocol/notify-cases.zh-CN.json)

enum AskNotice {
  struct Out: Equatable {
    let title: String
    let body: String
    let quiet: Bool
  }

  static func str(_ v: Any?) -> String {
    ((v as? String) ?? "").components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
  }
  static func cut(_ s: String, _ n: Int) -> String {
    let u = Array(s.unicodeScalars)
    guard u.count > n else { return s }
    var v = String.UnicodeScalarView()
    v.append(contentsOf: u.prefix(n - 1))
    return String(v) + "…"
  }
  /// Filled in one pass: text that was filled in and contains something like {title} is not treated as a template again
  static func fill(_ t: String, _ v: [String: String]) -> String {
    var out = ""
    var rest = Substring(t)
    while let a = rest.firstIndex(of: "{") {
      out += rest[..<a]
      guard let b = rest[a...].firstIndex(of: "}") else { return out + rest[a...] }
      let k = String(rest[rest.index(after: a)..<b])
      out += v[k] ?? "{\(k)}"
      rest = rest[rest.index(after: b)...]
    }
    return out + rest
  }

  static func of(_ p: [String: Any], me: String = "", name: String, tier: String, ask: [String: Any]?, s: [String: String]) -> Out? {
    let own = str(p["title"])
    let title = cut(own.isEmpty ? str(ask?["t"]) : own, 60)
    func w(_ k: String, _ v: [String: String] = [:]) -> String {
      fill(s[k] ?? "", ["name": name, "title": title].merging(v) { _, b in b })
    }
    func out(_ t: String, _ b: String, _ quiet: Bool = false) -> Out { Out(title: t, body: cut(b, 200), quiet: quiet) }
    func or(_ a: String, _ b: String) -> String { a.isEmpty ? b : a }
    let type = str(p["type"])

    if type == "self.notice" {
      let line = str(p["line"])
      if (p["done"] as? Bool) == true || (title.isEmpty && line.isEmpty) { return nil }
      let kinds = ["ask_wait_accept": "nAccept", "ask_done_wait_deliver": "nDone", "ask_project_unsure": "nProject", "ask_mismatch": "nMismatch", "ask_ask_first": "nFirst", "ask_draft_ready": "nReady", "ask_their_question": "nTheirs", "due_soon": "nDue", "ask_revised": "nRevised"]
      return out(kinds[str(p["kind"])].map { w($0) } ?? or(title, name), line)
    }
    if type == "ask.brief" {
      if title.isEmpty { return nil }
      return tier == "receive" || tier == "receive_work" ? out(w("briefClone"), title, true) : out(w("brief"), title)
    }
    if title.isEmpty { return s["other"] == nil ? nil : out(w("other"), w("otherBody"), type == "ask.accept" || type == "ask.escalate") }
    let items = (p["items"] as? [[String: Any]]) ?? []
    switch type {
    case "ask.deliver":
      let must = items.filter { ($0["result"] as? String) != "moved" }
      let n = must.filter { ($0["result"] as? String) == "done" }.count
      let m = must.count - n
      let mark = ask?["m"] as? String
      let body = must.isEmpty ? w("toReview") : m > 0 ? w("someUnknown", ["n": "\(n)", "m": "\(m)"]) : w("allDone", ["n": "\(n)"])
      return out(w(mark == "awaiting_evidence" ? "checked" : mark == "rejected" ? "fixed" : "deliver"), body)
    case "ask.review":
      func why(_ v: String) -> String { str(items.first { ($0["verdict"] as? String) == v && !str($0["note"]).isEmpty }?["note"]) }
      switch str(p["outcome"]) {
      case "accept": return out(w("accept"), w("acceptBody"))
      case "accept_partial": return out(w("partial"), w("partialBody", ["m": "\(max(1, items.filter { ($0["verdict"] as? String) == "moved" }.count))"]))
      case "needs_evidence": return out(w("evidence"), or(why("need_proof"), str(p["note"])))
      case "reject": return out(w("reject"), or(str(p["note"]), why("not_done")))
      default: return out(w("other"), w("otherBody"))
      }
    case "ask.revise":
      guard let ch = ((p["changes"] as? [[String: Any]]) ?? []).first(where: { !str($0["to"]).isEmpty || !str($0["from"]).isEmpty }) else { return out(w("revise"), w("reviseBody")) }
      let v = ["from": cut(str(ch["from"]), 60), "to": cut(str(ch["to"]), 80)]
      let id = ch["item_id"] as? String
      let n = id.flatMap { i in ((ask?["n"] as? [String: Any])?[i] as? NSNumber)?.intValue ?? items.firstIndex { ($0["item_id"] as? String) == i }.map { $0 + 1 } } ?? 0
      let body = v["from"]!.isEmpty ? v["to"]! : v["to"]!.isEmpty ? w("reviseBody") : n > 0 ? w("reviseItem", v.merging(["n": "\(n)"]) { _, b in b }) : w("reviseField", v)
      // Recorded from what I just said myself (written by the other side's computer on my behalf): I know, deliver quietly
      let mine = !me.isEmpty && (p["source_account"] as? String) == me
      return out(w(mine ? "nRevised" : "revise"), body, mine)
    case "ask.cancel": return out(w("cancel"), ask?["w"] != nil ? w("cancelWorking") : or(str(p["note"]), w("cancelBody")))
    case "ask.decline": return out(w("decline"), or(str(p["reason"]), w("noReason")))
    case "ask.giveup": return out(w("giveup"), or(str(p["note"]), w("noReason")))
    case "ask.question": return out(w("question"), or(str(p["text"]), title))
    case "ask.escalate": return out(w("escalate"), w("escalateBody"), true)
    case "ask.accept": return out(w("accepted"), w("acceptedBody"), true)
    default: return out(w("other"), w("otherBody"))
    }
  }
}

// MARK: - Envelope (protocol-people section 2; same as src/people/envelope.ts)

struct Envelope {
  let v: Int
  let msgId, kind, fromAccount, fromDevice, fromServer, toAccount, toDevice, toServer, sentAt, keyId: String
  let devSeq: Int
  let nonce, body, sig: Data

  /// AAD: header fields joined with |; version 2 also writes which server each side is on
  var aad: String {
    v == 2
      ? "2|\(msgId)|\(kind)|\(fromAccount)|\(fromDevice)|\(fromServer)|\(toAccount)|\(toDevice)|\(toServer)|\(sentAt)|\(devSeq)|\(keyId)"
      : "\(v)|\(msgId)|\(kind)|\(fromAccount)|\(fromDevice)|\(toAccount)|\(toDevice)|\(sentAt)|\(devSeq)|\(keyId)"
  }
  /// Signed content: UTF-8 of the AAD ‖ 0x00 ‖ nonce ‖ body
  var sigInput: Data {
    var d = Data(aad.utf8)
    d.append(0)
    d.append(nonce)
    d.append(body)
    return d
  }

  /// Returned by GET /v1/people/inbox/item: {seq, server_ms, sealed_by, envelope}, or the same wrapped in an outer item; envelope may be an object or base64(JSON)
  static func from(_ data: Data) -> Envelope? {
    guard let top = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    let item = (top["item"] as? [String: Any]) ?? top
    var e = item["envelope"] as? [String: Any]
    if e == nil, let s = item["envelope"] as? String, let d = Data(base64Encoded: s) { e = try? JSONSerialization.jsonObject(with: d) as? [String: Any] }
    guard let e,
          let msgId = e["msg_id"] as? String, let kind = e["kind"] as? String,
          let fa = e["from_account"] as? String, let fd = e["from_device"] as? String,
          let ta = e["to_account"] as? String, let td = e["to_device"] as? String,
          let sentAt = e["sent_at"] as? String, let keyId = e["key_id"] as? String,
          let nonce = (e["nonce"] as? String).flatMap({ Data(base64Encoded: $0) }),
          let body = (e["body"] as? String).flatMap({ Data(base64Encoded: $0) }),
          let sig = (e["sig"] as? String).flatMap({ Data(base64Encoded: $0) })
    else { return nil }
    return Envelope(v: (e["v"] as? NSNumber)?.intValue ?? 1, msgId: msgId, kind: kind, fromAccount: fa, fromDevice: fd, fromServer: (e["from_server"] as? String) ?? "", toAccount: ta, toDevice: td, toServer: (e["to_server"] as? String) ?? "", sentAt: sentAt, keyId: keyId, devSeq: (e["dev_seq"] as? NSNumber)?.intValue ?? 0, nonce: nonce, body: body, sig: sig)
  }
}
