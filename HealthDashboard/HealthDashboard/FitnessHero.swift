import SwiftUI
import Charts

// MARK: - Fitness hero: the top of the Fitness tab
//
// Same card language as the Health tab's Today card: one primary card (form gauge with its zone, fitness with its
// 6-week change), then compact tiles (FTP with W/kg, VO2max, run threshold). Every block opens its details, like Health.
// Numbers: CoachModel (glance.form, fitnessTrend, ftpInfo, thresholds), power.json via CoachEngine.power (best power by
// month) and summary.vo2. This view only reads and draws them.

/// What the Fitness tab opens as a sheet: one `.sheet(item:)`, like HealthView.
enum FitnessSheet: String, Identifiable {
    case form, ftp, vo2, run
    var id: String { rawValue }
}

struct FitnessHero: View {
    let coach: CoachModel?
    let vo2: VO2Data?
    let power: PowerResult?
    var onSheet: (FitnessSheet) -> Void
    var onLoadChart: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    private var stacked: Bool { typeSize.isAccessibilitySize }
    private var sport: String { coach?.sportMode ?? "cycling" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let coach { FitnessLoadCard(model: coach, onForm: { onSheet(.form) }, onFitness: onLoadChart) }
            let tiles = self.tiles
            if !tiles.isEmpty {
                if stacked {
                    VStack(spacing: 10) { ForEach(tiles) { HeroTile(t: $0) } }
                } else {
                    // Grid rows: both tiles of a row take the taller one's height, so the sparklines line up
                    Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                        ForEach(Array(stride(from: 0, to: tiles.count, by: 2)), id: \.self) { i in
                            GridRow {
                                HeroTile(t: tiles[i])
                                if i + 1 < tiles.count { HeroTile(t: tiles[i + 1]) } else { Color.clear.gridCellUnsizedAxes([.horizontal, .vertical]) }
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: Tiles

    private var tiles: [HeroTile.Item] {
        var out: [HeroTile.Item] = []
        if sport != "running", let t = ftpTile { out.append(t) }
        if let t = vo2Tile { out.append(t) }
        if sport != "cycling", let t = runTile { out.append(t) }
        return out
    }

    private var weight: Double? {
        if let w = power?.weight, w > 0 { return w }
        if let w = vo2?.latest?.weight_kg, w > 0 { return w }
        return nil
    }

    private var ftpTile: HeroTile.Item? {
        guard let c = coach, c.ftp > 0 else { return nil }
        let wkg = weight.map { Fmt.number(Double(c.ftp) / $0, decimals: 2) + " W/kg" }
        let info = c.ftpInfo
        let level: String
        let status: String?
        switch info?.confidence {
        case "manual": level = "n"; status = L("Set by you")
        case "high": level = "g"; status = L("High confidence")
        case "medium": level = "n"; status = L("Medium confidence")
        case "low": level = "a"; status = L("Low confidence")
        default: level = "n"; status = nil
        }
        let s20 = power?.trend?.series.first { $0.d == 1200 }
        let spark = HeroSparkline.trimmed(s20?.w ?? [])
        let hasSpark = spark.compactMap { $0 }.count >= 2
        let meaning = L("Power you can hold for about an hour")
        var spoken = "FTP \(c.ftp) W"
        if let wkg { spoken += ", \(wkg)" }
        if let status { spoken += ". \(status)" }
        spoken += ". \(meaning)."
        return HeroTile.Item(id: "ftp", title: "FTP", value: "\(c.ftp)", unit: "W", second: wkg ?? L("No weight yet"),
                             status: status, level: level, spark: hasSpark ? spark : [], sparkCaption: hasSpark ? L("Best 20 min by month") : nil,
                             meaning: meaning, spoken: spoken, action: { onSheet(.ftp) })
    }

    /// Latest VO2max and its change over 6 weeks (weekly merged values).
    static func vo2Change(_ v: VO2Data) -> (spark: [Double?], delta: Double?) {
        let vals = v.weeks.suffix(13).map { $0.merged }
        guard let lastIdx = vals.lastIndex(where: { $0 != nil }), let last = vals[lastIdx] else { return (vals, nil) }
        let base = lastIdx - 6
        guard base >= 0, let prev = vals[base] else { return (vals, nil) }
        return (vals, last - prev)
    }

    private var vo2Tile: HeroTile.Item? {
        guard let v = vo2, let value = v.latest?.value else { return nil }
        let ch = Self.vo2Change(v)
        var level = "n", change: String? = nil, symbol = "arrow.right"
        if let d = ch.delta {
            let r = Fmt.number(abs(d), decimals: 1)
            if d >= 0.5 { level = "g"; symbol = "arrow.up.right"; change = String(format: L("Up %@ in 6 weeks"), r) }
            else if d <= -0.5 { level = "a"; symbol = "arrow.down.right"; change = String(format: L("Down %@ in 6 weeks"), r) }
            else { change = L("Steady over 6 weeks") }
        }
        let status: String?
        switch v.latest?.source {
        case "cycling": status = L("Cycling estimate")
        case "apple": status = L("Apple Watch, calibrated")
        case "apple_raw": status = L("Apple Watch")
        default: status = nil
        }
        let meaning = L("How much oxygen you can use at full effort")
        let valueText = Fmt.number(value, decimals: 1)
        var spoken = "VO2max \(valueText) ml/kg/min"
        if let change { spoken += ". \(change)" }
        if let status { spoken += ". \(status)" }
        spoken += ". \(meaning)."
        let spark = HeroSparkline.trimmed(ch.spark)
        let hasSpark = spark.compactMap { $0 }.count >= 2
        return HeroTile.Item(id: "vo2", title: "VO2max", value: valueText, unit: "ml/kg/min", second: change,
                             secondSymbol: change == nil ? nil : symbol, secondLevel: level,
                             status: status, statusSymbol: "applewatch", level: "n",
                             spark: hasSpark ? spark : [], sparkCaption: hasSpark ? L("Weekly VO2max, 13 weeks") : nil,
                             meaning: meaning, spoken: spoken, action: { onSheet(.vo2) })
    }

    private var runTile: HeroTile.Item? {
        guard let r = coach?.thresholds?.run, r.paceText != nil || r.lthr != nil else { return nil }
        let level: String
        let status: String?
        switch r.paceConfidence {
        case "high": level = "g"; status = L("High confidence")
        case "medium": level = "n"; status = L("Medium confidence")
        case "low": level = "a"; status = L("Low confidence")
        default: level = "n"; status = r.paceMethod == "override" ? L("Set by you") : nil
        }
        let pace = r.paceText.map { $0.replacingOccurrences(of: " /km", with: "") }
        let hr = r.lthr.map { String(format: L("Threshold HR %lld bpm"), $0) }
        let meaning = L("Pace you can hold for about an hour")
        var spoken = L("Run threshold")
        if let p = r.paceText { spoken += " \(p)" }
        if let hr { spoken += ", \(hr)" }
        if let status { spoken += ". \(status)" }
        spoken += ". \(meaning)."
        return HeroTile.Item(id: "run", title: L("Run threshold"), value: pace ?? "\(r.lthr ?? 0)", unit: pace != nil ? "/km" : "bpm",
                             second: pace != nil ? hr : nil, status: status, level: level, spark: [], sparkCaption: nil,
                             meaning: meaning, spoken: spoken, action: { onSheet(.run) })
    }
}

// MARK: - Primary card: form gauge and fitness

struct FitnessLoadCard: View {
    let model: CoachModel
    var onForm: () -> Void
    var onFitness: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .largeTitle) private var gaugeScaled: CGFloat = 96
    private var wide: Bool { typeSize.isAccessibilitySize }

    private var form: CoachGlance.Form? {
        model.glance?.form ?? CoachGlance.fallback(plan: model.plan, kpis: model.kpis).form
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                if let f = form {
                    Button(action: onForm) { formHeader(f) }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(formSpoken(f))
                        .accessibilityHint(L("Shows what form means and your load numbers"))
                        .accessibilityAddTraits(.isButton)
                    Divider()
                }
                Button(action: onFitness) { fitnessRow }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(fitnessSpoken)
                    .accessibilityHint(L("Shows the training load chart"))
                    .accessibilityAddTraits(.isButton)
            }
        }
    }

    private func formHeader(_ f: CoachGlance.Form) -> some View {
        let size = min(gaugeScaled, wide ? 110 : 120)
        let layout = wide ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(spacing: 16))
        return layout {
            FormGauge(tsb: f.tsb, zone: f.zone, diameter: size,
                      lineWidth: max(Tokens.Stroke.ringLarge, size * Tokens.Stroke.ringLarge / Tokens.Size.ringLarge))
            VStack(alignment: .leading, spacing: 4) {
                Text(L(Terms.t("Form")).uppercased())
                    .font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                Text(f.label).font(.title3.weight(.bold)).foregroundStyle(FormZoneStyle.textColor(f.zone))
                    .fixedSize(horizontal: false, vertical: true)
                Text(L(FormZoneStyle.explanation(f.zone))).font(.subheadline).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !wide {
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary).accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }

    private func formSpoken(_ f: CoachGlance.Form) -> String {
        "\(L(Terms.t("Form"))) \(Fmt.signed(f.tsb, decimals: 0)), \(f.label). \(L(FormZoneStyle.explanation(f.zone)))"
    }

    private var ctl: Double? { model.fitnessTrend?.ctl ?? form?.ctl }

    /// "+5 in 6 weeks" from the engine's fitnessTrend; older engines: the 7-day change of glance.form.
    private var change: (text: String, level: String, symbol: String)? {
        let d: Double, six: Bool
        if let x = model.fitnessTrend?.delta42 { d = x; six = true }
        else if let x = form?.ctlDelta7 { d = x; six = false }
        else { return nil }
        let r = Fmt.number(abs(d), decimals: 0)
        let unit = six ? L("in 6 weeks") : L("in 7 days")
        if d.rounded() >= 1 { return ("+\(r) \(unit)", "g", "arrow.up.right") }
        if d.rounded() <= -1 { return ("\u{2212}\(r) \(unit)", d <= -5 ? "a" : "n", "arrow.down.right") }
        return (String(format: L("Unchanged %@"), unit), "n", "arrow.right")
    }

    private var fitnessRow: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(L(Terms.t("Fitness")).uppercased())
                    .font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(verbatim: ctl.map { Fmt.number($0, decimals: 0) } ?? "\u{2014}")
                        .font(.title2.weight(.bold)).monospacedDigit()
                    if let c = change {
                        Label(c.text, systemImage: c.symbol)
                            .font(.footnote.weight(.semibold)).monospacedDigit()
                            .foregroundStyle(Palette.levelText(c.level))
                            .lineLimit(1).minimumScaleFactor(0.8)
                    }
                }
                Text(L("Your training load over the last 6 weeks")).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
            if !wide, let s = model.fitnessTrend?.spark, s.compactMap({ $0 }).count >= 2 {
                VStack(spacing: 2) {
                    HeroSparkline(values: s, color: Palette.fitness, baseline: s.compactMap { $0 }.first)
                        .frame(height: HeroSparkline.height)
                    HStack {
                        Text(verbatim: s.compactMap { $0 }.first.map { Fmt.number($0, decimals: 0) } ?? "")
                        Spacer(minLength: 4)
                        Text(L("6 weeks"))
                        Spacer(minLength: 4)
                        Text(verbatim: s.compactMap { $0 }.last.map { Fmt.number($0, decimals: 0) } ?? "")
                    }
                    .font(.caption2).monospacedDigit().foregroundStyle(.secondary)
                }
                .containerRelativeFrame(.horizontal, count: 5, span: 2, spacing: 0)
                .accessibilityHidden(true)
            }
            if !wide {
                Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary).accessibilityHidden(true)
            }
        }
        .contentShape(Rectangle())
    }

    private var fitnessSpoken: String {
        var out = "\(L(Terms.t("Fitness"))) \(ctl.map { Fmt.number($0, decimals: 0) } ?? "")"
        if let c = change { out += ", \(c.text)" }
        return out + ". " + L("Your training load over the last 6 weeks")
    }
}

// MARK: - Tile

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
                    Spacer(minLength: 0)
                    if !t.spark.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            HeroSparkline(values: t.spark, color: Palette.fitness)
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
        .accessibilityLabel(t.spoken)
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

// MARK: - Sheets

/// FTP in detail: the estimate and how far to trust it, W/kg, best power by month, and the way to the Power view.
struct FtpDetailSheet: View {
    let model: CoachModel
    let power: PowerResult?
    let weight: Double?

    var body: some View {
        CoachSheetFrame(title: "FTP") {
            if let info = model.ftpInfo { FtpInfoCard(info: info) } else {
                Card { Text(verbatim: "FTP \(model.ftp) W").font(.headline) }
            }
            Card {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("Watts per kilo").font(.subheadline.weight(.semibold))
                        Spacer()
                        Text(verbatim: weight.map { Fmt.number(Double(model.ftp) / $0, decimals: 2) + " W/kg" } ?? "\u{2014}")
                            .font(.title3.weight(.bold)).monospacedDigit()
                    }
                    Text(weight.map { String(format: L("FTP divided by your weight (%@ kg). It matters most on climbs."), Fmt.number($0, decimals: 1)) }
                         ?? L("Add your weight in Apple Health or Settings to see W/kg."))
                        .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
            if let t = power?.trend, !t.series.isEmpty {
                Card {
                    VStack(alignment: .leading, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Best power by month").font(.subheadline.weight(.semibold))
                            Text("Your FTP follows your best 20 to 60 minute efforts").font(.caption).foregroundStyle(.secondary)
                        }
                        PowerTrendView(t: t, wkg: false)
                    }
                }
            }
            if model.powerVisible {
                NavigationLink {
                    PowerView()
                } label: {
                    HStack {
                        Label("Power curve, profile and records", systemImage: "bolt.fill").font(.subheadline.weight(.semibold))
                        Spacer()
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                    }
                    .padding(Palette.cardPadding)
                    .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// VO2max in detail: the weekly chart (cycling estimate merged with Apple Watch) and where the number comes from.
struct VO2DetailSheet: View {
    let data: VO2Data

    private var sourceText: String {
        guard let l = data.latest else { return "" }
        var parts: [String] = []
        if let p5 = l.p5, let kg = l.weight_kg, let c = l.cycling {
            parts.append(String(format: L("Cycling: best 5-min power %@ W at %@ kg gives %@."),
                                Fmt.number(p5, decimals: 0), Fmt.number(kg, decimals: 1), Fmt.number(c, decimals: 1)))
        }
        if let a = l.apple {
            parts.append(String(format: L("Apple Watch, from outdoor runs and walks: %@."), Fmt.number(a, decimals: 1)))
        }
        parts.append(L("The two are merged into one weekly value. It changes slowly; a single ride does not move it much."))
        return parts.joined(separator: " ")
    }

    var body: some View {
        CoachSheetFrame(title: "VO2max") {
            if let v = data.latest?.value {
                Card {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(verbatim: Fmt.number(v, decimals: 1)).font(.title.weight(.bold)).monospacedDigit()
                            Text(verbatim: "ml/kg/min").font(.footnote).foregroundStyle(.secondary)
                        }
                        Text(L("How much oxygen you can use at full effort")).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                .accessibilityElement(children: .combine)
            }
            ChartCard(title: "VO2max", subtitle: "Cycling estimate merged with Apple Watch") { expanded in
                VO2Chart(data: data, days: 365, expanded: expanded)
            }
            Card {
                Text(sourceText).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
