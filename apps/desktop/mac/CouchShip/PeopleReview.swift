import SwiftUI

// Review (below a matter's page). Four outcomes, two buttons a row: "Accept" solid orange, "Accept what's done"
// light orange, "Have {name} check again" and "Send back" the faintest; when all is done only "Send back" and "Accept" remain. The explanation and the field for writing expand in place above the buttons
// (on the phone they pop up from the bottom). Open questions waiting for me are settled first (on the computer only "as {name} does it now" exists; other choices are made on the phone). After accepting, one
// light "Let Claude continue" button. The format sent out matches the phone (`ReviewView.items` in PeopleAskModel).

struct PeopleReview: View {
    enum Part { case decisions, bottom }
    let store: StateStore
    let m: AskMatter
    let t: AskText
    let part: Part
    /// `partial`, `reject` opened over the buttons.
    @State private var open: String?
    @State private var picked: Set<String> = []
    @State private var said = ""
    @State private var decided = false
    @State private var busy = false
    @State private var problem: String?
    @State private var note: String?

    private var name: String { t.nameOf(m.peer) }

    var body: some View {
        switch part {
        case .decisions: decisions
        case .bottom: bottom
        }
    }

    // ---- For you to decide

    @ViewBuilder private var decisions: some View {
        let r = ReviewView.of(m)
        if !r.decisions.isEmpty, m.state == "delivered" {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text(PT(decided ? "ask.review.decidedTitle" : "ask.review.decideTitle")).font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Text(PT("ask.review.nPlaces", ["n": r.decisions.count])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
                }
                .padding(.bottom, 4)
                ForEach(r.decisions) { d in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(d.text).font(.system(size: 14)).fixedSize(horizontal: false, vertical: true)
                        Text(decided ? d.chose : d.byClone ? PT("ask.review.kindClone", ["what": d.chose]) : PT("ask.review.kindDiffers", ["name": name]))
                            .font(.system(size: 12, weight: decided ? .regular : .semibold)).foregroundStyle(decided ? Color.csSecondary : Color.csOrangeText)
                    }
                    .padding(.vertical, 8)
                }
                if !decided {
                    Text(L("p.mac.decideOther")).font(.system(size: 12)).foregroundStyle(Color.csFaint).padding(.top, 2)
                }
            }
            .padding(14).cardBox(radius: 16)
        }
    }

    // ---- the buttons

    @ViewBuilder private var bottom: some View {
        let r = ReviewView.of(m)
        VStack(alignment: .leading, spacing: 8) {
            if let note { Text(note).font(.system(size: 12)).foregroundStyle(Color.csSecondary) }
            if let problem { Text(problem).font(.system(size: 12)).foregroundStyle(Color.csRedText) }
            if let o = open {
                if o == "partial" { partial } else if o == "take" { takeAsk(r) } else { reject }
            } else {
                switch r.bottom == "decideFirst" && decided ? (r.missing == 0 && r.doubt == 0 ? "two" : "four") : r.bottom {
                case "two":
                    HStack(spacing: 8) {
                        Button(PT("ask.review.reject")) { open = "reject" }.buttonStyle(PillStyle(kind: .white, height: 40, font: 15)).frame(maxWidth: .infinity)
                        Button(PT("ask.review.take")) { take(r) }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 15)).frame(maxWidth: .infinity).layoutPriority(1)
                    }
                    .disabled(busy)
                case "four":
                    VStack(spacing: 8) {
                        HStack(spacing: 8) {
                            Button(PT("ask.review.partial")) { open = "partial" }.buttonStyle(PillStyle(kind: .soft, height: 40, font: 15)).frame(maxWidth: .infinity)
                                .disabled(r.ok == 0)
                            Button(PT("ask.review.take")) { take(r) }.buttonStyle(PillStyle(kind: .primary, height: 40, font: 15)).frame(maxWidth: .infinity)
                        }
                        lower(r)
                    }
                    .disabled(busy)
                case "decideFirst":
                    VStack(alignment: .leading, spacing: 8) {
                        Text(PT("ask.review.leftN", ["name": name, "n": r.decisions.count])).font(.system(size: 13)).foregroundStyle(Color.csBody)
                        Button(PT("ask.review.allFirst", ["name": name])) { withAnimation(Motion.move) { decided = true } }
                            .buttonStyle(PillStyle(kind: .primary, height: 40, font: 15)).frame(maxWidth: .infinity)
                        lower(r)
                    }
                    .disabled(busy)
                case "after":
                    afterTaken
                default:
                    EmptyView()
                }
            }
        }
    }

    private func lower(_ r: ReviewView) -> some View {
        HStack(spacing: 8) {
            Button(ReviewView.evidenceLabel(name)) {
                if r.doubt == 0 { note = PT("ask.review.noDoubt") } else { review("needs_evidence") }
            }
            .buttonStyle(PillStyle(kind: r.doubt == 0 ? .disabled : .white, height: 40, font: 15)).frame(maxWidth: .infinity)
            Button(PT("ask.review.reject")) { open = "reject" }.buttonStyle(PillStyle(kind: .white, height: 40, font: 15)).frame(maxWidth: .infinity)
        }
    }

    /// "Accept": at once when all is done; else asked once more in place.
    private func take(_ r: ReviewView) {
        if r.takeAsk() == nil { review("accept") } else { withAnimation(Motion.move) { open = "take" } }
    }

    /// "1 item is not done, accept anyway?" "Accepting closes this for good. You can't undo it." with "Not now" and "Accept all".
    private func takeAsk(_ r: ReviewView) -> some View {
        let a = r.takeAsk()
        return VStack(alignment: .leading, spacing: 8) {
            Text(a?.title ?? "").font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            Text(a?.body ?? "").font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(PT("ask.review.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                Button(PT("ask.review.takeAll")) { review("accept") }.buttonStyle(PillStyle(kind: .primary, height: 36, font: 14)).disabled(busy)
            }
        }
        .accessibilityIdentifier("people.review.takeAsk")
    }

    /// "Accept the {N} that are done?": what is kept, what goes on as a matter of its own.
    private var partial: some View {
        let items = ReviewView.items(m, outcome: "accept_partial")
        let keep = items.filter { $0["verdict"] as? String == "ok" }.count
        let move = m.items.filter { i in items.contains { $0["item_id"] as? String == i.id && $0["verdict"] as? String == "moved" } }
        return VStack(alignment: .leading, spacing: 8) {
            Text(PT("ask.review.partAsk", ["n": keep])).font(.system(size: 15, weight: .semibold))
            Text(PT("ask.review.partAskBody", ["m": move.count, "name": name])).font(.system(size: 13)).foregroundStyle(Color.csSecondary)
            ForEach(move) { i in Text("· " + i.text).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true) }
            HStack(spacing: 8) {
                Button(PT("ask.review.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                Button(PT("ask.review.partYes", ["n": keep])) { review("accept_partial") }.buttonStyle(PillStyle(kind: .primary, height: 36, font: 14)).disabled(busy || move.isEmpty)
            }
        }
    }

    /// "Send back": which lines are not right (none ticked to start), why in my own words.
    private var reject: some View {
        let ready = !picked.isEmpty && !said.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return VStack(alignment: .leading, spacing: 8) {
            Text(PT("ask.review.reject")).font(.system(size: 15, weight: .semibold))
            Text(PT("ask.review.whichBad")).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            ForEach(Array(m.items.enumerated()), id: \.element.id) { k, i in
                Toggle(isOn: Binding(get: { picked.contains(i.id) }, set: { on in if on { picked.insert(i.id) } else { picked.remove(i.id) } })) {
                    Text("\(k + 1). " + i.text).font(.system(size: 13)).fixedSize(horizontal: false, vertical: true)
                }
                .toggleStyle(.checkbox)
            }
            Text(PT("ask.review.sayWhy", ["name": name])).font(.system(size: 12)).foregroundStyle(Color.csSecondary)
            TextField("", text: $said, axis: .vertical).lineLimit(2...6).modifier(ShortField())
            Text(PT("ask.review.ownWords")).font(.system(size: 12)).foregroundStyle(Color.csFaint).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(PT("ask.review.think")) { open = nil }.buttonStyle(PillStyle(kind: .white, height: 36, font: 14))
                Button(PT("ask.review.rejectTo", ["name": name])) { review("reject") }
                    .buttonStyle(PillStyle(kind: ready ? .primary : .disabled, height: 36, font: 14)).disabled(!ready || busy)
            }
        }
    }

    /// Taken: what they handed is not Claude's yet; "Let Claude continue" gives it to the window it was sent from, else a
    /// new task in its project (ask-review 3.1).
    private var afterTaken: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(PT("ask.review.notHanded", ["name": name])).font(.system(size: 13)).foregroundStyle(Color.csSecondary).fixedSize(horizontal: false, vertical: true)
            Button(PT("ask.review.continue")) {
                var a: [String: Any] = ["what": "continue_in_task"]
                if let task = m.task["origin_task_id"].string ?? m.links["origin_task_id"].string {
                    a["task_id"] = task
                } else {
                    a["new_task"] = true
                    if let p = m.project { a["project"] = p }
                }
                run(a)
            }
            .buttonStyle(PillStyle(kind: .soft, height: 40, font: 15)).frame(maxWidth: .infinity).disabled(busy)
        }
    }

    private func review(_ outcome: String) {
        busy = true
        Task {
            var a: [String: Any] = ["type": "people.ask.act", "what": "review", "ask_id": m.id, "peer": m.peer, "outcome": outcome,
                                    "items": ReviewView.items(m, outcome: outcome, picked: outcome == "reject" ? picked : [], said: said)]
            if outcome == "reject" { a["note"] = said.trimmingCharacters(in: .whitespacesAndNewlines) }
            let r = ReviewView.of(m)
            if decided, ["accept", "accept_partial"].contains(outcome) {
                a["decisions"] = r.decisions.map { ["decision_id": $0.id, "chose": $0.chose] }
            }
            let out = await PeopleCall.run(store, a)
            busy = false
            if out["ok"].bool == true {
                (problem, open, note) = (nil, nil, nil)
                // Send back: what I said goes to the chat too.
                if outcome == "reject" {
                    store.act(["type": "people.say", "peer": m.peer, "text": said, "ask_id": m.id, "client_id": UUID().uuidString])
                    said = ""
                }
            } else {
                problem = out["error"].string == "gone" ? PT("ask.notSentNow") : PT("ask.review.sendFailed")
            }
        }
    }

    private func run(_ a: [String: Any]) {
        busy = true
        Task {
            var x = a
            (x["type"], x["ask_id"], x["peer"], x["seen_version"]) = ("people.ask.run", m.id, m.peer, m.version)
            let r = await PeopleCall.run(store, x, timeout: 40)
            busy = false
            problem = r["ok"].bool == true ? nil : PT("ask.in.runFailed")
        }
    }
}
