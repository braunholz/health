import SwiftUI
import Charts

// MARK: - Shared pieces of the Coach and Plan tabs (Golden Hour v2, same card language as Health "Today" and the Fitness hero)
//
// Eyebrow over a title, one chevron per tappable row, zone-ramp colour for intensity (never a status), persimmon only for
// today, key sessions and races, status colours only with their symbol. No pastel fills: surfaces are card / sunken / track.

/// The small uppercase line over a card title ("TODAY", "SEASON"). Pass localized text (`L(...)`).
struct Eyebrow: View {
    let text: String
    var color: Color = .secondary

    init(_ text: String, color: Color = .secondary) {
        self.text = text
        self.color = color
    }

    var body: some View {
        Text(verbatim: text.uppercased())
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .lineLimit(1)
    }
}

/// The trailing chevron of a tappable row or card.
struct ChevronMark: View {
    var body: some View {
        Image(systemName: "chevron.right")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.tertiary)
            .accessibilityHidden(true)
    }
}

/// A card without inner padding for lists of rows (each row pads itself, so a highlighted row fills the full width).
struct ListCard<Content: View>: View {
    private let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        VStack(spacing: 0) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.cardBackground)
            .clipShape(RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous)
                    .strokeBorder(Palette.hairline, lineWidth: Tokens.Stroke.hairline)
                    .allowsHitTesting(false)
            )
    }
}

/// Sport glyph on a rounded square filled with the session's zone colour (one hue, light to dark by intensity).
/// Rest: moon on the sunken surface. Done: check on the Ready colour.
struct SessionBadge: View {
    let kind: String?          // bike | run | multi | nil (rest)
    var zone: Int = -1         // 0...6 = Z1...Z7, -1 = none
    var done = false
    var size: CGFloat = 40

    private var fill: Color {
        if done { return Palette.level("g") }
        if kind == nil || zone < 0 { return Palette.sunken }
        return Palette.sessionZone(zone)
    }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.27, style: .continuous).fill(fill)
            if done {
                Image(systemName: "checkmark").font(.system(size: size * 0.4, weight: .bold)).foregroundStyle(Palette.onLevel)
            } else if kind == nil {
                Image(systemName: "moon").font(.system(size: size * 0.4)).foregroundStyle(Tokens.Colors.tertiary)
            } else {
                SportGlyph(kind: kind)
                    .font(.system(size: size * (kind == "multi" ? 0.28 : 0.42), weight: .semibold))
                    .foregroundStyle(zone >= 0 ? Palette.onSessionZone(zone) : Color.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Star and "Key session" (or the star alone when `compact`). Persimmon: the key-session marker of the tokens.
struct KeySessionTag: View {
    var compact = false

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "star.fill").font(.caption2.weight(.bold)).foregroundStyle(Palette.accent)
            if !compact { Text("Key session").font(.caption.weight(.semibold)).foregroundStyle(Palette.tintText) }
        }
        .lineLimit(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Key session"))
    }
}

/// A small session label: zone tick, star (key) or check (done), text. Used for a week's key sessions.
struct SessionPill: View {
    let text: String
    var key = false
    var done = false
    var zone: Int? = nil

    var body: some View {
        HStack(spacing: 4) {
            if let z = zone, z >= 0 {
                RoundedRectangle.bar.fill(Palette.sessionZone(z)).frame(width: 3, height: 11)
            }
            if done {
                Image(systemName: "checkmark").font(.caption2.weight(.bold)).foregroundStyle(Palette.levelText("g"))
            } else if key {
                Image(systemName: "star.fill").font(.caption2).foregroundStyle(Palette.accent)
            }
            Text(verbatim: text).font(.caption.weight(.semibold)).lineLimit(1)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .frame(maxWidth: 240, alignment: .leading)
        .background(Palette.sunken, in: RoundedRectangle.tag)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([text, done ? L("Completed") : key ? L("Key session") : nil].compactMap { $0 }.joined(separator: ", "))
    }
}

/// Horizontal load bar: planned (lighter when something is done), done on top, an optional target tick. Values are shares
/// of the bar's full width (0...1). Decoration only: the numbers are in the text next to it.
struct LoadBar: View {
    var planned: Double?
    var done: Double? = nil
    var target: Double? = nil
    var color: Color
    var height: CGFloat = 6

    private func clamp(_ v: Double) -> CGFloat { CGFloat(max(0, min(1, v))) }

    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                RoundedRectangle.bar.fill(Palette.track)
                if let p = planned, p > 0 {
                    RoundedRectangle.bar.fill(color.opacity(done == nil ? 1 : 0.4))
                        .frame(width: max(2, g.size.width * clamp(p)))
                }
                if let d = done, d > 0 {
                    RoundedRectangle.bar.fill(color).frame(width: max(2, g.size.width * clamp(d)))
                }
                if let t = target, t > 0 {
                    Rectangle().fill(Tokens.Colors.ink)
                        .frame(width: 1.5, height: height + 6)
                        .offset(x: min(g.size.width - 1.5, g.size.width * clamp(t)))
                }
            }
        }
        .frame(height: height)
        .accessibilityHidden(true)
    }
}

/// Button inside a row ("Session details"): tinted text on the sunken surface, part of the row rather than a link.
struct InlineActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Palette.tintText)
            .padding(.horizontal, 10)
            .frame(minHeight: 34)
            .background(Palette.sunken, in: RoundedRectangle.chip)
            .contentShape(RoundedRectangle.chip)
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

extension View {
    /// A 3 pt colour rule on the leading edge (phase or session intensity), inset from the top and bottom.
    func leadingRule(_ color: Color?, inset: CGFloat = 0) -> some View {
        overlay(alignment: .leading) {
            if let color {
                RoundedRectangle.bar.fill(color).frame(width: 3).padding(.vertical, inset).accessibilityHidden(true)
            }
        }
    }
}

// MARK: - Training phases (Plan tab)

/// Season phases on the zone ramp: the harder the phase, the darker the step. Race weeks are persimmon (the race flag),
/// a break is the track colour. Same mapping on the timeline, the week rows and the week sheet.
enum PhaseStyle {
    static func color(phase: String?, weekType: String? = nil) -> Color {
        if weekType == "break" { return Palette.track }
        switch phase {
        case "recovery": return Palette.sessionZone(0)
        case "base": return Palette.sessionZone(1)
        case "taper": return Palette.sessionZone(2)
        case "build": return Palette.sessionZone(3)
        case "peak": return Palette.sessionZone(5)
        case "race": return Palette.accent
        default: return Tokens.Colors.tertiary
        }
    }

    /// Phase order for the legend.
    static let order = ["recovery", "base", "build", "peak", "taper", "race"]
}

/// Zone index (0...6) from a label like "Z2" or "Z3–Z4" (first number); nil without one.
func zoneIndex(_ label: String?) -> Int? {
    guard let label, let i = label.firstIndex(where: { $0.isNumber }), let n = Int(String(label[i])), n >= 1 else { return nil }
    return min(6, n - 1)
}

// MARK: - Status tiles (Fitness, Health): one composition for every tile of the three tabs

struct HeroTile: View {
    struct Item: Identifiable {
        let id: String
        let title: String
        let value: String
        let unit: String?
        let second: String?
        var secondSymbol: String? = nil
        var secondLevel: String? = nil
        let status: String?
        var statusSymbol: String? = nil
        let level: String
        let spark: [Double?]
        let sparkCaption: String?
        let meaning: String
        let spoken: String
        let action: () -> Void
        /// "vs last year" line (Progress vs last year): text, level (g | a | n) and an arrow symbol; nil hides it.
        var yoy: String? = nil
        var yoyLevel: String = "n"
        var yoySymbol: String? = nil
        var sparkColor: Color = Palette.fitness
    }
    let t: Item

    var body: some View {
        Button(action: t.action) {
            Card {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(t.title.uppercased()).font(.caption2.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 3) {
                        Text(verbatim: t.value).font(.title2.weight(.bold)).monospacedDigit()
                            .lineLimit(1).minimumScaleFactor(0.6)
                        if let u = t.unit { Text(verbatim: u).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
                    }
                    if let s = t.second {
                        HStack(spacing: 4) {
                            if let sym = t.secondSymbol { Image(systemName: sym).font(.caption.weight(.bold)) }
                            Text(verbatim: s).font(.subheadline.weight(.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.8)
                        }
                        .foregroundStyle(t.secondLevel.map { Palette.levelText($0) } ?? Color.primary)
                    }
                    if let st = t.status {
                        HStack(spacing: 4) {
                            Image(systemName: t.statusSymbol ?? Palette.levelSymbol(t.level)).font(.caption2.weight(.bold))
                            Text(verbatim: st).font(.caption.weight(.semibold))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .foregroundStyle(Palette.levelText(t.level))
                    }
                    if let y = t.yoy {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Image(systemName: t.yoySymbol ?? "calendar").font(.caption2.weight(.bold))
                            Text(verbatim: y).font(.caption.weight(.semibold)).monospacedDigit()
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .foregroundStyle(Palette.levelText(t.yoyLevel))
                    }
                    Spacer(minLength: 0)
                    if !t.spark.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            HeroSparkline(values: t.spark, color: t.sparkColor)
                                .frame(maxWidth: .infinity)
                                .frame(height: HeroSparkline.height)
                            if let c = t.sparkCaption { Text(verbatim: c).font(.caption2).foregroundStyle(.secondary) }
                        }
                    }
                    Text(verbatim: t.meaning).font(.caption).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxHeight: .infinity, alignment: .top)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(t.yoy.map { "\(t.spoken) \($0)." } ?? t.spoken)
        .accessibilityHint(L("Shows details"))
        .accessibilityAddTraits(.isButton)
    }
}

/// A small line of daily or monthly values, gaps left open; decoration only (the numbers are in the text).
struct HeroSparkline: View {
    let values: [Double?]
    let color: Color
    var baseline: Double? = nil            // light dashed line at the start value, so a rise or drop reads at a glance

    static let height: CGFloat = 34

    /// Leading and trailing gaps dropped, so a short series still spans the full width.
    static func trimmed(_ v: [Double?]) -> [Double?] {
        guard let a = v.firstIndex(where: { $0 != nil }), let b = v.lastIndex(where: { $0 != nil }) else { return [] }
        return Array(v[a...b])
    }

    private struct Pt: Identifiable { let id: Int; let value: Double }

    var body: some View {
        let pts = values.enumerated().compactMap { i, v in v.map { Pt(id: i, value: $0) } }
        let lo = pts.map(\.value).min() ?? 0, hi = pts.map(\.value).max() ?? 1
        let pad = max((hi - lo) * 0.15, 0.5)
        Chart {
            if let baseline {
                RuleMark(y: .value("Start", baseline))
                    .foregroundStyle(Color.secondary.opacity(0.35))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))
            }
            ForEach(pts) { p in
                LineMark(x: .value("Index", p.id), y: .value("Value", p.value))
                    .foregroundStyle(color)
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round))
                if p.id == pts.last?.id {
                    PointMark(x: .value("Index", p.id), y: .value("Value", p.value))
                        .foregroundStyle(color).symbolSize(18)
                }
            }
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartXScale(domain: 0...max(values.count - 1, 1))
        .chartYScale(domain: (lo - pad)...(hi + pad))
        .accessibilityHidden(true)
    }
}


/// Status tiles in rows (rows share the tallest tile's height, so sparklines line up): two per row on a phone, three on a
/// regular-width screen (iPad), one column at accessibility sizes. Order is row by row.
struct TileGrid: View {
    let tiles: [HeroTile.Item]
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        if typeSize.isAccessibilitySize {
            VStack(spacing: 10) { ForEach(tiles) { HeroTile(t: $0) } }
        } else {
            let n = sizeClass == .regular ? 3 : 2
            Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                ForEach(Array(stride(from: 0, to: tiles.count, by: n)), id: \.self) { i in
                    GridRow {
                        ForEach(i..<(i + n), id: \.self) { j in
                            if j < tiles.count { HeroTile(t: tiles[j]) } else { Color.clear.gridCellUnsizedAxes([.horizontal, .vertical]) }
                        }
                    }
                }
            }
        }
    }
}

/// The eyebrow line at the top of a tab's content (Coach: today's date; Fitness, Health: what the page is about).
struct PageEyebrow: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Eyebrow(text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 2)
            .accessibilityAddTraits(.isHeader)
    }
}

/// The collapsed "More" card at the end of a tab: one disclosure group, title in the section-header style.
struct MoreDisclosure<Content: View>: View {
    @Binding var isExpanded: Bool
    let hint: (String, String)          // (collapsed, expanded) VoiceOver hints, localized
    @ViewBuilder var content: () -> Content

    var body: some View {
        Card {
            DisclosureGroup(isExpanded: $isExpanded) {
                VStack(alignment: .leading, spacing: 16) { content() }.padding(.top, 12)
            } label: {
                Text("More").font(.title3.weight(.semibold))
            }
            .accessibilityHint(isExpanded ? hint.1 : hint.0)
        }
    }
}
