// The lists of “Your clone”: whom it remembers and what, the questions of “Quiz”, what it made, what it answers the way he
// said, a word to everyone who came, and what it did.

import AppKit
import SwiftUI

/// Nothing in the list yet.
private struct CloneNothing: View {
    let text: String
    var body: some View {
        Text(text).font(.system(size: 14)).lineSpacing(2).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox()
    }
}

private struct CloneSmall: View {
    let text: String
    var body: some View { Text(text).font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8) }
}

/// A grey “Delete” at the end of a row.
private struct CloneDelete: View {
    let of: String
    let go: () -> Void
    var body: some View {
        Button(L("cset.delete"), action: go).buttonStyle(PillStyle(kind: .gray, height: 28, font: 12, hPad: 12)).fixedSize()
            .accessibilityLabel(L("cset.delete") + ", " + of)
    }
}

// ------------------------------------------------------------------ “People it remembers”

struct ClonePeopleList: View {
    let c: CloneSettings
    let edit: CloneEdit
    @Binding var sure: CloneSure?
    let open: (String) -> Void

    var body: some View {
        CloneSmall(text: L("cset.peopleNote"))
            // Muted, or no more, on the phone meanwhile.
            .task { _ = await edit.flow.send("clone.people.refresh") }
        if c.people.isEmpty { CloneNothing(text: L("cset.peopleNone")) } else {
            CloneGroup {
                ForEach(c.people) { p in
                    Button { open(p.id) } label: {
                        HStack(spacing: 12) {
                            CloneLetter(name: p.named ? p.name : "")
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csText)
                                Text([L(p.web ? "cset.fromWeb" : "cset.fromApp"), p.last.map { L("cset.lastSeen %@", Fmt.day($0)) }].compactMap { $0 }.joined(separator: "  "))
                                    .font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                            }
                            .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            RowChevron()
                        }
                        .padding(.horizontal, 16).padding(.vertical, 10).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if p.id != c.people.last?.id { CloneLineSplit() }
                }
            }
            CloneSaid(edit: edit, key: "people")
            Button(L("cset.forgetAll")) {
                sure = .delete(.init(title: L("cset.forgetAllQ"), message: L("cset.forgetAllNote"), yes: L("cset.forget")) { edit.set("people", [:], type: "clone.memory.forget_all") })
            }
            .buttonStyle(PillStyle(kind: .danger, height: 36, font: 14)).fixedSize().padding(.top, 8)
        }
    }
}

/// Someone else's first letter: their picture is not on this computer.
private struct CloneLetter: View {
    let name: String
    var size: CGFloat = 34
    var body: some View {
        Group {
            if let c = name.first { Text(verbatim: String(c)).font(.system(size: size * 0.42, weight: .semibold)) } else { Image(systemName: "person.fill").font(.system(size: size * 0.4)) }
        }
        .foregroundStyle(Color.csSecondary)
            .frame(width: size, height: size).background(Circle().fill(Color.csInset)).accessibilityHidden(true)
    }
}

struct ClonePersonPage: View {
    let p: ClonePerson?
    let edit: CloneEdit
    /// The clone lives on another computer: where, said in place of what is only changed there.
    let elsewhere: String?
    @Binding var sure: CloneSure?
    let gone: () -> Void
    /// “Talk to {name}”: their conversation in “Contact”.
    var talk: ((String) -> Void)? = nil

    var body: some View {
        if let p {
            CloneSmall(text: [L(p.web ? "cset.fromWeb" : "cset.fromApp"), p.last.map { L("cset.lastSeen %@", Fmt.day($0)) }].compactMap { $0 }.joined(separator: "  "))
            let facts = p.facts.filter { !edit.on("fact:" + $0.id, false) }
            if facts.isEmpty { CloneNothing(text: L("cset.factsNone")) } else {
                CloneGroup(title: L("cset.facts")) {
                    ForEach(facts) { f in
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(f.text).font(.system(size: 14)).lineSpacing(3).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                            CloneDelete(of: f.text) {
                                sure = .delete(.init(title: L("cset.factQ"), message: L("cset.factNote %@", f.text), yes: L("cset.delete")) {
                                    edit.set("fact:" + f.id, ["visitor_ref": p.id, "fact_id": f.id], shown: true, type: "clone.memory.delete_fact")
                                })
                            }
                        }
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        CloneSaid(edit: edit, key: "fact:" + f.id)
                        if f.id != facts.last?.id { CloneLineSplit() }
                    }
                }
            }
            if !p.web {
                CloneGroup {
                    if let elsewhere { SetRow(title: L("cset.mute"), note: elsewhere) } else {
                        SwitchRow(title: L("cset.mute"), note: L("cset.muteNote"), on: edit.on("mute:" + p.id, p.muted)) { v in
                            edit.set("mute:" + p.id, ["visitor_ref": p.id, "muted": v], shown: v, type: "clone.people.mute")
                        }
                    }
                    CloneSaid(edit: edit, key: "mute:" + p.id)
                }
            }
            if let peer = p.peer, let talk {
                Button(L("p.mac.goTalk %@", p.name)) { talk(peer) }.buttonStyle(PillStyle(kind: .soft, height: 36, font: 14)).fixedSize().padding(.top, 8)
            }
            Button(L("cset.forgetOne")) {
                sure = .delete(.init(title: L("cset.forgetQ %@", p.name), message: L("cset.forgetNote %@", p.name), yes: L("cset.forget")) {
                    edit.set("forget", ["visitor_ref": p.id], type: "clone.memory.forget_person") { r in if r.ok { gone() } }
                })
            }
            .buttonStyle(PillStyle(kind: .danger, height: 36, font: 14)).fixedSize().padding(.top, 8)
            CloneSaid(edit: edit, key: "forget")
            Color.clear.frame(height: 0).task { if elsewhere == nil { _ = await edit.flow.send("clone.people.refresh") } }
        } else {
            // Forgotten meanwhile (they asked for it themselves).
            CloneNothing(text: L("cset.personGone"))
        }
    }
}

// ------------------------------------------------------------------ “Quiz questions”

struct CloneQuizList: View {
    let c: CloneSettings
    let edit: CloneEdit
    /// “Teach me a little more”; why not, when it does not open.
    let teach: () async -> String?
    /// It knows too little to make new ones.
    @State private var short = false
    @State private var thinking = false
    @State private var adding = false
    @State private var lines = ["", "", ""]
    @State private var wrong = 2
    @FocusState private var at: Int?

    private var ready: Bool { lines.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } }

    var body: some View {
        CloneSmall(text: L("cset.quizHow"))
        // Nobody is asked one he has not looked over and said so.
        if c.quiz.contains(where: { !$0.seen }), !edit.on("use", false) {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("cset.quizLook")).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                Button(L("cset.quizUse"), action: use).buttonStyle(PillStyle(kind: .primary, height: 36, font: 14, hPad: 20)).fixedSize()
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox().transition(Motion.appear)
        }
        CloneSaid(edit: edit, key: "use")
        if c.quiz.isEmpty { CloneNothing(text: L("cset.quizNone")) } else {
            CloneGroup {
                ForEach(c.quiz) { q in
                    row(q)
                    CloneSaid(edit: edit, key: "quiz:" + q.id)
                    if q.id != c.quiz.last?.id { CloneLineSplit() }
                }
            }
        }
        if adding { form.transition(Motion.appear) }
        FlowLayout(spacing: 8) {
            Button { more() } label: {
                HStack(spacing: 6) {
                    if thinking { Spinner(size: .mini) }
                    Text(L(thinking ? "cset.quizThinking" : "cset.quizMore"))
                }
            }
            .buttonStyle(PillStyle(kind: .soft, height: 36, font: 14)).fixedSize().disabled(thinking)
            if !adding { Button(L("cset.quizAdd")) { withAnimation(Motion.move) { adding = true }; at = 0 }.buttonStyle(PillStyle(kind: .gray, height: 36, font: 14)).fixedSize() }
        }
        .padding(.top, 6)
        CloneSaid(edit: edit, key: "more")
        if short {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("cset.quizNoMore")).font(.system(size: 14)).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
                Button(L("cset.more")) { Task { if let no = await teach() { withAnimation(Motion.move) { edit.problem = ("more", no) } } } }
                    .buttonStyle(PillStyle(kind: .soft, height: 34, font: 13.5)).fixedSize()
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox().transition(Motion.appear)
        }
        Color.clear.frame(height: 0)
            .onAppear {
                if Arg.value("-CouchShipClone") == "quizAdd" { adding = true; lines = ["", "", ""] }
                if Arg.value("-CouchShipClone") == "quizMore" { thinking = true }
                if Arg.value("-CouchShipClone") == "quizShort" { short = true }
                if Arg.value("-CouchShipClone") == "quizFull" { edit.pose(problem: ("more", L("cset.quizFull"))) }
            }
    }

    /// “Use these”: only those on the list now; more may come meanwhile.
    private func use() {
        edit.set("use", ["quiz_ids": c.quiz.filter { !$0.seen }.map(\.id)], shown: true, type: "clone.quiz.seen")
    }

    private func row(_ q: CloneQuiz) -> some View {
        let on = edit.on("quiz:" + q.id, q.on)
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(q.text).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                    if !q.seen, !edit.on("use", false) { Text(L("cset.new")).font(.system(size: 12, weight: .semibold)).foregroundStyle(Color.csOrangeText).fixedSize() }
                }
                ForEach(Array(q.options.enumerated()), id: \.offset) { i, o in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: i == q.answer ? "circle.inset.filled" : "circle").font(.system(size: 10)).foregroundStyle(i == q.answer ? Color.csOrange : Color.csFaint)
                        Text(o + (i == q.answer ? "  " + L("cset.quizThis") : "")).font(.system(size: 13)).foregroundStyle(i == q.answer ? Color.csText : Color.csBody).fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !q.fact.isEmpty { Text(L("cset.quizFact %@", q.fact)).font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).opacity(on ? 1 : 0.5)
            Toggle(q.text, isOn: Binding(get: { on }, set: { v in edit.set("quiz:" + q.id, ["quiz_id": q.id, "on": v], shown: v, type: "clone.quiz.toggle") }))
                .labelsHidden().toggleStyle(.switch).tint(Color.csGreen)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
    }

    /// “Two truths and a lie”: three lines, and which is made up.
    private var form: some View {
        CloneGroup {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("cset.quizAddHow")).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true)
                ForEach(0..<3, id: \.self) { i in
                    HStack(spacing: 10) {
                        TextField("", text: $lines[i], prompt: Text(L("cset.quizLine %lld", i + 1)).foregroundStyle(Color.csFaint))
                            .textFieldStyle(.plain).font(.system(size: 14)).focused($at, equals: i)
                            .onSubmit { if i < 2 { at = i + 1 } else { add() } }
                            .onChange(of: lines[i]) { _, t in if t.count > 100 { lines[i] = String(t.prefix(100)) } }
                            .accessibilityLabel(L("cset.quizLine %lld", i + 1))
                            .padding(.horizontal, 12).frame(height: 36)
                            .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csInset))
                            .overlay(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).strokeBorder(at == i ? Color.csOrange : .clear, lineWidth: 1.5))
                        Button { wrong = i } label: {
                            HStack(spacing: 5) {
                                CloneMark(on: wrong == i, size: 18)
                                Text(L("cset.quizThis")).font(.system(size: 13)).foregroundStyle(wrong == i ? Color.csText : Color.csSecondary)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).fixedSize().accessibilityAddTraits(wrong == i ? .isSelected : [])
                        .accessibilityLabel(L("cset.quizLine %lld", i + 1) + ", " + L("cset.quizThis"))
                    }
                }
                HStack(spacing: 8) {
                    Button(L("clone.ok"), action: add).buttonStyle(PillStyle(kind: ready ? .soft : .disabled, height: 32, font: 13)).fixedSize().disabled(!ready)
                    Button(L("bar.cancel")) { withAnimation(Motion.move) { adding = false } }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
                }
            }
            .padding(16)
        }
    }

    private func add() {
        guard ready else { return }
        edit.set("more", ["text": L("cset.quizAsk"), "options": lines.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }, "answer": wrong], type: "clone.quiz.add") { r in
            guard r.ok else { return }
            withAnimation(Motion.move) { adding = false }
            lines = ["", "", ""]
        }
    }

    /// Thought of by Claude: up to a minute. Three ways it can end without any: there are as many as it keeps, it knows too
    /// little of him for new ones (asking again gives the same), or it went wrong (asking again may do).
    private func more() {
        thinking = true
        short = false
        edit.set("more", [:], type: "clone.quiz.more", timeout: 120) { r in
            withAnimation(Motion.move) {
                thinking = false
                if r.error == "not_ready" {
                    edit.problem = nil
                    short = true
                } else if !r.ok, ["failed", "unreachable"].contains(r.error ?? "") { edit.problem = ("more", L("cset.quizFailed")) }
            }
        }
    }
}

// ------------------------------------------------------------------ “What it has made”

struct ClonePagesList: View {
    let c: CloneSettings
    let edit: CloneEdit
    let offline: Bool
    @Binding var sure: CloneSure?

    private var pages: [CloneMade] { c.pages.filter { !edit.on("page:" + $0.id, false) } }

    var body: some View {
        CloneSmall(text: L("cset.pagesNote"))
        if pages.isEmpty { CloneNothing(text: L("cset.pagesNone")) } else {
            ForEach(pages) { p in
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .top, spacing: 14) {
                        ClonePagePicture(p: p, flow: edit.flow)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(p.title).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                            Text([p.who.isEmpty ? nil : L("cset.madeFor %@", p.who), p.left()].compactMap { $0 }.joined(separator: "  "))
                                .font(.system(size: 12)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
                            if let w = p.shotWhy {
                                Text(L(w == "reported" ? "cset.pageReported" : "cset.pagePaused")).font(.system(size: 13)).lineSpacing(1).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).padding(.top, 2)
                            }
                            FlowLayout(spacing: 8) {
                                if let u = p.url { Button(L("cset.open")) { NSWorkspace.shared.open(u) }.buttonStyle(PillStyle(kind: .gray, height: 28, font: 12, hPad: 12)).fixedSize() }
                                CloneDelete(of: p.title) {
                                    sure = .delete(.init(title: L("cset.pageQ %@", p.title), message: L("cset.pageQNote"), yes: L("cset.delete")) {
                                        edit.set("page:" + p.id, ["page_id": p.id], shown: true, type: "clone.pages.delete")
                                    })
                                }
                                .disabled(offline)
                            }
                            .padding(.top, 4)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(14)
                    CloneSaid(edit: edit, key: "page:" + p.id)
                }
                .cardBox()
            }
        }
    }
}

/// Its picture, asked for once when the row is there.
private struct ClonePagePicture: View {
    let p: CloneMade
    let flow: CloneFlow
    @State private var image: NSImage?
    @MainActor private static var kept: [String: NSImage] = [:]

    var body: some View {
        ZStack {
            Color.csInset
            if let i = image ?? Self.kept[p.id] { Image(nsImage: i).resizable().interpolation(.high).scaledToFill() }
            else { Image(systemName: "doc.richtext").font(.system(size: 20, weight: .light)).foregroundStyle(Color.csFaint) }
        }
        .frame(width: 96, height: 72, alignment: .top).clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .accessibilityHidden(true)
        .task(id: p.id) {
            guard p.hasShot, Self.kept[p.id] == nil else { return }
            let r = await flow.send("clone.pages.shot", ["page_id": p.id])
            guard let b = r.whole["jpeg_b64"] as? String, let d = Data(base64Encoded: b), let i = NSImage(data: d) else { return }
            Self.kept[p.id] = i
            image = i
        }
    }
}

// ------------------------------------------------------------------ “Write-ups by your rules”

/// His own rules, each a name and a few lines: ten at most, the whole list handed over every time.
struct CloneRulesList: View {
    let rules: [CloneSettings.Rule]
    let edit: CloneEdit
    @Binding var sure: CloneSure?
    /// The one open to be written: its place, or the end for a new one.
    @State private var at: Int?
    @State private var name = ""
    @State private var text = ""
    @FocusState private var naming: Bool
    @FocusState private var writing: Bool
    private var all: [CloneSettings.Rule] { edit.value("rules", rules) }
    private var ready: Bool { !name.trimmingCharacters(in: .whitespaces).isEmpty && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        CloneSmall(text: L("cset.rulesHow"))
        ForEach(Array(all.enumerated()), id: \.offset) { i, r in
            if at == i { form(i) } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text(r.name).font(.system(size: 14, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
                    Text(r.text).font(.system(size: 13)).lineSpacing(3).foregroundStyle(Color.csBody).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    HStack(spacing: 8) {
                        Button(L("clone.change")) { start(i, r.name, r.text) }.buttonStyle(PillStyle(kind: .gray, height: 28, font: 12, hPad: 12)).fixedSize().accessibilityLabel(L("clone.change") + ", " + r.name)
                        CloneDelete(of: r.name) {
                            sure = .delete(.init(title: L("cset.ruleQ %@", r.name), message: L("cset.ruleQNote"), yes: L("cset.delete")) { put(all.enumerated().filter { $0.offset != i }.map(\.element)) })
                        }
                    }
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading).cardBox()
            }
        }
        if let at, at == all.count { form(at) }
        CloneSaid(edit: edit, key: "rules")
        if at == nil, all.count < 10 {
            Button(L("cset.ruleAdd")) { start(all.count, "", "") }.buttonStyle(PillStyle(kind: .soft, height: 36, font: 14)).fixedSize()
        }
        Color.clear.frame(height: 0).onAppear { if Arg.value("-CouchShipClone") == "rule" { start(all.count, "", "") } }
    }

    private func form(_ i: Int) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField("", text: $name, prompt: Text(L("cset.ruleName")).foregroundStyle(Color.csFaint))
                .textFieldStyle(.plain).font(.system(size: 14, weight: .semibold)).focused($naming).onSubmit { writing = true }
                .onChange(of: name) { _, n in if n.count > 30 { name = String(n.prefix(30)) } }
                .accessibilityLabel(L("cset.ruleName"))
                .padding(.horizontal, 14).frame(height: 38)
                .background(RoundedRectangle(cornerRadius: Corner.button, style: .continuous).fill(Color.csInset))
            CloneBox(text: $text, label: L("cset.ruleText"), hint: L("cset.ruleText"), least: 60, most: 500, focused: $writing, escape: { at = nil })
            HStack(spacing: 8) {
                Button(L("clone.ok")) {
                    var v = all
                    let r = CloneSettings.Rule(name: name.trimmingCharacters(in: .whitespaces), text: text.trimmingCharacters(in: .whitespacesAndNewlines))
                    // Two of one name: which is meant could not be told.
                    if v.enumerated().contains(where: { $0.offset != i && $0.element.name == r.name }) {
                        return withAnimation(Motion.move) { edit.problem = ("rules", L("cset.err.rules")) }
                    }
                    if i < v.count { v[i] = r } else { v.append(r) }
                    put(v)
                }
                .buttonStyle(PillStyle(kind: ready ? .soft : .disabled, height: 32, font: 13)).fixedSize().disabled(!ready)
                Button(L(i < all.count ? "clone.leaveIt" : "bar.cancel")) { withAnimation(Motion.move) { at = nil } }.buttonStyle(PillStyle(kind: .gray, height: 32, font: 13)).fixedSize()
            }
        }
        .padding(16).cardBox()
    }

    private func start(_ i: Int, _ n: String, _ t: String) {
        (name, text) = (n, t)
        withAnimation(Motion.move) { at = i }
        DispatchQueue.main.async { naming = true }
    }
    private func put(_ v: [CloneSettings.Rule]) {
        edit.set("rules", ["rules": v.map { ["name": $0.name, "text": $0.text] }], shown: v) { r in
            // Not taken: what was written stays in its box.
            if r.ok { withAnimation(Motion.move) { at = nil } }
        }
    }
}

// ------------------------------------------------------------------ “Answer all like this”

struct CloneLearnedList: View {
    let c: CloneSettings
    let edit: CloneEdit
    @Binding var sure: CloneSure?
    private var all: [CloneLearned] { c.learned.filter { !edit.on("learned:" + $0.id, false) } }

    var body: some View {
        CloneSmall(text: L("cset.learnedNote"))
        if all.isEmpty { CloneNothing(text: L("cset.learnedNone")) } else {
            CloneGroup {
                ForEach(all) { l in
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(l.question).font(.system(size: 14, weight: .semibold))
                            Text(l.answer).font(.system(size: 13)).lineSpacing(2).foregroundStyle(Color.csBody)
                        }
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        CloneDelete(of: l.question) {
                            sure = .delete(.init(title: L("cset.learnedQ"), message: L("cset.learnedQNote %@", l.question), yes: L("cset.delete")) {
                                edit.set("learned:" + l.id, ["learned_id": l.id], shown: true, type: "clone.learned.delete")
                            })
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    CloneSaid(edit: edit, key: "learned:" + l.id)
                    if l.id != all.last?.id { CloneLineSplit() }
                }
            }
        }
    }
}

// ------------------------------------------------------------------ “Send a message to everyone who came”

struct CloneTellPage: View {
    let c: CloneSettings
    let owner: String
    let edit: CloneEdit
    /// Online: it only goes out then.
    let on: Bool
    let offline: Bool
    @State private var to = "all"
    @State private var text = ""
    /// Written out by the clone, to be looked over; nil: not asked for yet.
    @State private var better: String?
    @State private var busy = false
    @State private var sent: Int?
    @FocusState private var writing: Bool
    @FocusState private var looking: Bool

    private var many: Int { c.reach[to] ?? 0 }
    private func name(_ t: String) -> String { L(t == "app" ? "cset.toApp" : t == "web" ? "cset.toWeb" : "cset.toAll") }
    private var blank: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var off: Bool { offline || !on || many == 0 }

    var body: some View {
        CloneSmall(text: L("cset.tellNote"))
        if !on, !offline { CloneSmall(text: L("cset.err.offline")) }
        CloneGroup {
            SetRow(title: L("cset.tellTo")) {
                SetMenu(title: L("cset.tellTo"), picked: name(to), fill: .csInset) {
                    Picker(L("cset.tellTo"), selection: $to) { ForEach(["all", "app", "web"], id: \.self) { Text(name($0)).tag($0) } }.pickerStyle(.inline).labelsHidden()
                }
                Text(L("cset.persons %lld", many)).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize()
            }
            CloneLineSplit()
            VStack(alignment: .leading, spacing: 10) {
                CloneBox(text: $text, label: L("cset.tell"), hint: L("cset.tellHint"), least: 64, most: 500, focused: $writing)
                if better == nil, sent == nil {
                    Button { look() } label: {
                        HStack(spacing: 6) {
                            if busy { Spinner(size: .mini) }
                            Text(L(busy ? "cset.tellWriting" : "cset.tellLook"))
                        }
                    }
                    .buttonStyle(PillStyle(kind: off || blank ? .disabled : .primary, height: 36, font: 14, hPad: 20)).fixedSize().disabled(off || blank || busy)
                }
            }
            .padding(16)
            if let b = better, sent == nil {
                CloneLineSplit()
                VStack(alignment: .leading, spacing: 10) {
                    Text(L("cset.tellSays")).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csSecondary)
                    CloneBox(text: Binding(get: { b }, set: { better = $0 }), label: L("cset.tellSays"), least: 40, most: 500, focused: $looking)
                    FlowLayout(spacing: 8) {
                        Button(L("cset.tellSend %lld", many)) { send(b) }.buttonStyle(PillStyle(kind: off || busy ? .disabled : .primary, height: 36, font: 14, hPad: 20)).fixedSize().disabled(off || busy)
                        Button(L("cset.tellAgain")) { look() }.buttonStyle(PillStyle(kind: .gray, height: 36, font: 14)).fixedSize().disabled(busy)
                        if busy { Spinner(size: .mini) }
                    }
                }
                .padding(16).transition(Motion.appear)
            }
            if let n = sent {
                CloneLineSplit()
                Text(L("cset.tellSent %lld", n)).font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.csOkFg).fixedSize(horizontal: false, vertical: true).padding(16)
            }
            if let p = edit.problem, p.at == "tell" { Text(p.text).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.csRedText).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 16).padding(.bottom, 14) }
        }
        .onChange(of: text) { _, _ in if !busy { better = nil; sent = nil } }
        .onChange(of: to) { _, _ in sent = nil }
        .onAppear {
            if Arg.value("-CouchShipClone")?.hasPrefix("tell") == true { text = L("cset.tellExample") }
            DispatchQueue.main.async {
                if Arg.value("-CouchShipClone") == "tellLooked" { better = L("cset.tellExample") }
                if Arg.value("-CouchShipClone") == "tellSent" { sent = many }
            }
        }
    }

    /// Put into its own words, which takes it up to a minute; nothing is sent.
    private func look() {
        guard !busy else { return }
        busy = true
        edit.set("tell", ["text": text, "to": to], type: "clone.broadcast.preview", timeout: 120) { r in
            withAnimation(Motion.move) {
                busy = false
                if r.ok { better = r.whole["rewritten"] as? String ?? text }
            }
        }
    }
    private func send(_ t: String) {
        guard !busy else { return }
        busy = true
        edit.set("tell", ["text": t, "to": to], type: "clone.broadcast.send", timeout: 60) { r in
            withAnimation(Motion.move) {
                busy = false
                if r.ok { sent = r.whole["recipients"] as? Int ?? many; better = nil }
            }
        }
    }
}

// ------------------------------------------------------------------ “What your clone did”

/// “Activity”, only what the clone did, by day.
struct CloneLogList: View {
    let store: StateStore

    static func days(_ items: [LogItem]) -> [(String, [LogItem])] {
        var out: [(String, [LogItem])] = []
        for i in items where i.kind == "clone" {
            let d = i.at.map(Fmt.day) ?? "—"
            if out.last?.0 == d { out[out.count - 1].1.append(i) } else { out.append((d, [i])) }
        }
        return out
    }

    var body: some View {
        // Asked for by itself: of all the records only the newest 300 come, and none of them may be the clone's.
        let m = store.ui.main, here = m["page"].string == "log" && m["only"].string == "clone", kept = Prefs(store.ui.settings).retentionDays != 0, days = Self.days(LogData(here ? m : .null).items)
        Group {
            CloneSmall(text: L("cset.logNote"))
            if here, days.isEmpty { CloneNothing(text: L(kept ? "cset.logNone" : "cset.logOff")) }
            ForEach(days, id: \.0) { d, items in
                CloneGroup(title: d) {
                    ForEach(items) { i in
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(i.at.map(TimeText.column) ?? "").font(.system(size: 12)).foregroundStyle(Color.csSecondary).lineLimit(1).fixedSize().frame(width: 66, alignment: .leading)
                            Text(i.text ?? "").font(.system(size: 14)).lineSpacing(2).fixedSize(horizontal: false, vertical: true).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 10)
                        if i.id != items.last?.id { CloneLineSplit() }
                    }
                }
            }
        }
        .task(id: MainRefresh.shared.tick) { store.act(["type": "requestLog", "only": "clone"]) }
    }
}
