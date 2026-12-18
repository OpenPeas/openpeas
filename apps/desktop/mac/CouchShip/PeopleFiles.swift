import SwiftUI
import UniformTypeIdentifiers

// Pictures and files that come with a matter: the ones picked when handing something off (which kinds, how big, how many,
// the same as the phone's people/ask/files.ts and the core's people/files.rs), and the ones shown on the matter's page and in the preview before sending (pictures as thumbnails with a large view on click, files opened with the system's app).

enum AskPick {
    static let most = 9
    static let biggest = 10 * 1024 * 1024
    static let types = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "pdf", "doc", "docx", "xls", "xlsx", "csv"]

    /// Adds each once; the first that could not be taken is said.
    static func add(_ urls: [URL], to files: inout [URL]) -> String? {
        var bad: String?
        for u in urls where !files.contains(u) {
            let v = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
            let why: String? = v?.isDirectory == true || !types.contains(u.pathExtension.lowercased()) ? "type"
                : (v?.fileSize ?? 0) == 0 ? "empty" : (v?.fileSize ?? 0) > biggest ? "big" : files.count >= most ? "many" : nil
            if let why { bad = bad ?? words(why, u.lastPathComponent) } else { files.append(u) }
        }
        return bad
    }

    static func words(_ why: String, _ name: String) -> String {
        why == "many" ? PT("ask.file_many") : PT("ask.file_\(why)", ["name": name])
    }

    /// What the core answered when the files did not go.
    static func failed(_ r: JSON) -> String {
        let name = r["name"].string ?? ""
        switch r["error"].string {
        case "bad_type": return words("type", name)
        case "too_big": return words("big", name)
        case "empty": return words("empty", name)
        case "too_many": return words("many", name)
        case "missing": return PT("ask.fileGone")
        default: return AskText.str(r["result"]["card_text"]) ?? PT("ask.filesFailed")
        }
    }
}

/// The files of a matter (`ask_id`) or of a draft of mine (`draft_id`).
struct AskFiles: View {
    let store: StateStore
    let peer: String
    /// `["ask_id": …]` or `["draft_id": …]`.
    let of: [String: String]
    let list: JSON
    @State private var here: [Int: URL] = [:]
    @State private var missing: Set<Int> = []
    @State private var opening: Int?
    @State private var viewing: Int?
    @State private var problem: String?

    struct One: Identifiable { let id: Int; let name: String; let size: Int64; let picture: Bool; let blob: String }
    static func read(_ l: JSON) -> [One] {
        l.array.enumerated().compactMap { i, f in
            guard let b = f["blob_id"].string, let n = f["name"].string else { return nil }
            return One(id: i, name: n, size: Int64(f["size"].double ?? 0),
                       picture: f["mime"].string?.hasPrefix("image/") == true || Picked.isPicture(URL(fileURLWithPath: n)), blob: b)
        }
    }

    var body: some View {
        let files = Self.read(list), pics = files.filter(\.picture)
        if !files.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text(PT("ask.secFiles")).font(.system(size: 14, weight: .semibold))
                if !pics.isEmpty { FlowLayout(spacing: 8) { ForEach(pics) { thumb($0) } } }
                ForEach(files.filter { !$0.picture }) { row($0) }
                if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
            }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading).cardBox(radius: 16)
            .onAppear {
                // Screenshots: the fake core answers no action (scripts/scenarios_people.py).
                for (i, f) in list.array.enumerated() { if let p = f["_path"].string { here[i] = URL(fileURLWithPath: p) } }
            }
            .task(id: pics.map(\.blob)) { for p in pics where here[p.id] == nil { await fetch(p.id) } }
            .sheet(isPresented: Binding(get: { viewing != nil }, set: { if !$0 { viewing = nil } })) {
                let shown = pics.filter { here[$0.id] != nil }
                PictureViewer(pictures: shown.compactMap { here[$0.id] }, at: shown.firstIndex { $0.id == viewing } ?? 0, remove: { _ in }, close: { viewing = nil })
            }
            .accessibilityIdentifier("people.ask.files")
        }
    }

    private func thumb(_ f: One) -> some View {
        Button { Task { if await fetch(f.id) != nil { viewing = f.id } else { problem = PT("ask.fileGone") } } } label: {
            Group {
                if let u = here[f.id], let img = NSImage(contentsOf: u) { Image(nsImage: img).resizable().scaledToFill() }
                else if missing.contains(f.id) { Image(systemName: "photo").font(.system(size: 18)).foregroundStyle(Color.csSecondary) }
                else { ProgressView().controlSize(.small) }
            }
            .frame(width: 72, height: 72).background(Color.csInset)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.csLine, lineWidth: 0.5))
        }
        .buttonStyle(.plain).help(f.name).accessibilityLabel(f.name)
    }

    private func row(_ f: One) -> some View {
        Button {
            guard opening == nil else { return }
            (opening, problem) = (f.id, nil)
            Task {
                let u = await fetch(f.id)
                opening = nil
                if u.map({ NSWorkspace.shared.open($0) }) != true { problem = PT("ask.fileGone") }
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "doc").font(.system(size: 14)).foregroundStyle(Color.csBody)
                Text(f.name).font(.system(size: 14)).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if opening == f.id { ProgressView().controlSize(.small) }
                else { Text(ByteCountFormatter.string(fromByteCount: f.size, countStyle: .file)).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
            }
            .frame(minHeight: 30).contentShape(Rectangle())
        }
        .buttonStyle(.plain).help(f.name)
    }

    /// The file on this computer, fetched by the core the first time.
    @discardableResult private func fetch(_ n: Int) async -> URL? {
        if let u = here[n] { return u }
        var a: [String: Any] = ["type": "people.ask.file", "peer": peer, "n": n]
        for (k, v) in of { a[k] = v }
        let r = await PeopleCall.run(store, a, timeout: 120)
        guard r["ok"].bool == true, let p = r["path"].string else { missing.insert(n); return nil }
        let u = URL(fileURLWithPath: p)
        (here[n], missing) = (u, missing.subtracting([n]))
        return u
    }
}
