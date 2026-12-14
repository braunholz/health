import SwiftUI

// MARK: - Daily scores (B58): a compact row of four chips under the hero rings, the detail one tap away

enum ScoreKind: String, CaseIterable, Identifiable {
    case sleep, strain, stress, energy
    var id: String { rawValue }
    var title: String { rawValue.capitalized }

    func score(in scores: CoachScores) -> CoachScore? {
        switch self {
        case .sleep: return scores.sleep
        case .strain: return scores.strain
        case .stress: return scores.stress
        case .energy: return scores.energy
        }
    }

    /// Status level (g / a / r / n) for the existing palette. Stress is the other way round: high is the poor end.
    /// Strain has no good or bad of its own: inside the target range is good, above it amber, below it neutral.
    func level(_ s: CoachScore?) -> String {
        guard let v = s?.score else { return "n" }
        switch self {
        case .sleep: return v >= 70 ? "g" : v >= 50 ? "a" : "r"
        case .energy: return v >= 70 ? "g" : v >= 40 ? "a" : "r"
        case .stress: return v < 35 ? "g" : v < 60 ? "a" : "r"
        case .strain:
            guard let t = s?.target else { return "n" }
            return v > t.high ? "a" : v >= t.low ? "g" : "n"
        }
    }
}

struct ScoreChipRow: View {
    let scores: CoachScores
    var onTap: (ScoreKind) -> Void = { _ in }

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: typeSize.isAccessibilitySize ? 2 : 4)
        LazyVGrid(columns: columns, spacing: 6) {
            ForEach(ScoreKind.allCases) { kind in
                chip(kind, kind.score(in: scores))
            }
        }
    }

    private func chip(_ kind: ScoreKind, _ s: CoachScore?) -> some View {
        let has = s?.score != nil
        let level = kind.level(s)
        return Button { onTap(kind) } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(kind.title)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                value(kind, s)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                Text(has ? (s?.label ?? "") : "No data")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(has ? Palette.levelText(level) : Color.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                meter(kind, s, level: level)
                    .padding(.top, 4)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.cardBackground)
            .clipShape(RoundedRectangle(cornerRadius: Palette.buttonRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Palette.buttonRadius, style: .continuous)
                .strokeBorder(Palette.hairline, lineWidth: Tokens.Stroke.hairline).allowsHitTesting(false))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(spoken(kind, s))
        .accessibilityHint("Shows details")
    }

    /// 0–100 meter in the status colour (same as the text above it); strain also marks its target range.
    private func meter(_ kind: ScoreKind, _ s: CoachScore?, level: String) -> some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                RoundedRectangle.bar.fill(Palette.track)
                if kind == .strain, let t = s?.target {
                    let lo = CGFloat(max(0, min(100, t.low))) / 100
                    let hi = CGFloat(max(0, min(100, t.high))) / 100
                    RoundedRectangle.bar.strokeBorder(Tokens.Colors.tertiary, lineWidth: 1)
                        .frame(width: max(2, g.size.width * (hi - lo)))
                        .offset(x: g.size.width * lo)
                }
                if let v = s?.score {
                    RoundedRectangle.bar.fill(Palette.level(level))
                        .frame(width: max(2, g.size.width * CGFloat(max(0, min(100, v))) / 100))
                }
            }
        }
        .frame(height: 4)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func value(_ kind: ScoreKind, _ s: CoachScore?) -> some View {
        if let v = s?.score {
            if kind == .strain, let t = s?.target {
                (Text("\(v)").font(.headline.weight(.bold)) + Text(" / \(t.low)–\(t.high)").font(.caption2.weight(.semibold)).foregroundColor(.secondary))
                    .monospacedDigit()
            } else {
                Text("\(v)").font(.headline.weight(.bold)).monospacedDigit()
            }
        } else {
            Text("—").font(.headline.weight(.bold))
        }
    }

    private func spoken(_ kind: ScoreKind, _ s: CoachScore?) -> String {
        guard let v = s?.score else { return "\(kind.title): no score. \(s?.text ?? "")" }
        var out = "\(kind.title) \(v) of 100"
        if kind == .strain, let t = s?.target { out += ", target \(t.low) to \(t.high)" }
        if let l = s?.label { out += ", \(l.lowercased())" }
        return out + "."
    }
}

// MARK: - Detail sheet

struct ScoreSheet: View {
    let kind: ScoreKind
    let score: CoachScore?

    var body: some View {
        CoachSheetFrame(title: kind.title) {
            header
            if let drivers = score?.drivers, !drivers.isEmpty {
                Card {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(drivers.enumerated()), id: \.element.id) { i, d in
                            if i > 0 { Divider().padding(.vertical, 8) }
                            if d.plot != nil, let rows = score?.history, !rows.isEmpty {
                                NavigationLink {
                                    ScoreDriverDetail(kind: kind, driver: d, rows: rows)
                                } label: {
                                    driverRow(d, tappable: true)
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint("Shows the last 30 days")
                            } else {
                                driverRow(d)
                            }
                        }
                    }
                }
            }
            Text("A rough guide from your Apple Health data and training log, not a measurement.")
                .font(.caption)
                .foregroundStyle(.secondary)
            NavigationLink {
                ScoreMethodView()
            } label: {
                Label("How it works", systemImage: "questionmark.circle")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Palette.tintText)
            }
        }
    }

    private var header: some View {
        let has = score?.score != nil
        let level = kind.level(score)
        return Card {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(has ? "\(score?.score ?? 0)" : "—")
                        .tokenFont(40, weight: .semibold, relativeTo: .largeTitle, tracking: Tokens.Tracking.display)
                        .contentTransition(.numericText())
                        .lineLimit(1).minimumScaleFactor(0.6)
                        .foregroundStyle(has ? Palette.levelText(level) : Color.secondary)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(has ? (score?.label ?? "") : "No data")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(has ? Palette.levelText(level) : Color.secondary)
                        if kind == .strain, has, let t = score?.target {
                            Text("Target \(t.low)–\(t.high)" + (t.why.map { " (\($0))" } ?? ""))
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                if let text = score?.text, !text.isEmpty {
                    Text(text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
                if has, let c = score?.confidence, ["high", "medium", "low"].contains(c) {
                    let symbol = c == "high" ? "circle.fill" : c == "medium" ? "circle.lefthalf.filled" : "circle.dashed"
                    Label("\(c.capitalized) confidence", systemImage: symbol)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func driverRow(_ d: CoachScoreDriver, tappable: Bool = false) -> some View {
        let (word, level, symbol) = Self.effect(d.effect)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline) {
                Text(d.name).font(.subheadline.weight(.semibold))
                if let v = d.value {
                    Text(v).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                }
                Spacer(minLength: 8)
                Label(word, systemImage: symbol)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Palette.levelText(level))
                if tappable {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
            }
            if let t = d.text, !t.isEmpty {
                Text(t).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// positive = helps this score, negative = weighs on it; the arrow and the word carry the meaning, not only the colour.
    static func effect(_ e: String?) -> (String, String, String) {
        switch e {
        case "positive": return (L("Helps"), "g", "arrow.up")
        case "negative": return (L("Weighs"), "r", "arrow.down")
        default: return (L("Neutral"), "n", "minus")
        }
    }
}

// MARK: - Method text: only the "Daily scores" section of the How it works page

struct ScoreMethodView: View {
    private var blocks: [HowItWorksBlock] {
        let all = HowItWorksText.blocks
        let isHeading: (HowItWorksBlock) -> Bool = { if case .heading = $0 { return true }; return false }
        guard let i = all.firstIndex(where: { if case .heading(let s) = $0 { return s.hasPrefix("Daily scores") }; return false }) else {
            return all
        }
        let end = all[(i + 1)...].firstIndex(where: isHeading) ?? all.endIndex
        return Array(all[i..<end])
    }

    var body: some View {
        List {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                row(block)
            }
        }
        .navigationTitle("How it works")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func row(_ block: HowItWorksBlock) -> some View {
        switch block {
        case .title(let s), .heading(let s):
            Text(.init(s)).font(.headline).textSelection(.enabled)
        case .paragraph(let s):
            Text(.init(s)).font(.subheadline).textSelection(.enabled)
        case .item(let label, let s):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(label).font(.subheadline).foregroundStyle(.secondary)
                Text(.init(s)).font(.subheadline).textSelection(.enabled)
            }
        }
    }
}
