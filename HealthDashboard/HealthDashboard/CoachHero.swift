import SwiftUI

// MARK: - The three hero gauges on top of the Coach tab: readiness, week, form
//
// Everything is drawn with trimmed circles (no images). Diameters use @ScaledMetric, the row reflows to one gauge per row
// at accessibility sizes, and each gauge is a single VoiceOver element with a spoken value. The word under each gauge
// (and the number inside) carries the meaning, colour only adds to it.

// MARK: Arc primitives

/// A stroked part of a circle. `from` / `to` are fractions of the visible sweep: sweep 1 is a full ring that starts at
/// 12 o'clock, sweep 0.75 is a 270° gauge with its gap at the bottom.
struct GaugeArc: View {
    var from: Double = 0
    var to: Double
    var sweep: Double = 1
    var lineWidth: CGFloat
    var color: Color
    var cap: CGLineCap = .butt          // V5: butt caps, never round
    var dash: [CGFloat] = []

    var body: some View {
        let a = min(max(from, 0), 1), b = min(max(to, 0), 1)
        Circle()
            .inset(by: lineWidth / 2)
            .trim(from: a * sweep, to: max(a, b) * sweep)
            .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: dash.isEmpty ? cap : .butt, dash: dash))
            .rotationEffect(.degrees(sweep >= 1 ? -90 : 90 + (1 - sweep) * 180))
            .opacity(b - a > 0.0005 ? 1 : 0)
    }
}

/// Remembers which ring drew in today (in memory: a new launch draws once again). Only touched from `onAppear` (main thread).
enum RingDraw {
    private static var drawnOn: [String: String] = [:]

    /// True the first time a ring key is asked on a given day.
    static func shouldDraw(_ key: String, now: Date = Date()) -> Bool {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let day = f.string(from: now)
        if drawnOn[key] == day { return false }
        drawnOn[key] = day
        return true
    }
}

/// Hands its content a value that goes from 0 to 1 once a day per ring (key), when it appears, so arcs grow into place
/// (0.6 s ease-out, Tokens.Motion.ringDraw). With Reduce Motion on, the value is 1 at once.
struct Reveal<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var progress: Double = 0
    var key: String = "ring"
    @ViewBuilder var content: (_ progress: Double) -> Content

    var body: some View {
        content(progress)
            .onAppear {
                if reduceMotion || !RingDraw.shouldDraw(key) {
                    progress = 1
                } else {
                    withAnimation(.easeOut(duration: Tokens.Motion.ringDraw)) { progress = 1 }
                }
            }
    }
}

/// A short radial line across a ring's stroke at `frac` (0 = 12 o'clock, clockwise): the ink end mark of the progress
/// arc, or a tertiary tick at the target. Drawn in the ring's own square, so it lines up with `GaugeArc`.
struct RingMark: View {
    let frac: Double
    let diameter: CGFloat
    let lineWidth: CGFloat
    var extra: CGFloat = 0                 // how far the mark reaches beyond the stroke (target tick)
    var color: Color = Tokens.Colors.ink
    var width: CGFloat = Tokens.Stroke.endMark

    var body: some View {
        let angle = Angle.degrees(-90 + min(max(frac, 0), 1) * 360)
        let r = (diameter - lineWidth) / 2
        Rectangle()
            .fill(color)
            .frame(width: lineWidth + extra * 2, height: width)
            .rotationEffect(angle)
            .offset(x: r * CGFloat(cos(angle.radians)), y: r * CGFloat(sin(angle.radians)))
            .accessibilityHidden(true)
    }
}

enum FormZoneStyle {
    /// Colour of a form zone (engine keys). Not the only cue: the zone word is always written out.
    static func color(_ zone: String) -> Color {
        switch zone {
        case "overreaching": return Palette.level("r")
        case "productive": return Palette.level("g")
        case "neutral": return Palette.neutralZone
        case "fresh": return Palette.level("g")
        case "detraining": return Palette.level("a")
        default: return Palette.neutralZone
        }
    }

    static func textColor(_ zone: String) -> Color {
        switch zone {
        case "overreaching": return Palette.levelText("r")
        case "productive": return Palette.levelText("g")
        case "detraining": return Palette.levelText("a")
        case "fresh": return Palette.levelText("g")
        default: return Color(.secondaryLabel)
        }
    }

    /// Sentence for the form sheet.
    static func explanation(_ zone: String) -> String {
        switch zone {
        case "overreaching": return "Very tired. Ease off until form climbs back above −30."
        case "productive": return "Tired in a useful way: the load is building fitness. Keep easy days easy."
        case "neutral": return "Balanced: little fatigue, little freshness."
        case "fresh": return "A good time for a hard session or a race."
        case "detraining": return "Fitness can slip if it stays like this, so add some training."
        default: return ""
        }
    }

    /// Ranges for the legend of the form sheet, in the order of the gauge.
    struct ZoneInfo: Identifiable {
        let zone: String
        let label: String
        let range: String
        var id: String { zone }
    }
    static let legend: [ZoneInfo] = [
        ZoneInfo(zone: "overreaching", label: "Overreaching", range: "below −30"),
        ZoneInfo(zone: "productive", label: "Productive", range: "−30 to −10"),
        ZoneInfo(zone: "neutral", label: "Neutral", range: "−10 to +5"),
        ZoneInfo(zone: "fresh", label: "Fresh", range: "+5 to +25"),
        ZoneInfo(zone: "detraining", label: "Very fresh", range: "above +25"),
    ]
}

/// "Ready" / "Ease off" / "Recover" when the engine sends no band label.
func readinessBandWord(_ band: String) -> String {
    switch band {
    case "g": return "Ready"
    case "a": return "Ease off"
    case "r": return "Recover"
    default: return "No data"
    }
}

private func readinessSymbol(_ band: String) -> String {
    switch band {
    case "g": return "battery.100"
    case "a": return "battery.50"
    case "r": return "battery.25"
    default: return "heart.slash"
    }
}

// MARK: Readiness ring (0 to 100)

struct ReadinessRing: View {
    let score: Int?              // nil: the engine has no score (older engine) or no data
    let band: String             // g | a | r | n
    var approx = false           // low confidence: dashed ring, "~69"
    var hasData = true
    var diameter: CGFloat = Tokens.Size.ring
    var lineWidth: CGFloat = Tokens.Stroke.ring
    var drawKey = "readiness"

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var color: Color { hasData ? Palette.level(band) : Color(.tertiaryLabel) }

    var body: some View {
        Reveal(key: drawKey) { p in
            ZStack {
                GaugeArc(to: 1, lineWidth: lineWidth, color: Palette.track)
                if let score, hasData {
                    let frac = Double(min(max(score, 0), 100)) / 100
                    GaugeArc(to: frac * p, lineWidth: lineWidth, color: color,
                             dash: approx ? [diameter * 0.065, diameter * 0.05] : [])
                    if !approx, p >= 1, frac > 0.02, frac < 0.995 {
                        RingMark(frac: frac, diameter: diameter, lineWidth: lineWidth)
                    }
                } else if hasData {
                    GaugeArc(to: 1, lineWidth: lineWidth * 0.5, color: color.opacity(0.6))
                }
                center
            }
        }
        .frame(width: diameter, height: diameter)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var center: some View {
        if let score, hasData {
            Text((approx ? "~" : "") + "\(score)")
                .font(.system(size: diameter * 0.30, weight: .semibold))
                .tracking(-diameter * 0.30 * 0.02)
                .monospacedDigit()
                .contentTransition(.numericText())
                .animation(reduceMotion ? nil : .easeOut(duration: Tokens.Motion.base), value: score)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .padding(.horizontal, lineWidth + 4)
        } else if hasData {
            Image(systemName: readinessSymbol(band))
                .font(.system(size: diameter * 0.30, weight: .semibold))
                .foregroundStyle(color)
        } else {
            Text("—")
                .font(.system(size: diameter * 0.30, weight: .semibold))
                .foregroundStyle(.secondary)
        }
    }
}

// MARK: Week ring (done vs target, the planned rest as a lighter arc)

struct WeekRing: View {
    let pct: Double?             // done as % of the target
    let plannedPct: Double?      // done plus planned, as % of the target
    let done: Double
    let target: Double
    var showsTotals = true
    var diameter: CGFloat = Tokens.Size.ring
    var lineWidth: CGFloat = Tokens.Stroke.ring

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var doneFrac: Double { min(max((pct ?? 0) / 100, 0), 1) }
    private var plannedFrac: Double { min(max((plannedPct ?? 0) / 100, 0), 1) }

    var body: some View {
        Reveal(key: "week") { p in
            ZStack {
                GaugeArc(to: 1, lineWidth: lineWidth, color: Palette.track)
                GaugeArc(to: plannedFrac * p, lineWidth: lineWidth, color: Palette.accent.opacity(0.32))
                GaugeArc(to: doneFrac * p, lineWidth: lineWidth, color: Palette.accent)
                // the target (100 %) is the 12 o'clock position: a tertiary tick that reaches past the stroke
                RingMark(frac: 0, diameter: diameter, lineWidth: lineWidth, extra: 2,
                         color: Tokens.Colors.tertiary, width: Tokens.Stroke.tickMajor)
                if p >= 1, doneFrac > 0.02, doneFrac < 0.995 {
                    RingMark(frac: doneFrac, diameter: diameter, lineWidth: lineWidth)
                }
                VStack(spacing: 0) {
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        Text(pct.map { "\(Int($0.rounded()))" } ?? "—")
                            .font(.system(size: diameter * 0.28, weight: .semibold))
                            .tracking(-diameter * 0.28 * 0.02)
                            .contentTransition(.numericText())
                        if pct != nil {
                            Text("%").font(.system(size: diameter * 0.15, weight: .medium)).foregroundStyle(.secondary)
                        }
                    }
                    .monospacedDigit()
                    .animation(reduceMotion ? nil : .easeOut(duration: Tokens.Motion.base), value: pct)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    if showsTotals, target > 0 {
                        Text("\(Int(done))/\(Int(target))")
                            .font(.system(size: diameter * 0.13, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                            .contentTransition(.numericText())
                            .lineLimit(1)
                            .minimumScaleFactor(0.5)
                    }
                }
                .padding(.horizontal, lineWidth + 2)
            }
        }
        .frame(width: diameter, height: diameter)
        .accessibilityHidden(true)
    }
}

// MARK: Form gauge (270°, −30 to +30, zones and a marker)

struct FormGauge: View {
    let tsb: Double
    let zone: String
    var diameter: CGFloat = Tokens.Size.ring
    var lineWidth: CGFloat = Tokens.Stroke.ring

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let lo = -30.0, hi = 30.0
    private static let sweep = 0.75

    private func frac(_ v: Double) -> Double { (min(max(v, Self.lo), Self.hi) - Self.lo) / (Self.hi - Self.lo) }

    private struct Segment { let from: Double; let to: Double; let zone: String }
    private static let segments = [
        Segment(from: -30, to: -10, zone: "productive"),
        Segment(from: -10, to: 5, zone: "neutral"),
        Segment(from: 5, to: 25, zone: "fresh"),
        Segment(from: 25, to: 30, zone: "detraining"),
    ]

    /// Zone of the segments: the one the reading is in is drawn stronger.
    private var activeZone: String { zone == "overreaching" ? "productive" : zone }

    var body: some View {
        Reveal(key: "form") { p in
            ZStack {
                GaugeArc(to: 1, sweep: Self.sweep, lineWidth: lineWidth, color: Palette.track)
                ForEach(0..<Self.segments.count, id: \.self) { i in
                    let s = Self.segments[i]
                    GaugeArc(from: frac(s.from) + 0.006, to: frac(s.to) - 0.006, sweep: Self.sweep, lineWidth: lineWidth,
                             color: FormZoneStyle.color(s.zone).opacity(s.zone == activeZone ? 0.95 : 0.4), cap: .butt)
                }
                marker(progress: p)
                Text(Fmt.signed(tsb, decimals: 0))
                    .font(.system(size: diameter * 0.28, weight: .semibold))
                    .tracking(-diameter * 0.28 * 0.02)
                    .monospacedDigit()
                    .contentTransition(.numericText())
                    .animation(reduceMotion ? nil : .easeOut(duration: Tokens.Motion.base), value: tsb)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .padding(.horizontal, lineWidth + 6)
            }
        }
        .frame(width: diameter, height: diameter)
        .accessibilityHidden(true)
    }

    /// 2 pt ink needle across the stroke (V5), instead of the v1 marker dot.
    private func marker(progress: Double) -> some View {
        let angle = Angle.degrees(135 + frac(tsb) * progress * 270)
        let r = (diameter - lineWidth) / 2
        return Rectangle()
            .fill(Tokens.Colors.ink)
            .frame(width: lineWidth + 6, height: Tokens.Stroke.needle)
            .rotationEffect(angle)
            .offset(x: r * CGFloat(cos(angle.radians)), y: r * CGFloat(sin(angle.radians)))
    }
}

// MARK: The row

struct HeroGaugeRow: View {
    let readiness: CoachReadiness?
    let glance: CoachGlance
    /// B64: the rings the focus asks for (model.rings); nil = readiness, week, form (older engine)
    var rings: [CoachRing]? = nil
    var onReadiness: () -> Void = {}
    var onWeek: () -> Void = {}
    var onForm: () -> Void = {}
    var onRing: (CoachRing) -> Void = { _ in }

    private var ids: [String] { rings?.map(\.id) ?? ["readiness", "week", "form"] }

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .title) private var scaled: CGFloat = Tokens.Size.ring
    @State private var taps = 0          // light haptic on every ring tap (not tied to Reduce Motion)

    private var wide: Bool { typeSize.isAccessibilitySize }
    /// Three gauges side by side need about 110 pt each on a 390 pt screen: the ring grows with the text, up to that.
    private var diameter: CGFloat { wide ? 84 : min(scaled, 100) }
    private var line: CGFloat { max(Tokens.Stroke.ring, diameter * Tokens.Stroke.ring / Tokens.Size.ring) }

    // MARK: Values

    private var band: String { readiness?.band ?? readiness?.level ?? "n" }
    private var hasReadiness: Bool { readiness?.hasData == true }
    private var readinessWord: String {
        guard hasReadiness else { return "No data" }
        return readiness?.bandLabel ?? readinessBandWord(band)
    }
    private var readinessSub: String? {
        guard hasReadiness else { return "Needs about 3 weeks" }
        return readiness?.approx == true ? "approximate" : nil
    }
    private var readinessSpoken: String {
        guard let r = readiness, r.hasData else { return "Readiness, no data yet" }
        var parts: [String] = []
        if let s = r.score { parts.append(r.approx == true ? "Readiness about \(s) of 100" : "Readiness \(s) of 100") }
        else { parts.append("Readiness") }
        parts.append(readinessWord.lowercased())
        if let c = r.confidence, ["high", "medium", "low"].contains(c) { parts.append("\(c) confidence") }
        return parts.joined(separator: ", ")
    }

    private var week: CoachGlance.Week? { glance.week }
    private var weekSub: String {
        guard let w = week, w.target > 0, let planned = w.plannedPct else { return "No target yet" }
        return "Plan: \(Int(planned.rounded())) %"
    }
    private var weekSpoken: String {
        guard let w = week, w.target > 0 else { return "Week, no target yet" }
        var s = "Week, \(Int((w.pct ?? 0).rounded())) percent done, \(Int(w.done)) of \(Int(w.target)) \(Terms.plain ? "load points" : "TSS")"
        if let p = w.plannedPct { s += ". Planned sessions bring it to \(Int(p.rounded())) percent" }
        return s
    }

    private var formSub: String? { glance.form.map { "fitness \(Int($0.ctl.rounded()))" } }
    private var formSpoken: String {
        guard let f = glance.form else { return "Form, no data yet" }
        let n = Int(f.tsb.rounded())
        var s = "Form \(n >= 0 ? "plus" : "minus") \(abs(n)), \(f.label.lowercased()). Fitness \(Int(f.ctl.rounded()))"
        if let d = f.ctlDelta7 {
            s += d > 0 ? ", up \(Fmt.number(d, decimals: 1)) in 7 days"
               : d < 0 ? ", down \(Fmt.number(-d, decimals: 1)) in 7 days" : ", unchanged in 7 days"
        }
        return s
    }

    // MARK: Body

    var body: some View {
        Card {
            if wide {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(ids.enumerated()), id: \.offset) { i, id in
                        if i > 0 { Divider() }
                        tile(for: id)
                    }
                }
            } else {
                HStack(alignment: .top, spacing: 4) {
                    ForEach(ids, id: \.self) { tile(for: $0) }
                }
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: taps)
        .accessibilityElement(children: .contain)
    }

    /// Registry: readiness, week and form keep their own drawing; any other ring is a plain 0–max ring with the engine's words.
    @ViewBuilder
    private func tile(for id: String) -> some View {
        switch id {
        case "readiness":
            tile(title: "Readiness", word: readinessWord, wordColor: Palette.levelText(hasReadiness ? band : "n"),
                 sub: readinessSub, spoken: readinessSpoken, action: onReadiness) { readinessRing }
        case "week":
            tile(title: "Week", word: weekSub, wordColor: .secondary, sub: nil, spoken: weekSpoken, action: onWeek) { weekRing }
        case "form":
            tile(title: Terms.t("Form"), word: glance.form?.label ?? "No data",
                 wordColor: FormZoneStyle.textColor(glance.form?.zone ?? ""), sub: formSub,
                 spoken: formSpoken, action: onForm) { formGauge }
        default:
            if let r = rings?.first(where: { $0.id == id }) {
                let lvl = r.level ?? "n", has = r.value != nil
                tile(title: Terms.t(r.label), word: r.word ?? "No data", wordColor: Palette.levelText(has ? lvl : "n"),
                     sub: r.caption.map { Terms.t($0) }, spoken: spoken(r), action: { onRing(r) }) {
                    // a plain share of the range (every generic ring today is 0–100, so the number shown is the value)
                    ReadinessRing(score: share(r), band: has ? lvl : "n", hasData: has, diameter: diameter, lineWidth: line, drawKey: r.id)
                }
            }
        }
    }

    private func share(_ r: CoachRing) -> Int? {
        guard let v = r.value else { return nil }
        let lo = r.min ?? 0, hi = r.max ?? 100
        return Int(((v - lo) / Swift.max(1, hi - lo) * 100).rounded())
    }

    private func spoken(_ r: CoachRing) -> String {
        guard let v = r.value else { return "\(r.label), \(r.word ?? "no data")" }
        var s = "\(r.label) \(Int(v.rounded()))"
        if let m = r.max { s += " of \(Int(m))" }
        if let w = r.word { s += ", \(w.lowercased())" }
        if let c = r.caption { s += ", \(c)" }
        return Terms.t(s)
    }

    private var readinessRing: some View {
        ReadinessRing(score: readiness?.score, band: band, approx: readiness?.approx == true, hasData: hasReadiness,
                      diameter: diameter, lineWidth: line)
    }

    private var weekRing: some View {
        WeekRing(pct: week?.pct, plannedPct: week?.plannedPct, done: week?.done ?? 0, target: week?.target ?? 0,
                 diameter: diameter, lineWidth: line)
    }

    @ViewBuilder
    private var formGauge: some View {
        if let f = glance.form {
            FormGauge(tsb: f.tsb, zone: f.zone, diameter: diameter, lineWidth: line)
        } else {
            ReadinessRing(score: nil, band: "n", hasData: false, diameter: diameter, lineWidth: line)
        }
    }

    /// One gauge with its title, word and optional second line. A single button and a single VoiceOver element.
    private func tile<R: View>(title: String, word: String, wordColor: Color, sub: String?, spoken: String,
                               action: @escaping () -> Void, @ViewBuilder ring: () -> R) -> some View {
        Button(action: { taps += 1; action() }) {
            Group {
                if wide {
                    HStack(spacing: 16) {
                        ring()
                        labels(title: title, word: word, wordColor: wordColor, sub: sub, alignment: .leading)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                } else {
                    VStack(spacing: 6) {
                        ring()
                        labels(title: title, word: word, wordColor: wordColor, sub: sub, alignment: .center)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityHint("Shows details")
        .accessibilityAddTraits(.isButton)
    }

    private func labels(title: String, word: String, wordColor: Color, sub: String?, alignment: HorizontalAlignment) -> some View {
        VStack(alignment: alignment, spacing: 1) {
            Text(title).font(.footnote.weight(.semibold))
            Text(word).font(.footnote.weight(.semibold)).foregroundStyle(wordColor)
            if let sub {
                Text(sub).font(.caption).foregroundStyle(.secondary).monospacedDigit()
            }
        }
        .multilineTextAlignment(alignment == .leading ? .leading : .center)
        .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Now line (B110)

/// One status line for the time of day ("Threshold in about 2 h: eat a proper meal now…", "Time to wind down: bed around 22:45.").
/// Worded by the engine (CoachEngine.nowJSON) from model.nowCtx and the phone's local time; evaluated again when the app becomes
/// active and at the line's `until` boundary. Nothing is shown with an older engine.
struct CoachNowLine: View {
    let context: CoachNowContext
    let sources: [String]

    @Environment(\.scenePhase) private var scenePhase
    @State private var line: CoachNowMessage?
    @State private var tick = 0

    private struct Key: Equatable { let context: CoachNowContext; let tick: Int }

    var body: some View {
        Group {
            if let line {
                Text(line.text)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityLabel(line.text)
            }
        }
        .task(id: Key(context: context, tick: tick)) { await refresh() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { tick += 1 } }
    }

    private func refresh() async {
        let now = Date()
        let message = await CoachNowLoader.load(context: context, now: now, sources: sources)
        line = message
        guard let until = message?.until, let wait = CoachNowLoader.seconds(until: until, from: now) else { return }
        try? await Task.sleep(nanoseconds: UInt64(min(wait + 1, 6 * 3600) * 1_000_000_000))
        if !Task.isCancelled { tick += 1 }
    }
}

/// Calls CoachEngine.nowJSON(ctx, "yyyy-MM-ddTHH:mm" local, options) on the engine queue: downloaded engine first, then the bundled one.
enum CoachNowLoader {
    static func stamp(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd'T'HH:mm"
        return f.string(from: date)
    }

    static func load(context: CoachNowContext, now: Date, sources: [String]) async -> CoachNowMessage? {
        guard let data = try? JSONEncoder().encode(context), let json = String(data: data, encoding: .utf8) else { return nil }
        let at = stamp(now), options = CoachEngineHost.optionsJSON
        return await CoachEngineHost.shared.performValue {
            for source in sources {
                guard let text = CoachEngineHost.shared.callText(source: source, function: "nowJSON", arguments: [json, at, options]),
                      let message = try? JSONDecoder().decode(CoachNowMessage.self, from: Data(text.utf8)) else { continue }
                return message
            }
            return nil
        }
    }

    /// Seconds from `now` to the next "HH:mm" (today or tomorrow); nil for an unreadable time.
    static func seconds(until: String, from now: Date) -> TimeInterval? {
        let p = until.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2 else { return nil }
        guard let next = Calendar.current.nextDate(after: now, matching: DateComponents(hour: p[0], minute: p[1], second: 0),
                                                   matchingPolicy: .nextTime) else { return nil }
        return max(30, next.timeIntervalSince(now))
    }
}

// MARK: - Previews

#if DEBUG
#Preview("Hero · light") {
    VStack(spacing: 16) {
        HeroGaugeRow(readiness: CoachPreviewData.model().readiness, glance: CoachPreviewData.model().glance ?? CoachGlance(week: nil, form: nil))
        HeroGaugeRow(readiness: nil, glance: CoachGlance(week: nil, form: nil))
    }
    .padding()
    .background(Palette.background)
}

#Preview("Hero · dark") {
    HeroGaugeRow(readiness: CoachPreviewData.model().readiness, glance: CoachPreviewData.model().glance ?? CoachGlance(week: nil, form: nil))
        .padding()
        .background(Palette.background)
        .preferredColorScheme(.dark)
}

#Preview("Hero · accessibility XXXL") {
    ScrollView {
        HeroGaugeRow(readiness: CoachPreviewData.model().readiness, glance: CoachPreviewData.model().glance ?? CoachGlance(week: nil, form: nil))
            .padding()
    }
    .background(Palette.background)
    .environment(\.dynamicTypeSize, .accessibility3)
}

#Preview("Hero · no score (older engine)") {
    HeroGaugeRow(readiness: CoachPreviewData.model(removing: .readinessScore).readiness,
                 glance: CoachGlance.fallback(plan: CoachPreviewData.model().plan, kpis: CoachPreviewData.model().kpis))
        .padding()
        .background(Palette.background)
}

#Preview("Gauges · zones") {
    HStack(spacing: 12) {
        ForEach([-35.0, -18, 0, 13, 28], id: \.self) { v in
            FormGauge(tsb: v, zone: CoachGlance.zone(for: v).key, diameter: 60, lineWidth: 6)
        }
    }
    .padding()
}
#endif
