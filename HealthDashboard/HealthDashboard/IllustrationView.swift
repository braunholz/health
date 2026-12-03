import SwiftUI

// MARK: - Illustrations (V7)
//
// Line drawings for the few special states only: rest day, race day / race week, illness, no data yet, week complete and a
// sync problem. Rules (visual direction v2, §5): line only, 1.5 pt, two colours (ink + one accent or status colour), and each
// one carries information through its caption ("Rest day", "Race in 5 days", ...). No assets: the drawings are path data on a
// 48 × 48 grid, the same strings as `ILLUS_PATHS` in dashboard.html (scripts/check_illustrations.py keeps the two identical).
// Static: nothing animates, so Reduce Motion needs no special case.

struct IllustrationView: View {
    enum Kind: String, CaseIterable, Identifiable {
        case rest, race, sick, empty, weekDone, sync
        var id: String { rawValue }

        /// Caption when the caller gives none.
        var defaultCaption: String {
            switch self {
            case .rest: return "Rest day"
            case .race: return "Race day"
            case .sick: return "Recovery first"
            case .empty: return "No data yet"
            case .weekDone: return "Week complete"
            case .sync: return "Sync problem"
            }
        }

        /// The second colour: persimmon accent, or the status colour the state stands for.
        var accent: Color {
            switch self {
            case .sick: return Tokens.Colors.recover
            case .weekDone: return Tokens.Colors.ready
            case .sync: return Tokens.Colors.ease
            default: return Tokens.Colors.accent
            }
        }
    }

    let kind: Kind
    /// Short line under the drawing; `nil` shows the kind's default, "" shows the drawing alone (then hidden from VoiceOver,
    /// because the surrounding text already says it).
    var caption: String? = nil
    /// Optional second line, e.g. "3 of 3 key sessions". Tabular digits.
    var detail: String? = nil
    var size: CGFloat = 56

    private var text: String { caption ?? kind.defaultCaption }

    var body: some View {
        if text.isEmpty {
            IllustrationDrawing(kind: kind)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else {
            VStack(spacing: Tokens.Spacing.xs) {
                IllustrationDrawing(kind: kind)
                    .frame(width: size, height: size)
                    .accessibilityHidden(true)
                Text(L(text))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Tokens.Colors.secondary)
                    .monospacedDigit()
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail, !detail.isEmpty {
                    Text(detail)
                        .font(.caption2)
                        .foregroundStyle(Tokens.Colors.secondary)
                        .monospacedDigit()
                        .multilineTextAlignment(.center)
                }
            }
            .frame(minWidth: size)
            .accessibilityElement(children: .combine)
        }
    }
}

/// The drawing alone: every stroke 1.5 pt (Tokens.Stroke.illustration) at any size, round caps and joins.
struct IllustrationDrawing: View {
    let kind: IllustrationView.Kind

    var body: some View {
        ZStack {
            ForEach(Array(IllustrationPaths.strokes(kind).enumerated()), id: \.offset) { _, s in
                IllustrationShape(data: s.data)
                    .stroke(s.role == .ink ? Tokens.Colors.secondary : kind.accent,
                            style: StrokeStyle(lineWidth: Tokens.Stroke.illustration, lineCap: .round, lineJoin: .round))
            }
        }
        .aspectRatio(1, contentMode: .fit)
    }
}

/// Path data on a 48 × 48 grid: absolute M / L / C / Z commands only, scaled to the frame.
struct IllustrationShape: Shape {
    let data: String

    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 48
        let ox = rect.midX - 24 * scale, oy = rect.midY - 24 * scale
        var path = Path()
        var nums: [CGFloat] = []
        var cmd: Character = " "
        func p(_ i: Int) -> CGPoint { CGPoint(x: ox + nums[i] * scale, y: oy + nums[i + 1] * scale) }
        func flush() {
            switch cmd {
            case "M" where nums.count >= 2: path.move(to: p(0))
            case "L" where nums.count >= 2: path.addLine(to: p(0))
            case "C" where nums.count >= 6: path.addCurve(to: p(4), control1: p(0), control2: p(2))
            case "Z": path.closeSubpath()
            default: break
            }
            nums.removeAll(keepingCapacity: true)
        }
        for token in data.split(separator: " ") {
            if let c = token.first, token.count == 1, c.isLetter {
                flush()
                cmd = c
            } else if let v = Double(token) {
                nums.append(CGFloat(v))
            }
        }
        flush()
        return path
    }
}

enum IllustrationPaths {
    enum Role { case ink, accent }
    struct Stroke { let role: Role; let data: String }

    static func strokes(_ kind: IllustrationView.Kind) -> [Stroke] {
        raw(kind).map { Stroke(role: $0.0, data: $0.1) }
    }

    // illus-paths:begin (keep identical to ILLUS_PATHS in dashboard.html)
    private static func raw(_ kind: IllustrationView.Kind) -> [(Role, String)] {
        switch kind {
        case .rest:
            return [
            (.accent, "M 19.02 12.14 C 12.13 13.12 7 19.03 7 26 C 7 32.96 12.12 38.87 19.01 39.86 C 25.91 40.85 32.48 36.61 34.44 29.93 C 29.46 32.76 23.18 31.68 19.43 27.36 C 15.68 23.03 15.51 16.66 19.02 12.14 Z"),
            (.ink, "M 37 5.5 L 37 11.5 M 34 8.5 L 40 8.5"),
            (.ink, "M 41 18 L 41 22 M 39 20 L 43 20"),
            ]
        case .race:
            return [
            (.ink, "M 13 43 L 13 6 M 7 43 L 27 43"),
            (.accent, "M 13 7 L 36 7 L 31 13.5 L 36 20 L 13 20"),
            ]
        case .sick:
            return [
            (.ink, "M 9 24 L 33 24 L 31.5 36 C 31 39.5 28.5 42 25 42 L 17 42 C 13.5 42 11 39.5 10.5 36 Z"),
            (.ink, "M 32.6 27 C 38.5 26.5 39.5 34.5 31.6 34 M 6 45.5 L 36 45.5"),
            (.accent, "M 16 19 C 14 16 18 14 16 10 M 23 19 C 21 16 25 14 23 10 M 30 19 C 28.5 17 31.5 15.5 30 13"),
            ]
        case .empty:
            return [
            (.ink, "M 8 7 L 8 40 L 42 40 M 5 18 L 8 18 M 5 29 L 8 29"),
            (.accent, "M 13 33 L 17 33 M 21 33 L 25 33 M 29 33 L 33 33 M 37 33 L 39 33"),
            ]
        case .weekDone:
            return [
            (.ink, "M 24 7 C 33.39 7 41 14.61 41 24 C 41 33.39 33.39 41 24 41 C 14.61 41 7 33.39 7 24 C 7 14.61 14.61 7 24 7 Z"),
            (.accent, "M 16 24.5 L 21.5 30 L 32.5 18.5"),
            ]
        case .sync:
            return [
            (.ink, "M 9.51 20.12 C 11.14 14.03 16.41 9.61 22.69 9.06 C 28.97 8.51 34.93 11.95 37.59 17.66 M 33.85 15.75 L 37.59 17.66 L 38.54 13.57"),
            (.ink, "M 38.49 27.88 C 36.86 33.97 31.59 38.39 25.31 38.94 C 19.03 39.49 13.07 36.05 10.41 30.34 M 14.15 32.25 L 10.41 30.34 L 9.46 34.43"),
            (.accent, "M 24 17 L 24 25 M 24 30.5 L 24 30.6"),
            ]
        }
    }
    // illus-paths:end
}

#Preview("Illustrations") {
    ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 96))], spacing: 16) {
            ForEach(IllustrationView.Kind.allCases) { k in
                IllustrationView(kind: k, detail: k == .weekDone ? "3 of 3 key sessions" : nil)
            }
            IllustrationView(kind: .race, caption: "Race in 5 days")
        }
        .padding()
    }
    .background(Palette.background)
}
