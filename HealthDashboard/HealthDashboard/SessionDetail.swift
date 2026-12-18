import SwiftUI
import Charts

// MARK: - Session detail: the workout profile (blocks by time, height = intensity, colour = zone)
//
// The blocks come from the coach engine (CoachEngine.workoutProfileJSON), the same steps the exported FIT / .zwo / .mrc
// files carry and the web dashboard draws. Nothing about the session's structure is computed in Swift.

/// One timed block of the planned session. `lvl`, `lo`, `hi`: fractions of FTP (runs: of threshold speed).
struct WorkoutBlock: Decodable {
    let name: String
    let int: String
    let start: Double              // minutes from the start
    let min: Double
    let sec: Int
    let lvl: Double                // bar height
    var lo: Double? = nil
    var hi: Double? = nil
    let zi: Int                    // 0...6 = Z1...Z7
    var w: [Int]? = nil            // watts
    var bpm: [Int]? = nil
    var pace: [Int]? = nil         // seconds per km, [fast, slow]
    var note: String? = nil
    var open: Bool? = nil
    var ramp: Bool? = nil
    var sport: String? = nil
}

struct WorkoutProfile: Decodable {
    let name: String
    let minutes: Double
    let seconds: Int
    let sport: String              // bike | run
    let basis: String              // power | hr | pace: what the targets are shown in
    let segs: [WorkoutBlock]
}

/// Text for blocks, in the athlete's mode (power, heart rate or pace) and wording (plain or expert).
enum ProfileText {
    static func local(_ s: String) -> String { NSLocalizedString(s, comment: "Workout step name") }

    static func duration(_ g: WorkoutBlock) -> String {
        if g.sec < 60 { return String(localized: "\(g.sec) s") }
        let m = Int((Double(g.sec) / 60).rounded())
        return m < 60 ? "\(m) min" : m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(String(format: "%02d", m % 60))"
    }

    private static func range(_ a: [Int]?, _ unit: String) -> String? {
        guard let a, a.count == 2 else { return nil }
        return a[0] == a[1] ? "\(a[0]) \(unit)" : "\(a[0])\u{2013}\(a[1]) \(unit)"
    }

    private static func pace(_ g: WorkoutBlock) -> String? {
        guard let p = g.pace, p.count == 2 else { return nil }
        return "\(RunFmt.pace(Double(p[0])))\u{2013}\(RunFmt.pace(Double(p[1]))) /km"
    }

    static func target(_ g: WorkoutBlock, basis: String) -> String {
        let run = g.sport == "run"
        let main: String? = basis == "pace" ? (pace(g) ?? range(g.bpm, "bpm"))
            : basis == "hr" ? (range(g.bpm, "bpm") ?? (run ? pace(g) : range(g.w, "W")))
            : (run ? pace(g) : range(g.w, "W"))
        var parts: [String] = []
        if let main { parts.append(main) }
        if basis == "hr", !run, let w = range(g.w, "W") { parts.append(w) }
        if let lo = g.lo, let hi = g.hi {
            let pct = "\(Int((lo * 100).rounded()))\u{2013}\(Int((hi * 100).rounded())) % " + (run ? String(localized: "of threshold speed") : String(localized: "of FTP"))
            parts.append(pct)
        }
        return Terms.t(parts.isEmpty ? String(localized: "by feel") : parts.joined(separator: " · "))
    }

    /// Repeated blocks and repeated pairs collapse into one row: 3 × (Work, Easy).
    struct Row { let n: Int; let parts: [WorkoutBlock] }
    static func groups(_ segs: [WorkoutBlock]) -> [Row] {
        func key(_ g: WorkoutBlock) -> String { "\(g.name)|\(g.sec)|\(g.lo ?? -1)|\(g.hi ?? -1)" }
        var out: [Row] = []
        var i = 0
        while i < segs.count {
            let a = segs[i]
            var n = 1
            if i + 1 < segs.count, key(a) != key(segs[i + 1]) {
                let b = segs[i + 1]
                while i + 2 * n + 1 < segs.count, key(segs[i + 2 * n]) == key(a), key(segs[i + 2 * n + 1]) == key(b) { n += 1 }
                if n > 1 { out.append(Row(n: n, parts: [a, b])); i += 2 * n; continue }
            }
            n = 1
            while i + n < segs.count, key(segs[i + n]) == key(a) { n += 1 }
            out.append(Row(n: n, parts: [a]))
            i += n
        }
        return out
    }

    /// One sentence for VoiceOver: total time and the structure.
    static func summary(_ p: WorkoutProfile) -> String {
        let rows = groups(p.segs).map { x -> String in
            let body = x.parts.map { "\(duration($0)) \(local($0.name))" }.joined(separator: ", ")
            return x.n > 1 ? "\(x.n) × (\(body))" : body
        }.joined(separator: ", ")
        return String(localized: "Workout profile, \(Int(p.minutes.rounded())) min: \(rows)")
    }
}

/// The engine's blocks for a session, cached per session and engine like the workout files.
enum ProfileCache {
    private static var cache: [String: WorkoutProfile?] = [:]

    static func profile(session: CoachSession, date: String, context: WorkoutContext, sources: [String]) -> WorkoutProfile? {
        guard (session.minutes ?? 0) > 0, session.code != "REST" else { return nil }
        let reduced = session.reduced ?? (session.key && (session.adj?.hasPrefix("Readiness is reduced") ?? false))
        let key = [date, session.code, session.name, "\(session.minutes ?? 0)", "\(reduced)", "\(session.test ?? false)",
                   String(describing: session.struct), String(describing: session.late), String(describing: session.brick),
                   "\(context.ftp)", context.mode ?? "", "\(context.lthr ?? 0)",
                   sources.map { "\($0.utf8.count):\($0.hashValue)" }.joined(separator: ",")].joined(separator: "|")
        if let hit = cache[key] { return hit }
        let made = WorkoutExporter.profile(for: session, date: date, reduced: reduced, context: context, sources: sources)
        if cache.count > 64 { cache.removeAll() }
        cache[key] = made
        return made
    }
}

/// Blocks over time. Tap or drag a block for its duration and target (`interactive`); `mini` is the small preview.
struct SessionProfileChart: View {
    let profile: WorkoutProfile
    var mini = false
    @Binding var selected: Int?
    @State private var selX: Double?

    init(profile: WorkoutProfile, mini: Bool = false, selected: Binding<Int?> = .constant(nil)) {
        self.profile = profile
        self.mini = mini
        self._selected = selected
    }

    private var yMax: Double { Swift.max(1.2, (profile.segs.map { Swift.max($0.hi ?? 0, $0.lvl) }.max() ?? 1) * 1.08) }
    private var xStep: Double { profile.minutes > 150 ? 30 : profile.minutes > 70 ? 15 : profile.minutes > 30 ? 10 : 5 }

    private var marks: some View {
        Chart {
            ForEach(Array(profile.segs.enumerated()), id: \.offset) { i, g in
                RectangleMark(xStart: .value("Start", g.start), xEnd: .value("End", g.start + g.min),
                              yStart: .value("Base", 0), yEnd: .value("Intensity", g.lvl))
                    .foregroundStyle(ChartStyle.zone(g.zi))
                    .opacity(selected == nil || selected == i ? 1 : 0.4)
            }
        }
        .chartXScale(domain: 0...Swift.max(1, profile.minutes))
        .chartYScale(domain: 0...yMax)
    }

    var body: some View {
        Group {
            if mini {
                marks.chartXAxis(.hidden).chartYAxis(.hidden).frame(height: 64)
            } else {
                marks
                    .chartXAxis {
                        AxisMarks(values: .stride(by: xStep)) { v in
                            AxisValueLabel { if let m = v.as(Double.self) { Text("\(Int(m))") } }
                                .font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
                        }
                    }
                    .chartYAxis {
                        AxisMarks(values: [0.5, 0.75, 1.0].filter { $0 < yMax }) { v in
                            AxisGridLine(stroke: ChartStyle.gridStroke).foregroundStyle(ChartStyle.grid)
                            AxisValueLabel { if let f = v.as(Double.self) { Text("\(Int((f * 100).rounded()))%") } }
                                .font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
                        }
                    }
                    .chartXSelection(value: $selX)
                    .onChange(of: selX) { _, x in
                        guard let x else { return }
                        selected = profile.segs.firstIndex { x >= $0.start && x < $0.start + $0.min }
                    }
                    .frame(height: 200)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(ProfileText.summary(profile))
    }
}

/// Chart, the selected block and the step list. Used inside the day sheet and the session sheet.
struct SessionProfileView: View {
    let profile: WorkoutProfile
    @State private var selected: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Workout profile").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            SessionProfileChart(profile: profile, selected: $selected)
            Group {
                if let i = selected, profile.segs.indices.contains(i) {
                    let g = profile.segs[i]
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(ProfileText.local(g.name)) · \(ProfileText.duration(g))").font(.subheadline.weight(.semibold))
                        Text(ProfileText.target(g, basis: profile.basis)).font(.subheadline).monospacedDigit()
                        if let n = g.note, !n.isEmpty { Text(Terms.t(n)).font(.footnote).foregroundStyle(.secondary) }
                    }
                } else {
                    Text("Tap a block for its target").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .accessibilityHidden(true)       // VoiceOver reads the steps below instead
            Text("Steps").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(ProfileText.groups(profile.segs).enumerated()), id: \.offset) { _, x in
                    let rows = x.parts.map { "\(ProfileText.local($0.name)) \(ProfileText.duration($0))" }.joined(separator: " / ")
                    let tg = ProfileText.target(x.parts[0], basis: profile.basis)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(x.n > 1 ? "\(x.n) × (\(rows))" : rows).font(.subheadline)
                        Text(tg).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}

/// Small preview under the Today card's session; tapping it opens the session sheet.
struct SessionProfileMini: View {
    let session: CoachSession
    let day: CoachPlanDay
    let model: CoachModel
    var onOpen: () -> Void
    @EnvironmentObject var store: DataStore

    var body: some View {
        if !day.isPast, let p = ProfileCache.profile(session: session, date: day.date,
                                                     context: WorkoutContext(ftp: model.ftp, mode: model.mode, lthr: model.lthr),
                                                     sources: store.workoutEngineSources) {
            Button(action: onOpen) {
                SessionProfileChart(profile: p, mini: true)
                    .allowsHitTesting(false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Session details"))
            .accessibilityValue(ProfileText.summary(p))
            .accessibilityHint(Text("Opens the session with its workout profile"))
        }
    }
}

/// The session in full: title, time, purpose, targets, workout profile, steps.
struct SessionDetailSheet: View {
    let session: CoachSession?
    let date: String
    let label: String
    let model: CoachModel
    @EnvironmentObject var store: DataStore

    /// The Coach tab's day; on a done or past day the session as planned that morning (B112).
    init(day: CoachPlanDay, model: CoachModel) {
        self.init(session: day.sess ?? day.planned, date: day.date, label: day.label, model: model)
    }

    /// Any planned session with the engine's full fields (the Plan tab's week sheet passes `SeasonSession.engine`).
    init(session: CoachSession?, date: String, label: String, model: CoachModel) {
        self.session = session; self.date = date; self.label = label; self.model = model
    }

    var body: some View {
        CoachSheetFrame(title: String(localized: "Session details")) {
            if let s = session {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        Pill(text: s.zone, color: Palette.zone(s.zi))
                        if model.showsSportIcons { SportGlyph(kind: s.sportKind).font(.subheadline).foregroundStyle(.secondary) }
                        if s.key { Image(systemName: "star.fill").font(.caption).foregroundStyle(Palette.accent).accessibilityLabel("Key session") }
                    }
                    Text(s.name).font(.title2.weight(.bold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
                    Text([label, s.dur.map { Fmt.spokenDuration($0) }, Terms.t("~\(Int(s.tss.rounded())) TSS"), s.levelLabel]
                            .compactMap { $0 }.joined(separator: " · "))
                        .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                }
                Text("Purpose").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
                Text(s.desc).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                if let why = s.format?.why, !why.isEmpty {     // session formats: why this week has this format (engine text)
                    Text(why).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                targets(s)
                if let p = ProfileCache.profile(session: s, date: date,
                                                context: WorkoutContext(ftp: model.ftp, mode: model.mode, lthr: model.lthr),
                                                sources: store.workoutEngineSources) {
                    Card { SessionProfileView(profile: p) }
                }
                if let adj = s.adj, !adj.isEmpty {
                    Text(adj).font(.footnote).foregroundStyle(Palette.levelText("a")).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder
    private func targets(_ s: CoachSession) -> some View {
        if s.sport == "run", s.pace != nil || s.hr != nil {
            HStack(spacing: 10) {
                if let pace = s.pace { TargetBox(symbol: "speedometer", title: "Pace", value: pace) }
                if let hr = s.hr { TargetBox(symbol: "heart.fill", title: "Heart rate", value: hr) }
            }
        } else if s.pw != nil || s.hr != nil {
            let power = s.pw.map { TargetBox(symbol: "bolt.fill", title: "Power", value: $0) }
            let hr = s.hr.map { TargetBox(symbol: "heart.fill", title: "Heart rate", value: $0) }
            HStack(spacing: 10) {
                if model.mode == "hr" {
                    if let hr { hr }
                    if let power { power }
                } else {
                    if let power { power }
                    if let hr { hr }
                }
                if let cad = s.cadence { TargetBox(symbol: "arrow.triangle.2.circlepath", title: "Cadence", value: cad) }
            }
        }
    }
}
