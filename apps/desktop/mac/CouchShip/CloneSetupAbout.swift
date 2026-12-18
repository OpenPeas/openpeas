// “This is you, as I know you”: everything it would go by, a sentence a line, each changed where it stands; what may be talked
// about; a name for it. The whole page scrolls, nothing in it does.

import SwiftUI

struct CloneAboutScreen: View {
    let s: CloneState
    let flow: CloneFlow
    /// The line open to be changed: a sentence's id, or `set:` and what it sets.
    @State private var open: String?
    @State private var draft = ""
    /// A sentence left empty goes: asked first.
    @State private var emptied = false
    /// Changed here, shown so until the state has it.
    @State private var here: [String: String] = [:]
    @State private var topics: [String: Bool] = [:]
    @State private var noGo: String?
    @State private var name = ""
    @State private var at: Int?
    @FocusState private var writing: Bool
    @FocusState private var naming: Bool

    var body: some View {
        VStack(spacing: 0) {
            CloneWordsHead(title: L("clone.about"), sub: L("clone.aboutSub"), big: true, s: s, flow: flow)
            if let w = s.withoutText { Text(w).font(.system(size: 15)).lineSpacing(4).foregroundStyle(Color.csFaint).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).padding(.top, 12).frame(maxWidth: 560) }
            if flow.moving {
                CloneThinking()
            } else if let a = s.about, !s.thinking || !(a.daily.isEmpty && a.voice.isEmpty) {
                VStack(alignment: .leading, spacing: 34) {
                    daily(a)
                    voice(a)
                    if let w = a.work { work(w) }
                    talk
                    called
                }
                .frame(maxWidth: 640, alignment: .leading).padding(.top, 40)
                if s.thinking { Text(L("clone.aboutWriting")).font(.system(size: 15)).foregroundStyle(Color.csFaint).padding(.top, 24) }
            } else {
                CloneThinking()
            }
            CloneProblem(text: flow.problem)
            // Straight on from here: the trial chat was taken out.
            CloneButton(title: L(s.awake ? "clone.ok" : "clone.stage"), off: s.thinking || flow.sentFrom != nil) { leave() }.padding(.top, 44)
        }
        .fixedSize(horizontal: false, vertical: true)
        .cloneKeys(CloneKeys(here: s.here, at: $at, cards: 0, columns: 1, press: [], go: leave, escape: flow.close), writing: writing || naming)
        .onAppear {
            name = s.name
            if Arg.value("-CouchShipClone") == "edit", let l = s.about?.daily.first { open = l.id; draft = l.text }   // screenshots
            if Arg.value("-CouchShipClone") == "pricing" { open = "set:pricing" }
        }
        .onChange(of: naming) { _, on in if !on { keepName() } }
        .onChange(of: s.about) { _, _ in here = [:] }
        .onChange(of: s.topics) { _, t in topics = topics.filter { id, on in t.contains { $0.id == id && $0.on != on } } }
    }

    private func leave() {
        guard !s.thinking else { return }
        keepName()
        flow.next(s.here)
    }

    // ------------------------------------------------------------------ a stretch and its lines

    private func part<C: View>(_ title: String, _ note: String? = nil, @ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).wake(15, 20, .semibold, track: 0.2).foregroundStyle(Color.csFaint).accessibilityAddTraits(.isHeader)
            if let note { Text(note).wake(14, 20).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true).padding(.top, 4) }
            // One block: given to each of its lines, the room above was there on every line.
            VStack(alignment: .leading, spacing: 0) { c() }.padding(.top, 10)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var line: some View { Rectangle().fill(Color.csText.opacity(0.08)).frame(height: 0.5) }

    private func said(_ id: String, _ text: String, done: Bool, start: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            line
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(here[id] ?? text).font(.system(size: 18)).lineSpacing(5.5).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                Spacer(minLength: 0)
                Button(action: start) {
                    Text(L(done ? "clone.changed" : "clone.change")).font(.system(size: 15)).foregroundStyle(Color.csFaint).fixedSize()
                        .padding(.leading, 12).contentShape(Rectangle().inset(by: -8))
                }
                .buttonStyle(.plain).accessibilityLabel(L("clone.change") + ", " + text)
            }
            .padding(.top, 15.5).padding(.bottom, 16)
        }
    }

    private func sentence(_ l: CloneLine) -> some View {
        Group {
            if open == l.id {
                edit(others: l.others, sentence: here[l.id] ?? l.text) { t in
                    here[l.id] = t
                    flow.set(["about_me": [["section": l.section, "line_id": l.id, "text": t]]])
                }
            } else {
                said(l.id, l.text, done: l.edited || here[l.id] != nil) { start(l.id, here[l.id] ?? l.text) }
            }
        }
    }

    private func start(_ id: String, _ text: String) {
        withAnimation(CloneMotion.move) { open = id; draft = text }
        DispatchQueue.main.async { writing = true }
    }
    private func shut() {
        writing = false
        emptied = false
        withAnimation(CloneMotion.move) { open = nil }
    }

    /// The line as a box where it stood, other ways to say it under it. Left empty, the line goes.
    @ViewBuilder private func edit(others: [String] = [], hint: String = "", sentence: String? = nil, keep: @escaping (String) -> Void) -> some View {
        if let sentence, emptied {
            CloneAskHere(ask: L("cset.lineQ"), note: L("cset.lineQNote %@", CloneSettings.bare(sentence)), go: { keep(""); shut() }, no: { withAnimation(CloneMotion.move) { emptied = false } })
                .padding(.vertical, 12)
        } else { box(others, hint, asks: sentence != nil, keep) }
    }

    private func box(_ others: [String], _ hint: String, asks: Bool, _ keep: @escaping (String) -> Void) -> some View {
        let save = { (t: String) in
            let t = t.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty, asks { return withAnimation(CloneMotion.move) { emptied = true } }
            keep(t)
            shut()
        }
        return VStack(alignment: .leading, spacing: 12) {
            CloneWrite(text: $draft, label: L("clone.change"), hint: hint, least: 30, focused: $writing, send: { save(draft) }, escape: shut)
            if !others.isEmpty { FlowLayout(spacing: 8) { ForEach(others, id: \.self) { o in ClonePill(text: o) { save(o) } } } }
            HStack(spacing: 10) {
                Button(L("clone.ok")) { save(draft) }.buttonStyle(CloneCapsule(kind: .gray, height: 36, font: 14, pad: 20))
                CloneLink(title: L("clone.leaveIt"), tap: shut)
            }
        }
        .padding(.vertical, 12)
        .transition(Motion.appear)
    }

    // ------------------------------------------------------------------ the four stretches

    private func daily(_ a: CloneAbout) -> some View {
        part(L("clone.partDaily"), who(a)) { ForEach(a.daily) { sentence($0) } }
    }

    /// “Female, 25 to 34: only used to learn how you speak, not said when others ask.”
    private func who(_ a: CloneAbout) -> String? {
        let hidden = L("clone.whoHidden"), told = L("clone.whoTold")
        switch (a.gender, a.age) {
        case (nil, nil): return nil
        case (let g?, nil): return L("clone.who %@ %@", g, s.hideGender ? hidden : told)
        case (nil, let y?): return L("clone.who %@ %@", y, s.hideAge ? hidden : told)
        case (let g?, let y?):
            if s.hideGender == s.hideAge { return L("clone.who %@ %@", L("clone.twoOf %@ %@", g, y), s.hideGender ? hidden : told) }
            return Fmt.sentences([L("clone.who %@ %@", g, s.hideGender ? hidden : told), L("clone.who %@ %@", y, s.hideAge ? hidden : told)])
        }
    }

    private func voice(_ a: CloneAbout) -> some View {
        part(L("clone.partVoice")) {
            ForEach(a.voice) { sentence($0) }
            if let e = a.example {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("clone.sample %@", e.q)).wake(14, 20).foregroundStyle(Color.csFaint)
                    Text(L("clone.quoted %@", e.a)).wake(18, 28)
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 22).padding(.vertical, 18).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.cloneSoft))
                .padding(.top, 14)
            }
        }
    }

    private func work(_ w: (lines: [CloneLine], sets: [CloneAbout.Set])) -> some View {
        part(L("clone.partWork")) {
            ForEach(w.lines) { sentence($0) }
            ForEach(w.sets) { x in
                if open == "set:" + x.field { setting(x) } else {
                    said("set:" + x.field, x.text, done: here["set:" + x.field] != nil) {
                        if x.field == "pricing" { withAnimation(CloneMotion.move) { open = "set:pricing"; draft = "" } }
                        else { start("set:" + x.field, CloneWords.list(x.words)) }
                    }
                }
            }
            line
            Text(L("clone.rest")).wake(18, 27).fixedSize(horizontal: false, vertical: true).padding(.vertical, 13)
        }
    }

    @ViewBuilder private func setting(_ x: CloneAbout.Set) -> some View {
        switch x.field {
        case "pricing":
            VStack(alignment: .leading, spacing: 12) {
                FlowLayout(spacing: 8) {
                    ForEach([("none", "cw.price.0"), ("price_list", "cw.price.1"), ("each_time", "cw.price.2")], id: \.0) { v, k in
                        ClonePill(text: L(k)) {
                            // A list to go by is needed first.
                            if v == "price_list", !s.hasPrices { draft = " "; DispatchQueue.main.async { draft = ""; writing = true }; listing = true } else { flow.set(["pricing": v]); listing = false; shut() }
                        }
                    }
                }
                if listing {
                    CloneWrite(text: $draft, label: L("clone.pricePaste"), hint: L("clone.pricePaste"), least: 60, font: 16, focused: $writing, send: nil, escape: { listing = false; shut() })
                    Button(L("clone.ok")) {
                        flow.set(["pricing": "price_list", "prices": draft])
                        listing = false
                        shut()
                    }
                    .buttonStyle(CloneCapsule(kind: .gray, height: 36, font: 14, pad: 20))
                    .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } else { CloneLink(title: L("clone.leaveIt"), tap: shut) }
            }
            .padding(.vertical, 12)
        default:
            edit(hint: L("clone.wordsHint")) { t in
                let words = Self.split(t)
                here["set:" + x.field] = nil
                flow.set(x.field == "serves" ? ["serves": words] : ["do": ["custom": words]])
            }
        }
    }
    @State private var listing = false

    /// “clients, peers” as he writes them: cut at commas, “, ” and new lines.
    /// With 「；」 or lines between them, the 「、」 in one of them is its own.
    nonisolated static func split(_ t: String) -> [String] {
        let wide = CharacterSet(charactersIn: ";；\n")
        return t.components(separatedBy: t.rangeOfCharacter(from: wide) != nil ? wide : CharacterSet(charactersIn: "、，,")).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    // ------------------------------------------------------------------ what may be talked about

    private var talk: some View {
        part(L("clone.partTalk")) {
            ForEach(s.topics) { t in
                let on = topics[t.id] ?? t.on
                line
                HStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(t.label).wake(18, 27)
                        if t.sensitive, !on { Text(L("clone.offFirst")).wake(14, 20).foregroundStyle(Color.csFaint) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Toggle(t.label, isOn: Binding(get: { on }, set: { v in
                        withAnimation(CloneMotion.move) { topics[t.id] = v }
                        flow.set(["topics": [t.id: v]])
                    }))
                    .labelsHidden().toggleStyle(WakeSwitch())
                }
                .padding(.vertical, 13)
            }
            line
            if open == "nogo" {
                edit(hint: L("clone.noGoHint")) { t in
                    noGo = t
                    flow.set(["no_go": Self.split(t)])
                }
            } else {
                let never = noGo.map(Self.split) ?? s.noGo
                if !never.isEmpty { Text(L("clone.never %@", CloneWords.list(never))).font(.system(size: 16)).lineSpacing(4).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true).padding(.top, 12) }
                CloneLink(title: L("clone.noGo")) { start("nogo", CloneWords.list(never)) }.padding(.leading, -10).padding(.top, 6)
            }
        }
    }

    // ------------------------------------------------------------------ its name

    private var called: some View {
        part(L("clone.name"), L("clone.nameNote %@", s.owner.isEmpty ? L("clone.me") : s.owner)) {
            TextField("", text: $name, prompt: Text(L("clone.nameHint")).foregroundStyle(Color.csFaint))
                .textFieldStyle(.plain).font(.system(size: 18)).focused($naming)
                .onChange(of: name) { _, n in if n.count > 10 { name = String(n.prefix(10)) } }
                .onSubmit { naming = false }
                .onKeyPress(.escape) { naming = false; return .handled }
                .accessibilityLabel(L("clone.name"))
                .padding(.horizontal, 20).frame(height: 52)
                .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.cloneCard))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(naming ? Color.csOrange : Color.cloneEdge, lineWidth: naming ? 2 : 1))
                .frame(maxWidth: 320)
        }
    }

    private func keepName() {
        let n = name.trimmingCharacters(in: .whitespaces).filter { !"<>\n".contains($0) }
        if n != s.name { flow.set(["name": n]) }
    }
}

/// As drawn: 42 by 26, orange when on.
struct WakeSwitch: ToggleStyle {
    func makeBody(configuration c: Configuration) -> some View {
        Button { withAnimation(CloneMotion.move) { c.isOn.toggle() } } label: {
            Capsule(style: .circular).fill(c.isOn ? Color.csOrange : Color.cloneOff).frame(width: 42, height: 26)
                .overlay(alignment: c.isOn ? .trailing : .leading) {
                    Circle().fill(.white).shadow(color: .black.opacity(0.18), radius: 1.5, y: 1).frame(width: 22, height: 22).padding(2)
                }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation { Toggle(isOn: c.$isOn) { c.label } }
    }
}
