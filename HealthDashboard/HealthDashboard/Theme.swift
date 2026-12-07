import SwiftUI
import UIKit

// MARK: - Appearance (Settings > Appearance, B52)

/// Light / dark choice stored in @AppStorage("appearance"). "System" follows the iPhone setting.
enum AppearanceMode: String, CaseIterable, Identifiable {
    case system, light, dark

    var id: String { rawValue }

    var label: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    /// nil lets SwiftUI follow the device setting.
    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }
}

// MARK: - Colour helpers

extension Color {
    /// "#RRGGBB" → Color
    init(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("#") { s.removeFirst() }
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        self.init(red: Double((v >> 16) & 0xFF) / 255,
                  green: Double((v >> 8) & 0xFF) / 255,
                  blue: Double(v & 0xFF) / 255)
    }

    /// One hex for light and one for dark appearance. Resolved by UIKit, so it also follows the app's own
    /// Light / Dark setting (Settings > Appearance).
    init(light: String, dark: String) {
        self.init(UIColor { traits in
            UIColor(Color(hex: traits.userInterfaceStyle == .dark ? dark : light))
        })
    }
}

/// Where the shared colours and shapes come from (visual direction "Golden Hour v2", PR V1).
/// `.legacy` is the current look. `.goldenHour` reads `Tokens` (generated from design/tokens.json by
/// scripts/gen_tokens.py). V1 shipped the switch on `.legacy`; V2 flips it to `.goldenHour`.
enum ThemeSource {
    case legacy, goldenHour
}

/// Same earth-tone palette as the web dashboard, so a sport looks identical everywhere.
enum Palette {
    /// The one switch between the current look and the token-driven one (see ThemeSource).
    static let source: ThemeSource = .goldenHour

    static let sportHex: [String: String] = [
        "Ride": "#B4532A", "EBikeRide": "#DDA15E", "MountainBikeRide": "#5A3E36", "GravelRide": "#7D6B2F",
        "VirtualRide": "#CFA7A7", "Run": "#4E6B3F", "TrailRun": "#8FA64E", "Hike": "#A0723A",
        "Walk": "#9FB8A0", "Swim": "#3F6B73", "Workout": "#85607E", "WeightTraining": "#3E3A36",
        "HighIntensityIntervalTraining": "#8B3A3A", "Yoga": "#C9B79C", "NordicSki": "#7B93B0",
        "BackcountrySki": "#9C97B5", "AlpineSki": "#3F5575", "Snowboard": "#6B7A8A", "Rowing": "#C77D6A",
        "VirtualRow": "#E2B9A6", "RockClimbing": "#7B4B3A", "InlineSkate": "#B88A5A", "Kayaking": "#2F8F83",
        "Canoeing": "#7FA08A", "StandUpPaddling": "#6E9B9B", "Surfing": "#4A7F8C", "Padel": "#C4A484",
    ]
    static let fallbackHex = [
        "#B4532A", "#4E6B3F", "#C9A24D", "#3F6B73", "#85607E", "#CFA7A7",
        "#6B4A3A", "#5F7F8F", "#9C97B5", "#7A8B4B", "#DDA15E", "#3F5575",
        "#9FB8A0", "#C77D6A", "#8A6D3B", "#5E9C8F", "#A3866F", "#46606B",
    ]

    static func sport(_ name: String?) -> Color {
        guard let name, !name.isEmpty else { return Color(.systemGray) }
        if let hex = sportHex[name] { return Color(hex: hex) }
        // same deterministic hash as stableColor() on the web
        var h: UInt32 = 0
        for u in name.unicodeScalars { h = h &* 31 &+ u.value }
        return Color(hex: fallbackHex[Int(h % UInt32(fallbackHex.count))])
    }

    /// Power zones Z1–Z7 (web: ZONE_COLORS)
    static let zones: [Color] = ["#9FB8A0", "#7A8B4B", "#C9A24D", "#D08C4A", "#B4532A", "#8B3A3A", "#5A2A2A"].map { Color(hex: $0) }
    /// Easy / Z3 / Z4+ (V8: the chart zone ramp; badges and session icons keep `zones`)
    static let bands: [Color] = ChartStyle.bands

    static func zone(_ index: Int) -> Color {
        (index >= 0 && index < zones.count) ? zones[index] : Color(.systemGray3)
    }

    /// Session pills, session icons and the day-dot rings (B86): under Golden Hour they use the token zone ramp
    /// (one hue, light to dark by intensity, design/tokens.json zone1-7), not the old multi-hue `zones`.
    static let zoneRamp: [Color] = [Tokens.Colors.zone1, Tokens.Colors.zone2, Tokens.Colors.zone3, Tokens.Colors.zone4, Tokens.Colors.zone5, Tokens.Colors.zone6, Tokens.Colors.zone7]
    /// Text on a zone-ramp fill (>= 4.5:1 in both appearances, checked per step)
    static let onZoneRamp: [Color] = [
        Color(light: "#1C1917", dark: "#FFFFFF"), Color(light: "#1C1917", dark: "#FFFFFF"), Color(light: "#1C1917", dark: "#1C1917"),
        Color(light: "#FFFFFF", dark: "#1C1917"), Color(light: "#FFFFFF", dark: "#1C1917"), Color(light: "#FFFFFF", dark: "#1C1917"), Color(light: "#FFFFFF", dark: "#1C1917")]
    static func sessionZone(_ index: Int) -> Color {
        guard source == .goldenHour, index >= 0, index < zoneRamp.count else { return zone(index) }
        return zoneRamp[index]
    }
    static func onSessionZone(_ index: Int) -> Color {
        guard source == .goldenHour, index >= 0, index < onZoneRamp.count else { return .white }
        return onZoneRamp[index]
    }

    /// Chart series (V8): token colours only. Fitness is the one accent; the others are inks, told apart by the legend,
    /// dashes (form) and position. Status colours never stand for a series. Web: SERIES in dashboard.html.
    static let training = Tokens.Colors.secondary
    static let commute  = Tokens.Colors.tertiary
    static let fitness  = Tokens.Colors.accent
    static let fatigue  = Tokens.Colors.secondary
    static let form     = Tokens.Colors.tertiary

    /// Assessment levels from the coach engine: g(ood) / a(mber) / r(ed) / n(eutral)
    /// Dark variants are raised for contrast on dark cards (arcs >= 3:1, text >= 4.5:1).
    static func level(_ l: String) -> Color {
        if source == .goldenHour {
            switch l {
            case "g": return Tokens.Colors.ready
            case "a": return Tokens.Colors.ease
            case "r": return Tokens.Colors.recover
            default:  return Tokens.Colors.secondary
            }
        }
        switch l {
        case "g": return Color(light: "#4E6B3F", dark: "#8DB87A")
        case "a": return Color(light: "#A87C12", dark: "#E0B341")
        case "r": return Color(light: "#B4532A", dark: "#E58660")
        default:  return Color(.secondaryLabel)
        }
    }
    /// Level colour for small text: amber and red are darker in light mode so the words reach 4.5:1 on a white card.
    static func levelText(_ l: String) -> Color {
        if source == .goldenHour {
            switch l {
            case "g": return Tokens.Colors.readyText
            case "a": return Tokens.Colors.easeText
            case "r": return Tokens.Colors.recoverText
            default:  return Tokens.Colors.secondary
            }
        }
        switch l {
        case "g": return Color(light: "#4E6B3F", dark: "#8DB87A")
        case "a": return Color(light: "#8A6410", dark: "#E0B341")
        case "r": return Color(light: "#A8481F", dark: "#E58660")
        default:  return Color(.secondaryLabel)
        }
    }
    /// Accent for the new Coach tab (buttons, week ring, "fresh" zone) and the text colour that sits on it.
    /// Persimmon, for graphics only: week ring, today column wash, key-session marker, race flag, active tab.
    /// Never a status colour (it collides with Ease off for deuteranopes).
    static var accent: Color { source == .goldenHour ? Tokens.Colors.accent : legacyTint }
    /// Persimmon for small text (links, "today" date): darker in light mode so it reaches 4.5:1.
    static var tintText: Color { source == .goldenHour ? Tokens.Colors.accentText : legacyTint }
    /// The one wash: behind the "today" column.
    static var accentWash: Color { source == .goldenHour ? Tokens.Colors.accentWash : Color(.tertiarySystemFill) }
    /// Fill of the primary button (darker than `accent` so a white label reaches 5.3:1).
    static var tint: Color { source == .goldenHour ? Tokens.Colors.button : legacyTint }
    static var onTint: Color { source == .goldenHour ? Tokens.Colors.onButton : legacyOnTint }
    private static let legacyTint = Color(light: "#3F6B73", dark: "#6FA3AD")
    private static let legacyOnTint = Color(light: "#FFFFFF", dark: "#00171B")
    /// Check mark or symbol on a solid level-coloured circle.
    static let onLevel = Color(light: "#FFFFFF", dark: "#10200A")
    /// Neutral zone of the form gauge.
    static let neutralZone = Color(light: "#A3A3A8", dark: "#636366")
    /// Track behind rings and meters.
    static var track: Color { source == .goldenHour ? Tokens.Colors.track : Color(.systemFill) }
    /// Screen background behind cards.
    static var background: Color { source == .goldenHour ? Tokens.Colors.bg : Color(.systemGroupedBackground) }
    /// Card and tile surface.
    static var cardBackground: Color { source == .goldenHour ? Tokens.Colors.card : Color(.secondarySystemGroupedBackground) }
    /// Thin separators.
    static var hairline: Color { source == .goldenHour ? Tokens.Colors.hairline : Color(.separator) }
    /// Rule line under a tapped chart point or bar: readable on the card in light and dark mode.
    static let chartSelection = Color(light: "#6B625A", dark: "#C9C0B6")
    /// Inset surface (segmented controls, tiles inside a card).
    static var sunken: Color { source == .goldenHour ? Tokens.Colors.sunken : Color(.tertiarySystemFill) }
    static var cardRadius: CGFloat { source == .goldenHour ? Tokens.Radius.card : 14 }
    static var cardPadding: CGFloat { source == .goldenHour ? Tokens.Spacing.l : 14 }
    static var buttonRadius: CGFloat { source == .goldenHour ? Tokens.Radius.button : 12 }
    /// Banner background. Golden Hour has no pastel fills: status is the coloured word and symbol on a quiet surface.
    static func levelFill(_ l: String) -> Color {
        source == .goldenHour ? Tokens.Colors.sunken : (l == "n" ? Color(.systemGray5) : level(l).opacity(0.16))
    }
    static func levelSymbol(_ l: String) -> String { Status(level: l).symbol }
}

// MARK: - Status system (V3)

/// The four states the coach reports. Colour, symbol and word always travel together, so colour is never the only cue.
/// Never the accent colour. Missed sessions are `.neutral` (a dash), not an error.
enum Status: Equatable {
    case ready, easeOff, recover, neutral

    /// Engine levels: g(ood) / a(mber) / r(ed) / n(eutral, or anything else).
    init(level: String) {
        switch level {
        case "g": self = .ready
        case "a": self = .easeOff
        case "r": self = .recover
        default:  self = .neutral
        }
    }

    var level: String {
        switch self {
        case .ready: return "g"
        case .easeOff: return "a"
        case .recover: return "r"
        case .neutral: return "n"
        }
    }

    var word: String {
        switch self {
        case .ready: return "Ready"
        case .easeOff: return "Ease off"
        case .recover: return "Recover"
        case .neutral: return "Neutral"
        }
    }

    var symbol: String {
        switch self {
        case .ready: return "bolt.fill"
        case .easeOff: return "tortoise.fill"
        case .recover: return "moon.zzz.fill"
        case .neutral: return "minus"
        }
    }

    /// Symbols, rings, bars.
    var color: Color { Palette.level(level) }
    /// Small text.
    var textColor: Color { Palette.levelText(level) }
}

extension CoachCompliance {
    /// Missed is neutral (a dash), not an error; the other outcomes keep the engine's level.
    var displayStatus: Status { status == "missed" ? .neutral : Status(level: level) }
}

/// Planned-vs-done badge: status symbol + "Completed · 92" etc.
struct ComplianceBadge: View {
    let compliance: CoachCompliance
    var body: some View { StatusLabel(status: compliance.displayStatus, text: compliance.badgeText) }
}

/// Symbol and optional text in the status colour, no fill. VoiceOver reads the status word, then the text.
struct StatusLabel: View {
    let status: Status
    var text: String? = nil
    var showsWord = false

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: status.symbol).font(.caption.weight(.semibold)).accessibilityHidden(true)
            if showsWord { Text(status.word) }
            if let text { Text(text) }
        }
        .font(.caption.weight(.semibold))
        .lineLimit(1)
        .foregroundStyle(status.textColor)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([status == .neutral ? nil : status.word, text].compactMap { $0 }.joined(separator: ", "))
    }
}

// MARK: - Reusable components

struct Card<Content: View>: View {
    private let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        content
            .padding(Palette.cardPadding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.cardBackground)
            .clipShape(RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
            .overlay(hairlineRing)
    }

    /// 0.5 pt ring instead of a shadow (Golden Hour). Legacy look: no ring.
    @ViewBuilder private var hairlineRing: some View {
        if Palette.source == .goldenHour {
            RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous)
                .strokeBorder(Palette.hairline, lineWidth: Tokens.Stroke.hairline)
                .allowsHitTesting(false)       // decoration only: never takes taps from the card's content (charts)
        }
    }
}

/// Looks a runtime string up in Localizable.xcstrings (for literals passed through `String` parameters); unknown text is returned unchanged.
func L(_ s: String) -> String { NSLocalizedString(s, comment: "") }

struct SectionHeader: View {
    let title: String
    var subtitle: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(L(title)).font(.title3.weight(.semibold))
            if let subtitle {
                Text(L(subtitle)).font(.footnote).foregroundColor(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 8)
    }
}

/// A number with its unit: value in tabular digits, unit smaller and in the secondary colour ("40 min", "211 W").
struct ValueUnit: View {
    let value: String
    var unit: String? = nil
    var valueFont: Font = .body.weight(.semibold)
    var unitFont: Font = .footnote

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(value).font(valueFont).monospacedDigit().contentTransition(.numericText())
            if let unit { Text(unit).font(unitFont).foregroundStyle(.secondary) }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
        .accessibilityElement(children: .combine)
    }
}

/// A token font that follows Dynamic Type: the size scales relative to a text style (ScaledMetric), digits stay tabular.
struct TokenFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight
    let tracking: CGFloat
    let numeric: Bool

    init(size: CGFloat, weight: Font.Weight, relativeTo style: Font.TextStyle, tracking: CGFloat, numeric: Bool) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: style)
        self.weight = weight; self.tracking = tracking; self.numeric = numeric
    }

    func body(content: Content) -> some View {
        let f = Font.system(size: size, weight: weight)
        content.font(numeric ? f.monospacedDigit() : f).tracking(tracking)
    }
}

extension View {
    func tokenFont(_ size: CGFloat, weight: Font.Weight = .semibold, relativeTo style: Font.TextStyle = .body,
                   tracking: CGFloat = 0, numeric: Bool = true) -> some View {
        modifier(TokenFont(size: size, weight: weight, relativeTo: style, tracking: tracking, numeric: numeric))
    }
}

struct Pill: View {
    let text: String
    var color: Color
    var filled: Bool = true
    var textColor: Color? = nil          // B86: text on a fill that is not dark enough for white (zone ramp)

    var body: some View {
        Text(text)
            .font(.caption2.weight(.bold))
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .foregroundColor(filled ? (textColor ?? .white) : color)
            .background(filled ? color : (Palette.source == .goldenHour ? .clear : color.opacity(0.15)))
            .clipShape(RoundedRectangle.tag)
            .overlay {
                if !filled && Palette.source == .goldenHour { RoundedRectangle.tag.strokeBorder(color.opacity(0.6), lineWidth: Tokens.Stroke.hairline) }
            }
    }
}

/// Golden Hour shapes (V4): no capsules. `chip` for tappable chips and fields, `tag` for small labels, `bar` for meters.
extension RoundedRectangle {
    static var chip: RoundedRectangle { RoundedRectangle(cornerRadius: Tokens.Radius.control, style: .continuous) }
    static var tag: RoundedRectangle { RoundedRectangle(cornerRadius: Tokens.Radius.bar * 2, style: .continuous) }
    static var bar: RoundedRectangle { RoundedRectangle(cornerRadius: Tokens.Radius.bar, style: .continuous) }
}

// MARK: - Liquid Glass (iOS 26): navigation and floating layer only
//
// Content stays Golden Hour (paper, hairlines, no shadows or fills): cards, rings, charts and the buttons inside cards
// never get glass. Glass is for what floats above content: system tab and navigation bars (we set no backgrounds on
// them), the "Message your coach" bar, map controls, bottom action bars in sheets. Before iOS 26 every helper returns
// today's look. Reduce Transparency and Increase Contrast are handled by the system glass; text on glass uses
// semantic colours (.primary / .secondary / Palette.*Text tokens), never fixed hex.

extension View {
    /// Glass in `shape` on iOS 26 (interactive = reacts to touch); `fallback` builds today's look before iOS 26.
    @ViewBuilder
    func floatingGlass<S: Shape, F: View>(in shape: S, interactive: Bool = false,
                                          @ViewBuilder fallback: (Self) -> F) -> some View {
        if #available(iOS 26, *) {
            self.glassEffect(interactive ? Glass.regular.interactive() : Glass.regular, in: shape)
        } else {
            fallback(self)
        }
    }

    /// Button on the floating layer: `.glass`, or `.glassProminent` for the one primary action. Before iOS 26:
    /// `.bordered` / `.borderedProminent` (today's look).
    @ViewBuilder
    func floatingButtonStyle(prominent: Bool = false) -> some View {
        if #available(iOS 26, *) {
            if prominent { self.buttonStyle(.glassProminent) } else { self.buttonStyle(.glass) }
        } else {
            if prominent { self.buttonStyle(.borderedProminent) } else { self.buttonStyle(.bordered) }
        }
    }

    /// Sheet surface: iOS 26 leaves the system sheet (glass at partial heights) visible; older iOS keeps the paper.
    @ViewBuilder
    func sheetSurface(_ color: Color = Palette.background) -> some View {
        if #available(iOS 26, *) {
            self
        } else {
            self.background(color)
        }
    }

    /// Bar behind a bottom action row in a sheet: none on iOS 26 (the glass buttons float), `.bar` before.
    @ViewBuilder
    func floatingBarBackground() -> some View {
        if #available(iOS 26, *) {
            self
        } else {
            self.background(.bar)
        }
    }

    /// iOS 26: the tab bar shrinks to its active tab while scrolling down. No-op before.
    @ViewBuilder
    func minimizingTabBar() -> some View {
        if #available(iOS 26, *) {
            self.tabBarMinimizeBehavior(.onScrollDown)
        } else {
            self
        }
    }
}

/// Filled call-to-action (Send workout): 10 pt radius, accent fill. Use it for the ONE primary action per screen; every
/// other button is `SecondaryActionStyle` or plain. Own style because white text on the dark-mode tint would be too faint.
struct PrimaryActionStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .monospacedDigit()
            .frame(maxWidth: .infinity, minHeight: Tokens.Size.buttonHeight)
            .padding(.horizontal, Tokens.Spacing.s)
            .foregroundStyle(Palette.onTint)
            .background(Palette.tint, in: RoundedRectangle(cornerRadius: Tokens.Radius.button, style: .continuous))
            .opacity(configuration.isPressed ? 0.8 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: Tokens.Motion.fast), value: configuration.isPressed)
    }
}

/// Quiet button next to the primary one (Fuel, Workouts).
struct SecondaryActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: Tokens.Size.buttonHeight)
            .padding(.horizontal, Tokens.Spacing.s)
            .foregroundStyle(Palette.tintText)
            .background(Palette.sunken, in: RoundedRectangle(cornerRadius: Tokens.Radius.button, style: .continuous))
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// Status badge: symbol + text in the status colour. No fill under Golden Hour; VoiceOver includes the status word.
struct LevelBadge: View {
    let level: String
    let text: String

    var body: some View {
        if Palette.source == .goldenHour {
            StatusLabel(status: Status(level: level), text: text)
        } else {
            Text(text)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .foregroundColor(level == "n" ? Color(.secondaryLabel) : Palette.level(level))
                .background(Palette.levelFill(level))
                .clipShape(RoundedRectangle.tag)
        }
    }
}

/// Proportional horizontal bar, e.g. time in zones.
struct ZoneBar: View {
    let parts: [Double]
    let colors: [Color]
    var height: CGFloat = 8

    var body: some View {
        GeometryReader { geo in
            let total = max(parts.reduce(0, +), 0.0001)
            HStack(spacing: 0) {
                ForEach(Array(parts.enumerated()), id: \.offset) { i, p in
                    Rectangle()
                        .fill(colors[i % colors.count])
                        .frame(width: geo.size.width * CGFloat(p / total))
                }
            }
        }
        .frame(height: height)
        .background(Palette.source == .goldenHour ? Palette.track : Color(.systemGray5))
        .clipShape(RoundedRectangle.bar)
        .accessibilityHidden(true)
    }
}

/// Simple wrapping layout for badges (iOS 16 Layout protocol).
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, maxX: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > 0 && x + s.width > width { x = 0; y += rowHeight + spacing; rowHeight = 0 }
            x += s.width + spacing
            maxX = max(maxX, x - spacing)
            rowHeight = max(rowHeight, s.height)
        }
        return CGSize(width: min(maxX, width), height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x > bounds.minX && x + s.width > bounds.maxX { x = bounds.minX; y += rowHeight + spacing; rowHeight = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing
            rowHeight = max(rowHeight, s.height)
        }
    }
}

struct StatTile: View {
    let title: String
    let value: String
    var sub: String? = nil
    var accent: Color = .accentColor

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L(title).uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundColor(.secondary)
                .lineLimit(1)
            Text(value)
                .font(.title3.weight(.bold))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            if let sub {
                Text(sub)
                    .font(.caption)
                    .foregroundColor(accent)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.cardBackground)
        .clipShape(RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous).strokeBorder(Palette.source == .goldenHour ? Palette.hairline : .clear, lineWidth: Tokens.Stroke.hairline).allowsHitTesting(false))
    }
}

/// Thin banner shown when data is older than expected.
struct StaleBanner: View {
    let text: String
    var symbol: String = "clock.badge.exclamationmark"

    var body: some View {
        Label(text, systemImage: symbol)
            .font(.footnote)
            .foregroundColor(Palette.level("a"))
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.levelFill("a"))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

/// Stale-data banner for the Coach and Health tabs (B11). Shows nothing while every source is current.
struct SourceHealthBanner: View {
    @EnvironmentObject var store: DataStore

    var body: some View {
        if !store.sourceWarnings.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(store.sourceWarnings) { warning in
                    Label(warning.text, systemImage: warning.symbol)
                        .font(.footnote)
                }
            }
            .foregroundColor(Palette.level("a"))
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.levelFill("a"))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }
}

struct LoadingStateView: View {
    var text = "Loading…"
    var body: some View {
        VStack(spacing: 12) {
            ProgressView()
            Text(text).font(.footnote).foregroundColor(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct MessageStateView: View {
    let symbol: String
    let title: String
    let message: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    /// V7: a line drawing instead of the symbol, for the special states (no data yet, sync problem).
    var illustration: IllustrationView.Kind? = nil

    var body: some View {
        ContentUnavailableView {
            if let illustration {
                VStack(spacing: Tokens.Spacing.m) {
                    IllustrationView(kind: illustration, caption: "", size: 72)
                    Text(L(title)).font(.title3.weight(.bold))
                }
            } else {
                Label(L(title), systemImage: symbol)
            }
        } description: {
            Text(L(message))
        } actions: {
            if let actionTitle, let action {
                Button(L(actionTitle), action: action).buttonStyle(.borderedProminent)
            }
        }
    }
}

// MARK: - Formatting

enum Fmt {
    static func km(_ meters: Double?, decimals: Int = 1) -> String {
        guard let m = meters, m > 0 else { return "—" }
        return String(format: "%.\(decimals)f km", m / 1000)
    }

    /// The engine writes durations as "40 min" or "1 h 05". Older payloads may still say "40′" or "1h05"; both are
    /// normalised to the same two forms. ′ is avoided because VoiceOver reads it as "prime".
    static func spokenDuration(_ text: String) -> String {
        let t = text.trimmingCharacters(in: .whitespaces)
        if let i = t.firstIndex(of: "h") {
            guard let h = Int(t[t.startIndex..<i].trimmingCharacters(in: .whitespaces)) else { return text }
            let rest = t[t.index(after: i)...].trimmingCharacters(in: .whitespaces)
            if rest.isEmpty { return "\(h) h" }
            if let m = Int(rest) { return "\(h) h \(String(format: "%02d", m))" }
            return text
        }
        var digits = t
        for suffix in [" min", "min", "\u{2032}", "'"] where digits.hasSuffix(suffix) {
            digits.removeLast(suffix.count)
            break
        }
        if let m = Int(digits.trimmingCharacters(in: .whitespaces)) { return "\(m) min" }
        return text
    }

    static func duration(_ secs: Int?) -> String {
        guard let s = secs, s > 0 else { return "—" }
        let h = s / 3600, m = (s % 3600) / 60
        return h > 0 ? "\(h) h \(String(format: "%02d", m))" : "\(m) min"
    }

    static func hours(_ secs: Double) -> String {
        let h = secs / 3600
        return h >= 100 ? String(format: "%.0f h", h) : String(format: "%.1f h", h)
    }

    private static let numberFormatters: [NumberFormatter] = (0...2).map { d in
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.maximumFractionDigits = d
        f.minimumFractionDigits = d
        return f
    }

    static func number(_ v: Double, decimals: Int = 0) -> String {
        let f = numberFormatters[min(max(decimals, 0), 2)]
        return f.string(from: NSNumber(value: v)) ?? String(format: "%.\(decimals)f", v)
    }

    static func signed(_ v: Double, decimals: Int = 1) -> String {
        (v >= 0 ? "+" : "−") + String(format: "%.\(decimals)f", abs(v))
    }

    private static let dayParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static let dateTimeParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "yyyy-MM-dd'T'HH:mm"
        return f
    }()

    /// "2026-11-25" or "2026-11-25T17:10:40Z" (Strava *local* time) → local Date
    static func localDate(_ s: String?) -> Date? {
        guard let s, s.count >= 10 else { return nil }
        if s.count >= 16, let d = dateTimeParser.date(from: String(s.prefix(16))) { return d }
        return dayParser.date(from: String(s.prefix(10)))
    }

    static func isoDay(_ date: Date) -> String { dayParser.string(from: date) }

    /// ISO-8601 timestamps with any number of fractional digits (Python isoformat)
    static func timestamp(_ s: String?) -> Date? {
        guard var s else { return nil }
        if let dot = s.firstIndex(of: "."), let end = s[dot...].firstIndex(where: { $0 == "+" || $0 == "-" || $0 == "Z" }) {
            s.removeSubrange(dot..<end)
        }
        if let d = isoParser.date(from: s) { return d }
        return isoLocalParser.date(from: String(s.prefix(19)))
    }

    // Formatters are expensive to create and these run inside view bodies (footer, banners, Settings): make them once.
    private static let isoParser = ISO8601DateFormatter()
    private static let isoLocalParser: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withFullDate, .withTime, .withColonSeparatorInTime]
        return f
    }()
    private static let relativeFormatter: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f
    }()

    static func relative(_ date: Date?) -> String {
        guard let date else { return "unknown" }
        return relativeFormatter.localizedString(for: date, relativeTo: Date())
    }

    static func shortDate(_ date: Date?) -> String {
        guard let date else { return "—" }
        return date.formatted(.dateTime.day().month(.abbreviated).year())
    }

    static func dayMonth(_ date: Date?) -> String {
        guard let date else { return "—" }
        return date.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
    }
}
