import SwiftUI
import Charts

enum TimeRange: Int, CaseIterable, Identifiable {
    case week = 7, month = 30, quarter = 90, half = 180, year = 365, threeYears = 1095, all = 0
    var id: Int { rawValue }
    var label: String {
        switch self {
        case .week: return "1W"
        case .month: return "1M"
        case .quarter: return "3M"
        case .half: return "6M"
        case .year: return "1Y"
        case .threeYears: return "3Y"
        case .all: return "All"
        }
    }
    var cutoff: Date? {
        guard rawValue > 0 else { return nil }
        return Calendar.current.date(byAdding: .day, value: -rawValue, to: Calendar.current.startOfDay(for: Date()))
    }
}

/// Sport filter: everything, all ride types, or one sport.
enum SportFilter: Hashable {
    case all, rides, runs, sport(String)

    var label: String {
        switch self {
        case .all: return "All sports"
        case .rides: return "All rides"
        case .runs: return "All runs"
        case .sport(let s): return sportDisplayName(s)
        }
    }
    func matches(_ a: Activity) -> Bool {
        switch self {
        case .all: return true
        case .rides: return a.isRide
        case .runs: return a.isRun
        case .sport(let s): return a.sport_type == s
        }
    }
}

struct ActivitiesView: View {
    @EnvironmentObject var store: DataStore
    @State private var range: TimeRange = .year
    @State private var sport: SportFilter = .all
    @State private var hideCommutes = false
    @AppStorage("activities.chartMetric") private var metricRaw = ActivityMetric.distance.rawValue
    @State private var searchText = ""
    @Environment(\.openURL) private var openURL

    private var hasRuns: Bool { store.activities.contains { $0.isRun } }
    private var hasRides: Bool { store.activities.contains { $0.isRide } }

    private var filtered: [Activity] {
        let cutoff = range.cutoff
        return store.activities.filter { a in
            if let cutoff, (a.date ?? .distantPast) < cutoff { return false }
            if hideCommutes && a.isCommute { return false }
            if !sport.matches(a) { return false }
            if !searchText.isEmpty && !(a.name ?? "").localizedCaseInsensitiveContains(searchText) { return false }
            return true
        }
    }

    var body: some View {
        Group {
            if store.activities.isEmpty {
                if store.isLoading { LoadingStateView() } else {
                    MessageStateView(symbol: "figure.run", title: "No activities",
                                     message: store.error ?? "Pull to refresh to load your activities.",
                                     actionTitle: "Refresh", action: { Task { await store.refresh() } },
                                     illustration: store.error == nil ? .empty : .sync)
                }
            } else {
                list
            }
        }
        .background(Palette.background)
        .navigationTitle("Activities")
    }

    private var metric: ActivityMetric { ActivityMetric(rawValue: metricRaw) ?? .distance }

    /// The card title doubles as the metric picker (HIG: a chart's title is where its metric switches).
    private var metricMenu: some View {
        Menu {
            Picker("Chart shows", selection: $metricRaw) {
                ForEach(ActivityMetric.allCases) { m in
                    Label(L(m.label), systemImage: m.symbol).tag(m.rawValue)
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(L(DistanceChart.title(for: range, metric: metric))).font(.subheadline.weight(.semibold))
                Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.semibold))
            }
            .foregroundColor(.primary)
            .contentShape(Rectangle())
        }
        .accessibilityHint(Text("Choose what the chart shows"))
    }

    private var list: some View {
        let items = filtered
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 12, pinnedViews: [.sectionHeaders]) {
                Section {
                    summaryTiles(items)
                    ChartCard(title: DistanceChart.title(for: range, metric: metric), subtitle: "\(sport.label)\(hideCommutes ? ", no commutes" : "")",
                              titleMenu: AnyView(metricMenu)) { expanded in
                        DistanceChart(activities: items, range: range, metric: metric, expanded: expanded)
                    }
                    HStack {
                        Text("\(items.count) activities")
                            .font(.footnote.weight(.semibold))
                            .foregroundColor(.secondary)
                        Spacer()
                    }
                    .padding(.top, 4)
                    ForEach(items) { a in
                        Button {
                            if let url = a.stravaURL { openURL(url) }
                        } label: {
                            ActivityRowView(activity: a)
                        }
                        .buttonStyle(.plain)
                        .disabled(a.stravaURL == nil)
                        .activityContextMenu(url: a.stravaURL, summary: a.shareText) {
                            Button(role: .destructive) { mark(a.id, "not_mine") } label: { Label("Not me", systemImage: "person.slash") }
                            if a.excl == nil {
                                Button { mark(a.id, "exclude_metrics") } label: { Label("Ignore for power", systemImage: "bolt.slash") }
                            } else {
                                Button { mark(a.id, nil) } label: { Label("Include again", systemImage: "arrow.uturn.backward") }
                            }
                        }
                        if a.excl == nil && a.suspect == true {
                            Text("Maybe not you: looks different from your usual rides. Press and hold for options.")
                                .font(.caption2).foregroundColor(.secondary).padding(.leading, 4)
                        }
                    }
                    excludedSection
                    if items.isEmpty {
                        Text("No activities match these filters.")
                            .font(.footnote)
                            .foregroundColor(.secondary)
                            .frame(maxWidth: .infinity)
                            .padding(24)
                    }
                } header: {
                    filterBar
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .searchable(text: $searchText, prompt: "Search by name")
        .refreshable { await store.refresh() }
    }

    // MARK: - Not me / ignore for power (B83)

    @State private var markFailed = false

    private func mark(_ id: Int, _ reason: String?) {
        Task { markFailed = !(await store.markActivity(id, reason: reason)) }
    }

    @ViewBuilder private var excludedSection: some View {
        if markFailed {
            Text("Could not save. Check the connection and try again.").font(.footnote).foregroundColor(.secondary)
        }
        if let ex = store.summary?.excluded, !ex.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Kept out of all numbers").font(.footnote.weight(.semibold)).foregroundColor(.secondary)
                ForEach(ex) { e in
                    HStack {
                        Text("\(e.date ?? "") \(e.name ?? "")").font(.footnote).lineLimit(1)
                        Spacer()
                        Button("Include again") { mark(e.id, nil) }.font(.footnote)
                    }
                }
            }
            .padding(.top, 8)
        }
    }

    // MARK: - Filters

    private var filterBar: some View {
        VStack(spacing: 8) {
            Picker("Range", selection: $range) {
                ForEach(TimeRange.allCases) { r in Text(r.label).tag(r) }
            }
            .pickerStyle(.segmented)

            if hasRuns && hasRides {          // B85: All / Ride / Run at a glance; the menu below has every sport
                Picker("Sport", selection: Binding(
                    get: { sport == .rides ? 1 : sport == .runs ? 2 : sport == .all ? 0 : -1 },
                    set: { sport = $0 == 1 ? .rides : $0 == 2 ? .runs : .all })) {
                    Text("All").tag(0)
                    Text("Ride").tag(1)
                    Text("Run").tag(2)
                    if sport != .all && sport != .rides && sport != .runs { Text(sport.label).tag(-1) }
                }
                .pickerStyle(.segmented)
            }
            HStack(spacing: 8) {
                Menu {
                    Picker("Sport", selection: $sport) {
                        Text("All sports").tag(SportFilter.all)
                        Text("All rides").tag(SportFilter.rides)
                        Text("All runs").tag(SportFilter.runs)
                        ForEach(store.sportsByFrequency, id: \.self) { s in
                            Label(sportDisplayName(s), systemImage: sportSymbol(s)).tag(SportFilter.sport(s))
                        }
                    }
                } label: {
                    Label(sport.label, systemImage: "line.3.horizontal.decrease.circle")
                        .font(.footnote.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Color(.tertiarySystemFill))
                        .clipShape(RoundedRectangle.chip)
                }
                Toggle(isOn: $hideCommutes) {
                    Text("Hide commutes").font(.footnote.weight(.semibold))
                }
                .toggleStyle(.button)
                .buttonBorderShape(.capsule)
                .controlSize(.small)
                Spacer()
            }
        }
        .padding(.vertical, 8)
        .background(Palette.background)
    }

    // MARK: - Summary

    private func summaryTiles(_ items: [Activity]) -> some View {
        let dist = items.compactMap(\.distance).reduce(0, +)
        let time = items.compactMap(\.moving_time).reduce(0, +)
        let elev = items.compactMap(\.total_elevation_gain).reduce(0, +)
        let tss = items.compactMap(\.tss).reduce(0, +)
        return LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            StatTile(title: "Distance", value: "\(Fmt.number(dist / 1000)) km", sub: "\(items.count) activities")
            StatTile(title: "Moving time", value: Fmt.hours(Double(time)), sub: Terms.t("TSS \(Fmt.number(tss))"))
            StatTile(title: "Elevation", value: "\(Fmt.number(elev)) m")
            StatTile(title: "Per week", value: perWeek(dist, items), sub: "average distance")
        }
    }

    private func perWeek(_ meters: Double, _ items: [Activity]) -> String {
        let days: Double
        if let cutoff = range.cutoff {
            days = max(1, Date().timeIntervalSince(cutoff) / 86400)
        } else if let first = items.last?.date {
            days = max(1, Date().timeIntervalSince(first) / 86400)
        } else { return "—" }
        return "\(Fmt.number(meters / 1000 / (days / 7))) km"
    }
}

// MARK: - Distance chart: bucketed by week, month or year, stacked by sport.
// Tap a bar for the per-sport breakdown; full screen lists the activities behind it.

/// What the activities bar chart adds up per period.
enum ActivityMetric: String, CaseIterable, Identifiable {
    case distance, duration, elevation, count
    var id: String { rawValue }

    /// Menu entry and VoiceOver name (English key, localised by L).
    var label: String {
        switch self {
        case .distance: return "Distance"
        case .duration: return "Time"
        case .elevation: return "Climbing"
        case .count: return "Activities"
        }
    }
    var symbol: String {
        switch self {
        case .distance: return "point.topleft.down.to.point.bottomright.curvepath"
        case .duration: return "clock"
        case .elevation: return "mountain.2"
        case .count: return "number"
        }
    }
    /// One activity's contribution; missing fields count as 0.
    func value(_ a: Activity) -> Double {
        switch self {
        case .distance: return (a.distance ?? 0) / 1000
        case .duration: return Double(a.moving_time ?? 0) / 3600
        case .elevation: return max(a.total_elevation_gain ?? 0, 0)
        case .count: return 1
        }
    }
    var axisLabel: String {
        switch self {
        case .distance: return "km"
        case .duration: return "h"
        case .elevation: return "m"
        case .count: return ""
        }
    }
    /// Label and tooltip text: "42 km", "1 h 05", "850 m", "3".
    func format(_ v: Double) -> String {
        switch self {
        case .distance: return String(format: "%.0f km", v)
        case .duration: return SeasonFmt.hours(v)
        case .elevation: return String(format: "%.0f m", v)
        case .count: return String(format: "%.0f", v)
        }
    }
    var emptyText: String {
        self == .distance ? "No distance in this range" : "Nothing to show in this range"
    }
}

struct DistanceChart: View {
    let activities: [Activity]
    let range: TimeRange
    var metric: ActivityMetric = .distance
    var expanded = false

    @State private var selected: Date?
    @Environment(\.openURL) private var openURL

    private struct Bucket: Identifiable {
        let start: Date
        let sport: String
        let value: Double
        /// Stable across redraws (was a fresh UUID each time, so Charts re-diffed every bar on every tap).
        var id: String { "\(start.timeIntervalSince1970)-\(sport)" }
    }

    /// Computed once per input (init), not on every tap or drag: the selection only changes `selected`.
    private let unit: Calendar.Component
    private let mainSports: Set<String>
    private let buckets: [Bucket]
    private let sports: [String]
    private let byStart: [Date: [Activity]]

    init(activities: [Activity], range: TimeRange, metric: ActivityMetric = .distance, expanded: Bool = false) {
        self.activities = activities
        self.range = range
        self.metric = metric
        self.expanded = expanded
        let unit = Self.unit(for: range)
        self.unit = unit
        var total = [String: Double]()
        for a in activities { total[a.sport_type ?? "Other", default: 0] += metric.value(a) }
        let main = Set(total.sorted { $0.value > $1.value }.prefix(5).map(\.key))
        mainSports = main
        var sums = [Date: [String: Double]]()
        var groups = [Date: [Activity]]()
        for a in activities {
            guard let d = a.date, let start = Calendar.current.dateInterval(of: unit, for: d)?.start else { continue }
            let s = a.sport_type ?? "Other"
            sums[start, default: [:]][main.contains(s) ? s : "Other", default: 0] += metric.value(a)
            groups[start, default: []].append(a)
        }
        let b = sums.flatMap { start, bySport in bySport.map { Bucket(start: start, sport: $0.key, value: $0.value) } }
            .sorted { $0.start < $1.start }
        buckets = b
        sports = Array(Set(b.map(\.sport))).sorted()
        byStart = groups
    }

    static func unit(for range: TimeRange) -> Calendar.Component {
        switch range {
        case .week, .month, .quarter: return .weekOfYear
        case .half, .year, .threeYears: return .month
        case .all: return .year
        }
    }

    static func title(for range: TimeRange, metric: ActivityMetric = .distance) -> String {
        let per: String
        switch unit(for: range) {
        case .weekOfYear: per = "week"
        case .month: per = "month"
        default: per = "year"
        }
        switch metric {
        case .distance: return "Distance per \(per)"
        case .duration: return "Time per \(per)"
        case .elevation: return "Climbing per \(per)"
        case .count: return "Activities per \(per)"
        }
    }

    private func bucketStart(_ d: Date) -> Date? { Calendar.current.dateInterval(of: unit, for: d)?.start }

    private func group(_ a: Activity, _ main: Set<String>) -> String {
        let s = a.sport_type ?? "Other"
        return main.contains(s) ? s : "Other"
    }

    /// The tapped bar's period start (the selection is snapped to it).
    private var selectedStart: Date? { selected.flatMap(bucketStart) }

    private var selectedActivities: [Activity] {
        guard let start = selectedStart else { return [] }
        return byStart[start] ?? []
    }

    private func periodLabel(_ d: Date) -> String {
        switch unit {
        case .weekOfYear: return String(localized: "Week of \(d.formatted(.dateTime.day().month(.abbreviated).year()))")
        case .month: return d.formatted(.dateTime.month(.wide).year())
        default: return d.formatted(.dateTime.year())
        }
    }

    var body: some View {
        let data = buckets
        if data.isEmpty || data.allSatisfy({ $0.value <= 0 }) {
            Text(L(metric.emptyText)).font(.footnote).foregroundColor(.secondary)
                .frame(maxWidth: .infinity, minHeight: 120)
        } else if expanded {
            AdaptiveChartLayout {
                chart(data, sports)
            } side: {
                detailPanel(sports)
            }
        } else {
            chart(data, sports).frame(height: 190)
        }
    }

    private func chart(_ data: [Bucket], _ sports: [String]) -> some View {
        let sel = selectedStart
        return Chart {
            ForEach(data) { b in
                BarMark(x: .value("Period", b.start, unit: unit), y: .value(metric.axisLabel, b.value))
                    .foregroundStyle(by: .value("Sport", sportDisplayName(b.sport)))
                    .cornerRadius(ChartStyle.barRadius)
                    .opacity(sel == nil || sel == b.start ? 1 : 0.35)
            }
            if let sel, !expanded {
                RuleMark(x: .value("Period", sel, unit: unit))
                    .foregroundStyle(ChartHighlight.rule)
                    .lineStyle(ChartHighlight.ruleStyle)
                    .annotation(position: .top, spacing: 4, overflowResolution: ChartHighlight.calloutOverflow) {
                        ChartCallout {
                            Text(periodLabel(sel)).fontWeight(.semibold)
                            ForEach(breakdown(sports), id: \.0) { row in
                                CalloutRow(color: color(row.0), label: sportDisplayName(row.0), value: metric.format(row.1))
                            }
                            CalloutRow(color: nil, label: "Total", value: metric.format(breakdown(sports).map(\.1).reduce(0, +)))
                        }
                    }
            }
        }
        .chartForegroundStyleScale(domain: sports.map { sportDisplayName($0) }, range: sports.map { color($0) })
        .chartLegend(position: .bottom, alignment: .leading)
        .chartYAxisLabel(metric.axisLabel)
        .accessibilityLabel(Text("\(L(Self.title(for: range, metric: metric))), \(sports.count) sports"))
        .chartAxesStyle()
        .chartTapSelection($selected, scrub: expanded, snap: { raw in
            // the period under the finger, only where a bar is
            bucketStart(raw).flatMap { start in byStart[start] != nil ? start : nil }
        })
    }

    private func color(_ sport: String) -> Color { sport == "Other" ? Color(.systemGray3) : Palette.sport(sport) }

    /// (sport, km) for the selected period, largest first
    private func breakdown(_ sports: [String]) -> [(String, Double)] {
        let main = mainSports
        var km = [String: Double]()
        for a in selectedActivities { km[group(a, main), default: 0] += metric.value(a) }
        return km.filter { $0.value > 0 }.sorted { $0.value > $1.value }.map { ($0.key, $0.value) }
    }

    @ViewBuilder
    private func detailPanel(_ sports: [String]) -> some View {
        if let start = selectedStart {
            let acts = selectedActivities
            VStack(alignment: .leading, spacing: 10) {
                Text(periodLabel(start)).font(.headline)
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    StatTile(title: "Distance", value: String(format: "%.0f km", acts.compactMap(\.distance).reduce(0, +) / 1000), sub: "\(acts.count) activities")
                    StatTile(title: "Time", value: SeasonFmt.hours(Double(acts.compactMap(\.moving_time).reduce(0, +)) / 3600),
                             sub: Terms.t("TSS \(Int(acts.compactMap(\.tss).reduce(0, +)))"))
                    StatTile(title: "Elevation", value: String(format: "%.0f m", acts.compactMap(\.total_elevation_gain).reduce(0, +)))
                    StatTile(title: "Longest", value: String(format: "%.0f km", (acts.compactMap(\.distance).max() ?? 0) / 1000))
                }
                ForEach(breakdown(sports), id: \.0) { row in
                    HStack {
                        Circle().fill(color(row.0)).frame(width: 8, height: 8)
                        Text(sportDisplayName(row.0)).font(.subheadline)
                        Spacer()
                        Text(metric.format(row.1)).font(.subheadline.weight(.semibold)).monospacedDigit()
                    }
                }
                Divider()
                ForEach(acts) { a in
                    Button { if let url = a.stravaURL { openURL(url) } } label: { ActivityRowView(activity: a) }
                        .buttonStyle(.plain)
                        .activityContextMenu(url: a.stravaURL, summary: a.shareText)
                }
            }
        } else {
            Text("Tap or drag across the chart to see the activities of a period.")
                .font(.footnote)
                .foregroundColor(.secondary)
                .padding(.top, 8)
        }
    }
}
