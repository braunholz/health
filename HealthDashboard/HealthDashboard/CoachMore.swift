import SwiftUI

// MARK: - "More" list at the bottom of the Coach tab
//
// One grouped list instead of eight cards: the season, the load chart, recent rides, past weeks, FTP and (only when the engine
// sees a warning) recovery trends. Each row has a title, one short line and a chevron; the detail is behind it.

struct CoachMoreList: View {
    let model: CoachModel
    /// B62: module ids to show (season, loadChart, rides, pastWeeks, ftp, trends); nil = all (older engine)
    var visible: Set<String>? = nil
    var onSheet: (CoachSheet) -> Void = { _ in }

    private func on(_ id: String) -> Bool { visible?.contains(id) ?? true }

    @ScaledMetric(relativeTo: .body) private var badge: CGFloat = 30

    private var nextEvent: CoachEvent? {
        model.phase?.event ?? (model.events ?? []).first { !$0.past }
    }

    /// The trends row would repeat the insight card that already points at it.
    private var showsTrendsRow: Bool {
        model.trends?.warning != nil && !(model.insights ?? []).contains { $0.key == "trends" }
    }

    var body: some View {
        let list = self.rows
        if !list.isEmpty {
            VStack(spacing: 0) {
                ForEach(Array(list.enumerated()), id: \.offset) { index, row in
                    if index > 0 { Divider().padding(.leading, 14 + badge + 12) }
                    row
                }
            }
            .background(Palette.cardBackground)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        }
    }

    // MARK: Rows

    private var rows: [AnyView] {
        var out: [AnyView] = []
        if on("season"), model.phase != nil || nextEvent != nil {
            out.append(AnyView(sheetRow(.season, icon: .letter(nextEvent?.priority ?? "A"),
                                        color: EventRow.color(nextEvent?.priority ?? "A"),
                                        title: nextEvent?.name ?? model.phase?.label ?? "Season",
                                        subtitle: seasonLine)))
        }
        if on("loadChart") { out.append(AnyView(sheetRow(.form, icon: .symbol("chart.xyaxis.line"), color: Palette.tint,
                                    title: "Load and fitness", subtitle: loadLine))) }
        if on("rides") { out.append(AnyView(linkRow(.recentRides, icon: .symbol("figure.outdoor.cycle"), color: Palette.level("g"),
                                   title: "Recent rides", subtitle: ridesLine))) }
        if on("pastWeeks") { out.append(AnyView(linkRow(.pastWeeks, icon: .symbol("calendar"), color: Palette.form,
                                   title: "Past weeks", subtitle: weeksLine))) }
        if on("ftp"), model.showsSportIcons, let th = model.thresholds {          // B85: thresholds per sport
            let bits = [model.sportMode != "running" ? th.bike?.ftp.map { "FTP \($0) W" } : nil,
                        th.run?.paceText.map { String(localized: "Threshold pace") + " " + $0 }].compactMap { $0 }
            out.append(AnyView(sheetRow(.ftp, icon: .symbol("bolt.fill"), color: Palette.fatigue,
                                        title: "Thresholds", subtitle: bits.joined(separator: " \u{00B7} "))))
        } else if on("ftp"), let ftp = model.ftpInfo {
            out.append(AnyView(sheetRow(.ftp, icon: .symbol("bolt.fill"), color: Palette.fatigue,
                                        title: ftp.short ?? "FTP \(ftp.ftp) W",
                                        subtitle: ftp.shortNote ?? ftp.label.map { "\($0.capitalized) confidence" })))
        }
        if let d = model.durability {         // B78: fatigue resistance, compact and informational (no detail sheet)
            out.append(AnyView(rowContent(icon: .symbol("speedometer"), color: Palette.level(d.level ?? "n"),
                                          title: "Durability", subtitle: d.text, chevron: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Durability, \(d.text)")))
        }
        if on("trends"), showsTrendsRow, let w = model.trends?.warning {
            out.append(AnyView(sheetRow(.trends, icon: .symbol("waveform.path.ecg"), color: Palette.level("a"),
                                        title: "Recovery trends", subtitle: w.text)))
        }
        return out
    }

    private enum Icon { case letter(String), symbol(String) }

    private func rowContent(icon: Icon, color: Color, title: String, subtitle: String?, chevron: Bool = true) -> some View {
        HStack(spacing: 12) {
            Group {
                switch icon {
                case .letter(let l): Text(l).font(.system(size: badge * 0.5, weight: .heavy))
                case .symbol(let s): Image(systemName: s).font(.system(size: badge * 0.47, weight: .semibold))
                }
            }
            .foregroundStyle(Palette.source == .goldenHour ? Color.secondary : color)
            .frame(width: badge, height: badge)
            .background(Palette.source == .goldenHour ? Color.clear : color.opacity(0.18), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.body).foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle).font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
            if chevron { Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true) }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
    }

    private func sheetRow(_ sheet: CoachSheet, icon: Icon, color: Color, title: String, subtitle: String?) -> some View {
        Button { onSheet(sheet) } label: { rowContent(icon: icon, color: color, title: title, subtitle: subtitle) }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([title, subtitle].compactMap { $0 }.joined(separator: ", "))
            .accessibilityAddTraits(.isButton)
    }

    private func linkRow(_ route: CoachRoute, icon: Icon, color: Color, title: String, subtitle: String?) -> some View {
        NavigationLink(value: route) { rowContent(icon: icon, color: color, title: title, subtitle: subtitle) }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([title, subtitle].compactMap { $0 }.joined(separator: ", "))
    }

    // MARK: One-line summaries

    private var seasonLine: String? {
        if let s = model.phase?.short { return s }
        guard let e = nextEvent else { return model.phase?.label }
        let when = e.daysTo == 0 ? "today" : e.daysTo == 1 ? "tomorrow" : e.daysTo < 14 ? "in \(e.daysTo) days" : "in \(e.weeksTo ?? e.daysTo / 7) weeks"
        return "\(e.label) · \(when)"
    }

    private var loadLine: String? {
        var ctl: Int?
        if let form = model.glance?.form {
            ctl = Int(form.ctl.rounded())
        } else if let kpi = model.kpis.first(where: { $0.key == "ctl" }) {
            ctl = Int(kpi.value)
        }
        guard let ctl else { return "Last 6 weeks" }
        return "Fitness \(ctl) · 6 weeks"
    }

    private var ridesLine: String? {
        if let c = model.compliance?.sessions.first {
            let day = (c.dayLabel ?? "").split(separator: " ").first.map(String.init) ?? ""
            return "\(day.isEmpty ? "" : day + " ")\(c.name.lowercased()): \(c.badgeText.lowercased())"
        }
        return "Tap a ride for the full assessment"
    }

    private var weeksLine: String? {
        guard let w = model.weeks.first(where: { !$0.partial }) ?? model.weeks.first else { return nil }
        var parts: [String] = []
        if !w.partial { parts.append("Last week: grade \(w.grade)") }
        if let chip = w.chips?.first { parts.append(chip) }
        return parts.isEmpty ? "\(model.weeks.count) weeks" : parts.joined(separator: " · ")
    }
}

// MARK: - Pushed lists behind the "Recent rides" and "Past weeks" rows

struct RecentRidesScreen: View {
    let model: CoachModel
    @ObservedObject private var fb = FeedbackStore.shared
    @State private var filter = 0          // B85: 0 all, 1 rides, 2 runs

    private var rides: [CoachActivity] {
        Array(model.activityWeeks.flatMap(\.acts).filter { a in
            guard !a.isCommute else { return false }
            let run = (a.sport ?? "").hasSuffix("Run")
            return filter == 0 || (filter == 2 ? run : !run)
        }.prefix(12))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if model.showsSportIcons {
                    Picker("Sport", selection: $filter) {
                        Text("All").tag(0)
                        Text("Ride").tag(1)
                        Text("Run").tag(2)
                    }
                    .pickerStyle(.segmented)
                }
                if (model.compliance?.keyTotal ?? 0) > 0, let text = model.compliance?.text {
                    Text(text).font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(rides) { act in
                    VStack(spacing: 6) {
                        NavigationLink(value: CoachRoute.activity(act.id)) {
                            AssessmentRow(activity: act)
                        }
                        .buttonStyle(.plain)
                        .activityContextMenu(url: act.stravaURL, summary: act.shareText)
                        if RPEPrompt.isDue(act, fb: fb) {
                            Card { RPEPrompt(activity: act) }
                        }
                    }
                }
                if rides.isEmpty {
                    Text("No rides in the last weeks.").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.background)
        .navigationTitle("Recent rides")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct PastWeeksScreen: View {
    let model: CoachModel

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                ForEach(model.weeks) { week in
                    NavigationLink(value: CoachRoute.week(week.mon)) {
                        WeekRow(week: week)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.background)
        .navigationTitle("Past weeks")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Previews

#if DEBUG
#Preview("More list · light") {
    let model = CoachPreviewData.model()
    NavigationStack {
        ScrollView { CoachMoreList(model: model).padding() }
            .background(Palette.background)
            .navigationDestination(for: CoachRoute.self) { _ in EmptyView() }
    }
}

#Preview("More list · dark, accessibility") {
    let model = CoachPreviewData.model()
    NavigationStack {
        ScrollView { CoachMoreList(model: model).padding() }
            .background(Palette.background)
            .navigationDestination(for: CoachRoute.self) { _ in EmptyView() }
    }
    .preferredColorScheme(.dark)
    .environment(\.dynamicTypeSize, .accessibility2)
}

#Preview("More list · minimal data") {
    let model = CoachPreviewData.model(removing: .redesignFields, bare: true)
    NavigationStack {
        ScrollView { CoachMoreList(model: model).padding() }
            .background(Palette.background)
            .navigationDestination(for: CoachRoute.self) { _ in EmptyView() }
    }
}
#endif
