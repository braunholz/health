import SwiftUI
import Charts

struct ChartPoint: Identifiable {
    let date: Date
    let value: Double
    /// One point per day: the date is a stable identity (a fresh UUID made Charts re-diff every point on each redraw).
    var id: Date { date }
}

/// What the Health tab opens as a sheet: the Coach's readiness sheet, or one metric's chart and explanation (a tile).
private enum HealthSheet: String, Identifiable {
    case readiness, hrv, rhr, sleep, resp, weight
    var id: String { rawValue }
}

/// Health tab (B92), in the page structure shared with Coach and Fitness (DECISIONS 2026-12-14): eyebrow, readiness hero
/// with today's action line, tiles for HRV, resting HR, sleep and breathing rate or weight (tap → chart and explanation),
/// last night, charts, and a collapsed "More". Today's session lives on the Coach tab; training load and VO2max on Fitness.
struct HealthView: View {
    @EnvironmentObject var store: DataStore
    @EnvironmentObject var health: HealthSync
    @State private var days = 90
    @State private var sheet: HealthSheet?
    @State private var moreOpen = false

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
        .sheet(item: $sheet) { s in
            Group {
                switch s {
                case .readiness:
                    if let model = store.coach { ReadinessSheet(model: model) }
                default:
                    HealthMetricSheet(key: s.rawValue, model: store.coach, metrics: metrics)
                }
            }
            .environmentObject(store)
            .environmentObject(health)
        }
    }

    private var cutoff: Date {
        Calendar.current.date(byAdding: .day, value: -days, to: Date()) ?? Date()
    }

    private func trend(_ key: String) -> CoachTrendMetric? {
        store.coach?.trends?.metrics.first { $0.key == key }
    }

    /// The engine's usual range of a trend metric, drawn as the band behind its chart.
    private func usual(_ key: String) -> ClosedRange<Double>? {
        guard let t = trend(key), t.status == "ok", let b = t.band, b.lo <= b.hi else { return nil }
        return b.lo...b.hi
    }

    private var content: some View {
        // merged once per redraw (it was rebuilt and re-sorted for every chart and tile)
        let metrics = self.metrics
        let tiles = HealthTiles.items(model: store.coach, metrics: metrics) { key in
            if let s = HealthSheet(rawValue: key) { sheet = s }
        }
        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                // 1. Eyebrow
                PageEyebrow(L("Recovery from Apple Health"))
                SourceHealthBanner()

                // 2. Hero: the Coach's readiness, same score and label, with today's action line
                if let model = store.coach {
                    ReadinessHeroCard(model: model, onReadiness: { sheet = .readiness })
                }
                if !health.connected || health.lastError != nil { AppleHealthCard() }
                if let w = store.coach?.trends?.warning {
                    StaleBanner(text: w.text, symbol: "exclamationmark.triangle")
                }

                // 3. Tiles: the signals behind readiness, each opening its chart and explanation
                if !tiles.isEmpty {
                    SectionHeader(title: "Signals", subtitle: store.coach?.trends.flatMap { $0.hasData ? $0.summary : nil }
                                  ?? "Today against your usual range. Tap for the chart.")
                    TileGrid(tiles: tiles)
                    Text("A change counts only when it is bigger than your normal day-to-day swing. Not medical advice.")
                        .font(.caption2).foregroundColor(.secondary)
                }

                // 4. Last night
                SleepDetailSection(metrics: metrics)

                // 5. Charts (one range for all, band = the engine's usual range)
                SectionHeader(title: "Charts", subtitle: "Shaded: your usual range")
                Picker("Range", selection: $days) {
                    Text("1M").tag(30)
                    Text("3M").tag(90)
                    Text("6M").tag(180)
                    Text("1Y").tag(365)
                }
                .pickerStyle(.segmented)
                metricCard("HRV (ms) · higher than your usual is good", name: "HRV", unit: "ms", color: Palette.form,
                           points: points(\.hrv_ms, in: metrics), band: usual("hrv"))
                metricCard("Resting heart rate (bpm) · lower than your usual is good", name: "Resting heart rate", unit: "bpm", color: Palette.fitness,
                           points: points(\.resting_hr, in: metrics), band: usual("rhr"))
                metricCard("Sleep per night", name: "Sleep", unit: "h", color: Palette.training,
                           points: points(\.sleep_hours, in: metrics), band: usual("sleep"))

                // 6. More (collapsed). "What moves your recovery" (correlations) is not on iOS: the phone has no per-day training load series to relate to.
                MoreDisclosure(isExpanded: $moreOpen,
                               hint: (L("Shows weight, steps and sync"), L("Collapses weight, steps and sync"))) {
                    if let w = trend("weight"), w.status == "ok" {
                        TrendCard(metric: w, linked: false)
                    }
                    metricCard("Weight", name: "Weight", unit: "kg", color: Palette.fatigue, points: points(\.weight_kg, in: metrics))
                    metricCard("Steps", name: "Steps", unit: "", color: Palette.sport("Walk"), points: metrics.compactMap { m in
                        guard let d = m.day, d >= cutoff, let s = m.steps else { return nil }
                        return ChartPoint(date: d, value: Double(s))
                    })
                    AppleHealthCard()
                }
                Text("Not medical advice. Check with a doctor before making medical decisions.")
                    .font(.caption2).foregroundColor(.secondary)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable { await store.refresh() }
    }

    private func metricCard(_ title: String, name: String, unit: String, color: Color, points: [ChartPoint], band: ClosedRange<Double>? = nil) -> some View {
        ChartCard(title: title) { expanded in
            MetricChart(title: name, unit: unit, color: color, points: points, expanded: expanded, domain: window, band: band)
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
}

// MARK: - Hero: the Coach's readiness (same score and label), its summary and today's action line

struct ReadinessHeroCard: View {
    let model: CoachModel
    var onReadiness: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var ringScaled: CGFloat = 96

    private var wide: Bool { typeSize.isAccessibilitySize }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                if let r = model.readiness, r.hasData {
                    Button(action: onReadiness) { header(r) }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(spoken(r))
                        .accessibilityHint(L("Shows what goes into it"))
                        .accessibilityAddTraits(.isButton)
                    if let action = actionLine {
                        Divider()
                        Label(action, systemImage: "arrow.right.circle")
                            .font(.subheadline.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    HStack(spacing: 14) {
                        ReadinessRing(score: nil, band: "n", hasData: false, diameter: min(ringScaled, 96), lineWidth: Tokens.Stroke.ring)
                            .accessibilityHidden(true)
                        Text("Readiness needs a few weeks of Apple Health data (HRV, resting heart rate, sleep).")
                            .font(.subheadline).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    private func header(_ r: CoachReadiness) -> some View {
        let band = r.band ?? r.level
        let ring = min(ringScaled, wide ? 110 : 120)
        let layout = wide ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 16))
        return layout {
            ReadinessRing(score: r.score, band: band, approx: r.approx == true, hasData: r.hasData,
                          diameter: ring, lineWidth: max(Tokens.Stroke.ringLarge, ring * Tokens.Stroke.ringLarge / Tokens.Size.ringLarge))
            VStack(alignment: .leading, spacing: 4) {
                Eyebrow(L("Readiness"))
                Text(r.label).font(.title3.weight(.bold)).foregroundStyle(Palette.levelText(band))
                    .fixedSize(horizontal: false, vertical: true)
                Text(r.summary).font(.subheadline).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !wide {
                Spacer(minLength: 0)
                ChevronMark()
            }
        }
        .contentShape(Rectangle())
    }

    private func spoken(_ r: CoachReadiness) -> String {
        let band = r.band ?? r.level
        let word = (r.bandLabel ?? readinessBandWord(band)).lowercased()
        var out = r.score.map { "Readiness \(r.approx == true ? "about " : "")\($0) of 100, \(word)." } ?? "Readiness, \(word)."
        out += " \(r.label). \(r.summary)"
        return out
    }

    /// One line: what to do today (the engine's reason, else its headline).
    private var actionLine: String? {
        if let r = model.todayCard?.reason, !r.isEmpty { return r }
        if let h = model.todayCard?.headline, !h.isEmpty { return h }
        return nil
    }
}

// MARK: - Tiles: HRV, resting HR, sleep, breathing rate or weight

enum HealthTiles {
    /// The readiness contributor of a key ("hrv" also matches the engine's 7-day "hrv7").
    static func contributor(_ model: CoachModel?, _ key: String) -> CoachReadinessContributor? {
        guard let r = model?.readiness, r.hasData else { return nil }
        let list = r.contributors ?? r.items.map { CoachReadinessContributor(key: $0.key, label: $0.label, value: $0.value, detail: $0.detail, level: $0.level) }
        return list.first { $0.key == key } ?? (key == "hrv" ? list.first { $0.key == "hrv7" } : nil)
    }

    static func trend(_ model: CoachModel?, _ key: String) -> CoachTrendMetric? {
        model?.trends?.metrics.first { $0.key == key && $0.status == "ok" }
    }

    static func title(_ key: String) -> String {
        switch key {
        case "hrv": return "HRV"
        case "rhr": return L("Resting HR")
        case "sleep": return L("Sleep")
        case "resp": return L("Breathing rate")
        default: return L("Weight")
        }
    }

    static func meaning(_ key: String) -> String {
        switch key {
        case "hrv": return L("Higher than your usual is good")
        case "rhr": return L("Lower than your usual is good")
        case "sleep": return L("Time asleep last night")
        case "resp": return L("Breaths per minute while asleep")
        default: return L("Body weight, 7-day average")
        }
    }

    static func color(_ key: String) -> Color {
        switch key {
        case "hrv": return Palette.form
        case "rhr": return Palette.fitness
        case "sleep": return Palette.training
        default: return Palette.fatigue
        }
    }

    /// The direction that is good for a metric: up for HRV and sleep, down for resting HR; nil = neither (weight, breathing).
    static func goodUp(_ key: String) -> Bool? {
        switch key {
        case "hrv", "sleep": return true
        case "rhr": return false
        default: return nil
        }
    }

    /// "+4 ms vs a year ago" from the engine's lastYear (the last 4 weeks vs the same 4 weeks a year ago).
    static func yoy(_ t: CoachTrendMetric?) -> (text: String, level: String, symbol: String)? {
        guard let t, let y = t.lastYear else { return nil }
        let delta: String
        if t.unit == "h" {
            let m = Int((abs(y.delta) * 60).rounded())
            delta = (y.delta < 0 ? "\u{2212}" : "+") + (m >= 60 ? hoursMinutes(Double(m)) : "\(m) min")
        } else {
            delta = (y.delta < 0 ? "\u{2212}" : "+") + Fmt.number(abs(y.delta), decimals: t.unit == "kg" ? 1 : 0) + " " + t.unit
        }
        let symbol = y.dir == "up" ? "arrowtriangle.up.fill" : y.dir == "down" ? "arrowtriangle.down.fill" : "equal"
        var level = "n"
        if let up = goodUp(t.key), y.dir != "flat" { level = (y.dir == "up") == up ? "g" : "a" }
        let text = y.dir == "flat" ? L("About the same as a year ago") : String(format: L("%@ vs a year ago"), delta)
        return (text, level, symbol)
    }

    static func items(model: CoachModel?, metrics: [HealthMetric], onTap: @escaping (String) -> Void) -> [HeroTile.Item] {
        var keys = ["hrv", "rhr", "sleep"]
        if latest("resp", in: metrics) != nil { keys.append("resp") }
        else if trend(model, "weight") != nil { keys.append("weight") }
        return keys.compactMap { item($0, model: model, metrics: metrics, onTap: onTap) }
    }

    // One usual range per metric on the whole Health tab (review 14 Dec): the engine's trend band (`trends.metrics[].band`, the
    // 3 months before this week, mean ± 0.5 SD), the same band the charts shade. The readiness contributors' own normal range
    // (a 60-day window) appears only in the readiness sheet, labelled as what readiness compares against.

    static func keyPath(_ key: String) -> KeyPath<HealthMetric, Double?> {
        switch key {
        case "hrv": return \.hrv_ms
        case "rhr": return \.resting_hr
        case "sleep": return \.sleep_hours
        case "resp": return \.resp_rate
        default: return \.weight_kg
        }
    }

    /// The latest value of the chart's own series within the last 7 days, with its date.
    static func latest(_ key: String, in metrics: [HealthMetric]) -> (value: Double, day: Date)? {
        let kp = keyPath(key)
        let from = Calendar.current.date(byAdding: .day, value: -7, to: Date()) ?? Date()
        guard let m = metrics.last(where: { $0[keyPath: kp] != nil }), let d = m.day, d >= from, let v = m[keyPath: kp] else { return nil }
        return (v, d)
    }

    /// Value and unit as the tile shows them ("60" "ms", "7 h 17" nil).
    static func format(_ key: String, _ v: Double) -> (String, String?) {
        switch key {
        case "hrv": return (Fmt.number(v), "ms")
        case "rhr": return (Fmt.number(v), "bpm")
        case "sleep": return (hoursMinutes(v * 60), nil)
        case "resp": return (Fmt.number(v, decimals: 1), "/min")
        default: return (Fmt.number(v, decimals: 1), "kg")
        }
    }

    /// "58–65 ms", "6 h 45–7 h 28" from the trend band (rounded like the web's chart caption).
    static func bandText(_ key: String, _ b: CoachTrendBand) -> String {
        switch key {
        case "sleep": return "\(hoursMinutes(b.lo * 60))–\(hoursMinutes(b.hi * 60))"
        case "weight": return "\(Fmt.number(b.lo, decimals: 1))–\(Fmt.number(b.hi, decimals: 1)) kg"
        default: return "\(Fmt.number(b.lo.rounded()))–\(Fmt.number(b.hi.rounded())) \(key == "rhr" ? "bpm" : "ms")"
        }
    }

    /// Where today's value sits against the trend band: inside (g), or above / below (g when that is the good side, a when not,
    /// n for metrics without a good side).
    static func position(_ key: String, _ v: Double, _ b: CoachTrendBand) -> (text: String, level: String) {
        if v >= b.lo && v <= b.hi { return (L("In your usual range"), "g") }
        let above = v > b.hi
        let level = goodUp(key).map { $0 == above ? "g" : "a" } ?? "n"
        return (above ? L("Above your usual range") : L("Below your usual range"), level)
    }

    private static func item(_ key: String, model: CoachModel?, metrics: [HealthMetric], onTap: @escaping (String) -> Void) -> HeroTile.Item? {
        let t = trend(model, key)
        guard let now = latest(key, in: metrics) else { return nil }
        let (value, unit) = format(key, now.value)
        let band = t?.band.flatMap { $0.lo <= $0.hi ? $0 : nil }
        let second: String? = band.map { String(format: L("usual %@"), bandText(key, $0)) }
        let pos = band.map { position(key, now.value, $0) }
        let spark = HeroSparkline.trimmed(t?.spark ?? [])
        let hasSpark = spark.compactMap { $0 }.count >= 2
        let y = yoy(t)
        var spoken = "\(title(key)) \(value)\(unit.map { " " + $0 } ?? "")"
        if let second { spoken += ", \(second)" }
        if let pos { spoken += ". \(pos.text)" }
        spoken += ". \(meaning(key))."
        return HeroTile.Item(id: key, title: title(key), value: value, unit: unit, second: second,
                             status: pos?.text, level: pos?.level ?? "n",
                             spark: hasSpark ? spark : [], sparkCaption: hasSpark ? L("7-day average, 90 days") : nil,
                             meaning: meaning(key), spoken: spoken, action: { onTap(key) },
                             yoy: y?.text, yoyLevel: y?.level ?? "n", yoySymbol: y?.symbol)
    }
}

// MARK: - Metric sheet: one tile's value, explanation, chart with the usual range, and the trend vs last year

struct HealthMetricSheet: View {
    let key: String
    let model: CoachModel?
    let metrics: [HealthMetric]
    @State private var days = 90

    private var kp: KeyPath<HealthMetric, Double?> {
        switch key {
        case "hrv": return \.hrv_ms
        case "rhr": return \.resting_hr
        case "sleep": return \.sleep_hours
        case "resp": return \.resp_rate
        default: return \.weight_kg
        }
    }
    private var unit: String {
        switch key {
        case "hrv": return "ms"
        case "rhr": return "bpm"
        case "sleep": return "h"
        case "resp": return "/min"
        default: return "kg"
        }
    }

    private var points: [ChartPoint] {
        let cutoff = Calendar.current.date(byAdding: .day, value: -days, to: Date()) ?? Date()
        return metrics.compactMap { m in
            guard let d = m.day, d >= cutoff, let v = m[keyPath: kp] else { return nil }
            return ChartPoint(date: d, value: v)
        }
    }

    var body: some View {
        let c = HealthTiles.contributor(model, key), t = HealthTiles.trend(model, key)
        let band: ClosedRange<Double>? = t?.band.flatMap { $0.lo <= $0.hi ? $0.lo...$0.hi : nil }
        CoachSheetFrame(title: HealthTiles.title(key)) {
            if let now = HealthTiles.latest(key, in: metrics) {
                let f = HealthTiles.format(key, now.value)
                Card {
                    VStack(alignment: .leading, spacing: 6) {
                        Eyebrow(Fmt.dayMonth(now.day))
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(verbatim: f.0).font(.title.weight(.bold)).monospacedDigit()
                            if let u = f.1 { Text(verbatim: u).font(.footnote).foregroundStyle(.secondary) }
                        }
                        if let b = t?.band, b.lo <= b.hi {
                            let p = HealthTiles.position(key, now.value, b)
                            Label(p.text, systemImage: Palette.levelSymbol(p.level))
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Palette.levelText(p.level))
                            Text(String(format: L("usual %@"), HealthTiles.bandText(key, b))).font(.subheadline).foregroundStyle(.secondary)
                        }
                        if let c {
                            Text(c.detail).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .accessibilityElement(children: .combine)
            }
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(HealthTiles.meaning(key)).font(.subheadline.weight(.semibold))
                        if band != nil { Text("Shaded: your usual range").font(.caption).foregroundStyle(.secondary) }
                    }
                    Picker("Range", selection: $days) {
                        Text("1M").tag(30)
                        Text("3M").tag(90)
                        Text("6M").tag(180)
                        Text("1Y").tag(365)
                    }
                    .pickerStyle(.segmented)
                    let start = Calendar.current.date(byAdding: .day, value: -days, to: Date()) ?? Date()
                    MetricChart(title: HealthTiles.title(key), unit: unit, color: HealthTiles.color(key), points: points,
                                domain: start...Date(), band: band)
                }
            }
            if let t { TrendCard(metric: t, linked: false) }
            Text("Not medical advice. Check with a doctor before making medical decisions.").font(.caption2).foregroundStyle(.secondary)
        }
    }
}

// MARK: - Trends (B45): computed by the shared coach engine, so the web dashboard shows the same numbers

struct TrendsSection: View {
    let trends: CoachTrends
    /// Charts this screen has; a trend whose chart lives elsewhere (VO2max is on the Fitness tab) is not a link.
    var charts: Set<String>? = nil
    /// Only these metrics (nil = all); the Health tab shows HRV, resting HR and sleep here and weight under "More".
    var keys: Set<String>? = nil
    var showWarning = true
    var onSelect: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if showWarning, let w = trends.warning {
                StaleBanner(text: w.text, symbol: "exclamationmark.triangle")
            }
            if trends.hasData {
                if trends.warning == nil || !showWarning {
                    Text(trends.summary).font(.footnote).foregroundColor(.secondary)
                }
                ForEach(trends.metrics.filter { keys?.contains($0.key) ?? true }) { m in
                    if let chart = m.chart, m.status == "ok", charts?.contains(chart) ?? true {
                        Button { onSelect(chart) } label: { TrendCard(metric: m, linked: true) }
                            .buttonStyle(.plain)
                            .accessibilityHint("Shows the chart")
                    } else {
                        TrendCard(metric: m, linked: false)
                    }
                }
                Text("A change counts only when it is bigger than your normal day-to-day swing. Not medical advice.")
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
    /// The engine's usual range (trend band), shaded behind the line.
    var band: ClosedRange<Double>? = nil

    @State private var selected: Date?

    /// 7-day average and lookup, computed once per input (init) instead of several times per tap.
    private let avg: [ChartPoint]
    private let avgByDate: [Date: Double]

    init(title: String, unit: String, color: Color, points: [ChartPoint], expanded: Bool = false, domain: ClosedRange<Date>? = nil,
         band: ClosedRange<Double>? = nil) {
        self.title = title
        self.unit = unit
        self.color = color
        self.points = points
        self.expanded = expanded
        self.domain = domain
        self.band = band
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
        if unit.isEmpty { return Fmt.number(v) }
        if unit == "h" { return hoursMinutes(v * 60) }          // "7 h 50", never "7.8 h"
        if unit == "kg" { return String(format: "%.1f kg", v) }
        return String(format: "%.0f \(unit)", v)
    }

    private var header: some View {
        let p = sel ?? points.last
        return HStack(alignment: .firstTextBaseline) {
            Text(p.map { fmt($0.value) } ?? "—")
                .font(.title3.weight(.bold))
                .monospacedDigit()
                .contentTransition(.numericText())
            if let p, let a = avgAt(p.date) {
                Text(String(format: L("7-day avg %@"), fmt(a))).font(.caption).foregroundColor(.secondary)
            }
            Spacer()
            Text(sel.map { Fmt.dayMonth($0.date) } ?? "Latest").font(.caption).foregroundColor(.secondary)
        }
    }

    private var chart: some View {
        let lo = min(points.map(\.value).min() ?? 0, band?.lowerBound ?? .infinity)
        let hi = max(points.map(\.value).max() ?? 1, band?.upperBound ?? -.infinity)
        let pad = max((hi - lo) * 0.15, unit == "h" ? 0.25 : 1)
        let span = domain ?? ((points.first?.date ?? Date())...(points.last?.date ?? Date()))
        return Chart {
            if let b = band {
                RectangleMark(xStart: .value("Start", span.lowerBound), xEnd: .value("End", span.upperBound),
                              yStart: .value("Usual low", b.lowerBound), yEnd: .value("Usual high", b.upperBound))
                    .foregroundStyle(Color.secondary.opacity(0.16))
            }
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
                StatTile(title: title, value: fmt(s.value), sub: avgAt(s.date).map { String(format: L("7-day avg %@"), fmt($0)) })
            } else {
                Text("Tap or drag across the chart to read a day.").font(.footnote).foregroundColor(.secondary)
            }
            if let b = band {
                Text(String(format: L("Usual range %@ to %@"), fmt(b.lowerBound), fmt(b.upperBound))).font(.footnote).foregroundColor(.secondary)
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
