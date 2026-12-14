import SwiftUI

// Plan tab (B59): the season at a glance (weeks grouped by month), one tap to a week's days and inputs.
// Everything comes from model.season; an older engine without it shows an empty state.

struct PlanView: View {
    @EnvironmentObject var store: DataStore
    @State private var weekSheet: SeasonWeek?
    @State private var showInputs = false
    @State private var chat: CoachChatRequest?
    /// B85: planned hours per sport of each week ("Bike 5 h · Run 2 h"), filled in one week at a time outside cycling mode
    @State private var splits: [String: String] = [:]

    private var splitKey: String { "\(store.coach?.sportMode ?? "cycling")|\(store.coach?.generated ?? "")" }

    private func loadSplits() async {
        splits = [:]
        guard let model = store.coach, model.showsSportIcons, let weeks = model.season?.weeks else { return }
        for w in weeks {
            if Task.isCancelled { return }
            if let h = w.hoursBySport { splits[w.monday] = SportHours.text(h) ?? ""; continue }     // engine 23+: no per-week call
            guard let d = await store.seasonWeek(monday: w.monday) else { continue }
            let m = d.sportMinutes
            splits[w.monday] = SportHours.text(bike: m.bike, run: m.run) ?? ""
        }
    }

    var body: some View {
        Group {
            if let model = store.coach {
                if let season = model.season, !season.weeks.isEmpty {
                    overview(season)
                } else {
                    MessageStateView(symbol: "calendar",
                                     title: "No season plan yet",
                                     message: "The season plan needs a newer coach engine. It arrives with the next data update; pull down to refresh on the Coach tab.",
                                     actionTitle: "Try again", action: { Task { await store.refresh() } })
                }
            } else if store.isLoading || (store.coachError == nil && store.error == nil && !store.hasData) {
                LoadingStateView(text: "Building your plan…")
            } else {
                MessageStateView(symbol: "calendar", title: "No coaching data yet",
                                 message: store.coachError ?? store.error ?? "Pull down to refresh after the next export.",
                                 actionTitle: "Try again", action: { Task { await store.refresh() } },
                                 illustration: store.coachError == nil && store.error == nil ? .empty : .sync)
            }
        }
        .background(Palette.background)
        .navigationTitle("Plan")
        .toolbar {
            if store.coach?.season?.weeks.isEmpty == false {
                ToolbarItem(placement: .navigationBarLeading) {
                    Button("Adjust") { showInputs = true }
                        .accessibilityLabel("Adjust the plan: time off, hours, long ride day")
                }
            }
        }
        .sheet(item: $weekSheet) { week in
            PlanWeekSheet(week: week).environmentObject(store)
        }
        .sheet(isPresented: $showInputs) {
            PlanInputsSheet().environmentObject(store)
        }
        .coachComposer(context: CoachChatContext(tab: "plan"), request: $chat)
        .task(id: splitKey) { await loadSplits() }
    }

    private func overview(_ season: SeasonModel) -> some View {
        let scale = season.weeks.map { max($0.plannedTss ?? 0, $0.targetTss ?? 0) }.max() ?? 0
        let showSport = store.coach?.showsSportIcons == true
        return ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                SeasonHeroCard(season: season, columns: timelineColumns(season)) { monday in
                    weekSheet = season.weeks.first { $0.monday == monday }
                }
                ForEach(Array(season.groups.enumerated()), id: \.offset) { _, group in
                    VStack(alignment: .leading, spacing: 8) {
                        if !group.label.isEmpty {
                            Eyebrow(group.label).padding(.horizontal, 4).accessibilityAddTraits(.isHeader)
                        }
                        ListCard {
                            ForEach(Array(group.weeks.enumerated()), id: \.element.id) { i, week in
                                if i > 0 { Divider().padding(.leading, 16) }
                                Button { weekSheet = week } label: {
                                    PlanWeekRow(week: week, sportMode: showSport ? store.coach?.sportMode : nil,
                                                split: splits[week.monday], scale: scale)
                                }
                                .buttonStyle(.plain)
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel([week.spoken, showSport ? splits[week.monday] : nil]
                                    .compactMap { $0 }.joined(separator: ", "))
                                .accessibilityHint("Shows the days of this week")
                                .accessibilityAddTraits(week.current ? [.isButton, .isSelected] : .isButton)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, 24)
        }
        .refreshable { await store.refresh() }
    }

    /// Up to four finished weeks (actual load from the Coach model), then the season's weeks (planned load by phase).
    private func timelineColumns(_ season: SeasonModel) -> [SeasonTimeline.Column] {
        let first = season.weeks.first?.monday ?? ""
        let history = (store.coach?.weeks ?? []).filter { !$0.partial && $0.mon < first }.sorted { $0.mon < $1.mon }.suffix(4)
        var out = history.map { SeasonTimeline.Column(monday: $0.mon, done: $0.tss, past: true) }
        for w in season.weeks {
            let done = w.current ? (store.coach?.weeks.first { $0.mon == w.monday }?.tss ?? store.coach?.glance?.week?.done) : nil
            out.append(SeasonTimeline.Column(monday: w.monday, planned: w.plannedTss, done: done, phase: w.phase,
                                             weekType: w.weekType, current: w.current, race: !w.races.isEmpty))
        }
        return out
    }
}

// MARK: - Season card: goal, timeline, phase legend

private struct SeasonHeroCard: View {
    let season: SeasonModel
    let columns: [SeasonTimeline.Column]
    var onWeek: (String) -> Void

    private struct Phase: Identifiable { let key: String; let label: String; var id: String { key } }
    private struct Run { let label: String; let from: String; var to: String }

    /// Phases in the order they come up.
    private var phases: [Phase] {
        var seen = Set<String>(), out: [Phase] = []
        for w in season.weeks {
            guard let p = w.phase, let l = w.phaseLabel, !seen.contains(p) else { continue }
            seen.insert(p); out.append(Phase(key: p, label: l))
        }
        return out
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Eyebrow(season.race?.name.isEmpty == false ? L("Goal race") : L("Season"))
                    Text(season.headline).font(.title3.weight(.bold)).fixedSize(horizontal: false, vertical: true)
                    if let sub = season.subheadline {
                        Text(sub).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                if columns.count >= 2 {
                    SeasonTimeline(columns: columns, onWeek: onWeek)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(timelineSpoken)
                    legend
                }
                if let note = season.topNote {
                    Text(note).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var legend: some View {
        FlowLayout(spacing: 12) {
            if columns.contains(where: { $0.past || $0.done != nil }) { item(Tokens.Colors.secondary, L("Completed")) }
            ForEach(phases) { p in item(PhaseStyle.color(phase: p.key), p.label) }
            if columns.contains(where: \.race) {
                HStack(spacing: 4) {
                    Image(systemName: "flag.fill").font(.caption2).foregroundStyle(Palette.accent)
                    Text(verbatim: L("Race")).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private func item(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle.bar.fill(color).frame(width: 10, height: 10)
            Text(verbatim: text).font(.caption).foregroundStyle(.secondary)
        }
    }

    /// "Season timeline. Base 15 Dec – 11 Jan. Build 12 Jan – 22 Feb. Race: Rad am Ring, A race"
    private var timelineSpoken: String {
        var runs: [Run] = []
        for w in season.weeks {
            let l = w.phaseLabel ?? w.word
            if let last = runs.last, last.label == l { runs[runs.count - 1].to = w.sunday } else { runs.append(Run(label: l, from: w.monday, to: w.sunday)) }
        }
        var parts = [L("Season timeline")]
        parts += runs.map { "\($0.label) \(SeasonFmt.range($0.from, $0.to))" }
        parts += season.weeks.flatMap(\.races).map { "\(L("Race")): \($0.name)\($0.label.map { ", \($0)" } ?? "")" }
        return parts.joined(separator: ". ")
    }
}

/// Weekly load as columns: finished weeks in the ink colour, planned weeks in their phase colour (this week: planned
/// lighter, done so far on top), a phase band underneath, month labels, race flags. Tap a planned week to open it.
struct SeasonTimeline: View {
    struct Column: Identifiable {
        let monday: String
        var planned: Double? = nil
        var done: Double? = nil
        var phase: String? = nil
        var weekType: String? = nil
        var past = false
        var current = false
        var race = false
        var id: String { monday }
    }
    let columns: [Column]
    var onWeek: (String) -> Void = { _ in }

    @ScaledMetric(relativeTo: .body) private var barHeight: CGFloat = 64

    private var scale: Double { max(1, columns.map { max($0.planned ?? 0, $0.done ?? 0) }.max() ?? 1) }

    /// Short month name on the first column of each month.
    private func month(_ i: Int) -> String? {
        guard let d = Fmt.localDate(columns[i].monday) else { return nil }
        if i > 0, let p = Fmt.localDate(columns[i - 1].monday),
           Calendar.current.component(.month, from: p) == Calendar.current.component(.month, from: d) { return nil }
        return d.formatted(.dateTime.month(.abbreviated))
    }

    var body: some View {
        let s = scale
        let h = min(barHeight, 96)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(columns) { c in
                    if c.past {
                        column(c, scale: s, height: h)
                    } else {
                        Button { onWeek(c.monday) } label: { column(c, scale: s, height: h) }
                            .buttonStyle(.plain)
                    }
                }
            }
            HStack(spacing: 2) {
                ForEach(columns) { c in
                    RoundedRectangle.bar
                        .fill(c.past ? Palette.track : PhaseStyle.color(phase: c.phase, weekType: c.weekType))
                        .frame(maxWidth: .infinity)
                        .frame(height: 5)
                }
            }
            HStack(spacing: 2) {
                ForEach(Array(columns.enumerated()), id: \.element.id) { i, _ in
                    Color.clear
                        .frame(maxWidth: .infinity)
                        .frame(height: 14)
                        .overlay(alignment: .leading) {
                            if let m = month(i) {
                                Text(verbatim: m).font(.caption2).foregroundStyle(.secondary).fixedSize()
                            }
                        }
                }
            }
        }
    }

    private func column(_ c: Column, scale: Double, height: CGFloat) -> some View {
        let plannedH = CGFloat((c.planned ?? 0) / scale) * height
        let doneH = CGFloat((c.done ?? 0) / scale) * height
        let color = PhaseStyle.color(phase: c.phase, weekType: c.weekType)
        return VStack(spacing: 2) {
            Image(systemName: "flag.fill")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(Palette.accent)
                .opacity(c.race ? 1 : 0)
                .frame(height: 12)
            ZStack(alignment: .bottom) {
                Color.clear
                if c.past {
                    RoundedRectangle.bar.fill(Tokens.Colors.secondary).frame(height: max(2, doneH))
                } else {
                    RoundedRectangle.bar.fill(color.opacity(c.done != nil ? 0.45 : 1)).frame(height: max(2, plannedH))
                    if c.done != nil, doneH > 0 {
                        RoundedRectangle.bar.fill(Tokens.Colors.secondary).frame(height: min(height, doneH)).padding(.horizontal, 2)
                    }
                }
            }
            .frame(height: height)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 2)
        .background(c.current ? Palette.accentWash : Color.clear, in: RoundedRectangle.tag)
        .contentShape(Rectangle())
    }
}

// MARK: - One week

private struct PlanWeekRow: View {
    let week: SeasonWeek
    var sportMode: String? = nil      // nil = cycling mode: no sport icons (as before)
    var split: String? = nil
    var scale: Double = 0             // largest planned or target load of the season: bars compare across weeks

    @Environment(\.dynamicTypeSize) private var typeSize
    private var stacked: Bool { typeSize.isAccessibilitySize }

    private var title: String {
        guard let p = week.phaseLabel, !p.isEmpty, p.caseInsensitiveCompare(week.word) != .orderedSame else { return week.word }
        return "\(p) · \(week.word)"
    }

    private var phaseColor: Color { PhaseStyle.color(phase: week.phase, weekType: week.weekType) }

    var body: some View {
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                             : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        HStack(alignment: .center, spacing: 8) {
            layout {
                dateColumn
                details
            }
            ChevronMark()
        }
        .padding(.vertical, 12)
        .padding(.leading, 16)
        .padding(.trailing, 14)
        .leadingRule(phaseColor, inset: 10)
        .background(week.current ? Palette.accentWash : Color.clear)
        .contentShape(Rectangle())
    }

    private var dateColumn: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(week.label).font(.subheadline.weight(.semibold)).monospacedDigit()
            if week.current { Text("Now").font(.caption2.weight(.bold)).foregroundStyle(Palette.tintText) }
        }
        .frame(minWidth: 52, alignment: .leading)
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(title).font(.subheadline.weight(.semibold)).lineLimit(2)
                if week.adjusted.blockedDays > 0 || week.isBreak { PlanTag(text: week.isBreak ? "Off" : "Blocked") }
                if let mode = sportMode {
                    HStack(spacing: 2) { ForEach(week.sports(mode: mode), id: \.self) { SportGlyph(kind: $0) } }
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                VStack(alignment: .trailing, spacing: 1) {
                    Text(week.hoursText).font(.subheadline.weight(.semibold)).monospacedDigit()
                    if sportMode != nil, let split, !split.isEmpty {
                        Text(split).font(.caption2).monospacedDigit().foregroundStyle(.secondary)
                            .lineLimit(2).multilineTextAlignment(.trailing)
                    }
                }
            }
            if let r = week.races.first {
                Label { Text(verbatim: r.name) } icon: { Image(systemName: "flag.checkered") }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.tintText)
            }
            if !week.keySessions.isEmpty {
                FlowLayout(spacing: 4) {
                    ForEach(Array(week.keySessions.enumerated()), id: \.offset) { _, k in
                        SessionPill(text: [k.weekday, k.name].compactMap { $0 }.joined(separator: " "), key: true, done: k.done)
                    }
                }
            }
            if scale > 0, let p = week.plannedTss {
                LoadBar(planned: p / scale, target: week.targetTss.map { $0 / scale }, color: phaseColor, height: 5)
                    .padding(.top, 2)
            }
        }
    }
}

struct PlanTag: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.caption2.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .overlay(RoundedRectangle.tag.strokeBorder(Color(.separator), lineWidth: 0.5))
    }
}

// MARK: - Inputs: time off, default hours, long ride day

struct PlanInputsSheet: View {
    @EnvironmentObject var store: DataStore
    @Environment(\.dismiss) private var dismiss
    @State private var editing: BlockTarget?
    @State private var busy = false

    private var inputs: SeasonInputs { store.coach?.season?.inputs ?? SeasonInputs() }
    private var defaultOn: Bool { inputs.hoursDefault != nil }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(inputs.blocks) { b in
                        Button { editing = BlockTarget(block: b) } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(SeasonFmt.reasonLabel(b.reason))
                                    Text(SeasonFmt.range(b.from, b.to)).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
                                }
                                Spacer()
                                Text("\(b.days) d").font(.footnote).foregroundStyle(.secondary).monospacedDigit()
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(SeasonFmt.reasonLabel(b.reason)), \(SeasonFmt.range(b.from, b.to)), \(b.days) days")
                        .accessibilityHint("Edit")
                        .swipeActions {
                            Button("Delete", role: .destructive) { run { await FeedbackStore.shared.deleteBlock(id: b.id, store: store) } }
                        }
                    }
                    Button { editing = BlockTarget(block: nil) } label: { Label("Block days", systemImage: "plus") }
                } header: { Text("Time off") } footer: {
                    Text("No training on these days. The weeks around them adjust.")
                }

                Section {
                    Toggle("Set a usual weekly time", isOn: Binding(get: { defaultOn }, set: { on in
                        run { await FeedbackStore.shared.setHours(monday: nil, hours: on ? 8 : nil, store: store) }
                    }))
                    if let h = inputs.hoursDefault {
                        Stepper(value: Binding(get: { h }, set: { v in
                            run { await FeedbackStore.shared.setHours(monday: nil, hours: v, store: store) }
                        }), in: 0...40, step: 0.5) {
                            HStack { Text("Hours per week"); Spacer(); Text(SeasonFmt.hoursField(h)).monospacedDigit().foregroundStyle(.secondary) }
                        }
                        .accessibilityValue(SeasonFmt.hoursField(h))
                    }
                } header: { Text("Hours") } footer: {
                    Text("A week you set yourself overrides this. Without it, the plan follows your recent weeks.")
                }

                Section {
                    Picker("Long ride day", selection: Binding(get: { inputs.longDay ?? 0 }, set: { d in
                        run { await FeedbackStore.shared.setLongDay(d == 0 ? nil : d, store: store) }
                    })) {
                        Text("Automatic").tag(0)
                        ForEach(1...7, id: \.self) { Text(SeasonFmt.weekdays[$0 - 1]).tag($0) }
                    }
                }

                if !inputs.hoursWeeks.isEmpty {
                    Section("Weeks with set hours") {
                        ForEach(inputs.hoursWeeks, id: \.monday) { w in
                            HStack {
                                Text("Week of \(SeasonFmt.range(w.monday, w.monday))").monospacedDigit()
                                Spacer()
                                Text(SeasonFmt.hoursField(w.hours)).monospacedDigit().foregroundStyle(.secondary)
                            }
                            .swipeActions {
                                Button("Delete", role: .destructive) {
                                    run { await FeedbackStore.shared.setHours(monday: w.monday, hours: nil, store: store) }
                                }
                            }
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .disabled(busy)
            .navigationTitle("Adjust the plan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .sheet(item: $editing) { t in
                BlockEditor(target: t).environmentObject(store)
            }
        }
        .presentationDetents([.large])
    }

    private func run(_ work: @escaping () async -> Void) {
        busy = true
        Task { await work(); busy = false }
    }
}

struct BlockTarget: Identifiable {
    let id = UUID()
    var block: SeasonBlock?
    var from: Date? = nil
    var to: Date? = nil
}

/// Add or edit a block: reason and a date range of 1–60 days.
struct BlockEditor: View {
    let target: BlockTarget
    @EnvironmentObject var store: DataStore
    @Environment(\.dismiss) private var dismiss
    @State private var from = Date()
    @State private var to = Date()
    @State private var reason = "holiday"
    @State private var saving = false
    @State private var note: [String] = []
    @State private var saved = false

    private var days: Int { (Calendar.current.dateComponents([.day], from: Calendar.current.startOfDay(for: from),
                                                             to: Calendar.current.startOfDay(for: to)).day ?? 0) + 1 }
    private var valid: Bool { days >= 1 && days <= 60 }

    var body: some View {
        NavigationStack {
            Form {
                Picker("Reason", selection: $reason) {
                    ForEach(SeasonFmt.reasons, id: \.key) { Text($0.label).tag($0.key) }
                }
                DatePicker("From", selection: $from, displayedComponents: .date)
                    .onChange(of: from) { _, f in if to < f { to = f } }
                DatePicker("To", selection: $to, in: from..., displayedComponents: .date)
                Section {
                    Text(valid ? "\(days) day\(days == 1 ? "" : "s")" : "Choose 1 to 60 days")
                        .font(.footnote).foregroundStyle(valid ? Color.secondary : Palette.levelText("r")).monospacedDigit()
                }
                if saved { PlanNoteList(title: "Plan updated", notes: note) }
                if let id = target.block?.id, !saved {
                    Section {
                        Button("Delete block", role: .destructive) {
                            Task { await FeedbackStore.shared.deleteBlock(id: id, store: store); dismiss() }
                        }
                    }
                }
            }
            .navigationTitle(target.block == nil ? "Block days" : "Edit block")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(saved ? "Close" : "Cancel") { dismiss() } }
                if !saved {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") { save() }.disabled(!valid || saving)
                    }
                }
            }
            .onAppear {
                if let b = target.block {
                    from = Fmt.localDate(b.from) ?? from; to = Fmt.localDate(b.to) ?? to; reason = b.reason
                } else {
                    if let f = target.from { from = f; to = target.to ?? f }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() {
        saving = true
        Task {
            await FeedbackStore.shared.saveBlock(id: target.block?.id, from: Fmt.isoDay(from), to: Fmt.isoDay(to),
                                                 reason: reason, store: store)
            // the engine has re-run: show what it did with the weeks the block touches
            let a = Fmt.isoDay(from), b = Fmt.isoDay(to)
            note = (store.coach?.season?.weeks ?? [])
                .filter { $0.monday <= b && $0.sunday >= a }
                .flatMap(\.notes)
            if note.isEmpty { note = ["Saved. The plan now works around these days."] }
            saving = false; saved = true
        }
    }
}

/// The engine's own sentences about what it did with an input.
struct PlanNoteList: View {
    let title: String
    let notes: [String]
    var body: some View {
        Section(title) {
            ForEach(Array(notes.enumerated()), id: \.offset) { _, n in
                Text(n).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .contain)
    }
}
