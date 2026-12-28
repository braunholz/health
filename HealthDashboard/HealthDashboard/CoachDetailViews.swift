import SwiftUI

// MARK: - Week detail

struct WeekDetailView: View {
    let week: CoachWeek
    let activities: [CoachActivity]
    var keyPlanned: Int? = nil            // key sessions planned this week (current week only), for the share card
    @State private var showCommutes = false

    private var visible: [CoachActivity] {
        activities.filter { showCommutes || !$0.isCommute }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Card {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            LevelBadge(level: week.gradeLevel, text: week.partial ? "In progress" : "Grade \(week.grade)")
                            Spacer()
                        }
                        Text(week.text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        FlowLayout(spacing: 6) {
                            ForEach(week.flags, id: \.self) { f in
                                LevelBadge(level: f.level, text: f.badge)
                            }
                        }
                    }
                }

                LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                    StatTile(title: "Training", value: week.hTrain, sub: "\(week.sessions) session\(week.sessions == 1 ? "" : "s")")
                    StatTile(title: "Load", value: Terms.t("\(Int(week.tss)) TSS"), sub: "\(Int(week.tssTrain)) training + \(Int(week.tssCommute)) commute")
                    StatTile(title: "Fitness", value: String(format: "%.0f", week.ctl), sub: week.dCtl.map { "\(Fmt.signed($0)) this week" })
                    StatTile(title: Terms.t("Form"), value: Fmt.signed(week.tsb, decimals: 0), sub: "end of week")
                    StatTile(title: "Load ratio", value: week.acwr.map { String(format: "%.2f", $0) } ?? "—", sub: "safe 0.8–1.3")
                    StatTile(title: "Key sessions", value: "\(week.keys)", sub: "aim for 2")
                    StatTile(title: "Longest", value: week.longest ?? "—", sub: "aim for 2 h+")
                    StatTile(title: "Rest days", value: "\(week.restDays)", sub: "aim for 1–2")
                    StatTile(title: "Monotony", value: week.monotony.map { String(format: "%.1f", $0) } ?? "—", sub: "below 1.5 is good")
                    StatTile(title: "Efficiency", value: week.ef.map { String(format: "%.2f", $0) } ?? "—", sub: "outdoor NP ÷ HR")
                    StatTile(title: "HRV", value: week.hrv.map { "\(Int($0)) ms" } ?? "—", sub: "weekly average")
                    StatTile(title: "Sleep", value: week.sleep.map { String(format: "%.1f h", $0) } ?? "—",
                             sub: week.rhr.map { "resting HR \(Int($0))" } ?? "per night")
                }

                if let low = week.low, let mid = week.mid, let high = week.high {
                    Card {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Intensity mix").font(.subheadline.weight(.semibold))
                            ZoneBar(parts: week.bands, colors: Palette.bands, height: 10)
                            Text("Easy \(pct(low)) · Z3 \(pct(mid)) · Z4+ \(pct(high))  (target 80 · 10 · 10)")
                                .font(.footnote)
                                .foregroundColor(.secondary)
                        }
                    }
                }

                HStack {
                    SectionHeader(title: "Sessions")
                    if week.commutes > 0 {
                        Toggle("Commutes", isOn: $showCommutes)
                            .toggleStyle(.button)
                            .font(.footnote)
                            .padding(.top, 8)
                    }
                }
                if visible.isEmpty {
                    Text("No training sessions this week.")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                } else {
                    VStack(spacing: 10) {
                        ForEach(visible) { act in
                            NavigationLink(value: CoachRoute.activity(act.id)) {
                                AssessmentRow(activity: act)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .padding(16)
        }
        .background(Palette.background)
        .navigationTitle("Week of \(week.label)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if week.share != nil {
                ToolbarItem(placement: .topBarTrailing) { WeekShareButton(week: week, keyPlanned: keyPlanned) }
            }
        }
    }

    private func pct(_ v: Double) -> String { "\(Int((v * 100).rounded())) %" }
}

// MARK: - Core, strength and mobility checklist (B18)

/// The planned extra session of a day: name, time, the note, and one checklist row per exercise
/// (name, sets × reps, cue). Ticks are kept while the view is on screen only.
struct ExtraSessionView: View {
    let extra: CoachExtra
    @State private var ticked: Set<String> = []
    @State private var detail: CoachExercise?

    private var label: String {
        switch extra.code {
        case "CORE": return "Core"
        case "MOB": return "Mobility"
        default: return "Strength"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Pill(text: label, color: Palette.form)
                Text(extra.name).font(.headline)
                Spacer()
                if let d = extra.dur {
                    Label(d, systemImage: "clock").font(.subheadline).foregroundColor(.secondary)
                }
            }
            Text(extra.desc)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            if let why = extra.why {                  // B93: why this session this week
                Text(why).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if let list = extra.exercises, !list.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(list) { e in
                        HStack(alignment: .top, spacing: 10) {
                            Button {
                                if ticked.contains(e.id) { ticked.remove(e.id) } else { ticked.insert(e.id) }
                            } label: {
                                Image(systemName: ticked.contains(e.id) ? "checkmark.circle.fill" : "circle")
                                    .font(.title3)
                                    .foregroundStyle(ticked.contains(e.id) ? Palette.form : Color.secondary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(e.name), \(e.dose)")
                            .accessibilityValue(ticked.contains(e.id) ? "Done" : "Not done yet")
                            Button { detail = e } label: {     // B99: the row opens how to do it (ExerciseDetail.swift)
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                                        if let g = e.group {      // B93: pair label, A1 then A2, then rest
                                            Text(g).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                                        }
                                        Text(e.name).font(.subheadline.weight(.semibold))
                                        Text(e.warm == true ? "warm-up · \(e.dose)" : e.dose)
                                            .font(.subheadline)
                                            .foregroundColor(.secondary)
                                            .monospacedDigit()
                                    }
                                    Text(e.cue)
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                    if let l = e.load, e.warm != true {
                                        Text([l, e.restText].compactMap { $0 }.joined(separator: " · "))
                                            .font(.caption)
                                            .foregroundColor(.secondary)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                    if let subs = e.subs, !subs.isEmpty {
                                        Text("Swap for: \(subs.map(\.name).joined(separator: ", "))")
                                            .font(.caption)
                                            .foregroundColor(.secondary)
                                            .fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Shows how to do it")
                        }
                        .padding(.vertical, 6)
                        Divider()
                    }
                }
            }
        }
        .sheet(item: $detail) { e in ExerciseDetailSheet(row: e, place: extra.place) }
    }
}

// MARK: - Activity assessment

struct ActivityAssessmentView: View {
    let activity: CoachActivity
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 12) {
                    ZStack {
                        Circle().fill(Palette.sport(activity.sport).opacity(0.18)).frame(width: 48, height: 48)
                        Image(systemName: sportSymbol(activity.sport))
                            .font(.title3)
                            .foregroundColor(Palette.sport(activity.sport))
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(activity.name).font(.title3.weight(.semibold))
                        Text("\(activity.dayLabel) · \(activity.time) · \(sportDisplayName(activity.sport))")
                            .font(.footnote)
                            .foregroundColor(.secondary)
                    }
                }

                HStack(spacing: 8) {
                    Pill(text: activity.typeText, color: activity.key ? Palette.tintText : Color(.systemGray), filled: false)
                    if activity.isCommute { Pill(text: "Commute", color: Palette.commute, filled: false) }
                }

                if let c = activity.compliance {
                    Card {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("Planned vs done").font(.subheadline.weight(.semibold))
                                Spacer()
                                ComplianceBadge(compliance: c)
                            }
                            Text(c.line).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                            Text(c.moved == true ? "Planned: \(c.name), moved from \(c.plannedDate)" : "Planned: \(c.name)")
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                    }
                }

                if activity.key && !activity.isCommute {
                    Card { RPEPrompt(activity: activity) }
                }

                Card {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Assessment").font(.subheadline.weight(.semibold))
                        ForEach(activity.verdict, id: \.self) { v in
                            Label {
                                Text(v.text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                            } icon: {
                                Image(systemName: Status(level: v.level).symbol).foregroundColor(Status(level: v.level).color)
                            }
                        }
                    }
                }

                Card {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Numbers").font(.subheadline.weight(.semibold))
                        FlowLayout(spacing: 6) {
                            ForEach(chips, id: \.self) { chip in
                                Text(chip)
                                    .font(.footnote.weight(.medium))
                                    .monospacedDigit()
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(Color(.tertiarySystemGroupedBackground))
                                    .clipShape(RoundedRectangle.chip)
                            }
                        }
                    }
                }

                if let z = activity.zones {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(activity.zoneKind == "power" ? "Time in power zones" : "Intensity (from average heart rate)")
                                .font(.subheadline.weight(.semibold))
                            ZoneBar(parts: z, colors: activity.zoneKind == "power" ? ChartStyle.zones : Palette.bands, height: 12)
                            zoneLegend(z)
                        }
                    }
                }

                if let url = activity.stravaURL {
                    Button {
                        openURL(url)
                    } label: {
                        Label("Open in Strava", systemImage: "arrow.up.right.square")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                }
            }
            .padding(16)
        }
        .background(Palette.background)
        .navigationTitle(activity.typeText)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var chips: [String] {
        [activity.line1, activity.line2, activity.line3]
            .flatMap { $0.components(separatedBy: " · ") }
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
    }

    @ViewBuilder
    private func zoneLegend(_ z: [Double]) -> some View {
        let names = activity.zoneKind == "power"
            ? ["Z1", "Z2", "Z3", "Z4", "Z5", "Z6", "Z7"]
            : ["Easy", "Z3", "Z4+"]
        let colors = activity.zoneKind == "power" ? ChartStyle.zones : Palette.bands
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 74), spacing: 8)], alignment: .leading, spacing: 6) {
            ForEach(Array(z.enumerated()), id: \.offset) { i, secs in
                if i < names.count {
                    HStack(spacing: 4) {
                        Circle().fill(colors[i % colors.count]).frame(width: 8, height: 8)
                        Text("\(names[i]) \(Int((secs / 60).rounded())) min")
                            .font(.caption)
                            .monospacedDigit()
                    }
                }
            }
        }
    }
}

// MARK: - Glossary

struct GlossarySheet: View {
    let zones: CoachZones?
    @Environment(\.dismiss) private var dismiss

    private struct Term: Identifiable { let id: String; let text: String }
    private var terms: [Term] { Self.rawTerms.map { Term(id: Terms.t($0.id), text: Terms.t($0.text)) } }
    private static let rawTerms: [Term] = [
        Term(id: "Readiness (0–100)", text: "A training guide from your HRV, resting heart rate and sleep compared with your own normal. 70 and up: ready. 50 to 69: ease off. Below 50: recover. Not a medical measurement."),
        Term(id: "Week ring", text: "Solid arc: training load done this week as a share of the week target. Light arc: what the planned sessions would add."),
        Term(id: "Fitness (CTL)", text: "Your 42-day average training load. Rises slowly when you train consistently; +2 to +5 per week is a productive build."),
        Term(id: "Fatigue (ATL)", text: "Your 7-day average training load. Reacts quickly to hard days."),
        Term(id: "Form (TSB)", text: "Fitness minus fatigue. Positive: fresh. −10 to −30: productive training fatigue. Below −30: risk of overreaching."),
        Term(id: "Load ratio (ACWR)", text: "Last 7 days compared with your 4-week average. 0.8–1.3 is the safe band; above 1.5 is a spike."),
        Term(id: "Intensity mix", text: "Share of training time that is easy (Z1–Z2), moderate (Z3) or hard (Z4+). Endurance athletes aim for about 80 / 10 / 10."),
        Term(id: "TSS", text: "Training stress score: one hour at threshold = 100. From power on rides with a power meter, otherwise from heart rate."),
        Term(id: "IF", text: "Intensity factor: normalized power ÷ FTP. Below 0.75 is endurance, around 0.9 is sweet spot, 1.0 is threshold."),
        Term(id: "VI", text: "Variability index: normalized ÷ average power. Close to 1.0 means even pacing; above 1.15 means surges and coasting."),
        Term(id: "EF", text: "Efficiency factor: normalized power ÷ heart rate. Rising values on similar rides mean better aerobic fitness."),
        Term(id: "Monotony", text: "Average daily load ÷ its spread. Above 2 means the days are too similar; mix hard and easy days."),
        Term(id: "Key session", text: "A deliberately hard workout (threshold, VO2max). Two per week is the usual target."),
    ]

    var body: some View {
        NavigationStack {
            List {
                Section("Metrics") {
                    ForEach(terms) { term in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(term.id).font(.subheadline.weight(.semibold))
                            Text(term.text).font(.footnote).foregroundColor(.secondary)
                        }
                        .padding(.vertical, 2)
                    }
                }
                if let zones {
                    Section("Your power zones (W)") {
                        ForEach(Array(zones.power.enumerated()), id: \.offset) { i, z in
                            zoneRow(z, color: Palette.zone(i))
                        }
                    }
                    Section("Your heart-rate zones (bpm)") {
                        ForEach(Array(zones.hr.enumerated()), id: \.offset) { i, z in
                            zoneRow(z, color: Palette.zone(i))
                        }
                    }
                }
            }
            .navigationTitle("How to read this")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func zoneRow(_ z: [String], color: Color) -> some View {
        HStack {
            Circle().fill(color).frame(width: 10, height: 10)
            Text(z.first ?? "").font(.subheadline.weight(.semibold))
            Spacer()
            Text(z.count > 1 ? z[1] : "").font(.subheadline).monospacedDigit().foregroundColor(.secondary)
        }
    }
}
