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
        .background(Color(.systemGroupedBackground))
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
        List {
            Section {
                PlanHeader(season: season)
                    .listRowSeparator(.hidden)
            }
            ForEach(Array(season.groups.enumerated()), id: \.offset) { _, group in
                Section {
                    ForEach(group.weeks) { week in
                        Button { weekSheet = week } label: {
                            PlanWeekRow(week: week, sportMode: store.coach?.showsSportIcons == true ? store.coach?.sportMode : nil,
                                        split: splits[week.monday])
                        }
                            .buttonStyle(.plain)
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel([week.spoken, store.coach?.showsSportIcons == true ? splits[week.monday] : nil]
                                .compactMap { $0 }.joined(separator: ", "))
                            .accessibilityHint("Shows the days of this week")
                            .accessibilityAddTraits(.isButton)
                    }
                } header: {
                    if !group.label.isEmpty {
                        Text(group.label).font(.footnote.weight(.semibold)).foregroundStyle(.secondary).textCase(nil)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .refreshable { await store.refresh() }
    }
}

// MARK: - Header

private struct PlanHeader: View {
    let season: SeasonModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(season.headline).font(.title3.weight(.semibold))
            if let sub = season.subheadline {
                Text(sub).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
            }
            if let note = season.topNote {
                Text(note).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - One week

private struct PlanWeekRow: View {
    let week: SeasonWeek
    var sportMode: String? = nil      // nil = cycling mode: no sport icons (as before)
    var split: String? = nil

    private var title: String {
        guard let p = week.phaseLabel, !p.isEmpty, p.caseInsensitiveCompare(week.word) != .orderedSame else { return week.word }
        return "\(p) · \(week.word)"
    }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(week.label).font(.subheadline.weight(.semibold)).monospacedDigit()
                if week.current { Text("Now").font(.caption2.weight(.semibold)).foregroundStyle(Palette.tint) }
            }
            .frame(minWidth: 52, alignment: .leading)

            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Text(title).font(.subheadline).lineLimit(2)
                    if !week.races.isEmpty {
                        Image(systemName: "flag.checkered").font(.caption).foregroundStyle(Palette.tint)
                    }
                    ForEach(Array(week.keySessions.enumerated()), id: \.offset) { _, k in
                        Circle()
                            .strokeBorder(Palette.tint, lineWidth: 1.2)
                            .background(Circle().fill(k.done ? Palette.tint : Color.clear))
                            .frame(width: 7, height: 7)
                    }
                    if week.adjusted.blockedDays > 0 || week.isBreak { PlanTag(text: week.isBreak ? "Off" : "Blocked") }
                    if let mode = sportMode {
                        HStack(spacing: 2) { ForEach(week.sports(mode: mode), id: \.self) { SportGlyph(kind: $0) } }
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                PlanLoadBar(ratio: week.loadRatio)
            }

            Spacer(minLength: 4)

            VStack(alignment: .trailing, spacing: 1) {
                Text(week.hoursText).font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
                if sportMode != nil, let split, !split.isEmpty {
                    Text(split).font(.caption2).monospacedDigit().foregroundStyle(.tertiary)
                        .lineLimit(2).multilineTextAlignment(.trailing)
                }
            }
            Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(.leading, 6)
        .overlay(alignment: .leading) {
            if week.current { Rectangle().fill(Palette.tint).frame(width: 3).padding(.vertical, -6) }
        }
        .contentShape(Rectangle())
    }
}

/// Planned load against the week's target: a hairline track, the fill is how much of the target is planned.
private struct PlanLoadBar: View {
    let ratio: Double?

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                RoundedRectangle.bar.fill(Palette.track)
                if let r = ratio { RoundedRectangle.bar.fill(Palette.tint).frame(width: geo.size.width * r) }
            }
        }
        .frame(height: 4)
        .accessibilityHidden(true)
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
