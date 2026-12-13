import SwiftUI
import Charts

/// Sleep stages as shown in the Health tab (B57). Colours reuse the app palette.
enum SleepStage: String, CaseIterable {
    case deep = "Deep", core = "Core", rem = "REM", unspecified = "Asleep", awake = "Awake"

    var color: Color {
        switch self {
        case .deep: return Palette.training
        case .core: return Palette.commute
        case .rem: return Palette.form
        case .unspecified: return Color(.systemGray3)
        case .awake: return Palette.fatigue
        }
    }

    func minutes(_ m: HealthMetric) -> Double? {
        switch self {
        case .deep: return m.sleep_deep_min
        case .core: return m.sleep_core_min
        case .rem: return m.sleep_rem_min
        case .unspecified: return m.sleep_unspec_min
        case .awake: return m.sleep_awake_min
        }
    }
}

/// "7 h 50" / "1 h 05" / "40 min" (rule 9: no "7.8 h", no "7 h 50 min").
func hoursMinutes(_ minutes: Double) -> String {
    let total = Int(minutes.rounded())
    return total >= 60 ? "\(total / 60) h \(String(format: "%02d", total % 60))" : "\(total) min"
}

/// 07:05 from minutes since midnight (negative = the evening before).
private func clockText(_ minutes: Double) -> String {
    let m = ((Int(minutes.rounded()) % 1440) + 1440) % 1440
    return String(format: "%02d:%02d", m / 60, m % 60)
}

/// "Last night" card plus 14 / 30 night stage bars. Shows nothing when no night has sleep detail
/// (no Apple Watch, permission not given yet, or the server has no detail yet).
struct SleepDetailSection: View {
    let metrics: [HealthMetric]
    @State private var nights = 14

    private var withDetail: [HealthMetric] { metrics.filter { $0.hasSleepDetail } }

    var body: some View {
        if let last = withDetail.last {
            VStack(alignment: .leading, spacing: 16) {
                SectionHeader(title: "Last night", subtitle: "Sleep stages and overnight readings")
                LastNightCard(night: last, all: metrics)
                Picker("Nights", selection: $nights) {
                    Text("14 nights").tag(14)
                    Text("30 nights").tag(30)
                }
                .pickerStyle(.segmented)
                ChartCard(title: "Sleep stages", subtitle: "Hours asleep per night, by stage") { expanded in
                    SleepStagesChart(nights: Array(withDetail.suffix(nights)), window: nights, expanded: expanded)
                }
            }
        }
    }
}

struct LastNightCard: View {
    let night: HealthMetric
    let all: [HealthMetric]

    private var title: String {
        guard let d = night.day else { return L("Last night") }
        let age = Calendar.current.dateComponents([.day], from: d, to: Calendar.current.startOfDay(for: Date())).day ?? 0
        return age <= 1 ? L("Last night") : L("Latest night")
    }

    private var parts: [(SleepStage, Double)] {
        [SleepStage.deep, .core, .rem, .unspecified].compactMap { st in
            guard let v = st.minutes(night), v > 0 else { return nil }
            return (st, v)
        }
    }

    var body: some View {
        let asleep = night.stageAsleepMin ?? 0
        let awake = night.sleep_awake_min ?? 0
        let bar = parts + (awake > 0 ? [(SleepStage.awake, awake)] : [])
        Card {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    Text(title).font(.subheadline.weight(.semibold))
                    Spacer()
                    Text(night.day.map { Fmt.dayMonth($0) } ?? "").font(.caption).foregroundColor(.secondary)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(hoursMinutes(asleep)).font(.title2.weight(.bold)).monospacedDigit()
                    Text(timesText).font(.caption).foregroundColor(.secondary)
                }
                ZoneBar(parts: bar.map { $0.1 }, colors: bar.map { $0.0.color }, height: 14)
                FlowLayout(spacing: 12) {
                    ForEach(Array(bar.enumerated()), id: \.offset) { _, p in
                        HStack(spacing: 4) {
                            Circle().fill(p.0.color).frame(width: 7, height: 7)
                            Text("\(L(p.0.rawValue)) \(hoursMinutes(p.1))").font(.caption).monospacedDigit()
                        }
                    }
                }
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    if let n = night.sleep_awakenings {
                        StatTile(title: "Awakenings", value: "\(n)", sub: night.sleep_awake_min.map { String(format: L("%@ awake"), hoursMinutes($0)) })
                    }
                    if let r = night.resp_rate {
                        StatTile(title: "Breathing rate", value: String(format: "%.1f /min", r), sub: L("while asleep"))
                    }
                    if let s = night.spo2_pct {
                        StatTile(title: "Blood oxygen", value: String(format: "%.0f %%", s), sub: L("average while asleep"))
                    }
                    if let t = night.wrist_temp_c {
                        if let dev = SleepAnalysis.wristTempDeviation(of: night, in: all) {
                            StatTile(title: "Wrist temperature", value: Fmt.signed(dev, decimals: 1) + " °C",
                                     sub: String(format: L("%.1f °C vs your usual"), t))
                        } else {
                            StatTile(title: "Wrist temperature", value: String(format: "%.1f °C", t),
                                     sub: L("Usual range after 5 nights"))
                        }
                    }
                    if let h = night.hrv_night_ms {
                        StatTile(title: "Overnight HRV", value: String(format: "%.0f ms", h), sub: L("while asleep"))
                    }
                    if let h = night.hr_night_min {
                        StatTile(title: "Lowest overnight heart rate", value: String(format: "%.0f bpm", h), sub: L("while asleep"))
                    }
                }
            }
        }
    }

    /// "Asleep 23:12 – 06:52 · in bed 7 h 50" with whatever is known.
    private var timesText: String {
        var items: [String] = []
        if let a = night.sleep_onset_min, let b = night.sleep_wake_min {
            items.append(String(format: L("Asleep %@ – %@"), clockText(a), clockText(b)))
        }
        if let bed = night.sleep_inbed_min { items.append(String(format: L("in bed %@"), hoursMinutes(bed))) }
        return items.isEmpty ? L("asleep") : items.joined(separator: " · ")
    }
}

/// Stacked bars per night (asleep stages), tap or drag for the numbers of one night.
struct SleepStagesChart: View {
    struct Bar: Identifiable {
        let id: String
        let date: Date
        let stage: SleepStage
        let hours: Double
    }
    let nights: [HealthMetric]
    let window: Int
    var expanded = false

    @State private var selected: Date?

    private static let stages: [SleepStage] = [.deep, .core, .rem, .unspecified]
    private static let colors: KeyValuePairs<String, Color> = [
        SleepStage.deep.rawValue: SleepStage.deep.color, SleepStage.core.rawValue: SleepStage.core.color,
        SleepStage.rem.rawValue: SleepStage.rem.color, SleepStage.unspecified.rawValue: SleepStage.unspecified.color]

    private var bars: [Bar] {
        nights.flatMap { m -> [Bar] in
            guard let d = m.day else { return [] }
            return Self.stages.compactMap { st in
                guard let v = st.minutes(m), v > 0 else { return nil }
                return Bar(id: "\(m.date)-\(st.rawValue)", date: d, stage: st, hours: v / 60)
            }
        }
    }
    private var sel: HealthMetric? {
        selected.flatMap { s in nearest(nights.filter { $0.day != nil }, to: s) { $0.day ?? s } }
    }
    private var domain: ClosedRange<Date> {
        let end = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: Date())) ?? Date()
        let start = Calendar.current.date(byAdding: .day, value: -window, to: end) ?? end
        return start...end
    }

    var body: some View {
        if nights.count < 2 {
            Text("Not enough nights with sleep stages yet").font(.footnote).foregroundColor(.secondary)
                .frame(maxWidth: .infinity, minHeight: 60)
        } else if expanded {
            AdaptiveChartLayout {
                VStack(alignment: .leading, spacing: 8) { header; chart }
            } side: {
                detail
            }
        } else {
            VStack(alignment: .leading, spacing: 8) { header; chart.frame(height: 170) }
        }
    }

    private var header: some View {
        let m = sel ?? nights.last
        return HStack(alignment: .firstTextBaseline) {
            Text(m?.stageAsleepMin.map { hoursMinutes($0) } ?? "—")
                .font(.title3.weight(.bold)).monospacedDigit().contentTransition(.numericText())
            if let m, let w = m.sleep_awake_min, w > 0 {
                Text(String(format: L("%@ awake"), hoursMinutes(w))).font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            Text(sel?.day.map { Fmt.dayMonth($0) } ?? "Latest")
                .font(.caption).foregroundColor(.secondary)
        }
    }

    private var chart: some View {
        Chart {
            ForEach(bars) { b in
                BarMark(x: .value("Night", b.date, unit: .day), y: .value("Hours", b.hours))
                    .foregroundStyle(by: .value("Stage", b.stage.rawValue))
                    .cornerRadius(ChartStyle.barRadius)
            }
            if let d = sel?.day {
                RuleMark(x: .value("Night", d, unit: .day)).foregroundStyle(ChartHighlight.rule).lineStyle(ChartHighlight.ruleStyle)
            }
        }
        .chartForegroundStyleScale(Self.colors)
        .chartLegend(position: .bottom, alignment: .leading)
        .chartXScale(domain: domain)
        .chartYAxisLabel("hours")
        .chartAxesStyle()
        .chartTapSelection($selected, scrub: expanded, snapTo: nights.compactMap(\.day))
    }

    private var detail: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let m = sel, let d = m.day {
                Text(Fmt.dayMonth(d)).font(.headline)
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    StatTile(title: "Asleep", value: m.stageAsleepMin.map { hoursMinutes($0) } ?? "—")
                    StatTile(title: "Deep", value: m.sleep_deep_min.map { hoursMinutes($0) } ?? "—")
                    StatTile(title: "Core", value: m.sleep_core_min.map { hoursMinutes($0) } ?? "—")
                    StatTile(title: "REM", value: m.sleep_rem_min.map { hoursMinutes($0) } ?? "—")
                    StatTile(title: "Awake", value: m.sleep_awake_min.map { hoursMinutes($0) } ?? "—",
                             sub: m.sleep_awakenings.map { String(format: L($0 == 1 ? "%d awakening" : "%d awakenings"), $0) })
                    StatTile(title: "Asleep at", value: m.sleep_onset_min.map { clockText($0) } ?? "—",
                             sub: m.sleep_wake_min.map { String(format: L("woke %@"), clockText($0)) })
                }
            } else {
                Text("Tap or drag across the chart to read a night.").font(.footnote).foregroundColor(.secondary)
            }
        }
    }
}
