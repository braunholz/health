import SwiftUI

// Colours for the watch app and the complication (B113): the shared design tokens (Tokens.swift) on the watch's black background.

extension Color {
    /// "#RRGGBB" → Color
    init(hex: String) {
        var v: UInt64 = 0
        Scanner(string: hex.hasPrefix("#") ? String(hex.dropFirst()) : hex).scanHexInt64(&v)
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }

    /// The initialiser Tokens.swift uses. watchOS has no light appearance, so the dark value counts.
    init(light: String, dark: String) { self.init(hex: dark) }
}

enum WatchPalette {
    static func level(_ level: String) -> Color {
        switch level {
        case "g": return Tokens.Colors.ready
        case "a": return Tokens.Colors.ease
        case "r": return Tokens.Colors.recover
        default: return Tokens.Colors.secondary
        }
    }

    /// Symbol next to the colour, so colour is never the only cue (same symbols as the iPhone app).
    static func levelSymbol(_ level: String) -> String {
        switch level {
        case "g": return "bolt.fill"
        case "a": return "tortoise.fill"
        case "r": return "moon.zzz.fill"
        default: return "minus"
        }
    }

    private static let zones = [Tokens.Colors.zone1, Tokens.Colors.zone2, Tokens.Colors.zone3, Tokens.Colors.zone4,
                                Tokens.Colors.zone5, Tokens.Colors.zone6, Tokens.Colors.zone7]
    static func zone(_ i: Int) -> Color { zones.indices.contains(i) ? zones[i] : Tokens.Colors.tertiary }
}

extension WatchSnapshot.Readiness {
    var scoreText: String? { score.map { approx ? "~\($0)" : "\($0)" } }
}

extension WatchSnapshot.Day {
    var symbol: String {
        switch kind {
        case .rest: return "bed.double.fill"
        case .race: return "flag.checkered"
        case .done: return "checkmark.circle.fill"
        case .missed: return "minus.circle"
        case .session: return sport == "run" ? "figure.run" : sport == "multi" ? "figure.mixed.cardio" : "figure.outdoor.cycle"
        }
    }

    /// "Rest day", "Race day", "Done", "Missed"; nil for a session still to do.
    var stateText: LocalizedStringKey? {
        switch kind {
        case .rest: return "Rest day"
        case .race: return "Race day"
        case .done: return "Done"
        case .missed: return "Missed"
        case .session: return nil
        }
    }
}
