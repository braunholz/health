import SwiftUI

// A week of the season plan: summary, the engine's notes, the seven days, and the inputs for this week
// (easy week, hours, block days; move or skip a session). Every change re-runs the engine and shows its note.

struct PlanWeekSheet: View {
    let week: SeasonWeek
    @EnvironmentObject var store: DataStore
    @Environment(\.dismiss) private var dismiss
    @State private var detail: SeasonWeekDetail?
    @State private var loaded = false
    @State private var busy = false
    @State private var saved = false
    @State private var blockTarget: BlockTarget?
    @State private var chat: CoachChatRequest?
    @State private var sessionDay: SeasonDay?
    @State private var extraDay: SeasonDay?
    @ObservedObject private var fb = FeedbackStore.shared
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var badge: CGFloat = 32

    private var live: SeasonWeek { detail?.week ?? store.coach?.season?.weeks.first { $0.monday == week.monday } ?? week }
    private var inputs: SeasonInputs { store.coach?.season?.inputs ?? SeasonInputs() }
    private var isEasy: Bool { inputs.easyWeeks.contains(week.monday) }
    private var weekHours: Double? { inputs.hoursWeeks.first { $0.monday == week.monday }?.hours }
    private var canEase: Bool { !["taper", "race"].contains(live.weekType) && live.weekType != "break" }
    private var today: String { Fmt.isoDay(Date()) }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    summary
                }
                if !live.notes.isEmpty {
                    PlanNoteList(title: saved ? "Plan updated" : "Notes", notes: live.notes)
                } else if saved {
                    PlanNoteList(title: "Plan updated", notes: ["Saved. The plan has no further changes for this week."])
                }
                Section("Days") {
                    if let days = detail?.days, !days.isEmpty {
                        ForEach(days) { day in dayRow(day, days: days) }
                    } else if loaded {
                        Text("The days of this week are not available with this coach engine.")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else {
                        HStack { ProgressView(); Text("Loading…").font(.footnote).foregroundStyle(.secondary) }
                    }
                }
                Section {
                    if canEase {
                        Toggle("Easy week", isOn: Binding(get: { isEasy }, set: { on in
                            apply { await FeedbackStore.shared.setWeekEasy(monday: week.monday, on: on, store: store) }
                        }))
                    }
                    if let h = weekHours {
                        Stepper(value: Binding(get: { h }, set: { v in
                            apply { await FeedbackStore.shared.setHours(monday: week.monday, hours: v, store: store) }
                        }), in: 0...40, step: 0.5) {
                            HStack { Text("Hours"); Spacer(); Text(SeasonFmt.hoursField(h)).monospacedDigit().foregroundStyle(.secondary) }
                        }
                        .accessibilityValue(SeasonFmt.hoursField(h))
                        Button("Use the automatic hours") {
                            apply { await FeedbackStore.shared.setHours(monday: week.monday, hours: nil, store: store) }
                        }
                    } else {
                        Button("Set hours for this week") {
                            apply { await FeedbackStore.shared.setHours(monday: week.monday, hours: max(1, (live.plannedHours ?? 6).rounded()), store: store) }
                        }
                    }
                    Button("Block days in this week") {
                        blockTarget = BlockTarget(block: nil, from: max(week.mondayDate ?? Date(), Date()), to: Fmt.localDate(week.sunday))
                    }
                } header: { Text("Adjust this week") }
            }
            .listStyle(.insetGrouped)
            .disabled(busy)
            .navigationTitle("Week of \(week.label)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { await reload() }
            .coachComposer(context: CoachChatContext(tab: "plan", week: week.monday), request: $chat)
            .sheet(item: $sessionDay) { d in
                if let cs = (d.sess ?? d.planned)?.engine?.value, let m = store.coach {     // B112: a done or past day opens its planned session
                    SessionDetailSheet(session: cs, date: d.date, label: d.label, model: m).environmentObject(store)
                }
            }
            .sheet(item: $extraDay) { d in
                if let x = d.extra?.full?.value {
                    NavigationStack {
                        ScrollView { ExtraSessionView(extra: x).padding() }
                            .navigationTitle(x.name)
                            .navigationBarTitleDisplayMode(.inline)
                            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { extraDay = nil } } }
                    }
                    .presentationDetents([.medium, .large])
                }
            }
            .sheet(item: $blockTarget, onDismiss: { Task { await reload() } }) { t in
                BlockEditor(target: t).environmentObject(store)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    // MARK: Summary

    private var phaseColor: Color { PhaseStyle.color(phase: live.phase, weekType: live.weekType) }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Eyebrow(live.phaseLabel ?? L("Week"))
                Spacer()
                if week.current { PlanTag(text: "This week") }
            }
            Text(live.typeLabel ?? live.word).font(.title3.weight(.bold)).fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 20) { stats }
                VStack(alignment: .leading, spacing: 8) { stats }
            }
            if let p = live.plannedTss, let t = live.targetTss, t > 0 {
                let full = max(p, t)
                LoadBar(planned: p / full, target: t / full, color: phaseColor)
            }
            if store.coach?.showsSportIcons == true, let split = sportSplit {
                Text(split).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
            }
            if let r = live.reason, !r.isEmpty {
                Text(r).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if let r = live.races.first {
                Label { Text(verbatim: "\(r.name)\(r.weekday.map { " · \($0)" } ?? "")") } icon: { Image(systemName: "flag.checkered") }
                    .font(.footnote.weight(.semibold)).foregroundStyle(Palette.tintText)
            }
        }
        .padding(.leading, 12)
        .leadingRule(phaseColor, inset: 2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([live.typeLabel ?? live.word, live.phaseLabel, week.current ? L("This week") : nil, summaryLine,
                             live.reason, live.races.first.map { "\(L("Race")): \($0.name)" }]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ". "))
    }

    @ViewBuilder
    private var stats: some View {
        stat(L("Hours"), live.hoursText, nil)
        if let p = live.plannedTss {
            stat(L("Load"), "\(Int(p.rounded()))", live.targetTss.map { String(format: L("of %@ TSS"), "\(Int($0.rounded()))") }.map { Terms.t($0) } ?? Terms.t("TSS"))
        }
        if !live.keySessions.isEmpty {
            stat(L("Key sessions"), "\(live.keySessions.filter(\.done).count)/\(live.keySessions.count)", L("done"))
        }
    }

    private func stat(_ title: String, _ value: String, _ unit: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Eyebrow(title)
            ValueUnit(value: value, unit: unit, valueFont: .title3.weight(.bold))
        }
    }

    private var sportSplit: String? {
        if let h = live.hoursBySport { return SportHours.text(h) }
        if let m = detail?.sportMinutes { return SportHours.text(bike: m.bike, run: m.run) }
        return nil
    }

    private var summaryLine: String {
        var p = [live.hoursText]
        if let t = live.plannedTss { p.append(Terms.t("\(Int(t.rounded())) of \(live.targetTss.map { String(Int($0.rounded())) } ?? "–") TSS")) }
        if !live.keySessions.isEmpty { p.append("\(live.keySessions.count) key") }
        if store.coach?.showsSportIcons == true, let t = sportSplit { p.append(t) }
        return p.joined(separator: " · ")
    }

    // MARK: A day

    /// B112: on a done or past day, the session that was planned that morning; a tap opens it in full.
    @ViewBuilder
    private func plannedLink(_ day: SeasonDay, _ line: String) -> some View {
        if let p = day.planned, (p.minutes ?? 0) > 0, p.engine != nil, store.coach != nil {
            Button { sessionDay = day } label: {
                HStack(spacing: 6) {
                    Text(line).fixedSize(horizontal: false, vertical: true)
                    Image(systemName: "chevron.right").font(.caption2.weight(.bold))
                }
            }
            .buttonStyle(InlineActionStyle())
            .accessibilityHint(Text("Opens the planned session"))
        } else {
            Text(line).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func dayRow(_ day: SeasonDay, days: [SeasonDay]) -> some View {
        let skipped = inputs.skips.contains(day.date)
        let movedHere = inputs.moves.first { $0.to == day.date }
        let editable = !day.isPast && day.done.isEmpty
        let zi = day.sess.flatMap { $0.engine?.value.zi ?? zoneIndex($0.zone) } ?? -1
        let rule: Color? = day.sess?.kind != nil && zi >= 0 ? Palette.sessionZone(zi) : nil
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(day.weekday).font(.subheadline.weight(.semibold))
                    .foregroundStyle(day.isToday ? Palette.tintText : Color.primary)
                Text(Fmt.localDate(day.date).map { $0.formatted(.dateTime.day().month(.abbreviated)) } ?? day.date)
                    .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                if day.isToday { Text("Today").font(.caption2.weight(.bold)).foregroundStyle(Palette.tintText) }
            }
            .frame(minWidth: 44, alignment: .leading)
            if !typeSize.isAccessibilitySize {
                SessionBadge(kind: day.sess?.kind ?? (day.done.isEmpty ? nil : "bike"), zone: zi, done: !day.done.isEmpty, size: badge)
            }
            VStack(alignment: .leading, spacing: 4) {
                if let s = day.sess {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if store.coach?.showsSportIcons == true && typeSize.isAccessibilitySize {
                            SportGlyph(kind: s.kind).font(.footnote).foregroundStyle(.secondary)
                        }
                        Text(s.name).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        if s.key { KeySessionTag(compact: true) }
                    }
                    HStack(spacing: 6) {
                        if let d = s.dur { Text(Fmt.spokenDuration(d)).font(.footnote.weight(.semibold)).monospacedDigit() }
                        if let t = s.tss { Text(Terms.t("TSS \(t)")).font(.footnote).foregroundStyle(.secondary).monospacedDigit() }
                        if let z = s.zone, !z.isEmpty, (s.minutes ?? 0) > 0 { Text(z).font(.footnote).foregroundStyle(.secondary) }
                    }
                    if s.brickRun != nil { BrickLine(session: s) }
                    if let t = s.targets { Text(t).font(.footnote).foregroundStyle(.secondary).monospacedDigit() }
                    if !day.isPast, (s.minutes ?? 0) > 0, s.engine != nil, store.coach != nil {
                        Button { sessionDay = day } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "chart.bar.xaxis")
                                Text("Session details")
                                Image(systemName: "chevron.right").font(.caption2.weight(.bold))
                            }
                        }
                        .buttonStyle(InlineActionStyle())
                        .padding(.top, 2)
                        .accessibilityHint(Text("Opens the session with its workout profile"))
                    }
                } else if let off = day.off {
                    Text(off).font(.subheadline).foregroundStyle(.secondary)
                } else {
                    Text(day.done.isEmpty ? "Rest" : "Done").font(.subheadline).foregroundStyle(.secondary)
                    if let line = day.plannedLine { plannedLink(day, line) }
                }
                if day.sess != nil, let off = day.off { Text(off).font(.footnote).foregroundStyle(.secondary) }
                ForEach(Array(day.done.enumerated()), id: \.offset) { _, d in
                    Label { Text("Done: \(d.name)\(d.dur.map { " · \($0)" } ?? "")") } icon: { Image(systemName: "checkmark.circle.fill") }
                        .font(.footnote.weight(.semibold)).foregroundStyle(Palette.levelText("g"))
                }
                if let e = day.extra, !e.name.isEmpty {
                    Text("+ \(e.name)\(e.minutes.map { " · \($0) min" } ?? "")").font(.footnote).foregroundStyle(.secondary)
                    if !day.isPast, e.full != nil {
                        Button { extraDay = day } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "list.bullet")
                                Text("Session details")
                                Image(systemName: "chevron.right").font(.caption2.weight(.bold))
                            }
                        }
                        .buttonStyle(InlineActionStyle())
                        .accessibilityHint(Text("Opens the exercises of \(e.name)"))
                    }
                }
                if let a = day.adj, !a.isEmpty { Text(a).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
                if day.date == promptDate(days), let run = unratedRun(day), let id = run.id {
                    RPEPrompt(activity: id, date: day.date, isRun: true) {
                        chat = CoachChatRequest(context: CoachChatContext(tab: "plan", week: week.monday, date: day.date), prefill: "\(run.name) felt ")
                    }
                    .padding(.top, 4)
                } else if day.date == promptDate(days), let first = day.done.first {
                    SessionFeelPrompt(sessionName: first.name, date: day.date, activity: activityID(on: day.date)) { text in
                        chat = CoachChatRequest(context: CoachChatContext(tab: "plan", week: week.monday, date: day.date), prefill: text)
                    }
                    .padding(.top, 4)
                }
            }
            Spacer(minLength: 0)
            if editable { dayMenu(day, days: days, skipped: skipped, movedHere: movedHere) }
        }
        .padding(.vertical, 2)
        .padding(.leading, 10)
        .leadingRule(rule)
        .listRowBackground(day.isToday ? Palette.accentWash : nil)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder
    private func dayMenu(_ day: SeasonDay, days: [SeasonDay], skipped: Bool, movedHere: SeasonMove?) -> some View {
        let targets = days.filter { $0.date != day.date && !$0.isPast && $0.done.isEmpty }
        if skipped || day.sess != nil || movedHere != nil {
            Menu {
                if skipped {
                    Button("Restore session") { apply { await FeedbackStore.shared.setSkip(date: day.date, on: false, store: store) } }
                } else if day.sess != nil {
                    Menu("Move to") {
                        ForEach(targets) { t in
                            Button(t.label) { apply { await FeedbackStore.shared.moveSession(from: day.date, to: t.date, store: store) } }
                        }
                    }
                    Button("Skip session", role: .destructive) { apply { await FeedbackStore.shared.setSkip(date: day.date, on: true, store: store) } }
                }
                if let m = movedHere {
                    Button("Undo move") { apply { await FeedbackStore.shared.clearMove(id: m.id, store: store) } }
                }
            } label: {
                Image(systemName: "ellipsis.circle").font(.title3).foregroundStyle(Palette.tint)
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("Change \(day.label)")
        }
    }

    /// The newest past day of the last 7 days with a finished session and no feedback yet (one prompt per week sheet).
    private func promptDate(_ days: [SeasonDay]) -> String? {
        let cutoff = Fmt.isoDay(Calendar.current.date(byAdding: .day, value: -7, to: Date()) ?? Date())
        return days.last {
            $0.isPast && !$0.done.isEmpty && $0.date >= cutoff
                && (unratedRun($0) != nil
                    || ($0.done.first?.askFeel != true && SessionFeelPrompt.isDue(date: $0.date, activity: activityID(on: $0.date), fb: fb)))
        }?.date
    }

    /// B117: the day's first run of 20 min or more without a rating (asked for itself, whatever the day's feel).
    private func unratedRun(_ day: SeasonDay) -> SeasonDone? {
        day.done.first { d in d.askFeel == true && d.id.map { fb.rating(for: $0) == nil } == true }
    }

    /// The ride's id when the Coach model knows that day (current week), so the answer becomes its RPE.
    private func activityID(on date: String) -> Int? {
        store.coach?.plan.days.first { $0.date == date }?.done.first?.id
    }

    // MARK: Saving

    private func reload() async {
        detail = await store.seasonWeek(monday: week.monday)
        loaded = true
    }

    /// Writes the entry (the store re-runs the engine), reloads the week and shows the engine's notes.
    private func apply(_ work: @escaping () async -> Void) {
        busy = true
        Task {
            await work()
            await reload()
            saved = true
            busy = false
        }
    }
}

/// A brick in the week list: the ride and the run after it, in one line each.
struct BrickLine: View {
    let session: SeasonSession
    var body: some View {
        let run = session.brickRun ?? 0
        VStack(alignment: .leading, spacing: 1) {
            Label { Text("Part 1: ride") + Text(" \u{00B7} " + RunFmt.minutes(Double(max(0, (session.minutes ?? 0) - run)))) } icon: { Image(systemName: "bicycle") }
            Label { Text("Part 2: brick run") + Text(" \u{00B7} \(run) min" + (RunFmt.range(session.brickPace).map { " \u{00B7} " + $0 } ?? "")) } icon: { Image(systemName: "figure.run") }
        }
        .font(.footnote).foregroundStyle(.secondary).monospacedDigit()
        .accessibilityElement(children: .combine)
    }
}

enum SportHours {
    /// "Bike 5 h 10 · Run 2 h 20"; nil when both are 0
    static func text(bike: Int, run: Int) -> String? {
        let parts = [bike > 0 ? String(localized: "Bike") + " " + RunFmt.minutes(Double(bike)) : nil,
                     run > 0 ? String(localized: "Run") + " " + RunFmt.minutes(Double(run)) : nil].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }
    /// From a week's `hoursBySport` (hours → minutes)
    static func text(_ h: SportHoursSplit) -> String? { text(bike: Int((h.bike * 60).rounded()), run: Int((h.run * 60).rounded())) }
}
