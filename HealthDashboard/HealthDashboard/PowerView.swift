import SwiftUI
import Charts

// Power tab (B77), mirroring the web Power tab: header cards, the power-duration curve, then profile, durability,
// new bests and month-by-month charts one tap away. Numbers come from CoachEngine.powerJSON via PowerViewModel.

// MARK: - Activities | Power

/// Activities tab: the list, or the Power tab as a segmented control (the tab bar already has six items).
struct ActivitiesHost: View {
    enum Mode: String { case list, power }
    @AppStorage("activitiesMode") private var mode = Mode.list.rawValue
    @EnvironmentObject private var store: DataStore

    /// B85: no Power tab in running mode (sportLayout.power = false): only the list, without a one-item control
    private var showsPower: Bool { store.coach?.powerVisible ?? true }

    var body: some View {
        VStack(spacing: 0) {
            if showsPower {
                Picker("Show", selection: $mode) {
                    Text("Activities").tag(Mode.list.rawValue)
                    Label("Power", systemImage: "bolt.fill").tag(Mode.power.rawValue)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            if showsPower && mode == Mode.power.rawValue {
                PowerView()
            } else {
                ActivitiesView()
            }
        }
        .background(Palette.background)
    }
}

// MARK: - Helpers

private func powerText(_ w: Double, wkg: Bool) -> String {
    wkg ? String(format: "%.2f W/kg", w) : String(format: "%.0f W", w)
}

private func powerDate(_ s: String?) -> String { Fmt.shortDate(Fmt.localDate(s)) }

/// Model names in everyday words when the athlete chose Plain (same replacements as pwT on the web).
private func powerName(_ s: String) -> String {
    guard Terms.plain else { return s }
    switch s {
    case "Critical power": return "Sustainable power"
    case "W\u{2032}": return "Reserve above it"
    case "Modelled FTP": return "Hour power (model)"
    default: return Terms.t(s)
    }
}

private struct PowerChartPoint: Identifiable {
    let id: Int
    let x: Double
    let y: Double
}

// MARK: - Screen

struct PowerView: View {
    @EnvironmentObject var store: DataStore
    @StateObject private var vm = PowerViewModel()
    @AppStorage("pwWindow") private var window = "90d"
    @AppStorage("pwCompare") private var compare = ""
    @AppStorage("pwSport") private var sport = "all"
    @AppStorage("pwUnit") private var unit = "w"
    @AppStorage("pwModel") private var showModel = true
    @AppStorage("pwSex") private var sex = "m"
    @AppStorage(Terms.key) private var plain = false
    @State private var result: PowerResult?
    @State private var loading = false
    @State private var failed = false
    @State private var open: Set<String> = []

    private var options: PowerOptions {
        PowerOptions(window: window, compare: compare, sport: sport, sex: sex, ftp: store.coach?.ftp ?? 0,
                     plain: plain, today: Fmt.isoDay(Date()))
    }

    private struct LoadKey: Equatable {
        let rev: Int
        let options: PowerOptions
    }

    var body: some View {
        Group {
            if store.powerSource == nil {
                if store.isLoading {
                    LoadingStateView()
                } else {
                    MessageStateView(symbol: "bolt.slash", title: "No power data",
                                     message: store.error ?? "Rides with a power meter show up here once they are synced. Pull to refresh.",
                                     actionTitle: "Refresh", action: { Task { await store.refresh() } },
                                     illustration: store.error == nil ? .empty : .sync)
                }
            } else {
                content
            }
        }
        .background(Palette.background)
        .navigationTitle("Power")
        .task(id: LoadKey(rev: store.powerSource?.rev ?? 0, options: options)) { await reload() }
    }

    private func reload() async {
        guard let src = store.powerSource else { return }
        let opts = options
        if let hit = vm.cached(src, opts) {
            result = hit
            failed = false
            return
        }
        loading = true
        let r = await vm.load(source: src, options: opts, engineSources: store.workoutEngineSources)
        if Task.isCancelled { return }          // newer options are already loading
        loading = false
        if let r { result = r; failed = false } else { failed = true }
    }

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                controls
                if let r = result {
                    Group {
                        if r.hasData && (r.curve ?? []).contains(where: { $0 != nil }) { results(r) } else { empty(r) }
                    }
                    .opacity(loading ? 0.55 : 1)
                } else if failed {
                    Text("The power view could not be calculated. Pull to refresh to try again.")
                        .font(.footnote).foregroundColor(.secondary).padding(24)
                } else {
                    ProgressView().frame(maxWidth: .infinity).padding(40)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable { await store.refresh() }
    }

    // MARK: Controls

    private static let defaultWindows = [PowerLabelled(key: "all", label: "All time"), PowerLabelled(key: "42d", label: "Last 42 days"),
        PowerLabelled(key: "90d", label: "Last 90 days"), PowerLabelled(key: "season", label: "This season"),
        PowerLabelled(key: "year", label: "This year"), PowerLabelled(key: "lastyear", label: "Last year")]
    private static let defaultSports = [PowerLabelled(key: "all", label: "All bike"), PowerLabelled(key: "road", label: "Road"),
        PowerLabelled(key: "gravel", label: "Gravel"), PowerLabelled(key: "mtb", label: "MTB"), PowerLabelled(key: "indoor", label: "Indoor")]
    private static let compareOptions = [("", "All time"), ("prev", "Previous period"), ("sameago", "A year earlier"),
                                         ("lastyear", "Last year"), ("none", "None")]

    private var windowOptions: [PowerLabelled] {
        let list = (result?.windows ?? Self.defaultWindows).filter { $0.key != "custom" }   // a custom range has no date picker here
        return list.isEmpty ? Self.defaultWindows : list
    }
    private var sportOptions: [PowerLabelled] {
        let list = result?.sports ?? Self.defaultSports
        return list.isEmpty ? Self.defaultSports : list
    }
    private var hasWeight: Bool { (result?.weight ?? 0) > 0 }
    private var wkg: Bool { unit == "wkg" && hasWeight }

    private func chip<C: View>(_ title: String, _ value: String, @ViewBuilder content: () -> C) -> some View {
        Menu {
            content()
        } label: {
            HStack(spacing: 4) {
                Text(value).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption2.weight(.bold))
            }
            .font(.footnote.weight(.semibold))
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(minHeight: 36)
            .background(Palette.sunken, in: RoundedRectangle.chip)
        }
        .accessibilityLabel(title)
        .accessibilityValue(value)
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip("Window", windowOptions.first { $0.key == window }?.label ?? "Last 90 days") {
                        Picker("Window", selection: $window) {
                            ForEach(windowOptions, id: \.key) { Text($0.label).tag($0.key) }
                        }
                    }
                    chip("Sport", sportOptions.first { $0.key == sport }?.label ?? "All bike") {
                        Picker("Sport", selection: $sport) {
                            ForEach(sportOptions, id: \.key) { Text($0.label).tag($0.key) }
                        }
                    }
                }
            }
            if let r = result, r.hasData {
                Text("\(r.window.label) \u{00B7} \(r.rides == 1 ? String(localized: "1 ride") : String(format: String(localized: "%lld rides"), r.rides ?? 0)) \u{00B7} \(r.sportLabel ?? "")")
                    .font(.caption).foregroundColor(.secondary)
            }
        }
    }

    /// Options that only change the power curve sit in its card, directly above the chart (the strip at the top of the
    /// screen keeps window and sport, which change every number on the tab).
    private var chartControls: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                chip("Compare with", "vs " + (Self.compareOptions.first { $0.0 == compare }?.1.lowercased() ?? "all time")) {
                    Picker("Compare with", selection: $compare) {
                        ForEach(Self.compareOptions, id: \.0) { Text($0.1).tag($0.0) }
                    }
                }
                Spacer(minLength: 0)
                Picker("Unit", selection: Binding(get: { wkg ? "wkg" : "w" }, set: { unit = $0 })) {
                    Text("W").tag("w")
                    Text("W/kg").tag("wkg")
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 150)
                .disabled(!hasWeight)
            }
            Toggle("Model", isOn: $showModel)
                .font(.footnote.weight(.semibold))
                .tint(Palette.tint)
                .accessibilityLabel("Show model curve")
        }
    }

    // MARK: Body

    private func empty(_ r: PowerResult) -> some View {
        Card {
            VStack(spacing: 8) {
                Image(systemName: "bolt.slash").font(.title2).foregroundColor(.secondary).accessibilityHidden(true)
                Text(r.text ?? "No rides with a power meter yet.")
                    .font(.subheadline).multilineTextAlignment(.center)
                Text("Try another window or sport.").font(.caption).foregroundColor(.secondary)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func binding(_ key: String) -> Binding<Bool> {
        Binding(get: { open.contains(key) }, set: { if $0 { open.insert(key) } else { open.remove(key) } })
    }

    @ViewBuilder
    private func results(_ r: PowerResult) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            PowerCards(r: r)
            ChartCard(title: "Power curve", subtitle: wkg ? "Best W/kg per duration" : "Best watts per duration") { expanded in
                VStack(alignment: .leading, spacing: 10) {
                    if !expanded { chartControls }
                    PowerCurveChart(r: r, wkg: wkg, showModel: showModel, expanded: expanded)
                }
            }
            if let f = r.ftp?.text ?? r.model?.note {
                Text([f, r.ftp != nil ? r.model?.note : nil].compactMap { $0 }.joined(separator: " "))
                    .font(.caption).foregroundColor(.secondary)
            }
            if let p = r.profile {
                PowerSection(title: "Power profile", summary: p.phenotype.map { "\($0.label). \($0.text)" } ?? (p.note ?? ""),
                             isOpen: binding("profile")) { profileBody(p) }
            }
            if let d = r.durability {
                PowerSection(title: "Durability", summary: d.text, isOpen: binding("durability")) { PowerDurabilityView(d: d) }
            }
            // B89: all-time bests, then bests of the last 12 months; the engine words the summary (per sport too)
            let recs = r.records ?? []
            let allDurs = Set(recs.map(\.d))
            let yearOnly = (r.recordsYear ?? []).filter { !allDurs.contains($0.d) }
            PowerSection(title: "New bests",
                         summary: r.recordsText ?? (recs.isEmpty ? "No new all-time bests in the last 90 days."
                            : "\(recs.count) new all-time best\(recs.count == 1 ? "" : "s") in the last 90 days."),
                         isOpen: binding("records")) {
                PowerRecordsView(records: (recs + yearOnly).sorted { $0.d < $1.d }, yearOnly: Set(yearOnly.map(\.d)))
            }
            if let t = r.trend, !t.series.isEmpty {
                PowerSection(title: "Month by month", summary: "Best 1, 5, 20 and 60 minute power of the last 12 months.",
                             isOpen: binding("trend")) { PowerTrendView(t: t, wkg: wkg) }
            }
        }
    }

    private func profileBody(_ p: PowerProfile) -> some View {
        let rated = p.items.filter { $0.rating != nil }
        let top = rated.map { $0.rating?.score ?? 0 }.max() ?? 0
        return VStack(alignment: .leading, spacing: 12) {
            Picker("Rating table", selection: $sex) {
                Text("Men\u{2019}s table").tag("m")
                Text("Women\u{2019}s table").tag("f")
            }
            .pickerStyle(.segmented)
            if rated.isEmpty {
                Text(p.note ?? "Not enough data for a profile in this window.").font(.footnote).foregroundColor(.secondary)
            }
            ForEach(rated) { item in
                PowerProfileRow(item: item, isTop: p.phenotype != nil && (item.rating?.score ?? 0) == top)
            }
            if let ph = p.phenotype {
                (Text(ph.label + ". ").fontWeight(.semibold) + Text(ph.text)).font(.subheadline)
            }
            ForEach(p.strengths + p.limiters, id: \.self) { line in
                Text(Terms.t(line)).font(.footnote).foregroundColor(.secondary)
            }
        }
    }
}

// MARK: - Header cards

private struct PowerKPI: View {
    let title: String
    let value: String?
    var unit = ""
    var sub = ""

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.caption).foregroundColor(.secondary).lineLimit(2)
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(value ?? "\u{2013}").font(.title2.weight(.bold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                    if value != nil && !unit.isEmpty { Text(unit).font(.caption).foregroundColor(.secondary) }
                }
                Text(sub.isEmpty ? " " : sub).font(.caption2).foregroundColor(.secondary).lineLimit(4)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(title), \(value.map { "\($0) \(unit)" } ?? "no value")\(sub.isEmpty ? "" : ", \(sub)")")
    }
}

private struct PowerCards: View {
    let r: PowerResult

    private func whole(_ v: Double?) -> String? { v.map { String(Int($0.rounded())) } }

    private var ftpSub: String {
        var lines: [String] = []
        if let f = r.ftp, let cur = f.current, let diff = f.diffPct {
            let sign = diff > 0 ? "+" : diff < 0 ? "\u{2212}" : "\u{00B1}"
            lines.append("plan \(Int(cur)) W \u{00B7} \(sign)\(Int(abs(diff)))%")
        }
        if let d = r.model?.ftpDetail, !d.isEmpty { lines.append(d) }   // what the FTP rests on (engine text)
        return lines.joined(separator: "\n")
    }

    var body: some View {
        let m = r.model
        let kg = r.weight ?? 0
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8, alignment: .top)], spacing: 8) {
            PowerKPI(title: powerName("Modelled FTP"), value: whole(m?.ftp), unit: "W", sub: ftpSub)
            PowerKPI(title: powerName("Critical power"), value: whole(m?.cp), unit: "W",
                     sub: m?.cp2?.cp.map { "2-parameter: \(Int($0.rounded())) W" } ?? "")
            PowerKPI(title: powerName("W\u{2032}"), value: m?.wPrime.map { String(format: "%.1f", $0 / 1000) }, unit: "kJ",
                     sub: m?.pmax.map { "peak \(Int($0.rounded())) W" } ?? "")
            PowerKPI(title: "FTP per kg", value: (m?.ftp != nil && kg > 0) ? String(format: "%.2f", (m?.ftp ?? 0) / kg) : nil, unit: "W/kg",
                     sub: kg > 0 ? String(format: "at %.1f kg", kg) : "no weight yet")
            PowerKPI(title: "Rider type", value: r.profile?.phenotype?.label,
                     sub: m?.confidence.map { "model confidence \($0)" } ?? "")
        }
    }
}

// MARK: - Curve

private struct PowerCurveChart: View {
    let r: PowerResult
    let wkg: Bool
    let showModel: Bool
    let expanded: Bool
    @State private var selected: Double?
    @Environment(\.openURL) private var openURL

    private static let tickSeconds = [1, 5, 15, 60, 300, 1200, 3600, 18000]
    private static let tickNames = [1: "1 s", 5: "5 s", 15: "15 s", 60: "1 min", 300: "5 min", 1200: "20 min", 3600: "1 h", 18000: "5 h"]

    private var unitName: String { wkg ? "W/kg" : "W" }
    private func logx(_ d: Int) -> Double { log10(Double(max(1, d))) }
    private func value(_ b: PowerBest?) -> Double? { b.flatMap { wkg ? $0.wkg : $0.w } }

    private func points(_ curve: [PowerBest?]?) -> [PowerChartPoint] {
        guard let curve else { return [] }
        var out: [PowerChartPoint] = []
        for (i, b) in curve.enumerated() where i < r.durations.count {
            if let v = value(b) { out.append(PowerChartPoint(id: i, x: logx(r.durations[i]), y: v)) }
        }
        return out
    }

    private var modelPoints: [PowerChartPoint] {
        guard showModel, let curve = r.model?.curve else { return [] }
        let kg = r.weight ?? 0
        if wkg && kg <= 0 { return [] }
        var out: [PowerChartPoint] = []
        for (i, v) in curve.enumerated() where i < r.durations.count {
            if let v { out.append(PowerChartPoint(id: i, x: logx(r.durations[i]), y: wkg ? v / kg : v)) }
        }
        return out
    }

    private func index(forX x: Double, in pts: [PowerChartPoint]) -> Int? {
        pts.first { abs($0.x - x) < 1e-9 }?.id
    }

    var body: some View {
        let main = points(r.curve), cmp = points(r.compareCurve), mdl = modelPoints
        let shown = shownIndex(main)
        VStack(alignment: .leading, spacing: 8) {
            if main.isEmpty {
                Text("No power curve in this window").font(.footnote).foregroundColor(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 120)
            } else {
                chart(main: main, cmp: cmp, mdl: mdl)
                    .frame(height: expanded ? nil : 250)
                    .frame(maxHeight: expanded ? CGFloat.infinity : nil)
                legend(hasCompare: !cmp.isEmpty, hasModel: !mdl.isEmpty)
                readout(shown)
            }
        }
    }

    private func shownIndex(_ main: [PowerChartPoint]) -> Int? {
        if let s = selected, let i = index(forX: s, in: main) { return i }
        if let five = r.durations.firstIndex(of: 300), main.contains(where: { $0.id == five }) { return five }
        return main.last?.id
    }

    private func chart(main: [PowerChartPoint], cmp: [PowerChartPoint], mdl: [PowerChartPoint]) -> some View {
        let all = (main + cmp + mdl).map(\.y)
        let ymax = (all.max() ?? 1) * 1.1
        let lo = main.map(\.x).min() ?? 0
        let hi = max(main.map(\.x).max() ?? 1, lo + 0.1)
        let ticks = Self.tickSeconds.filter { d in
            guard let first = r.durations.first, let last = r.durations.last else { return false }
            return d >= first && d <= last
        }.map { log10(Double($0)) }
        return Chart {
            ForEach(cmp) { p in
                LineMark(x: .value("Duration", p.x), y: .value(unitName, p.y), series: .value("Series", "Compare"))
                    .foregroundStyle(Color.secondary.opacity(0.55))
                    .lineStyle(StrokeStyle(lineWidth: 1.5))
            }
            ForEach(mdl) { p in
                LineMark(x: .value("Duration", p.x), y: .value(unitName, p.y), series: .value("Series", "Model"))
                    .foregroundStyle(Palette.form)
                    .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [5, 4]))
            }
            ForEach(main) { p in
                LineMark(x: .value("Duration", p.x), y: .value(unitName, p.y), series: .value("Series", "Main"))
                    .foregroundStyle(Palette.accent)
                    .lineStyle(StrokeStyle(lineWidth: 2.5))
                PointMark(x: .value("Duration", p.x), y: .value(unitName, p.y))
                    .foregroundStyle(Palette.accent)
                    .symbolSize(20)
            }
            if let sel = selected, index(forX: sel, in: main) != nil {
                RuleMark(x: .value("Duration", sel))
                    .foregroundStyle(ChartHighlight.rule)
                    .lineStyle(ChartHighlight.ruleStyle)
                    .annotation(position: .top, spacing: 4, overflowResolution: ChartHighlight.calloutOverflow) {
                        callout(index(forX: sel, in: main), cmp: cmp, mdl: mdl)
                    }
            }
        }
        .chartXScale(domain: lo...hi)
        .chartYScale(domain: 0...ymax)
        .chartXAxis {
            AxisMarks(values: ticks) { v in
                AxisGridLine()
                AxisTick()
                AxisValueLabel {
                    if let x = v.as(Double.self) { Text(Self.tickNames[Int(pow(10, x).rounded())] ?? "").font(.caption2) }
                }
            }
        }
        .chartYAxisLabel(unitName)
        .chartTapSelection($selected, scrub: expanded, snap: { raw in
            main.min { abs($0.x - raw) < abs($1.x - raw) }?.x
        })
        .accessibilityLabel("Power curve, \(unitName)")
        .accessibilityValue(spoken(main))
        .accessibilityHint("Swipe up or down to move between durations")
        .accessibilityAdjustableAction { direction in
            guard !main.isEmpty else { return }
            let cur = main.firstIndex { $0.id == shownIndex(main) } ?? 0
            let next = direction == .increment ? min(cur + 1, main.count - 1) : max(cur - 1, 0)
            selected = main[next].x
        }
    }

    private func spoken(_ main: [PowerChartPoint]) -> String {
        main.filter { [5, 60, 300, 1200, 3600].contains(r.durations[$0.id]) }
            .map { "\(r.labels[$0.id]) \(powerText($0.y, wkg: wkg))" }.joined(separator: ", ")
    }

    @ViewBuilder
    private func callout(_ i: Int?, cmp: [PowerChartPoint], mdl: [PowerChartPoint]) -> some View {
        if let i, let b = r.curve?[i] {
            ChartCallout {
                Text(r.labels[i]).fontWeight(.semibold)
                CalloutRow(color: Palette.accent, label: "Power", value: powerText(b.w, wkg: false))
                if let k = b.wkg { CalloutRow(color: nil, label: "W/kg", value: String(format: "%.2f", k)) }
                if let c = cmp.first(where: { $0.id == i }) {
                    CalloutRow(color: Color.secondary, label: r.compare?.label ?? "Compare", value: powerText(c.y, wkg: wkg))
                }
                if let m = mdl.first(where: { $0.id == i }) {
                    CalloutRow(color: Palette.form, label: "Model", value: powerText(m.y, wkg: wkg))
                }
                Text(powerDate(b.date)).foregroundColor(.secondary)
                if let n = b.name, !n.isEmpty { Text(n).foregroundColor(.secondary).lineLimit(1).frame(maxWidth: 170, alignment: .leading) }
            }
        }
    }

    private func legend(hasCompare: Bool, hasModel: Bool) -> some View {
        HStack(spacing: 12) {
            legendItem(Palette.accent, r.window.label, dashed: false)
            if hasCompare, let c = r.compare { legendItem(Color.secondary.opacity(0.7), c.label, dashed: false) }
            if hasModel { legendItem(Palette.form, "Model", dashed: true) }
            Spacer(minLength: 0)
        }
        .font(.caption2)
        .foregroundColor(.secondary)
    }

    private func legendItem(_ color: Color, _ text: String, dashed: Bool) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle.bar.fill(color).frame(width: 14, height: dashed ? 2 : 3)
            Text(text).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func readout(_ i: Int?) -> some View {
        if let i, let b = r.curve?[i] {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(r.labels[i]) \u{00B7} \(powerText(b.w, wkg: false))" + (b.wkg.map { String(format: " \u{00B7} %.2f W/kg", $0) } ?? ""))
                        .font(.subheadline.weight(.semibold)).monospacedDigit()
                    Text([powerDate(b.date), b.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " \u{00B7} "))
                        .font(.caption).foregroundColor(.secondary)
                }
                Spacer(minLength: 8)
                if let id = b.id, id > 0, let url = URL(string: "https://www.strava.com/activities/\(id)") {
                    Button { openURL(url) } label: {
                        Image(systemName: "arrow.up.right.square").font(.body).frame(minWidth: 44, minHeight: 44)
                    }
                    .accessibilityLabel("Open this ride in Strava")
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}

// MARK: - Collapsible section

private struct PowerSection<Content: View>: View {
    let title: String
    let summary: String
    @Binding var isOpen: Bool
    @ViewBuilder var content: () -> Content

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) { isOpen.toggle() }
                } label: {
                    HStack(alignment: .top, spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title).font(.subheadline.weight(.semibold)).foregroundColor(.primary)
                            if !summary.isEmpty {
                                Text(summary).font(.caption).foregroundColor(.secondary).multilineTextAlignment(.leading)
                            }
                        }
                        Spacer(minLength: 8)
                        Image(systemName: isOpen ? "chevron.up" : "chevron.down")
                            .font(.footnote.weight(.semibold)).foregroundColor(.secondary).padding(.top, 3)
                            .accessibilityHidden(true)
                    }
                    .frame(minHeight: 44, alignment: .top)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(isOpen ? "Expanded" : "Collapsed")
                .accessibilityHint(isOpen ? "Double tap to collapse" : "Double tap to expand")
                if isOpen { content() }
            }
        }
    }
}

// MARK: - Profile

private struct PowerProfileRow: View {
    let item: PowerProfileItem
    let isTop: Bool

    var body: some View {
        let pct = max(2, min(100, item.rating?.pct ?? 0))
        let word = item.rating?.label ?? ""
        let kg = item.wkg.map { String(format: "%.2f W/kg", $0) } ?? ""
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(Terms.t(item.label)).font(.subheadline)
                Spacer(minLength: 8)
                Text("\(kg) \u{00B7} \(word)").font(.caption).monospacedDigit().foregroundColor(.secondary)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Rectangle().fill(Palette.track)
                    Rectangle().fill(isTop ? Palette.accent : Color.secondary.opacity(0.6))
                        .frame(width: geo.size.width * CGFloat(pct) / 100)
                    ForEach(1..<8, id: \.self) { k in       // the eight rating bands
                        Rectangle().fill(Palette.cardBackground).frame(width: 1.5)
                            .offset(x: geo.size.width * CGFloat(k) / 8)
                    }
                }
                .clipShape(RoundedRectangle.bar)
            }
            .frame(height: 8)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(Terms.t(item.label)), \(kg), rated \(word)")
    }
}

// MARK: - Durability

private struct PowerDurabilityView: View {
    let d: PowerDurability

    private var rows: [PowerDurabilityRow] { d.rows.filter { $0.n > 0 } }
    private func name(_ r: PowerDurabilityRow) -> String { "after \(r.kj) kJ" }
    private static let colors: [Color] = [Palette.accent, Palette.fatigue, Palette.form]

    var body: some View {
        let status = Status(level: d.level)
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: status.symbol).foregroundStyle(status.textColor).accessibilityHidden(true)
                Text(d.text).font(.subheadline)
            }
            if rows.isEmpty {
                Text("No ride in this window went past 1000 kJ with power.").font(.footnote).foregroundColor(.secondary)
            } else {
                chart
                ForEach(rows) { row in
                    Text(String(format: String(localized: "After %lld kJ (%@): "), row.kj, row.n == 1 ? String(localized: "1 ride") : String(format: String(localized: "%lld rides"), row.n)) + summary(row))
                        .font(.caption).foregroundColor(.secondary)
                }
            }
        }
    }

    private func summary(_ row: PowerDurabilityRow) -> String {
        d.labels.enumerated().compactMap { j, lab -> String? in
            guard j < row.pct.count, let p = row.pct[j] else { return nil }
            return "\(lab) \(Int(p.rounded()))%"
        }.joined(separator: ", ")
    }

    private var chart: some View {
        let names = rows.map(name)
        return Chart {
            ForEach(rows) { row in
                ForEach(Array(d.labels.enumerated()), id: \.offset) { j, lab in
                    if j < row.pct.count, let p = row.pct[j] {
                        BarMark(x: .value("Duration", lab), yStart: .value("Base", 50.0), yEnd: .value("Share of fresh power", p))
                            .foregroundStyle(by: .value("Level", name(row)))
                            .position(by: .value("Level", name(row)))
                    }
                }
            }
            RuleMark(y: .value("Fresh", 100.0))
                .foregroundStyle(Color.secondary)
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))
        }
        .chartForegroundStyleScale(domain: names, range: names.indices.map { Self.colors[$0 % Self.colors.count] })
        .chartYScale(domain: 50.0...105.0)
        .chartYAxis {
            AxisMarks(values: [60.0, 80.0, 100.0]) { v in
                AxisGridLine()
                AxisValueLabel { if let n = v.as(Double.self) { Text("\(Int(n))%").font(.caption2) } }
            }
        }
        .chartLegend(position: .bottom, alignment: .leading)
        .frame(height: 200)
        .accessibilityLabel("Share of fresh power kept after hard work")
        .accessibilityValue(rows.map { "after \($0.kj) kJ: " + summary($0) }.joined(separator: ". "))
    }
}

// MARK: - New bests

private struct PowerRecordsView: View {
    let records: [PowerRecord]
    var yearOnly: Set<Int> = []     // B89: durations that are bests of the last 12 months, not of all time
    @Environment(\.openURL) private var openURL

    var body: some View {
        if records.isEmpty {
            Text("Nothing new yet. Bests appear here when a ride beats everything before it in the last 90 days.")
                .font(.footnote).foregroundColor(.secondary)
        } else {
            VStack(spacing: 0) {
                ForEach(Array(records.enumerated()), id: \.element.id) { i, rec in
                    if i > 0 { Divider() }
                    row(rec)
                }
            }
        }
    }

    private func row(_ rec: PowerRecord) -> some View {
        let url = rec.id_.flatMap { $0 > 0 ? URL(string: "https://www.strava.com/activities/\($0)") : nil }
        let gain = rec.gainPct.map { String(format: "+%.1f%%", $0) } ?? ""
        let kg = rec.wkg.map { String(format: " \u{00B7} %.2f W/kg", $0) } ?? ""
        return Button {
            if let url { openURL(url) }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(rec.label).font(.subheadline.weight(.semibold))
                        if rec.within == 28 { Pill(text: "NEW", color: Palette.accent) }
                    }
                    Text(powerDate(rec.date) + (rec.name.map { $0.isEmpty ? "" : " \u{00B7} \($0)" } ?? ""))
                        .font(.caption).foregroundColor(.secondary).lineLimit(2).multilineTextAlignment(.leading)
                    if yearOnly.contains(rec.d) {
                        Text("Best of the last 12 months").font(.caption2).foregroundColor(.secondary)
                    }
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 2) {
                    Text(String(format: "%.0f W", rec.w) + kg).font(.subheadline.weight(.semibold)).monospacedDigit()
                    Text(gain).font(.caption).foregroundColor(Palette.levelText("g")).monospacedDigit()
                }
            }
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(url == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(rec.label), \(String(format: "%.0f", rec.w)) watts, \(gain.isEmpty ? "" : gain + ", ")\(powerDate(rec.date)), \(rec.name ?? "")")
        .accessibilityHint(url == nil ? "" : "Opens the ride in Strava")
    }
}

// MARK: - Trend

private struct PowerTrendView: View {
    let t: PowerTrend
    let wkg: Bool

    var body: some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12, alignment: .top), GridItem(.flexible(), spacing: 12, alignment: .top)], spacing: 14) {
            ForEach(t.series) { s in
                VStack(alignment: .leading, spacing: 4) {
                    Text(s.label).font(.caption.weight(.semibold)).foregroundColor(.secondary)
                    PowerTrendChart(s: s, labels: t.labels, wkg: wkg)
                }
            }
        }
    }
}

private struct PowerTrendChart: View {
    let s: PowerTrendSeries
    let labels: [String]
    let wkg: Bool

    private var values: [Double?] { wkg ? s.wkg : s.w }
    private var points: [PowerChartPoint] {
        var out: [PowerChartPoint] = []
        for (i, v) in values.enumerated() { if let v { out.append(PowerChartPoint(id: i, x: Double(i), y: v)) } }
        return out
    }

    var body: some View {
        let pts = points
        let last = max(1, labels.count - 1)
        Chart {
            ForEach(pts) { p in
                LineMark(x: .value("Month", p.x), y: .value(wkg ? "W/kg" : "W", p.y))
                    .foregroundStyle(Palette.accent)
                    .lineStyle(StrokeStyle(lineWidth: 2))
                PointMark(x: .value("Month", p.x), y: .value(wkg ? "W/kg" : "W", p.y))
                    .foregroundStyle(Palette.accent)
                    .symbolSize(14)
            }
        }
        .chartXScale(domain: 0...Double(last))
        .chartYScale(domain: .automatic(includesZero: false))
        .chartXAxis {
            AxisMarks(values: [0, Double(last) / 3, Double(last) * 2 / 3, Double(last)]) { v in
                AxisValueLabel {
                    if let x = v.as(Double.self), Int(x.rounded()) < labels.count { Text(labels[Int(x.rounded())]).font(.system(size: 9)) }
                }
            }
        }
        .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) }
        .frame(height: 110)
        .accessibilityLabel("Best \(s.label) power by month")
        .accessibilityValue(pts.last.map { p in "latest \(labels[min(p.id, labels.count - 1)]) \(powerText(p.y, wkg: wkg))" } ?? "no data")
    }
}
