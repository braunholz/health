import SwiftUI
import Charts

// MARK: - Progress vs last year (owner, 14 Dec)
//
// Computed here from data the app already has, like for like (1 Jan to today vs 1 Jan to the same date last year), and
// hidden when last year has too little data:
// - year to date hours, distance, elevation, training load: activities.json (the sport mode's sports)
// - fitness today vs 365 days ago: summary.pmc (the export warms it up from all history, so the first value is real)
// - best 5 / 20 / 60 min power this year vs the same span last year: the engine's power view (window year, compare sameago)
// - VO2max now vs 52 weeks ago: summary.vo2.weeks
// Health metrics use the engine's own `trends.metrics[].lastYear` (4 weeks vs the same 4 weeks a year ago).

/// A value now and a year ago, with the plain line the tiles show.
struct YoYDelta: Equatable {
    let now: Double
    let then: Double

    var diff: Double { now - then }
    var pct: Double? { then > 0 ? (now - then) / then * 100 : nil }

    /// ▲ / ▼ / ▶ by the rounded change (percent when `percent`, else the absolute difference at `decimals`).
    func symbol(percent: Bool, decimals: Int = 0) -> String {
        let v = percent ? (pct ?? 0) : diff
        let step = percent ? 1.0 : pow(10, Double(-decimals))
        if v >= step / 2 { return "arrowtriangle.up.fill" }
        if v <= -step / 2 { return "arrowtriangle.down.fill" }
        return "equal"
    }

    /// g when up, `downLevel` when down, n when level.
    func level(percent: Bool, decimals: Int = 0, downLevel: String = "n") -> String {
        switch symbol(percent: percent, decimals: decimals) {
        case "arrowtriangle.up.fill": return "g"
        case "arrowtriangle.down.fill": return downLevel
        default: return "n"
        }
    }

    /// "+18 % vs last year", "−3 vs a year ago"
    func text(percent: Bool, decimals: Int = 0, unit: String = "", suffix: String = L("vs last year")) -> String {
        if percent, let p = pct {
            let r = p.rounded()
            if r == 0 { return L("Same as last year") }
            return "\(r > 0 ? "+" : "\u{2212}")\(Fmt.number(abs(r))) % \(suffix)"
        }
        let r = (diff * pow(10, Double(decimals))).rounded() / pow(10, Double(decimals))
        if r == 0 { return "\u{00B1}0\(unit.isEmpty ? "" : " " + unit) \(suffix)" }
        return "\(r > 0 ? "+" : "\u{2212}")\(Fmt.number(abs(r), decimals: decimals))\(unit.isEmpty ? "" : " " + unit) \(suffix)"
    }
}

enum YearCompare {
    enum Measure: String, CaseIterable, Identifiable {
        case hours, distance, elevation, load
        var id: String { rawValue }
        var title: String {
            switch self {
            case .hours: return L("Hours")
            case .distance: return L("Distance")
            case .elevation: return L("Elevation")
            case .load: return L("Training load")
            }
        }
        var unit: String {
            switch self {
            case .hours: return "h"
            case .distance: return "km"
            case .elevation: return "m"
            case .load: return "TSS"
            }
        }
        func value(_ a: Activity) -> Double {
            switch self {
            case .hours: return Double(a.moving_time ?? 0) / 3600
            case .distance: return (a.distance ?? 0) / 1000
            case .elevation: return a.total_elevation_gain ?? 0
            case .load: return a.tss ?? 0
            }
        }
        func format(_ v: Double) -> String {
            switch self {
            case .hours: return Fmt.number(v, decimals: v < 10 ? 1 : 0)
            default: return Fmt.number(v)
            }
        }
    }

    /// Year to date of both years, per measure. Nil when last year is not covered from 1 January (data starts later)
    /// or had fewer than 3 activities up to the same date.
    struct YTD {
        let year: Int
        let todayDay: String          // "12-14": the end of both windows
        let now: [Measure: Double]
        let then: [Measure: Double]
        let countNow: Int
        let countThen: Int
        /// Cumulative per week (1...53): this year up to today, last year the whole year. Week = day of year / 7.
        let weeksNow: [Measure: [Double]]
        let weeksThen: [Measure: [Double]]

        func delta(_ m: Measure) -> YoYDelta? {
            guard let a = now[m], let b = then[m], b > 0 else { return nil }
            return YoYDelta(now: a, then: b)
        }
    }

    /// Sports counted: the sport mode's (rides, runs or both), never walks, strength or other activities. "Not mine" activities
    /// are not in the list at all; one ignored for power (`excl`) still happened, so it counts.
    static func counts(_ a: Activity, sport: String) -> Bool {
        switch sport {
        case "running": return a.isRun
        case "both": return a.isRide || a.isRun
        default: return a.isRide
        }
    }

    /// 1...366 from "yyyy-MM-dd" without a date formatter (runs over every activity on each redraw).
    static func dayOfYear(_ d: String) -> Int {
        let p = d.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3, (1...12).contains(p[1]) else { return 1 }
        let cum = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
        let leap = (p[0] % 4 == 0 && p[0] % 100 != 0) || p[0] % 400 == 0
        return cum[p[1] - 1] + p[2] + (leap && p[1] > 2 ? 1 : 0)
    }

    static func ytd(_ acts: [Activity], sport: String, today: Date = Date()) -> YTD? {
        let iso = Fmt.isoDay(today)
        guard let y = Int(iso.prefix(4)) else { return nil }
        var md = String(iso.dropFirst(5))                       // "MM-dd"
        if md == "02-29" { md = "02-28" }
        let fromNow = "\(y)-01-01", toNow = iso
        let fromThen = "\(y - 1)-01-01", toThen = "\(y - 1)-\(md)", endThen = "\(y - 1)-12-31"
        let mine = acts.filter { counts($0, sport: sport) }
        guard let first = mine.compactMap({ $0.start_date_local.map { String($0.prefix(10)) } }).min(),
              first <= "\(y - 1)-01-15" else { return nil }
        var now: [Measure: Double] = [:], then: [Measure: Double] = [:]
        var wNow: [Measure: [Double]] = [:], wThen: [Measure: [Double]] = [:]
        for m in Measure.allCases { now[m] = 0; then[m] = 0; wNow[m] = Array(repeating: 0, count: 53); wThen[m] = Array(repeating: 0, count: 53) }
        var cNow = 0, cThen = 0
        for a in mine {
            guard let s = a.start_date_local?.prefix(10) else { continue }
            let d = String(s)
            let thisYear = d >= fromNow && d <= toNow
            let lastYear = d >= fromThen && d <= endThen
            guard thisYear || lastYear else { continue }
            let week = min(52, (dayOfYear(d) - 1) / 7)
            for m in Measure.allCases {
                let v = m.value(a)
                if thisYear { now[m, default: 0] += v; wNow[m]![week] += v }
                if lastYear {
                    wThen[m]![week] += v
                    if d <= toThen { then[m, default: 0] += v }
                }
            }
            if thisYear { cNow += 1 }
            if lastYear && d <= toThen { cThen += 1 }
        }
        guard cThen >= 3 else { return nil }
        // cumulative; this year stops at today's week
        let todayWeek = min(52, (dayOfYear(iso) - 1) / 7)
        for m in Measure.allCases {
            var run = 0.0
            wNow[m] = wNow[m]!.prefix(todayWeek + 1).map { (x: Double) -> Double in run += x; return run }
            run = 0
            wThen[m] = wThen[m]!.map { (x: Double) -> Double in run += x; return run }
        }
        return YTD(year: y, todayDay: md, now: now, then: then, countNow: cNow, countThen: cThen, weeksNow: wNow, weeksThen: wThen)
    }

    /// Fitness (CTL) today vs 365 days ago, from the export's 365-day PMC. Nil when the series is short or fitness was ~0.
    static func fitness(_ pmc: PMCData?) -> (delta: YoYDelta, series: [(String, Double)])? {
        guard let p = pmc, let dates = p.dates, let ctl = p.ctl, dates.count >= 360, dates.count == ctl.count,
              let first = ctl.first ?? nil, let last = ctl.last ?? nil, first >= 5 else { return nil }
        let series = zip(dates, ctl).compactMap { d, v in v.map { (d, $0) } }
        return (YoYDelta(now: last, then: first), series)
    }

    /// VO2max now vs the weekly value 52 weeks before the latest week (±1 week).
    static func vo2(_ v: VO2Data?) -> YoYDelta? {
        guard let v, let now = v.latest?.value, let lastIdx = v.weeks.lastIndex(where: { $0.merged != nil }) else { return nil }
        for back in [52, 51, 53] {
            let i = lastIdx - back
            if i >= 0, i < v.weeks.count, let then = v.weeks[i].merged { return YoYDelta(now: now, then: then) }
        }
        return nil
    }

    /// Best power this year vs the same span last year for one duration (engine power with window year, compare sameago).
    static func power(_ r: PowerResult?, duration: Int) -> YoYDelta? {
        guard let r, r.window.key == "year", let i = r.durations.firstIndex(of: duration),
              let a = r.curve?[safe: i] ?? nil, let b = r.compareCurve?[safe: i] ?? nil, b.w > 0 else { return nil }
        return YoYDelta(now: a.w, then: b.w)
    }
}

// MARK: - Tiles

extension YearCompare {
    /// The "vs last year" tiles of the Fitness tab, in the shared tile composition.
    static func tiles(ytd: YTD?, fitness: YoYDelta?, power20: YoYDelta?, onTap: @escaping (YearCompareKind) -> Void) -> [HeroTile.Item] {
        var out: [HeroTile.Item] = []
        if let ytd {
            let meanings: [Measure: String] = [
                .hours: L("Moving time since 1 January"), .distance: L("Distance since 1 January"),
                .elevation: L("Climbing since 1 January"), .load: L("Training load (TSS) since 1 January"),
            ]
            for m in Measure.allCases {
                guard let d = ytd.delta(m) else { continue }
                if m == .load && d.now == 0 { continue }
                let line = d.text(percent: true)
                let thenText = String(format: L("Last year to %@: %@"), Self.dayMonth(ytd.todayDay), "\(m.format(d.then)) \(m.unit)")
                let spark = ytd.weeksNow[m] ?? []
                out.append(HeroTile.Item(
                    id: "ytd-\(m.rawValue)", title: m.title, value: m.format(d.now), unit: m.unit,
                    second: line, secondSymbol: d.symbol(percent: true), secondLevel: d.level(percent: true),
                    status: thenText, statusSymbol: "calendar", level: "n",
                    spark: spark.count >= 2 ? spark.map { Optional($0) } : [], sparkCaption: spark.count >= 2 ? L("This year, cumulative") : nil,
                    meaning: meanings[m] ?? "",
                    spoken: "\(m.title) \(L("year to date")) \(m.format(d.now)) \(m.unit). \(line). \(thenText).",
                    action: { onTap(.volume(m)) }))
            }
        }
        if let f = fitness {
            let line = f.text(percent: false, suffix: L("vs a year ago"))
            out.append(HeroTile.Item(
                id: "yoy-ctl", title: L(Terms.t("Fitness")), value: Fmt.number(f.now), unit: nil,
                second: line, secondSymbol: f.symbol(percent: false), secondLevel: f.level(percent: false, downLevel: "a"),
                status: String(format: L("A year ago: %@"), Fmt.number(f.then)), statusSymbol: "calendar", level: "n",
                spark: [], sparkCaption: nil, meaning: L("Your 6-week training load today and on this day last year"),
                spoken: "\(L(Terms.t("Fitness"))) \(Fmt.number(f.now)). \(line).", action: { onTap(.fitness) }))
        }
        if let p = power20 {
            let line = p.text(percent: true)
            out.append(HeroTile.Item(
                id: "yoy-p20", title: L("Best 20 min"), value: Fmt.number(p.now), unit: "W",
                second: line, secondSymbol: p.symbol(percent: true), secondLevel: p.level(percent: true, downLevel: "a"),
                status: String(format: L("Same span last year: %@ W"), Fmt.number(p.then)), statusSymbol: "calendar", level: "n",
                spark: [], sparkCaption: nil, meaning: L("Your best 20 minutes this year vs the same weeks last year"),
                spoken: "\(L("Best 20 min")) \(Fmt.number(p.now)) W. \(line).", action: { onTap(.power) }))
        }
        return out
    }

    /// "14 Dec" from "12-14"
    static func dayMonth(_ md: String) -> String {
        guard let d = Fmt.localDate("2000-\(md)") else { return md }
        return d.formatted(.dateTime.day().month(.abbreviated))
    }
}

/// What a "vs last year" tile opens.
enum YearCompareKind: Hashable, Identifiable {
    case volume(YearCompare.Measure)
    case fitness
    case power
    var id: String {
        switch self {
        case .volume(let m): return m.rawValue
        case .fitness: return "fitness"
        case .power: return "power"
        }
    }
}

// MARK: - Sheet

/// Year to date in detail: the four totals of both years and the cumulative line by week; or fitness over 12 months;
/// or best power this year vs the same span last year.
struct YearCompareSheet: View {
    let kind: YearCompareKind
    let ytd: YearCompare.YTD?
    let fitness: (delta: YoYDelta, series: [(String, Double)])?
    let power: PowerResult?
    var showsPowerLink = true
    @State private var measure: YearCompare.Measure = .hours

    var body: some View {
        CoachSheetFrame(title: L("Vs last year")) {
            switch kind {
            case .volume: volume
            case .fitness: fitnessView
            case .power: powerView
            }
        }
        .onAppear { if case .volume(let m) = kind { measure = m } }
    }

    // MARK: Volume

    @ViewBuilder
    private var volume: some View {
        if let y = ytd {
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    Eyebrow(String(format: L("1 Jan to %@"), YearCompare.dayMonth(y.todayDay)))
                    ForEach(YearCompare.Measure.allCases) { m in
                        if let d = y.delta(m) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(m.title).font(.subheadline)
                                Spacer(minLength: 8)
                                Text(verbatim: "\(m.format(d.now)) \(m.unit)").font(.subheadline.weight(.semibold)).monospacedDigit()
                                Text(verbatim: "\(m.format(d.then))").font(.footnote).monospacedDigit().foregroundStyle(.secondary)
                                    .frame(minWidth: 56, alignment: .trailing)
                                Label(d.text(percent: true, suffix: ""), systemImage: d.symbol(percent: true))
                                    .labelStyle(.titleAndIcon)
                                    .font(.caption.weight(.semibold)).monospacedDigit()
                                    .foregroundStyle(Palette.levelText(d.level(percent: true)))
                                    .frame(minWidth: 64, alignment: .trailing)
                            }
                            .accessibilityElement(children: .ignore)
                            .accessibilityLabel("\(m.title): \(m.format(d.now)) \(m.unit), \(L("last year")) \(m.format(d.then)). \(d.text(percent: true))")
                        }
                    }
                    HStack(spacing: 12) {
                        Text(verbatim: String(y.year)).font(.caption2.weight(.semibold))
                        Text(verbatim: String(y.year - 1)).font(.caption2).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .accessibilityHidden(true)
                }
            }
            Picker(L("Measure"), selection: $measure) {
                ForEach(YearCompare.Measure.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            Card {
                VStack(alignment: .leading, spacing: 8) {
                    Text(String(format: L("%@ by week, cumulative"), measure.title)).font(.subheadline.weight(.semibold))
                    cumulativeChart(y)
                    Text(L("Dashed: last year, the whole year. Solid: this year to today."))
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            Text(L("Both years count the same days, 1 January to today's date, and the same sports."))
                .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private struct WPt: Identifiable { let id: String; let week: Int; let value: Double; let series: String }

    private func cumulativeChart(_ y: YearCompare.YTD) -> some View {
        let now = (y.weeksNow[measure] ?? []).enumerated().map { WPt(id: "n\($0.offset)", week: $0.offset + 1, value: $0.element, series: String(y.year)) }
        let then = (y.weeksThen[measure] ?? []).enumerated().map { WPt(id: "t\($0.offset)", week: $0.offset + 1, value: $0.element, series: String(y.year - 1)) }
        return Chart {
            ForEach(then) { p in
                LineMark(x: .value("Week", p.week), y: .value(measure.title, p.value), series: .value("Year", p.series))
                    .foregroundStyle(Color.secondary)
                    .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            }
            ForEach(now) { p in
                LineMark(x: .value("Week", p.week), y: .value(measure.title, p.value), series: .value("Year", p.series))
                    .foregroundStyle(Palette.fitness)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round))
            }
        }
        .chartXScale(domain: 1...53)
        .chartAxesStyle()
        .frame(height: 200)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("Cumulative by week, this year and last year"))
    }

    // MARK: Fitness

    private struct FPt: Identifiable { let id: String; let date: Date; let value: Double }

    @ViewBuilder
    private var fitnessView: some View {
        if let f = fitness {
            Card {
                VStack(alignment: .leading, spacing: 4) {
                    Eyebrow(L(Terms.t("Fitness")))
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: Fmt.number(f.delta.now)).font(.title.weight(.bold)).monospacedDigit()
                        Label(f.delta.text(percent: false, suffix: L("vs a year ago")), systemImage: f.delta.symbol(percent: false))
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(Palette.levelText(f.delta.level(percent: false, downLevel: "a")))
                    }
                    Text(String(format: L("A year ago: %@"), Fmt.number(f.delta.then))).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .accessibilityElement(children: .combine)
            Card {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L("Fitness over the last 12 months")).font(.subheadline.weight(.semibold))
                    let pts = f.series.compactMap { d, v in Fmt.localDate(d).map { FPt(id: d, date: $0, value: v) } }
                    Chart {
                        RuleMark(y: .value("A year ago", f.delta.then))
                            .foregroundStyle(Color.secondary.opacity(0.5))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                        ForEach(pts) { p in
                            LineMark(x: .value("Date", p.date), y: .value("Fitness", p.value))
                                .foregroundStyle(Palette.fitness)
                                .interpolationMethod(.monotone)
                        }
                    }
                    .chartAxesStyle()
                    .frame(height: 190)
                    .accessibilityHidden(true)
                    Text(L("Dashed: your fitness on this day last year.")).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    // MARK: Power

    @ViewBuilder
    private var powerView: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                Eyebrow(L("Best power, this year vs the same span last year"))
                ForEach([300, 1200, 3600], id: \.self) { d in
                    let label = d == 300 ? "5 min" : d == 1200 ? "20 min" : "60 min"
                    if let p = YearCompare.power(power, duration: d) {
                        HStack(alignment: .firstTextBaseline) {
                            Text(verbatim: label).font(.subheadline)
                            Spacer(minLength: 8)
                            Text(verbatim: "\(Fmt.number(p.now)) W").font(.subheadline.weight(.semibold)).monospacedDigit()
                            Text(verbatim: "\(Fmt.number(p.then)) W").font(.footnote).monospacedDigit().foregroundStyle(.secondary)
                                .frame(minWidth: 56, alignment: .trailing)
                            Label(p.text(percent: true, suffix: ""), systemImage: p.symbol(percent: true))
                                .font(.caption.weight(.semibold)).monospacedDigit()
                                .foregroundStyle(Palette.levelText(p.level(percent: true, downLevel: "a")))
                                .frame(minWidth: 64, alignment: .trailing)
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(label): \(Fmt.number(p.now)) W, \(L("last year")) \(Fmt.number(p.then)) W. \(p.text(percent: true))")
                    }
                }
            }
        }
        Text(L("Best efforts from rides with a power meter, 1 January to today, against 1 January to the same date last year. This is not an FTP estimate for last year."))
            .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        if showsPowerLink {
            NavigationLink {
                PowerView()
            } label: {
                HStack {
                    Label(L("Power curve, profile and records"), systemImage: "bolt.fill").font(.subheadline.weight(.semibold))
                    Spacer()
                    ChevronMark()
                }
                .padding(Palette.cardPadding)
                .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Coach: one line

/// "Year to date 312 h · +18 % vs last year" under the Coach week strip; tap → the comparison sheet. Nothing without last year.
struct YearToDateLine: View {
    let ytd: YearCompare.YTD
    var action: () -> Void

    var body: some View {
        if let d = ytd.delta(.hours) {
            Button(action: action) {
                HStack(spacing: 10) {
                    Image(systemName: "calendar").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Eyebrow(L("Year to date"))
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(verbatim: "\(YearCompare.Measure.hours.format(d.now)) h").font(.subheadline.weight(.semibold)).monospacedDigit()
                            Label(d.text(percent: true), systemImage: d.symbol(percent: true))
                                .font(.footnote.weight(.semibold)).monospacedDigit()
                                .foregroundStyle(Palette.levelText(d.level(percent: true)))
                                .lineLimit(1).minimumScaleFactor(0.8)
                        }
                    }
                    Spacer(minLength: 4)
                    ChevronMark()
                }
                .padding(.horizontal, Palette.cardPadding)
                .padding(.vertical, 10)
                .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous)
                    .strokeBorder(Palette.hairline, lineWidth: Tokens.Stroke.hairline).allowsHitTesting(false))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(L("Year to date")): \(YearCompare.Measure.hours.format(d.now)) \(L("hours")). \(d.text(percent: true)).")
            .accessibilityHint(L("Shows this year against last year"))
            .accessibilityAddTraits(.isButton)
        }
    }
}
