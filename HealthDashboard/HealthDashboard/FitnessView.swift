import SwiftUI
import Charts

// Fitness tab: where fitness stands, training load, time in zones, slow trends, and the power view one tap away.
// Every number comes from the coach engine (model, power.json via CoachEngine.powerJSON) or the dashboard export
// (summary.pmc, summary.vo2, activities.json); this screen only sums and draws them.

struct FitnessView: View {
    @EnvironmentObject var store: DataStore
    @State private var days = 90
    @AppStorage("fitnessZoneDays") private var zoneDays = 28
    @AppStorage("pwSex") private var sex = "m"
    @AppStorage(Terms.key) private var plain = false
    @StateObject private var powerVM = PowerViewModel()
    @State private var power: PowerResult?

    private var coach: CoachModel? { store.coach }
    private var sport: String { coach?.sportMode ?? "cycling" }
    private var showsBike: Bool { sport != "running" }
    private var showsRun: Bool { sport != "cycling" }

    var body: some View {
        Group {
            if store.summary == nil && coach == nil {
                if store.isLoading { LoadingStateView() } else {
                    MessageStateView(symbol: "bolt.heart", title: "No fitness data",
                                     message: store.error ?? "Pull to refresh to load your data.",
                                     actionTitle: "Refresh", action: { Task { await store.refresh() } },
                                     illustration: store.error == nil ? .empty : .sync)
                }
            } else {
                content
            }
        }
        .background(Palette.background)
        .navigationTitle("Fitness")
        .task(id: powerKey) { await loadPower() }
    }

    private var content: some View {
        let load = loadSeries
        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                FitnessHeadline(coach: coach, vo2: store.summary?.vo2, power: power)

                SectionHeader(title: "Training load", subtitle: "Same load model as the Coach tab")
                rangePicker
                ChartCard(title: TrainingLoadChart.title(load.points), subtitle: "Fitness, fatigue and form") { expanded in
                    TrainingLoadChart(points: load.points, tss: load.tss, expanded: expanded, domain: window)
                }

                SectionHeader(title: "Time in zones", subtitle: "Your zones and how long you spent in each")
                zones

                SectionHeader(title: "Trends", subtitle: "Slow changes over weeks, not single days")
                trends

                if showsBike && (coach?.powerVisible ?? true) {
                    SectionHeader(title: "Power", subtitle: "Best efforts of the last 90 days")
                    powerSection
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable { await store.refresh() }
    }

    // MARK: Range

    private var rangePicker: some View {
        Picker("Range", selection: $days) {
            Text("1M").tag(30)
            Text("3M").tag(90)
            Text("6M").tag(180)
            Text("1Y").tag(365)
        }
        .pickerStyle(.segmented)
        .accessibilityLabel("Chart range")
    }

    private var cutoff: Date { Calendar.current.date(byAdding: .day, value: -days, to: Date()) ?? Date() }
    /// One time window for every dated chart on this tab, so dates line up between charts.
    private var window: ClosedRange<Date> { cutoff...Date() }

    // MARK: Zones

    @ViewBuilder
    private var zones: some View {
        let windows = coach?.zoneTime?.windows ?? []
        let w = windows.first { $0.days == zoneDays } ?? windows.last
        VStack(alignment: .leading, spacing: 12) {
            if !windows.isEmpty {
                Picker("Zone window", selection: $zoneDays) {
                    ForEach(windows) { win in Text(Self.windowLabel(win.days)).tag(win.days) }
                }
                .pickerStyle(.segmented)
            }
            if let coach, showsBike {
                if !coach.zones.power.isEmpty {
                    ZoneTimeCard(title: "Power zones", unit: "W", names: Self.powerNames, ranges: coach.zones.power,
                                 colors: ChartStyle.zones, secs: w?.power,
                                 caption: Self.count(w?.powerRides, one: "1 ride with power", many: "%lld rides with power"),
                                 emptyText: "No rides with power in this window.", showsMix: true)
                }
                ZoneTimeCard(title: "Heart-rate zones", unit: "bpm", names: Self.hrNames, ranges: coach.zones.hr,
                             colors: Self.hrColors, secs: w?.hr,
                             caption: Self.count(w?.hrRides, one: "1 ride, by its average heart rate", many: "%lld rides, by their average heart rate"),
                             emptyText: "No rides with heart rate in this window.", showsMix: false)
            }
            if let coach, showsRun, let rz = coach.runZones {
                if !rz.hr.isEmpty {
                    ZoneTimeCard(title: "Run heart-rate zones", unit: "bpm", names: Self.hrNames, ranges: rz.hr,
                                 colors: Self.hrColors, secs: w?.runHr,
                                 caption: Self.count(w?.hrRuns, one: "1 run, by its average heart rate", many: "%lld runs, by their average heart rate"),
                                 emptyText: "No runs with heart rate in this window.", showsMix: false)
                }
                if !rz.pace.isEmpty { RunPaceZonesCard(rows: rz.pace) }
            }
            if coach?.zoneTime == nil {
                Text("Time in zones comes with the next coach update. Pull to refresh.")
                    .font(.caption).foregroundColor(.secondary)
            }
        }
    }

    static let powerNames = ["Recovery", "Endurance", "Tempo", "Threshold", "VO2max", "Anaerobic", "Sprint"]
    static let hrNames = ["Recovery", "Endurance", "Tempo", "Threshold", "Max"]
    /// Five heart-rate zones on the same one-hue ramp as the seven power zones (same picks as the web).
    static let hrColors: [Color] = [0, 2, 3, 5, 6].map { ChartStyle.zone($0) }

    static func windowLabel(_ days: Int) -> String {
        days == 7 ? String(localized: "7 days") : String(format: String(localized: "%lld weeks"), days / 7)
    }

    static func count(_ n: Int?, one: String, many: String) -> String? {
        guard let n, n > 0 else { return nil }
        return n == 1 ? L(one) : String(format: L(many), n)
    }

    // MARK: Trends

    @ViewBuilder
    private var trends: some View {
        VStack(alignment: .leading, spacing: 12) {
            let weeks = weeklyHours
            if !weeks.isEmpty {
                ChartCard(title: "Weekly hours", subtitle: "Training time per week, without commutes") { expanded in
                    WeeklyHoursChart(weeks: weeks, expanded: expanded, domain: window)
                }
            }
            if showsBike, let t = power?.trend, !t.series.isEmpty {
                Card {
                    VStack(alignment: .leading, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Best power by month").font(.subheadline.weight(.semibold))
                            Text("Best 1, 5, 20 and 60 minutes of the last 12 months").font(.caption).foregroundColor(.secondary)
                        }
                        PowerTrendView(t: t, wkg: false)
                    }
                }
            }
            if let vo2 = store.summary?.vo2, !vo2.weeks.isEmpty {
                ChartCard(title: "VO2max", subtitle: "Cycling estimate merged with Apple Watch") { expanded in
                    VO2Chart(data: vo2, days: days, expanded: expanded, domain: window)
                }
            }
            if showsBike, let d = coach?.durability, d.ready {
                Card {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("Durability").font(.subheadline.weight(.semibold))
                            Spacer()
                            if let p = d.pct20After2000 {
                                Text(verbatim: "\(p)%").font(.title3.weight(.bold)).monospacedDigit()
                            }
                        }
                        Text(d.text).font(.footnote).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
                        if let t = d.trendText { Text(t).font(.caption).foregroundColor(.secondary) }
                    }
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    // MARK: Power

    @ViewBuilder
    private var powerSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let r = power, r.hasData {
                PowerCards(r: r)
            } else if store.powerSource == nil {
                Card {
                    Text("Rides with a power meter show up here once they are synced.")
                        .font(.footnote).foregroundColor(.secondary)
                }
            }
            NavigationLink {
                PowerView()
            } label: {
                HStack {
                    Label("Power curve, profile and records", systemImage: "bolt.fill")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundColor(.secondary)
                        .accessibilityHidden(true)
                }
                .padding(Palette.cardPadding)
                .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private struct PowerKey: Equatable { let rev: Int; let options: PowerOptions }

    private var powerOptions: PowerOptions {
        PowerOptions(window: "90d", compare: "", sport: "all", sex: sex, ftp: coach?.ftp ?? 0, plain: plain, today: Fmt.isoDay(Date()))
    }
    private var powerKey: PowerKey { PowerKey(rev: store.powerSource?.rev ?? 0, options: powerOptions) }

    private func loadPower() async {
        guard showsBike, let src = store.powerSource else { power = nil; return }
        let opts = powerOptions
        if let hit = powerVM.cached(src, opts) { power = hit; return }
        let r = await powerVM.load(source: src, options: opts, engineSources: store.workoutEngineSources)
        if Task.isCancelled { return }
        power = r
    }

    // MARK: Training load (moved here from the Health tab)

    /// The PMC dates parsed once per export (thousands of DateFormatter parses ran on every redraw).
    private static var pmcDays: (key: String, days: [Date?])?

    private func parsedPMCDays(_ dates: [String]) -> [Date?] {
        let key = "\(store.summary?.exported_at ?? "")|\(dates.count)|\(dates.first ?? "")|\(dates.last ?? "")"
        if let c = Self.pmcDays, c.key == key { return c.days }
        let days = dates.map { Fmt.localDate($0) }
        Self.pmcDays = (key, days)
        return days
    }

    private var loadSeries: (points: [TrainingLoadChart.Point], tss: [Date: Double]) {
        guard let pmc = store.summary?.pmc, let dates = pmc.dates else { return ([], [:]) }
        let days = parsedPMCDays(dates)
        let cut = cutoff
        var out: [TrainingLoadChart.Point] = []
        var tss: [Date: Double] = [:]
        for (i, day) in days.enumerated() {
            guard let d = day else { continue }
            if let v = pmc.tss?[safe: i] ?? nil { tss[d] = v }
            guard d >= cut else { continue }
            if let v = pmc.ctl?[safe: i] ?? nil { out.append(.init(date: d, series: "Fitness", value: v)) }
            if let v = pmc.atl?[safe: i] ?? nil { out.append(.init(date: d, series: "Fatigue", value: v)) }
            if let v = pmc.tsb?[safe: i] ?? nil { out.append(.init(date: d, series: "Form", value: v)) }
        }
        return (out, tss)
    }

    // MARK: Weekly hours

    private var weeklyHours: [WeeklyHoursChart.Week] {
        var cal = Calendar(identifier: .iso8601)
        cal.timeZone = .current
        guard let start = cal.dateInterval(of: .weekOfYear, for: cutoff)?.start else { return [] }
        var byWeek: [Date: (secs: Double, tss: Double, n: Int)] = [:]
        for a in store.activities where !a.isCommute {
            guard let d = a.date, d >= start, let mt = a.moving_time, mt > 0,
                  let mon = cal.dateInterval(of: .weekOfYear, for: d)?.start else { continue }
            var e = byWeek[mon] ?? (secs: 0, tss: 0, n: 0)
            e.secs += Double(mt); e.tss += a.tss ?? 0; e.n += 1
            byWeek[mon] = e
        }
        guard !byWeek.isEmpty else { return [] }
        var out: [WeeklyHoursChart.Week] = []
        var mon = start
        while mon <= Date() {
            let e = byWeek[mon]
            out.append(.init(mon: mon, hours: (e?.secs ?? 0) / 3600, tss: e?.tss ?? 0, sessions: e?.n ?? 0))
            guard let next = cal.date(byAdding: .day, value: 7, to: mon) else { break }
            mon = next
        }
        return out
    }
}

// MARK: - Headline figures

private struct FitnessHeadline: View {
    let coach: CoachModel?
    let vo2: VO2Data?
    let power: PowerResult?

    private var sport: String { coach?.sportMode ?? "cycling" }
    private var form: CoachGlance.Form? { coach?.glance?.form }

    private func kpi(_ key: String) -> CoachKPI? { coach?.kpis.first { $0.key == key } }

    private var ftpSub: String? {
        guard let f = coach?.ftpInfo else { return nil }
        if f.source == "manual" { return String(localized: "set manually") }
        switch f.confidence {
        case "high": return String(localized: "high confidence")
        case "medium": return String(localized: "medium confidence")
        case "low": return String(localized: "low confidence")
        default: return nil
        }
    }

    private var weight: Double? {
        if let w = power?.weight, w > 0 { return w }
        return vo2?.latest?.weight_kg
    }

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10, alignment: .top)], spacing: 10) {
            if let f = form {
                StatTile(title: Terms.t("Fitness"), value: String(format: "%.0f", f.ctl),
                         sub: f.ctlDelta7.map { Fmt.signed($0) + " " + String(localized: "in 7 days") }, accent: .secondary)
                StatTile(title: Terms.t("Form"), value: Fmt.signed(f.tsb, decimals: 0), sub: f.label, accent: .secondary)
            } else if let ctl = kpi("ctl"), let tsb = kpi("tsb") {
                StatTile(title: Terms.t("Fitness"), value: ctl.value, sub: ctl.sub, accent: .secondary)
                StatTile(title: Terms.t("Form"), value: tsb.value, sub: tsb.sub, accent: .secondary)
            }
            if sport != "running", let c = coach, c.ftp > 0 {
                StatTile(title: "FTP", value: "\(c.ftp) W", sub: ftpSub, accent: .secondary)
                StatTile(title: "W/kg", value: weight.map { String(format: "%.2f", Double(c.ftp) / $0) } ?? "\u{2014}",
                         sub: weight.map { String(format: String(localized: "at %.1f kg"), $0) } ?? String(localized: "no weight yet"),
                         accent: .secondary)
            }
            if let v = vo2?.latest?.value {
                StatTile(title: "VO2max", value: String(format: "%.1f", v), sub: "ml/kg/min", accent: .secondary)
            }
            if sport != "cycling", let r = coach?.thresholds?.run {
                if let p = r.paceText {
                    StatTile(title: "Run threshold pace", value: p, sub: r.paceSource, accent: .secondary)
                }
                if let l = r.lthr {
                    StatTile(title: "Run threshold heart rate", value: "\(l) bpm", sub: r.lthrSource, accent: .secondary)
                }
            }
        }
    }
}

// MARK: - Zone table with time in zone

/// One row per zone: name and range, a bar for the share of time, hours and percent. Without time data it is the
/// plain zone table (ranges only), so the athlete always sees the zones.
private struct ZoneTimeCard: View {
    let title: String
    let unit: String
    let names: [String]
    let ranges: [[String]]          // [zone, range] from the engine, e.g. ["Z2", "116–158"]
    let colors: [Color]
    let secs: [Double]?
    let caption: String?
    let emptyText: String
    let showsMix: Bool

    private var total: Double { (secs ?? []).reduce(0, +) }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text(L(title)).font(.subheadline.weight(.semibold))
                    Spacer()
                    if total > 0 { Text(Fmt.duration(Int(total))).font(.caption).foregroundColor(.secondary).monospacedDigit() }
                }
                ForEach(Array(ranges.enumerated()), id: \.offset) { i, row in
                    zoneRow(i, row)
                }
                if total > 0 {
                    if showsMix, let s = secs, s.count == 7 { mixLine(s) }
                    if let caption { Text(caption).font(.caption).foregroundColor(.secondary) }
                } else {
                    Text(L(emptyText)).font(.caption).foregroundColor(.secondary)
                }
            }
        }
    }

    private func zoneRow(_ i: Int, _ row: [String]) -> some View {
        let zone = row.first ?? "Z\(i + 1)"
        let range = row.count > 1 ? "\(row[1]) \(unit)" : ""
        let name = i < names.count ? L(names[i]) : ""
        let s = (secs ?? [])[safe: i] ?? 0
        let share = total > 0 ? s / total : 0
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(zone).font(.footnote.weight(.semibold)).monospacedDigit()
                Text(name).font(.footnote)
                Spacer(minLength: 6)
                Text(range).font(.footnote).monospacedDigit().foregroundColor(.secondary)
            }
            if total > 0 {
                HStack(spacing: 8) {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Palette.sunken)
                            Capsule().fill(colors[safe: i] ?? ChartStyle.zone(i))
                                .frame(width: max(share > 0 ? 3 : 0, geo.size.width * share))
                        }
                    }
                    .frame(height: 8)
                    Text(verbatim: s > 0 ? "\(Fmt.duration(Int(s))) \u{00B7} \(Int((share * 100).rounded()))%" : "\u{2013}")
                        .font(.caption).monospacedDigit().foregroundColor(.secondary)
                        .frame(minWidth: 92, alignment: .trailing)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(zone) \(name), \(range)"))
        .accessibilityValue(Text(verbatim: total > 0 ? "\(Fmt.duration(Int(s))), \(Int((share * 100).rounded())) %" : ""))
    }

    /// Easy (Z1–Z2), Z3 and Z4+ shares against the usual 80 / 10 / 10 guide, the split the Coach tab uses.
    private func mixLine(_ s: [Double]) -> some View {
        let t = max(total, 1)
        let easy = Int(((s[0] + s[1]) / t * 100).rounded()), mid = Int((s[2] / t * 100).rounded())
        let hard = Int(((s[3] + s[4] + s[5] + s[6]) / t * 100).rounded())
        return Text(String(format: String(localized: "Easy %lld%% \u{00B7} Z3 %lld%% \u{00B7} Z4+ %lld%% (guide 80 \u{00B7} 10 \u{00B7} 10)"), easy, mid, hard))
            .font(.footnote.weight(.semibold)).monospacedDigit()
    }
}

private struct RunPaceZonesCard: View {
    let rows: [[String]]            // [zone, range, label]

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 8) {
                Text("Run pace zones").font(.subheadline.weight(.semibold))
                ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Circle().fill(ChartStyle.zone(i)).frame(width: 8, height: 8).accessibilityHidden(true)
                        Text(row.first ?? "").font(.footnote.weight(.semibold))
                        Text(row.count > 2 ? L(row[2]) : "").font(.footnote)
                        Spacer(minLength: 6)
                        Text(row.count > 1 ? row[1] : "").font(.footnote).monospacedDigit().foregroundColor(.secondary)
                    }
                    .accessibilityElement(children: .combine)
                }
                Text("Pace zones come from your threshold pace; time per pace zone is not measured yet.")
                    .font(.caption).foregroundColor(.secondary)
            }
        }
    }
}

// MARK: - Weekly hours chart

struct WeeklyHoursChart: View {
    struct Week: Identifiable {
        let mon: Date
        let hours: Double
        let tss: Double
        let sessions: Int
        var id: Date { mon }
    }
    let weeks: [Week]
    var expanded = false
    var domain: ClosedRange<Date>? = nil
    @State private var selected: Date?

    private var sel: Week? { selected.flatMap { s in weeks.first { $0.mon == s } } }
    private var average: Double {
        let done = weeks.dropLast()                       // the current week is still running
        return done.isEmpty ? 0 : done.map(\.hours).reduce(0, +) / Double(done.count)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            chart.frame(height: expanded ? nil : 150)
        }
    }

    private func hoursText(_ h: Double) -> String { Fmt.duration(Int((h * 3600).rounded())) }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            if let w = sel {
                Text(hoursText(w.hours)).font(.title3.weight(.bold)).monospacedDigit()
                Text(Terms.t(String(format: String(localized: "%lld sessions \u{00B7} %lld TSS"), w.sessions, Int(w.tss.rounded()))))
                    .font(.caption).foregroundColor(.secondary)
                Spacer()
                Text("Week of \(Fmt.dayMonth(w.mon))").font(.caption).foregroundColor(.secondary)
            } else {
                Text(hoursText(average)).font(.title3.weight(.bold)).monospacedDigit()
                Text("average per week").font(.caption).foregroundColor(.secondary)
                Spacer()
            }
        }
    }

    private var chart: some View {
        Chart {
            ForEach(weeks) { w in
                BarMark(x: .value("Week", w.mon, unit: .weekOfYear), y: .value("Hours", w.hours))
                    .foregroundStyle(Palette.fitness.opacity(sel == nil || sel?.mon == w.mon ? 1 : 0.35))
                    .cornerRadius(ChartStyle.barRadius)
            }
            if average > 0 {
                RuleMark(y: .value("Average", average))
                    .foregroundStyle(ChartStyle.zero)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
            }
        }
        .chartXScale(domain: domain ?? (weeks.first?.mon ?? Date())...(Date()))
        .chartAxesStyle()
        .chartTapSelection($selected, scrub: false, snapTo: weeks.map(\.mon))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Weekly training hours")
        .accessibilityValue(String(format: String(localized: "Average %@ per week, latest week %@"),
                                   hoursText(average), hoursText(weeks.last?.hours ?? 0)))
    }
}
