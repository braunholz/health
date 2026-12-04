import SwiftUI
import Charts

// MARK: - Score drill-down (B86): tap a driver row of a score sheet, see its last 30 days and one plain sentence.
// Data: `scores.<kind>.history` (one row per day, a day without data has no values) and the driver's `plot` / `explain`
// from the engine. Gaps stay gaps: lines break, bars are simply absent, nothing is drawn as zero.

private enum DrillDay {
    static let parser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
    static func date(_ iso: String) -> Date? { parser.date(from: iso) }
}

/// One point of one series of the driver chart.
private struct DrillPoint: Identifiable {
    let id: String
    let date: Date
    let value: Double
    let series: String      // label of the series
    let segment: Int        // consecutive days with a value share a segment, so a gap breaks the line
}

/// Value formats of `plot.fmt`.
private enum DrillFormat {
    static func hoursMinutes(_ hours: Double) -> String {
        let total = Int((hours * 60).rounded())
        let h = total / 60, m = total % 60
        if h == 0 { return "\(m) min" }
        return m == 0 ? "\(h) h" : "\(h) h \(String(format: "%02d", m))"
    }

    static func clock(_ minutes: Double) -> String {
        let m = ((Int(minutes.rounded()) % 1440) + 1440) % 1440
        return String(format: "%02d:%02d", m / 60, m % 60)
    }

    static func text(_ v: Double, _ fmt: String?) -> String {
        switch fmt {
        case "h": return hoursMinutes(v)
        case "min": return "\(Int(v.rounded())) min"
        case "pct": return "\(Int(v.rounded()))%"
        case "clock": return clock(v)
        case "tss": return "\(Int(v.rounded())) TSS"
        case "ms": return "\(Int(v.rounded())) ms"
        case "bpm": return "\(Int(v.rounded())) bpm"
        default: return Fmt.number(v)
        }
    }

    /// Short form for axis labels.
    static func axis(_ v: Double, _ fmt: String?) -> String {
        switch fmt {
        case "h": return "\(Int(v.rounded())) h"
        case "clock": return clock(v)
        case "pct": return "\(Int(v.rounded()))%"
        default: return Fmt.number(v)
        }
    }
}

struct ScoreDriverDetail: View {
    let kind: ScoreKind
    let driver: CoachScoreDriver
    let rows: [CoachScoreRow]

    @State private var selected: Date?

    private var plot: CoachScorePlot? { driver.plot }
    private var fmt: String? { plot?.fmt }

    /// All series (the plotted fields) as points; a field missing on a day gives no point.
    private var series: [DrillPoint] {
        guard let plot else { return [] }
        var out: [DrillPoint] = []
        for (i, key) in plot.keys.enumerated() {
            let label = plot.labels.flatMap { i < $0.count ? $0[i] : nil } ?? driver.name
            var segment = 0
            var previous: Date?
            for r in rows {
                guard let d = DrillDay.date(r.date), let v = r.values[key] else { previous = nil; continue }
                if previous == nil, !out.isEmpty, out.last?.series == label { segment += 1 }
                out.append(DrillPoint(id: "\(key)-\(r.date)", date: d, value: v, series: label, segment: segment))
                previous = d
            }
        }
        return out
    }

    /// The reference line (your need, your usual) with the same gap rule.
    private var reference: [DrillPoint] {
        guard let key = plot?.ref else { return [] }
        let label = plot?.refLabel ?? key
        var out: [DrillPoint] = []
        var segment = 0
        var previous: Date?
        for r in rows {
            guard let d = DrillDay.date(r.date), let v = r.values[key] else { previous = nil; continue }
            if previous == nil, !out.isEmpty { segment += 1 }
            out.append(DrillPoint(id: "ref-\(r.date)", date: d, value: v, series: label, segment: segment))
            previous = d
        }
        return out
    }

    /// Shaded band on the days that carry both fields (only today has the strain target).
    private var band: (date: Date, low: Double, high: Double)? {
        guard let f = plot?.band, f.count == 2,
              let r = rows.last(where: { $0.values[f[0]] != nil && $0.values[f[1]] != nil }),
              let d = DrillDay.date(r.date), let lo = r.values[f[0]], let hi = r.values[f[1]] else { return nil }
        return (d, lo, hi)
    }

    private var hasData: Bool { !series.isEmpty }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header
                if hasData {
                    Card { chartBlock }
                    Text("Days without data are left out, not counted as zero.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    Card {
                        Text("Not enough data for a chart yet.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .sheetSurface()
        .navigationTitle(driver.name)
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: header

    private var header: some View {
        let (word, level, symbol) = ScoreSheet.effect(driver.effect)
        return Card {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline) {
                    if let v = driver.value {
                        Text(v)
                            .tokenFont(28, weight: .semibold, relativeTo: .title, tracking: Tokens.Tracking.display)
                            .monospacedDigit()
                            .lineLimit(1).minimumScaleFactor(0.6)
                    }
                    Spacer(minLength: 8)
                    Label(word, systemImage: symbol)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Palette.levelText(level))
                }
                if let t = driver.text, !t.isEmpty {
                    Text(t).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
                if let e = driver.explain, !e.isEmpty {
                    Text(e).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: chart

    private var chartBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Last \(rows.count) days")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
            chart
                .frame(height: 200)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(driver.name)
                .accessibilityValue(spokenSummary)
            if let b = band {
                Text(verbatim: "\(plot?.bandLabel ?? "") \(Int(b.low))–\(Int(b.high))")
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            readout
        }
    }

    private var bars: Bool { plot?.kind == "bar" }

    private var domain: ClosedRange<Date> {
        let ds = rows.compactMap { DrillDay.date($0.date) }
        guard let a = ds.first, let b = ds.last else { return Date()...Date() }
        let cal = Calendar.current
        return (cal.date(byAdding: .hour, value: -12, to: a) ?? a)...(cal.date(byAdding: .hour, value: 12, to: b) ?? b)
    }

    private var chart: some View {
        let pts = series
        let multi = Set(pts.map(\.series)).count > 1
        return Chart {
            if let b = band {
                RectangleMark(xStart: .value("From", b.date.addingTimeInterval(-43_200)), xEnd: .value("To", b.date.addingTimeInterval(43_200)),
                              yStart: .value("Low", b.low), yEnd: .value("High", b.high))
                    .foregroundStyle(Tokens.Colors.tertiary.opacity(0.3))
            }
            ForEach(reference) { p in
                LineMark(x: .value("Day", p.date, unit: .day), y: .value(p.series, p.value),
                         series: .value("Reference", "ref-\(p.segment)"))
                    .foregroundStyle(Tokens.Colors.tertiary)
                    .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            }
            ForEach(pts) { p in
                if bars {
                    BarMark(x: .value("Day", p.date, unit: .day), y: .value(p.series, p.value))
                        .foregroundStyle(Palette.fitness)
                        .cornerRadius(ChartStyle.barRadius)
                } else {
                    LineMark(x: .value("Day", p.date, unit: .day), y: .value(p.series, p.value),
                             series: .value("Segment", "\(p.series)-\(p.segment)"))
                        .foregroundStyle(by: .value("Series", p.series))
                        .lineStyle(StrokeStyle(lineWidth: 2))
                    PointMark(x: .value("Day", p.date, unit: .day), y: .value(p.series, p.value))
                        .foregroundStyle(by: .value("Series", p.series))
                        .symbolSize(18)
                }
            }
            if let d = selected {
                RuleMark(x: .value("Day", d, unit: .day))
                    .foregroundStyle(ChartHighlight.rule)
                    .lineStyle(ChartHighlight.ruleStyle)
            }
        }
        .chartForegroundStyleScale(range: [Palette.fitness, Tokens.Colors.secondary])
        .chartLegend(multi ? .visible : .hidden)
        .chartXScale(domain: domain)
        .chartXAxis {
            AxisMarks(values: .stride(by: .day, count: 7)) { _ in
                AxisValueLabel(format: .dateTime.day().month(.abbreviated)).font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: ChartStyle.gridStroke).foregroundStyle(ChartStyle.grid)
                AxisValueLabel {
                    if let v = value.as(Double.self) { Text(DrillFormat.axis(v, fmt)) }
                }
                .font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
            }
        }
        .chartXSelection(value: $selected)
    }

    /// The tapped day: date and every plotted value, or "No data" for a gap.
    @ViewBuilder
    private var readout: some View {
        if let d = selected, let row = rows.first(where: { DrillDay.date($0.date).map { Calendar.current.isDate($0, inSameDayAs: d) } ?? false }) {
            let parts: [String] = (plot?.keys ?? []).enumerated().compactMap { i, key in
                guard let v = row.values[key] else { return nil }
                let label = plot?.labels.flatMap { i < $0.count ? $0[i] : nil }
                let value = DrillFormat.text(v, fmt)
                return (plot?.keys.count ?? 0) > 1 ? "\(label ?? key) \(value)" : value
            }
            let text = parts.isEmpty ? L("No data") : parts.joined(separator: " · ")
            (Text(Fmt.dayMonth(DrillDay.date(row.date))).font(.footnote.weight(.semibold))
                + Text("  \(text)").font(.footnote.monospacedDigit()))
                .foregroundStyle(.primary)
        } else {
            Text("Tap the chart for a day.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    /// VoiceOver summary of the chart: how many days have data, latest, lowest, highest of the first series.
    private var spokenSummary: String {
        guard let key = plot?.keys.first else { return "" }
        let vals = rows.compactMap { r in r.values[key].map { (r.date, $0) } }
        guard let last = vals.last, let lo = vals.min(by: { $0.1 < $1.1 }), let hi = vals.max(by: { $0.1 < $1.1 }) else { return L("No data") }
        let f = { (v: Double) in DrillFormat.text(v, fmt) }
        let counts = String(localized: "Last \(rows.count) days, \(vals.count) with data.")
        let range = String(localized: "Latest \(f(last.1)), lowest \(f(lo.1)), highest \(f(hi.1)).")
        return [counts, range, driver.explain ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
    }
}
