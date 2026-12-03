import SwiftUI
import Charts

struct ChartPoint: Identifiable {
    let date: Date
    let value: Double
    /// One point per day: the date is a stable identity (a fresh UUID made Charts re-diff every point on each redraw).
    var id: Date { date }
}

/// Training load (fitness / fatigue / form) and recovery metrics from Apple Health.
struct HealthView: View {
    @EnvironmentObject var store: DataStore
    @EnvironmentObject var health: HealthSync
    @State private var days = 90

    /// Dashboard values plus anything this phone read from Apple Health more recently.
    private var metrics: [HealthMetric] {
        mergedHealth(server: store.summary?.health ?? [], local: health.localDays)
    }

    var body: some View {
        Group {
            if store.summary == nil {
                if store.isLoading { LoadingStateView() } else {
                    MessageStateView(symbol: "heart.text.square", title: "No health data",
                                     message: store.error ?? "Pull to refresh to load your data.",
                                     actionTitle: "Refresh", action: { Task { await store.refresh() } },
                                     illustration: store.error == nil ? .empty : .sync)
                }
            } else {
                content
            }
        }
        .background(Palette.background)
        .navigationTitle("Health")
    }

    private var cutoff: Date {
        Calendar.current.date(byAdding: .day, value: -days, to: Date()) ?? Date()
    }

    private var content: some View {
        // merged once per redraw (it was rebuilt and re-sorted for every chart and tile)
        let metrics = self.metrics
        let load = loadSeries
        return ScrollViewReader { proxy in
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                SourceHealthBanner()
                Picker("Range", selection: $days) {
                    Text("1M").tag(30)
                    Text("3M").tag(90)
                    Text("6M").tag(180)
                    Text("1Y").tag(365)
                }
                .pickerStyle(.segmented)

                SectionHeader(title: "Training load", subtitle: "Same load model as the Coach tab")
                ChartCard(title: TrainingLoadChart.title(load.points), subtitle: "Fitness, fatigue and form") { expanded in
                    TrainingLoadChart(points: load.points, tss: load.tss, expanded: expanded, domain: window)
                }

                SectionHeader(title: "Recovery", subtitle: "From Apple Health")
                AppleHealthCard()
                recoveryTiles(metrics)
                if let trends = store.coach?.trends {
                    SectionHeader(title: "Trends", subtitle: "Slow changes over weeks, not single days. Tap a card for its chart.")
                    TrendsSection(trends: trends) { chart in
                        withAnimation { proxy.scrollTo("chart-" + chart, anchor: .top) }
                    }
                }
                metricCard("Heart rate variability", unit: "ms", color: Palette.form, points: points(\.hrv_ms, in: metrics)).id("chart-hrv")
                metricCard("Resting heart rate", unit: "bpm", color: Palette.fitness, points: points(\.resting_hr, in: metrics)).id("chart-rhr")
                metricCard("Sleep", unit: "h", color: Palette.training, points: points(\.sleep_hours, in: metrics)).id("chart-sleep")
                SleepDetailSection(metrics: metrics)
                if let vo2 = store.summary?.vo2, !vo2.weeks.isEmpty {
                    ChartCard(title: "VO2max", subtitle: "Cycling estimate merged with Apple Watch") { expanded in
                        VO2Chart(data: vo2, days: days, expanded: expanded, domain: window)
                    }
                    .id("chart-vo2")
                }
                metricCard("Steps", unit: "", color: Palette.sport("Walk"), points: metrics.compactMap { m in
                    guard let d = m.day, d >= cutoff, let s = m.steps else { return nil }
                    return ChartPoint(date: d, value: Double(s))
                })
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable { await store.refresh() }
        }
    }

    private func metricCard(_ title: String, unit: String, color: Color, points: [ChartPoint]) -> some View {
        ChartCard(title: title) { expanded in
            MetricChart(title: title, unit: unit, color: color, points: points, expanded: expanded, domain: window)
        }
    }

    /// One time window for every chart on this tab, so dates line up between charts.
    private var window: ClosedRange<Date> { cutoff...Date() }

    private func points(_ kp: KeyPath<HealthMetric, Double?>, in metrics: [HealthMetric]) -> [ChartPoint] {
        metrics.compactMap { m in
            guard let d = m.day, d >= cutoff, let v = m[keyPath: kp] else { return nil }
            return ChartPoint(date: d, value: v)
        }
    }

    // MARK: - Training load

    /// The PMC dates parsed once per export (thousands of DateFormatter parses ran on every redraw of this tab).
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

    // MARK: - Recovery tiles (last 7 days with data vs the 30 days before)

    private func recoveryTiles(_ h: [HealthMetric]) -> some View {
        func avg(_ xs: [Double]) -> Double? { xs.isEmpty ? nil : xs.reduce(0, +) / Double(xs.count) }
        let recent = Array(h.suffix(7)), base = Array(h.dropLast(7).suffix(30))
        func pair(_ kp: KeyPath<HealthMetric, Double?>) -> (Double?, Double?) {
            (avg(recent.compactMap { $0[keyPath: kp] }), avg(base.compactMap { $0[keyPath: kp] }))
        }
        let hrv = pair(\.hrv_ms), rhr = pair(\.resting_hr), sleep = pair(\.sleep_hours)
        let steps = avg(recent.compactMap { $0.steps.map(Double.init) })
        func delta(_ p: (Double?, Double?), _ fmt: String) -> String? {
            guard let a = p.0, let b = p.1 else { return nil }
            return "\(Fmt.signed(a - b, decimals: fmt == "%.1f" ? 1 : 0)) vs 30-day avg"
        }
        return LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            StatTile(title: "HRV", value: hrv.0.map { String(format: "%.0f ms", $0) } ?? "—", sub: delta(hrv, "%.0f"))
            StatTile(title: "Resting HR", value: rhr.0.map { String(format: "%.0f bpm", $0) } ?? "—", sub: delta(rhr, "%.0f"))
            StatTile(title: "Sleep", value: sleep.0.map { String(format: "%.1f h", $0) } ?? "—", sub: delta(sleep, "%.1f"))
            StatTile(title: "Steps", value: steps.map { Fmt.number($0) } ?? "—", sub: "7-day average")
        }
    }
}

// MARK: - Trends (B45): computed by the shared coach engine, so the web dashboard shows the same numbers

struct TrendsSection: View {
    let trends: CoachTrends
    var onSelect: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let w = trends.warning {
                StaleBanner(text: w.text, symbol: "exclamationmark.triangle")
            }
            if trends.hasData {
                if trends.warning == nil {
                    Text(trends.summary).font(.footnote).foregroundColor(.secondary)
                }
                ForEach(trends.metrics) { m in
                    if let chart = m.chart, m.status == "ok" {
                        Button { onSelect(chart) } label: { TrendCard(metric: m, linked: true) }
                            .buttonStyle(.plain)
                            .accessibilityHint("Shows the chart")
                    } else {
                        TrendCard(metric: m, linked: false)
                    }
                }
                Text("Based on your own day-to-day variation: a change only counts when it is clearly bigger than that. Not medical advice.")
                    .font(.caption2).foregroundColor(.secondary)
            } else {
                Card { Text(trends.summary).font(.footnote).foregroundColor(.secondary) }
            }
        }
    }
}

struct TrendCard: View {
    let metric: CoachTrendMetric
    let linked: Bool

    private var arrow: String {
        switch metric.dir {
        case "up": return "arrow.up.right"
        case "down": return "arrow.down.right"
        default: return "arrow.right"
        }
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(metric.label).font(.subheadline.weight(.semibold))
                        if metric.status == "ok" {
                            HStack(spacing: 6) {
                                Image(systemName: arrow).foregroundColor(Palette.level(metric.level))
                                Text(metric.valueText ?? "").font(.title3.weight(.bold)).monospacedDigit()
                                Text(metric.changeText ?? "").font(.caption).foregroundColor(.secondary)
                            }
                        }
                    }
                    Spacer()
                    if metric.status == "ok" {
                        TrendSparkline(values: metric.spark, band: metric.band, color: Palette.level(metric.level))
                    }
                    if linked { Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary) }
                }
                Text(metric.text).font(.footnote).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
                if let y = metric.yearText {
                    Text(y).font(.caption).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// 90 days of the 7-day average with the personal baseline band behind it.
struct TrendSparkline: View {
    let values: [Double?]
    let band: CoachTrendBand?
    let color: Color

    private struct Pt: Identifiable { let id: Int; let value: Double }
    private var pts: [Pt] {
        var out: [Pt] = []
        for (i, v) in values.enumerated() {
            if let v { out.append(Pt(id: i, value: v)) }
        }
        return out
    }

    var body: some View {
        let all = pts.map(\.value) + (band.map { [$0.lo, $0.hi] } ?? [])
        let lo = all.min() ?? 0, hi = all.max() ?? 1
        let pad = max((hi - lo) * 0.15, 0.1)
        Chart {
            if let b = band {
                RectangleMark(xStart: .value("Start", 0), xEnd: .value("End", max(values.count - 1, 1)),
                              yStart: .value("Low", b.lo), yEnd: .value("High", b.hi))
                    .foregroundStyle(Color.secondary.opacity(0.18))
            }
            ForEach(pts) { p in
                LineMark(x: .value("Day", p.id), y: .value("Value", p.value))
                    .foregroundStyle(color)
                    .interpolationMethod(.monotone)
            }
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartYScale(domain: (lo - pad)...(hi + pad))
        .frame(width: 96, height: 38)
        .accessibilityHidden(true)
    }
}

// MARK: - Training load chart (header shows the values at the tapped day)

struct TrainingLoadChart: View {
    struct Point: Identifiable {
        let date: Date
        let series: String
        let value: Double
        var id: String { "\(series)-\(date.timeIntervalSince1970)" }
    }
    let points: [Point]
    let tss: [Date: Double]
    var expanded = false
    var domain: ClosedRange<Date>? = nil
    /// Distinct plotted days, computed once per input instead of on every tap.
    private let days: [Date]

    init(points: [Point], tss: [Date: Double], expanded: Bool = false, domain: ClosedRange<Date>? = nil) {
        self.points = points
        self.tss = tss
        self.expanded = expanded
        self.domain = domain
        days = Array(Set(points.map(\.date))).sorted()
    }

    @State private var selected: Date?

    private var selDay: Date? { selected.flatMap { s in nearest(days, to: s) { $0 } } }
    private func value(_ series: String, _ day: Date?) -> Double? {
        guard let day else { return points.last { $0.series == series }?.value }
        return points.first { $0.series == series && $0.date == day }?.value
    }
    private static let colors: KeyValuePairs<String, Color> = ["Fitness": Palette.fitness, "Fatigue": Palette.fatigue, "Form": Palette.form]

    var body: some View {
        if points.isEmpty {
            HStack(spacing: Tokens.Spacing.m) {
                IllustrationView(kind: .empty, caption: "", size: 40)
                Text("No load data in this range").font(.footnote).foregroundColor(.secondary)
            }
        } else if expanded {
            AdaptiveChartLayout {
                VStack(alignment: .leading, spacing: 8) { header; chart }
            } side: {
                detail
            }
        } else {
            VStack(alignment: .leading, spacing: 8) { header; chart.frame(height: 190) }
        }
    }

    private var header: some View {
        HStack(alignment: .bottom, spacing: 16) {
            readout("Fitness", Palette.fitness, value("Fitness", selDay).map { String(format: "%.0f", $0) })
            readout("Fatigue", Palette.fatigue, value("Fatigue", selDay).map { String(format: "%.0f", $0) })
            readout("Form", Palette.form, value("Form", selDay).map { Fmt.signed($0, decimals: 0) })
            Spacer()
            Text(selDay.map { Fmt.dayMonth($0) } ?? "Latest")
                .font(.caption)
                .foregroundColor(.secondary)
        }
    }

    private func readout(_ name: String, _ c: Color, _ v: String?) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                Circle().fill(c).frame(width: 7, height: 7)
                Text(name).font(.caption).foregroundColor(.secondary)
            }
            Text(v ?? "—").font(.title3.weight(.bold)).monospacedDigit().contentTransition(.numericText())
        }
    }

    private var chart: some View {
        Chart {
            ForEach(points) { p in
                LineMark(x: .value("Date", p.date), y: .value("Value", p.value))
                    .foregroundStyle(by: .value("Series", p.series))
                    .lineStyle(Self.stroke(p.series))
                    .interpolationMethod(.monotone)
            }
            RuleMark(y: .value("Zero", 0)).foregroundStyle(ChartStyle.zero).lineStyle(ChartStyle.gridStroke)
            if let d = selDay {
                RuleMark(x: .value("Date", d)).foregroundStyle(ChartHighlight.rule).lineStyle(ChartHighlight.ruleStyle)
                ForEach(points.filter { $0.date == d }) { p in
                    PointMark(x: .value("Date", p.date), y: .value("Value", p.value))
                        .foregroundStyle(by: .value("Series", p.series))
                        .symbolSize(60)
                }
            }
        }
        .chartForegroundStyleScale(Self.colors)
        .chartLegend(.hidden)                       // the readouts above name each line with its colour
        .chartAxesStyle()
        .chartXScale(domain: domain ?? ((points.first?.date ?? Date())...(points.last?.date ?? Date())))
        .chartTapSelection($selected, scrub: expanded, snapTo: days)
    }

    /// V8: fitness is the solid accent line; fatigue thinner; form dashed, so the three differ without colour too.
    static func stroke(_ series: String) -> StrokeStyle {
        switch series {
        case "Fitness": return StrokeStyle(lineWidth: 2, lineCap: .round)
        case "Form": return StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [4, 3])
        default: return StrokeStyle(lineWidth: 1.5, lineCap: .round)
        }
    }

    /// V8: the card title states the finding of the last 4 weeks of fitness.
    static func title(_ points: [Point]) -> String {
        let fit = points.filter { $0.series == "Fitness" }.sorted { $0.date < $1.date }
        guard let last = fit.last?.date else { return "Fitness, fatigue and form" }
        let from = Calendar.current.date(byAdding: .day, value: -28, to: last) ?? last
        return ChartStyle.fitnessFinding(fit.filter { $0.date >= from }.map(\.value)) ?? "Fitness, fatigue and form"
    }

    @ViewBuilder
    private var detail: some View {
        if let d = selDay {
            VStack(alignment: .leading, spacing: 10) {
                Text(Fmt.dayMonth(d)).font(.headline)
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    StatTile(title: "Training load", value: Terms.t("\(Int((tss[d] ?? 0).rounded())) TSS"), sub: "that day")
                    StatTile(title: "Fitness", value: value("Fitness", d).map { String(format: "%.0f", $0) } ?? "—", sub: "42-day load")
                    StatTile(title: "Fatigue", value: value("Fatigue", d).map { String(format: "%.0f", $0) } ?? "—", sub: "7-day load")
                    StatTile(title: "Form", value: value("Form", d).map { Fmt.signed($0, decimals: 0) } ?? "—", sub: formText(value("Form", d)))
                }
            }
        } else {
            Text("Tap or drag across the chart to read the values of a day.")
                .font(.footnote).foregroundColor(.secondary).padding(.top, 8)
        }
    }

    private func formText(_ v: Double?) -> String {
        guard let v else { return "" }
        return v > 5 ? "fresh" : v > -10 ? "neutral" : v > -30 ? "productive fatigue" : "overreaching"
    }
}

// MARK: - Metric chart (daily dots + 7-day average; header shows the tapped day)

struct MetricChart: View {
    let title: String
    let unit: String
    let color: Color
    let points: [ChartPoint]
    var expanded = false
    var domain: ClosedRange<Date>? = nil

    @State private var selected: Date?

    /// 7-day average and lookup, computed once per input (init) instead of several times per tap.
    private let avg: [ChartPoint]
    private let avgByDate: [Date: Double]

    init(title: String, unit: String, color: Color, points: [ChartPoint], expanded: Bool = false, domain: ClosedRange<Date>? = nil) {
        self.title = title
        self.unit = unit
        self.color = color
        self.points = points
        self.expanded = expanded
        self.domain = domain
        let a = points.indices.map { i in
            let slice = points[max(0, i - 6)...i]
            return ChartPoint(date: points[i].date, value: slice.map(\.value).reduce(0, +) / Double(slice.count))
        }
        avg = a
        avgByDate = Dictionary(a.map { ($0.date, $0.value) }, uniquingKeysWith: { first, _ in first })
    }

    private var sel: ChartPoint? { selected.flatMap { s in nearest(points, to: s) { $0.date } } }
    private func avgAt(_ d: Date) -> Double? { avgByDate[d] }

    var body: some View {
        if points.count < 2 {
            Text("Not enough data in this range").font(.footnote).foregroundColor(.secondary)
                .frame(maxWidth: .infinity, minHeight: 60)
        } else if expanded {
            AdaptiveChartLayout {
                VStack(alignment: .leading, spacing: 8) { header; chart }
            } side: {
                stats
            }
        } else {
            VStack(alignment: .leading, spacing: 8) { header; chart.frame(height: 140) }
        }
    }

    private func fmt(_ v: Double) -> String {
        unit.isEmpty ? Fmt.number(v) : (unit == "h" ? String(format: "%.1f h", v) : String(format: "%.0f \(unit)", v))
    }

    private var header: some View {
        let p = sel ?? points.last
        return HStack(alignment: .firstTextBaseline) {
            Text(p.map { fmt($0.value) } ?? "—")
                .font(.title3.weight(.bold))
                .monospacedDigit()
                .contentTransition(.numericText())
            if let p, let a = avgAt(p.date) {
                Text("7-day avg \(fmt(a))").font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            Text(sel.map { Fmt.dayMonth($0.date) } ?? "Latest").font(.caption).foregroundColor(.secondary)
        }
    }

    private var chart: some View {
        let lo = points.map(\.value).min() ?? 0, hi = points.map(\.value).max() ?? 1
        let pad = max((hi - lo) * 0.15, 1)
        return Chart {
            ForEach(points) { p in
                PointMark(x: .value("Date", p.date), y: .value(title, p.value))
                    .foregroundStyle(color.opacity(0.35))
                    .symbolSize(14)
            }
            ForEach(avg) { p in
                LineMark(x: .value("Date", p.date), y: .value(title, p.value))
                    .foregroundStyle(color)
                    .interpolationMethod(.monotone)
            }
            if let s = sel {
                RuleMark(x: .value("Date", s.date)).foregroundStyle(ChartHighlight.rule).lineStyle(ChartHighlight.ruleStyle)
                PointMark(x: .value("Date", s.date), y: .value(title, s.value))
                    .foregroundStyle(color)
                    .symbolSize(70)
            }
        }
        .chartYScale(domain: (lo - pad)...(hi + pad))
        .chartAxesStyle()
        .chartXScale(domain: domain ?? ((points.first?.date ?? Date())...(points.last?.date ?? Date())))
        .chartTapSelection($selected, scrub: expanded, snapTo: points.map(\.date))
    }

    private var stats: some View {
        let vals = points.map(\.value)
        let mean = vals.reduce(0, +) / Double(max(vals.count, 1))
        return VStack(alignment: .leading, spacing: 10) {
            if let s = sel {
                Text(Fmt.dayMonth(s.date)).font(.headline)
                StatTile(title: title, value: fmt(s.value), sub: avgAt(s.date).map { "7-day avg \(fmt($0))" })
            } else {
                Text("Tap or drag across the chart to read a day.").font(.footnote).foregroundColor(.secondary)
            }
            Text("In this range").font(.subheadline.weight(.semibold)).padding(.top, 4)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                StatTile(title: "Average", value: fmt(mean))
                StatTile(title: "Days", value: "\(vals.count)")
                StatTile(title: "Lowest", value: fmt(vals.min() ?? 0))
                StatTile(title: "Highest", value: fmt(vals.max() ?? 0))
            }
        }
    }
}

// MARK: - VO2max (weekly, cycling estimate merged with Apple Watch)

struct VO2Chart: View {
    let data: VO2Data
    let days: Int
    var expanded = false
    var domain: ClosedRange<Date>? = nil

    @State private var selected: Date?

    private struct Pt: Identifiable { let id: String; let date: Date; let week: VO2Week }

    private var pts: [Pt] {
        // include the week that contains the window start, so the step line starts at the edge
        let cut = Calendar.current.date(byAdding: .day, value: -days - 7, to: Date()) ?? .distantPast
        return data.weeks.compactMap { w in
            guard let d = w.date, d >= cut else { return nil }
            return Pt(id: w.mon, date: d, week: w)
        }
    }
    private var hasEstimate: Bool { pts.contains { $0.week.merged != nil } }
    private var sel: Pt? { selected.flatMap { s in nearest(pts, to: s) { $0.date } } }

    private func srcText(_ s: String?) -> String {
        switch s {
        case "cycling": return "cycling estimate"
        case "apple": return "Apple Watch, calibrated"
        case "apple_raw": return "Apple Watch"
        default: return ""
        }
    }
    private func v(_ x: Double?) -> String { x.map { String(format: "%.1f", $0) } ?? "—" }

    var body: some View {
        if pts.count < 2 {
            Text("Not enough data yet").font(.footnote).foregroundColor(.secondary)
                .frame(maxWidth: .infinity, minHeight: 60)
        } else if expanded {
            AdaptiveChartLayout {
                VStack(alignment: .leading, spacing: 8) { header; chart }
            } side: {
                detail
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                header
                chart.frame(height: 150)
                Text(note).font(.caption2).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var header: some View {
        let w = sel?.week ?? pts.last?.week
        return HStack(alignment: .firstTextBaseline) {
            if hasEstimate {
                Text(v(w?.merged)).font(.title3.weight(.bold)).monospacedDigit().contentTransition(.numericText())
                Text("ml/kg/min · \(srcText(w?.src))").font(.caption).foregroundColor(.secondary)
            } else {
                Text("No VO2max yet").font(.title3.weight(.bold))
                Text("weight missing · chart shows 5-min power (W)").font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            Text(sel.map { "Week of " + Fmt.dayMonth($0.date) } ?? "Latest").font(.caption).foregroundColor(.secondary)
        }
    }

    private var chart: some View {
        Chart {
            if hasEstimate {
                ForEach(pts) { p in
                    if let m = p.week.merged {
                        LineMark(x: .value("Week", p.date), y: .value("VO2max", m), series: .value("S", "merged"))
                            .foregroundStyle(Palette.training)
                            .interpolationMethod(.stepEnd)
                            .lineStyle(StrokeStyle(lineWidth: 2.5))
                    }
                    if let a = p.week.apple {
                        PointMark(x: .value("Week", p.date), y: .value("VO2max", a))
                            .foregroundStyle(Palette.form)
                            .symbol(.diamond)
                            .symbolSize(22)
                    }
                }
            } else {
                ForEach(pts) { p in
                    if let w = p.week.p5 {
                        LineMark(x: .value("Week", p.date), y: .value("Watts", w))
                            .foregroundStyle(Palette.fitness)
                            .interpolationMethod(.stepEnd)
                    }
                }
            }
            if let s = sel {
                RuleMark(x: .value("Week", s.date)).foregroundStyle(ChartHighlight.rule).lineStyle(ChartHighlight.ruleStyle)
            }
        }
        .chartYScale(domain: .automatic(includesZero: false))
        .chartAxesStyle()
        .chartXScale(domain: domain ?? ((pts.first?.date ?? Date())...(pts.last?.date ?? Date())))
        .chartTapSelection($selected, scrub: expanded, snapTo: pts.map(\.date))
    }

    private var note: String {
        guard let l = data.latest else { return "" }
        var parts: [String] = []
        if let p5 = l.p5, let kg = l.weight_kg {
            parts.append("Cycling: \(Int(p5)) W for 5 min on \(l.effort_date ?? "") at \(String(format: "%.1f", kg)) kg → \(v(l.cycling)).")
        } else if l.p5 != nil {
            parts.append("VO2max = 5-min power ÷ body weight. No weight yet, so the line is only the power input (\(Int(l.p5 ?? 0)) W), not VO2max.")
        }
        if let a = l.apple {
            parts.append("Apple Watch \(v(a))" + (l.offset.map { String(format: ", reads %.1f %@ than cycling", abs($0), $0 >= 0 ? "lower" : "higher") } ?? "") + ".")
        }
        parts.append("Both read low for fit athletes; watch the trend.")
        return parts.joined(separator: " ")
    }

    private var detail: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let w = sel?.week {
                Text(sel.map { "Week of " + Fmt.dayMonth($0.date) } ?? "").font(.headline)
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    StatTile(title: "VO2max", value: v(w.merged), sub: srcText(w.src))
                    StatTile(title: "Cycling", value: v(w.cyc), sub: w.p5.map { "\(Int($0)) W · \(v(w.kg)) kg" })
                    StatTile(title: "Apple Watch", value: v(w.apple), sub: w.apple_cal.map { "calibrated \(v($0))" })
                    StatTile(title: "Best 5-min effort", value: w.effort ?? "—")
                }
            } else {
                Text("Tap or drag across the chart to read a week.").font(.footnote).foregroundColor(.secondary)
            }
            Text(note).font(.footnote).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - Apple Health connection / sync status

struct AppleHealthCard: View {
    @EnvironmentObject var store: DataStore
    @EnvironmentObject var health: HealthSync

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    Image(systemName: "heart.fill")
                        .foregroundColor(.white)
                        .padding(7)
                        .background(Color.pink)
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Apple Health").font(.subheadline.weight(.semibold))
                        Text(status).font(.caption).foregroundColor(.secondary)
                    }
                    Spacer()
                    if health.isSyncing { ProgressView() }
                }
                if let err = health.lastError {
                    Text(err).font(.footnote).foregroundColor(Palette.level("r"))
                } else if let result = health.lastResult {
                    Text(result).font(.footnote).foregroundColor(.secondary)
                }
                if !health.isAvailable {
                    Text("Apple Health isn't available on this device.").font(.footnote).foregroundColor(.secondary)
                } else if !health.connected {
                    Text("Reads HRV, resting heart rate, sleep and steps on this iPhone and adds them to your dashboard every day.")
                        .font(.footnote)
                        .foregroundColor(.secondary)
                    Button {
                        Task {
                            await health.connect(serverHealthUntil: store.summary?.health_until)
                            await store.rebuildCoach()
                        }
                    } label: {
                        Label("Connect Apple Health", systemImage: "link").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Palette.tint)
                } else {
                    Button {
                        Task {
                            await health.sync(force: true, serverHealthUntil: store.summary?.health_until)
                            await store.rebuildCoach()
                        }
                    } label: {
                        Label("Sync now", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(.bordered)
                    .disabled(health.isSyncing)
                }
            }
        }
    }

    private var status: String {
        if !health.connected { return "Not connected" }
        if let last = health.lastSync { return "Synced \(Fmt.relative(last))" }
        return "Connected"
    }
}
