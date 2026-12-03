import SwiftUI
import Charts

// MARK: - The sheets behind the Coach tab's clean first screen
//
// "The first screen is always very clean, but everything has substance behind it." Each ring, row and button opens one
// of these. They take the finished `CoachModel` (no network, no store lookups) so they can be previewed with fixture data.

enum CoachSheet: Identifiable, Hashable {
    case readiness, form, week, trends, ftp, season, checkIn
    case fuel(String)            // plan day "yyyy-MM-dd"
    case workouts(String)
    case day(String)
    case race(String)            // B73: race-day guide, route "race:<id>"
    case score(ScoreKind)        // B58: detail of one daily score

    var id: String {
        switch self {
        case .readiness: return "readiness"
        case .form: return "form"
        case .week: return "week"
        case .trends: return "trends"
        case .ftp: return "ftp"
        case .season: return "season"
        case .checkIn: return "checkIn"
        case .fuel(let d): return "fuel-\(d)"
        case .workouts(let d): return "workouts-\(d)"
        case .day(let d): return "day-\(d)"
        case .race(let r): return "race-\(r)"
        case .score(let k): return "score-\(k.rawValue)"
        }
    }

    /// The engine's insight `route`: readiness | form | week | fuel | workouts | trends | ftp | day:<date>. Unknown: nil.
    init?(route: String, today: String) {
        if route.hasPrefix("day:") {
            let d = String(route.dropFirst(4))
            guard d.count == 10 else { return nil }
            self = .day(d)
            return
        }
        if route.hasPrefix("race:"), route.count > 5 { self = .race(String(route.dropFirst(5))); return }
        switch route {
        case "readiness": self = .readiness
        case "form": self = .form
        case "week": self = .week
        case "trends": self = .trends
        case "ftp": self = .ftp
        case "season": self = .season
        case "fuel": self = .fuel(today)
        case "workouts": self = .workouts(today)
        default: return nil
        }
    }
}

/// Navigation bar with a Done button and a scrolling column; pushes the same routes as the Coach tab (rides, weeks, charts).
struct CoachSheetFrame<Content: View>: View {
    let title: String
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) { content() }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
            }
            .background(Palette.background)
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .navigationDestination(for: CoachRoute.self) { CoachRouteView(route: $0) }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}

private struct SheetLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .textCase(.uppercase)
            .padding(.top, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Which Apple Health chart (hrv | rhr | sleep) a readiness signal belongs to.
func readinessChartKind(key: String, label: String) -> String? {
    let t = "\(key) \(label)".lowercased()
    if t.contains("hrv") { return "hrv" }
    if t.contains("rhr") || t.contains("resting") { return "rhr" }
    if t.contains("sleep") { return "sleep" }
    return nil
}

// MARK: - Readiness

struct ReadinessSheet: View {
    let model: CoachModel
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var ringScaled: CGFloat = 118

    private var wide: Bool { typeSize.isAccessibilitySize }

    var body: some View {
        CoachSheetFrame(title: "Readiness") {
            if let r = model.readiness {
                header(r)
                if r.hasData {
                    contributors(r)
                    if let h = r.history?.filter({ $0.score != nil }), h.count >= 2 { history(h) }
                    effectOnPlan
                    about(r)
                }
            } else {
                Card { Text("Readiness needs a few weeks of Apple Health data (HRV, resting heart rate, sleep).").font(.subheadline) }
            }
            Text("A training guide from your Apple Health data, not a medical measurement.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    // MARK: Header

    private func header(_ r: CoachReadiness) -> some View {
        let band = r.band ?? r.level
        let ring = min(ringScaled, wide ? 120 : 150)
        let layout = wide ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 16))
        let word = r.hasData ? (r.bandLabel ?? readinessBandWord(band)) : "No data"
        var spoken = r.score.map { "Readiness \(r.approx == true ? "about " : "")\($0) of 100, \(word.lowercased())." } ?? "Readiness, \(word.lowercased())."
        spoken += " \(r.hasData ? r.label : "") \(r.summary)"
        return Card {
            layout {
                ReadinessRing(score: r.score, band: band, approx: r.approx == true, hasData: r.hasData,
                              diameter: ring, lineWidth: max(Tokens.Stroke.ringLarge, ring * Tokens.Stroke.ringLarge / Tokens.Size.ringLarge))
                VStack(alignment: .leading, spacing: 6) {
                    Text(r.hasData ? r.label : "Not enough data yet")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(Palette.levelText(band))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(r.summary).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                    if let chip = confidenceChip(r) { chip }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private func confidenceChip(_ r: CoachReadiness) -> AnyView? {
        guard r.hasData, let c = r.confidence, ["high", "medium", "low"].contains(c) else { return nil }
        let symbol = c == "high" ? "circle.fill" : c == "medium" ? "circle.lefthalf.filled" : "circle.dashed"
        let text = "\(c.capitalized) confidence" + (r.approx == true ? " · approximate" : "")
        return AnyView(
            Label(text, systemImage: symbol)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(Color(.tertiarySystemFill), in: RoundedRectangle.tag)
        )
    }

    // MARK: What goes into it

    private func contributorList(_ r: CoachReadiness) -> [CoachReadinessContributor] {
        if let c = r.contributors, !c.isEmpty { return c }
        // older engine: the four tiles, without bars
        return r.items.map { CoachReadinessContributor(key: $0.key, label: $0.label, value: $0.value, detail: $0.detail, level: $0.level) }
    }

    @ViewBuilder
    private func contributors(_ r: CoachReadiness) -> some View {
        let list = contributorList(r)
        SheetLabel("What goes into it")
        Card {
            VStack(spacing: 0) {
                ForEach(Array(list.enumerated()), id: \.offset) { i, c in
                    if i > 0 { Divider().padding(.vertical, 10) }
                    row(c)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ c: CoachReadinessContributor) -> some View {
        if let kind = readinessChartKind(key: c.key, label: c.label) {
            NavigationLink(value: CoachRoute.metric(kind)) { rowBody(c, linked: true) }
                .buttonStyle(.plain)
                .accessibilityHint("Shows the chart")
        } else {
            rowBody(c, linked: false)
        }
    }

    private func levelWord(_ l: String) -> String {
        Status(level: l) == .neutral ? "" : Status(level: l).word
    }

    private func rowBody(_ c: CoachReadinessContributor, linked: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(c.label).font(.subheadline.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                Text(c.value).font(.subheadline.weight(.semibold)).monospacedDigit()
                if linked {
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
            }
            if let score = c.score {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        RoundedRectangle.bar.fill(Palette.track)
                        RoundedRectangle.bar.fill(Palette.level(c.level))
                            .frame(width: max(6, geo.size.width * CGFloat(min(max(score, 0), 100)) / 100))
                    }
                }
                .frame(height: 6)
                .accessibilityHidden(true)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(c.detail).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if !levelWord(c.level).isEmpty {
                    Label(levelWord(c.level), systemImage: Palette.levelSymbol(c.level))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Palette.levelText(c.level))
                        .labelStyle(.titleAndIcon)
                }
            }
            if let n = c.normal, !n.isEmpty {
                Text("Your normal: \(n)").font(.caption).foregroundStyle(.secondary)
            }
            if let p = c.penalty, p > 0 {
                Text("Takes \(Int(p)) points off the score").font(.caption).foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    // MARK: History

    @ViewBuilder
    private func history(_ days: [CoachReadinessDay]) -> some View {
        SheetLabel("Last 14 days")
        Card {
            VStack(alignment: .leading, spacing: 8) {
                ReadinessHistoryChart(days: days)
                let scores = days.compactMap(\.score)
                if let lo = scores.min(), let hi = scores.max() {
                    let avg = Int((Double(scores.reduce(0, +)) / Double(scores.count)).rounded())
                    Text("Range \(lo) to \(hi), average \(avg).")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Text("70 and up: ready. 50 to 69: ease off. Below 50: recover. Faded bars: days with low confidence.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    // MARK: Effect on the plan

    @ViewBuilder
    private var effectOnPlan: some View {
        if let adj = model.todayPlan?.sess?.adj, !adj.isEmpty {
            SheetLabel("Effect on today's plan")
            Card {
                Label(adj, systemImage: "heart.text.square")
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: Confidence and strain

    @ViewBuilder
    private func about(_ r: CoachReadiness) -> some View {
        let note = (r.confidenceNote ?? "").trimmingCharacters(in: .whitespaces)
        let showsConfidence = r.confidenceText != nil
        if showsConfidence || r.strain == true {
            SheetLabel("About this score")
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    if let t = r.confidenceText {
                        Text(t).font(.subheadline.weight(.semibold))
                    }
                    if !note.isEmpty {
                        Text(r.confidence == "low" ? "Readiness is uncertain today: \(note)."
                                                   : "Confidence is \(r.confidence ?? "medium") because \(note).")
                            .font(.subheadline)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if r.hrvMethod == "spot" {
                        Label("Wear your watch overnight for a more reliable score.", systemImage: "applewatch")
                            .font(.subheadline)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if r.confidence == "low" {
                        Text("With low confidence the plan reacts less strongly.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    if r.strain == true {
                        Label("Breathing, temperature or sleep differ from your usual.", systemImage: "waveform.path.ecg")
                            .font(.subheadline)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}

/// 14 bars, one per day, coloured by band. Tap a bar for the day.
struct ReadinessHistoryChart: View {
    let days: [CoachReadinessDay]
    @State private var selected: String?

    private var sel: CoachReadinessDay? { selected.flatMap { s in days.first { $0.date == s } } }

    private func short(_ iso: String) -> String {
        Fmt.localDate(iso)?.formatted(.dateTime.day().month(.abbreviated)) ?? iso
    }

    private var tickDays: [String] {
        days.enumerated().filter { (days.count - 1 - $0.offset) % 4 == 0 }.map { $0.element.date }
    }

    var body: some View {
        Chart {
            ForEach(days) { d in
                if let score = d.score {
                    BarMark(x: .value("Day", d.date), y: .value("Score", score))
                        .foregroundStyle(Palette.level(d.band))
                        .cornerRadius(ChartStyle.barRadius)
                        .opacity(d.approx == true ? 0.5 : 1)
                }
            }
            RuleMark(y: .value("Ready", 70))
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                .foregroundStyle(Color.secondary.opacity(0.7))
            RuleMark(y: .value("Recover", 50))
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                .foregroundStyle(Color.secondary.opacity(0.7))
            if let s = sel {
                RuleMark(x: .value("Day", s.date))
                    .foregroundStyle(ChartHighlight.rule)
                    .lineStyle(ChartHighlight.ruleStyle)
                    .annotation(position: .top, spacing: 4, overflowResolution: ChartHighlight.calloutOverflow) {
                        ChartCallout {
                            Text(Fmt.localDate(s.date)?.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated)) ?? s.date)
                                .fontWeight(.semibold)
                            CalloutRow(color: Palette.level(s.band), label: "Readiness", value: s.score.map { "\($0)" } ?? "—")
                        }
                    }
            }
        }
        .chartYScale(domain: 0...100)
        .chartYAxis {
            AxisMarks(position: .leading, values: [0, 50, 70, 100]) { _ in
                AxisGridLine(stroke: ChartStyle.gridStroke).foregroundStyle(ChartStyle.grid)
                AxisValueLabel().font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
            }
        }
        .chartXAxis {
            AxisMarks(values: tickDays) { value in
                AxisValueLabel {
                    if let s = value.as(String.self) { Text(short(s)).font(.caption2) }
                }
            }
        }
        .chartTapSelection($selected, scrub: false, snapTo: days.filter { $0.score != nil }.map(\.date))
        .frame(height: 150)
        .accessibilityLabel("Readiness over the last 14 days")
        .accessibilityValue(summary)
    }

    private var summary: String {
        let scores = days.compactMap(\.score)
        guard let last = scores.last else { return "" }
        return "Latest \(last), lowest \(scores.min() ?? last), highest \(scores.max() ?? last)"
    }
}

// MARK: - Form

struct FormSheet: View {
    let model: CoachModel
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var gaugeScaled: CGFloat = 118

    private var wide: Bool { typeSize.isAccessibilitySize }
    private var form: CoachGlance.Form? {
        model.glance?.form ?? CoachGlance.fallback(plan: model.plan, kpis: model.kpis).form
    }

    var body: some View {
        CoachSheetFrame(title: "Form and fitness") {
            if let f = form { header(f) }
            legend
            SheetLabel("Load numbers")
            statusGrid
            if let mix = model.kpis.first(where: { $0.key == "mix" }) { MixTile(kpi: mix) }
            SheetLabel("Last 6 weeks")
            ChartCard(title: WeeklyLoadChart.title(model.chart), subtitle: "Weekly load, fitness and form · last 6 weeks and this week") { expanded in
                WeeklyLoadChart(weeks: model.chart, expanded: expanded)
            }
        }
    }

    private func header(_ f: CoachGlance.Form) -> some View {
        let size = min(gaugeScaled, wide ? 120 : 150)
        let layout = wide ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 16))
        var delta = ""
        if let d = f.ctlDelta7 {
            delta = d > 0 ? ", up \(Fmt.number(d, decimals: 1)) in 7 days"
                  : d < 0 ? ", down \(Fmt.number(-d, decimals: 1)) in 7 days" : ", unchanged in 7 days"
        }
        let tsb = Int(f.tsb.rounded())
        let spoken = "Form \(tsb >= 0 ? "plus" : "minus") \(abs(tsb)), \(f.label.lowercased()). \(FormZoneStyle.explanation(f.zone)) Fitness \(Int(f.ctl.rounded()))\(delta)"
        return Card {
            layout {
                FormGauge(tsb: f.tsb, zone: f.zone, diameter: size, lineWidth: max(Tokens.Stroke.ringLarge, size * Tokens.Stroke.ringLarge / Tokens.Size.ringLarge))
                VStack(alignment: .leading, spacing: 6) {
                    Text(f.label).font(.title2.weight(.bold)).foregroundStyle(FormZoneStyle.textColor(f.zone))
                    Text(FormZoneStyle.explanation(f.zone)).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                    Text("Fitness \(Int(f.ctl.rounded()))\(delta)").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
    }

    private var legend: some View {
        let current = form?.zone
        return Card {
            VStack(alignment: .leading, spacing: 8) {
                Text(Terms.plain ? "Freshness zones" : "Form zones").font(.subheadline.weight(.semibold))
                ForEach(FormZoneStyle.legend) { z in
                    HStack(spacing: 10) {
                        Circle().fill(FormZoneStyle.color(z.zone)).frame(width: 10, height: 10)
                        Text(z.label).font(.subheadline.weight(z.zone == current ? .bold : .regular))
                        Spacer(minLength: 4)
                        if z.zone == current {
                            Label("you are here", systemImage: "arrowtriangle.left.fill")
                                .labelStyle(.titleOnly)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                        Text(z.range).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(z.label), \(z.range)\(z.zone == current ? ", you are here" : "")")
                }
                Text(Terms.plain ? "Freshness is fitness minus fatigue. Positive means fresh, negative means tired from training." : "Form is fitness minus fatigue. Positive means fresh, negative means tired from training.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var statusGrid: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            ForEach(model.kpis.filter { $0.key != "mix" }) { StatusTile(kpi: $0) }
        }
    }
}

// MARK: - Week

struct WeekSheet: View {
    let model: CoachModel

    private var plan: CoachPlan { model.plan }
    private var week: CoachGlance.Week {
        model.glance?.week ?? CoachGlance.fallback(plan: plan, kpis: model.kpis).week
            ?? CoachGlance.Week(done: plan.doneTss, target: plan.target, expected: plan.expected)
    }

    var body: some View {
        CoachSheetFrame(title: "This week") {
            progress
            if !plan.why.isEmpty || !plan.notes.isEmpty {
                SheetLabel("Why this plan")
                Card {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(plan.why.enumerated()), id: \.offset) { _, line in
                            Text(markdown(line)).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        }
                        ForEach(Array(plan.notes.enumerated()), id: \.offset) { _, line in
                            Label { Text(markdown(line)) } icon: { Image(systemName: "info.circle") }
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if let changes = plan.changes, !changes.isEmpty {
                SheetLabel("Adjusted for you")
                Card {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(changes, id: \.self) { c in
                            Label(c, systemImage: "arrow.triangle.2.circlepath").font(.subheadline)
                        }
                    }
                }
            }
        }
    }

    private var progress: some View {
        let target = max(week.target, 1)
        let doneFrac = min(week.done / target, 1)
        let plannedFrac = min(week.expected / target, 1)
        let rest = max(week.expected - week.done, 0)
        return Card {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("This week").font(.title3.weight(.bold))
                    Spacer()
                    LevelBadge(level: plan.typeLevel, text: plan.typeLabel)
                }
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        RoundedRectangle.bar.fill(Palette.track)
                        RoundedRectangle.bar.fill(Palette.accent.opacity(0.32)).frame(width: geo.size.width * plannedFrac)
                        RoundedRectangle.bar.fill(Palette.accent).frame(width: geo.size.width * doneFrac)
                    }
                }
                .frame(height: 10)
                .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    legend(Palette.accent, "Done", Terms.t("\(Int(week.done.rounded())) TSS"))
                    legend(Palette.accent.opacity(0.32), "Still planned", Terms.t("\(Int(rest.rounded())) TSS"))
                    legend(Color(.systemFill), "Week target", Terms.t("\(Int(week.target.rounded())) TSS"))
                }
                if let planned = week.keyPlanned, planned > 0 {
                    Text("\(week.keyDone ?? 0) of \(planned) key session\(planned == 1 ? "" : "s") done")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Text(Terms.plain ? "Load points measure training load: one hour at your threshold is about 100." : "TSS is training load: one hour at your threshold is about 100.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func legend(_ color: Color, _ title: String, _ value: String) -> some View {
        HStack(spacing: 8) {
            Circle().fill(color).frame(width: 10, height: 10).accessibilityHidden(true)
            Text(title).font(.subheadline)
            Spacer(minLength: 4)
            Text(value).font(.subheadline.weight(.semibold)).monospacedDigit()
        }
    }
}

/// "Recovery spin · 40 min", "Threshold intervals · 1 h 05 · Level 4.5" (B76)
private func sessionTitle(_ s: CoachSession) -> String {
    let parts = [s.name, s.dur.map { Fmt.spokenDuration($0) }, s.levelLabel].compactMap { $0 }
    return parts.joined(separator: " · ")
}

// MARK: - Fuel

/// Carbs, fluid, bottle plan, timing, before the ride, tips: the long version of the Fuel button.
struct FuelDetail: View {
    let fuel: CoachFuel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label {
                Text([fuel.carbs, fuel.fluid].compactMap { $0 }.joined(separator: " · "))
                    .font(.subheadline.weight(.semibold))
            } icon: {
                Image(systemName: "fork.knife").foregroundStyle(Palette.training)
            }
            Text(fuel.plan + (fuel.totalG.map { " About \($0) g over the ride." } ?? ""))
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            if let t = fuel.timing {
                Text(t).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if let p = fuel.pre {
                Text(p).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(fuel.notes ?? [], id: \.self) { n in
                Text(n).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

struct FuelSheet: View {
    let day: CoachPlanDay

    var body: some View {
        CoachSheetFrame(title: "Fuel") {
            if let s = day.sess {
                Text(sessionTitle(s)).font(.headline)
                if let f = s.fuel {
                    Card { FuelDetail(fuel: f) }
                } else {
                    Card { Text("No fuel plan for this session.").font(.subheadline) }
                }
            } else {
                Card { Text("No ride planned for this day.").font(.subheadline) }
            }
            if let ev = day.event, let fuel = ev.fuel, !fuel.isEmpty {
                SheetLabel("Race fuel · \(ev.name)")
                Card { Text(fuel).font(.subheadline).fixedSize(horizontal: false, vertical: true) }
            }
        }
    }
}

// MARK: - Workouts

/// Matching Zwift / MyWhoosh workouts for a session (from your history or the library).
struct MatchingWorkoutsBox: View {
    let workouts: [CoachWorkoutMatch]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Matching workouts").font(.caption.weight(.semibold)).foregroundColor(.secondary)
            ForEach(workouts) { w in
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: w.platform == "Zwift" ? "bolt.horizontal.circle" : "bicycle.circle")
                        .foregroundStyle(Palette.training)
                    VStack(alignment: .leading, spacing: 1) {
                        if let s = w.url, let url = URL(string: s) {
                            Link(destination: url) {
                                HStack(spacing: 3) {
                                    Text(w.name).font(.subheadline.weight(.semibold))
                                    Image(systemName: "arrow.up.right").font(.caption2.weight(.semibold))
                                }
                            }
                            .accessibilityHint("Opens the workout on whatsonzwift.com")
                        } else {
                            Text(w.name).font(.subheadline.weight(.semibold))
                        }
                        Text(w.meta).font(.caption).foregroundColor(.secondary)
                    }
                    Spacer(minLength: 0)
                    if let id = w.activity, let url = URL(string: "https://www.strava.com/activities/\(id)") {
                        Link(destination: url) {
                            Image(systemName: "arrow.up.right.square").font(.footnote).foregroundColor(.secondary)
                        }
                        .accessibilityLabel("Your last ride of \(w.name) on Strava")
                    }
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.tertiarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

/// FIT, Zwift (.zwo) and ERG (.mrc) share buttons. The engine builds the files when this view is drawn, so it only
/// lives in the sheets, never on the first screen.
struct WorkoutExportBox: View {
    let session: CoachSession
    let date: String
    let context: WorkoutContext
    /// The sheet says so when the engine can't build files; inside the day card an unexportable session shows nothing.
    var showsUnavailable = false
    @EnvironmentObject var store: DataStore

    /// Built files per session and engine, so a redraw (or reopening the sheet) does not call the engine again.
    private static var cache: [String: WorkoutFiles?] = [:]

    private func files(reduced: Bool) -> WorkoutFiles? {
        let sources = store.workoutEngineSources
        let key = [date, session.code, session.name, session.desc, "\(session.minutes ?? 0)", "\(reduced)",
                   "\(session.test ?? false)", String(describing: session.struct), "\(context.ftp)", context.mode ?? "",
                   "\(context.lthr ?? 0)", sources.map { "\($0.utf8.count):\($0.hashValue)" }.joined(separator: ",")]
            .joined(separator: "|")
        if let hit = Self.cache[key] { return hit }
        let sp = Perf.begin("Workout files")
        let made = WorkoutExporter.make(for: session, date: date, reduced: reduced, context: context, sources: sources)
        Perf.end("Workout files", sp)
        if Self.cache.count > 64 { Self.cache.removeAll() }
        Self.cache[key] = made
        return made
    }

    var body: some View {
        let reduced = session.reduced ?? (session.key && (session.adj?.hasPrefix("Readiness is reduced") ?? false))
        if let files = files(reduced: reduced) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Send to your device").font(.caption.weight(.semibold)).foregroundColor(.secondary)
                HStack(spacing: 8) {
                    ShareLink(item: files.fit, preview: SharePreview(files.fit.fileName)) {
                        Label("FIT", systemImage: "square.and.arrow.up")
                    }
                    .accessibilityHint("Workout file for Garmin, Wahoo and Hammerhead")
                    ShareLink(item: files.zwo, preview: SharePreview(files.zwo.fileName)) {
                        Label("Zwift (.zwo)", systemImage: "square.and.arrow.up")
                    }
                    ShareLink(item: files.mrc, preview: SharePreview(files.mrc.fileName)) {
                        Label("ERG (.mrc)", systemImage: "square.and.arrow.up")
                    }
                }
                .font(.subheadline.weight(.semibold))
                .buttonStyle(.bordered)
                .controlSize(.small)
                if files.targets == "hr" {
                    Text("Heart-rate targets in the FIT file; Zwift and ERG files stay relative to FTP.")
                        .font(.caption2).foregroundColor(.secondary)
                }
            }
        } else if showsUnavailable {
            Text("Workout files are not available for this session.")
                .font(.footnote).foregroundColor(.secondary)
        }
    }
}

struct WorkoutsSheet: View {
    let day: CoachPlanDay
    let model: CoachModel

    var body: some View {
        CoachSheetFrame(title: "Workouts") {
            if let s = day.sess, s.code != "REST" {
                Text(sessionTitle(s)).font(.headline)
                Card {
                    VStack(alignment: .leading, spacing: 14) {
                        if (s.minutes ?? 0) > 0 {
                            WorkoutExportBox(session: s, date: day.date,
                                             context: WorkoutContext(ftp: model.ftp, mode: model.mode, lthr: model.lthr),
                                             showsUnavailable: true)
                        }
                        if let ws = s.workouts, !ws.isEmpty { MatchingWorkoutsBox(workouts: ws) }
                    }
                }
            } else {
                Card { Text("No ride planned for this day.").font(.subheadline) }
            }
        }
    }
}

// MARK: - Day

/// Any day of the week strip: the full day card (done rides, planned session, forecast, fuel, core checklist, files).
struct DaySheet: View {
    let day: CoachPlanDay
    let model: CoachModel

    var body: some View {
        CoachSheetFrame(title: day.label) {
            if let why = day.sess?.why, !why.isEmpty {
                Text(why).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            }
            DayPlanCard(day: day, zones: model.zones, workout: WorkoutContext(ftp: model.ftp, mode: model.mode, lthr: model.lthr))
        }
    }
}

// MARK: - Trends, FTP, season, check-in

struct TrendsSheet: View {
    let trends: CoachTrends
    @State private var chart: String?

    var body: some View {
        CoachSheetFrame(title: "Recovery trends") {
            TrendsSection(trends: trends) { chart = $0 }
                .navigationDestination(item: $chart) { ReadinessMetricView(kind: $0) }
        }
    }
}

struct FTPSheet: View {
    let model: CoachModel

    var body: some View {
        CoachSheetFrame(title: "FTP and zones") {
            if let ftp = model.ftpInfo {
                FtpInfoCard(info: ftp)
            } else {
                Card { Text("FTP \(model.ftp) W").font(.headline) }
            }
            SheetLabel("Settings in use")
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    line("FTP", "\(model.ftp) W")
                    if let l = model.lthr { line("Threshold heart rate", "\(l) bpm", note: model.lthrSource) }
                    line("Max heart rate", "\(model.maxHr) bpm")
                    line("Targets", model.mode == "hr" ? "Heart rate" : "Power", note: model.modeNote)
                    Text("Change heart-rate settings in Settings.").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func line(_ title: String, _ value: String, note: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.subheadline)
                Spacer(minLength: 4)
                Text(value).font(.subheadline.weight(.semibold)).monospacedDigit()
            }
            if let note, !note.isEmpty {
                Text(note).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct SeasonSheet: View {
    let model: CoachModel

    private var upcoming: [CoachEvent] { (model.events ?? []).filter { !$0.past } }

    var body: some View {
        CoachSheetFrame(title: "Season") {
            if model.phase != nil || !upcoming.isEmpty {
                RaceSeasonCard(phase: model.phase, events: upcoming)
            } else {
                Card { Text("No races entered. Add them in Settings.").font(.subheadline) }
            }
            if let rd = model.raceDay {
                NavigationLink { ScrollView { VStack(alignment: .leading, spacing: 16) { RaceDayContent(guide: rd) }.padding(16) }.navigationTitle("Race day") } label: {
                    Card { HStack { Text("Race day guide · \(rd.name)").font(.subheadline.weight(.semibold)); Spacer(); Image(systemName: "chevron.right").foregroundStyle(.secondary) } }
                }.buttonStyle(.plain)
            }
            let withFuel = upcoming.filter { ($0.fuel ?? "").isEmpty == false }
            ForEach(withFuel.prefix(2)) { e in
                SheetLabel("Race fuel · \(e.name)")
                Card { Text(e.fuel ?? "").font(.subheadline).fixedSize(horizontal: false, vertical: true) }
            }
        }
    }
}

/// Free-text check-in, reachable from the "…" menu of the feel row.
struct CheckInSheet: View {
    let model: CoachModel

    var body: some View {
        CoachSheetFrame(title: "Tell your coach") {
            Text("Say how you feel or when you can't ride. You confirm what the coach understood before anything changes.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            CheckInCard(model: model)
        }
    }
}

// MARK: - Previews

#if DEBUG
private struct SheetPreviewHost<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        content()
            .environmentObject(DataStore())
            .environmentObject(HealthSync.shared)
    }
}

#Preview("Readiness sheet · light") {
    SheetPreviewHost { ReadinessSheet(model: CoachPreviewData.model()) }
}
#Preview("Readiness sheet · dark") {
    SheetPreviewHost { ReadinessSheet(model: CoachPreviewData.model()) }.preferredColorScheme(.dark)
}
#Preview("Readiness sheet · accessibility XXXL") {
    SheetPreviewHost { ReadinessSheet(model: CoachPreviewData.model()) }.environment(\.dynamicTypeSize, .accessibility3)
}
#Preview("Readiness sheet · older engine (no score)") {
    SheetPreviewHost { ReadinessSheet(model: CoachPreviewData.model(removing: .readinessScore)) }
}
#Preview("Readiness sheet · no data") {
    SheetPreviewHost { ReadinessSheet(model: CoachPreviewData.model(removing: .readinessData)) }
}
#Preview("Form sheet · light") { SheetPreviewHost { FormSheet(model: CoachPreviewData.model()) } }
#Preview("Form sheet · dark, no glance") {
    SheetPreviewHost { FormSheet(model: CoachPreviewData.model(removing: .redesignFields)) }.preferredColorScheme(.dark)
}
#Preview("Week sheet") { SheetPreviewHost { WeekSheet(model: CoachPreviewData.model()) } }
#Preview("Fuel sheet") {
    let m = CoachPreviewData.model()
    SheetPreviewHost { FuelSheet(day: m.todayPlan ?? m.plan.days[0]) }
}
#Preview("Workouts sheet") {
    let m = CoachPreviewData.model()
    SheetPreviewHost { WorkoutsSheet(day: m.todayPlan ?? m.plan.days[0], model: m) }
}
#Preview("Day sheet · Saturday") {
    let m = CoachPreviewData.model()
    SheetPreviewHost { DaySheet(day: m.plan.days.first { $0.weekday == "Sat" } ?? m.plan.days[0], model: m) }
}
#Preview("FTP sheet") { SheetPreviewHost { FTPSheet(model: CoachPreviewData.model()) } }
#Preview("Season sheet") { SheetPreviewHost { SeasonSheet(model: CoachPreviewData.model()) } }
#endif
