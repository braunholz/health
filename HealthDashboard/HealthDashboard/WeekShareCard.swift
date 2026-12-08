import SwiftUI

// B25: the shareable week card. A 1080 x 1350 (4:5) image rendered with ImageRenderer and handed to the share sheet.
// Training numbers only: no sleep, HRV or heart-rate values, no place, no map. The web twin is `renderWeekCard` in
// dashboard.html; keep the two in step.

struct WeekShareCard: View {
    let week: CoachWeek
    let share: CoachWeekShare
    var keyPlanned: Int? = nil

    static let size = CGSize(width: 1080, height: 1350)

    private typealias C = Tokens.Colors

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: "Pacivo").font(.system(size: 44, weight: .bold)).tracking(-0.8).foregroundStyle(C.accentText)
                Spacer()
                Text(verbatim: dateRange).font(.system(size: 34, weight: .medium).monospacedDigit()).foregroundStyle(C.secondary)
            }
            Spacer().frame(height: 56)
            Text("This week").font(.system(size: 30, weight: .semibold)).tracking(1.5).textCase(.uppercase).foregroundStyle(C.tertiary)
            Text(verbatim: share.hours).font(.system(size: 150, weight: .semibold).monospacedDigit()).tracking(-4).foregroundStyle(C.ink)
                .padding(.top, 4)
            Text(verbatim: sessionsLine).font(.system(size: 38, weight: .regular)).foregroundStyle(C.secondary)
            Spacer().frame(height: 48)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 24), GridItem(.flexible(), spacing: 24)], spacing: 24) {
                tile(String(localized: "Distance"), "\(share.km) km")
                tile(String(localized: "Climbing"), "\(share.elev) m")
                tile(loadTitle, "\(Int(week.tssTrain))")
                tile(String(localized: "Key sessions"), keysValue)
            }
            Spacer().frame(height: 40)
            strip
            Spacer(minLength: 24)
            if let line = highlight {
                HStack(spacing: 16) {
                    Circle().fill(C.accent).frame(width: 16, height: 16)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: line.0).font(.system(size: 28, weight: .semibold)).foregroundStyle(C.accentText)
                        Text(verbatim: line.1).font(.system(size: 36, weight: .medium).monospacedDigit()).foregroundStyle(C.ink)
                    }
                    Spacer()
                }
                .padding(28)
                .background(C.accentWash, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
            }
        }
        .padding(72)
        .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
        .background(C.bg)
        .environment(\.colorScheme, .light)
    }

    // MARK: pieces

    private func tile(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: title).font(.system(size: 28, weight: .medium)).foregroundStyle(C.secondary)
            Text(verbatim: value).font(.system(size: 60, weight: .semibold).monospacedDigit()).foregroundStyle(C.ink)
        }
        .padding(30)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(C.card, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 28, style: .continuous).strokeBorder(C.hairline, lineWidth: 2))
    }

    private var strip: some View {
        let top = max(60, share.days.map(\.min).max() ?? 0)
        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .bottom, spacing: 16) {
                ForEach(share.days) { d in
                    VStack(spacing: 10) {
                        ZStack(alignment: .bottom) {
                            RoundedRectangle(cornerRadius: 10, style: .continuous).fill(C.track).frame(height: 170)
                            if d.min > 0 {
                                RoundedRectangle(cornerRadius: 10, style: .continuous).fill(color(d))
                                    .frame(height: max(14, 170 * CGFloat(d.min) / CGFloat(top)))
                            }
                        }
                        Text(verbatim: weekday(d.date)).font(.system(size: 26, weight: .medium)).foregroundStyle(C.tertiary)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            HStack(spacing: 28) {
                legend(C.zone4, String(localized: "Cycling"))
                if share.runs > 0 { legend(C.ready, String(localized: "Running")) }
            }
        }
    }

    private func legend(_ c: Color, _ t: String) -> some View {
        HStack(spacing: 10) {
            Circle().fill(c).frame(width: 16, height: 16)
            Text(verbatim: t).font(.system(size: 26, weight: .regular)).foregroundStyle(C.secondary)
        }
    }

    // MARK: text

    private func color(_ d: CoachWeekShare.Day) -> Color {
        if d.sport == "run" { return d.zone >= 3 ? C.readyText : C.ready }
        switch d.zone { case 3: return C.zone6; case 2: return C.zone4; default: return C.zone2 }
    }

    private var loadTitle: String { Terms.plain ? String(localized: "Training load") : "TSS" }

    private var keysValue: String {
        if let p = keyPlanned, p > 0 { return "\(week.keys)/\(p)" }
        return "\(week.keys)"
    }

    private var sessionsLine: String {
        var parts: [String] = []
        if share.rides > 0 { parts.append(share.rides == 1 ? String(localized: "1 ride") : String(localized: "\(share.rides) rides")) }
        if share.runs > 0 { parts.append(share.runs == 1 ? String(localized: "1 run") : String(localized: "\(share.runs) runs")) }
        return parts.isEmpty ? String(localized: "Rest week") : parts.joined(separator: " · ")
    }

    private var highlight: (String, String)? {
        guard let l = share.longest else { return nil }
        var parts = [l.dur]
        if let km = l.km { parts.append(String(format: "%.1f km", locale: Locale.current, km)) }
        if let e = l.elev { parts.append("\(e) m") }
        return (l.sport == "run" ? String(localized: "Longest run") : String(localized: "Longest ride"), parts.joined(separator: " · "))
    }

    private static let iso: DateFormatter = {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.locale = Locale(identifier: "en_US_POSIX"); return f
    }()

    private var dateRange: String {
        guard let a = Self.iso.date(from: week.mon), let b = Calendar.current.date(byAdding: .day, value: 6, to: a) else { return week.label }
        let f = Date.IntervalFormatStyle().day().month(.abbreviated)
        return (a..<b).formatted(f)
    }

    private func weekday(_ iso: String) -> String {
        guard let d = Self.iso.date(from: iso) else { return "" }
        return d.formatted(.dateTime.weekday(.narrow))
    }
}

/// Toolbar button on the week screen: renders the card once and offers it to the share sheet.
struct WeekShareButton: View {
    let week: CoachWeek
    var keyPlanned: Int? = nil
    @State private var image: Image?

    var body: some View {
        Group {
            if let image {
                ShareLink(item: image, preview: SharePreview(String(localized: "Share week"), image: image)) {
                    Label("Share week", systemImage: "square.and.arrow.up")
                }
            } else {
                Label("Share week", systemImage: "square.and.arrow.up").foregroundStyle(.secondary)
            }
        }
        .task(id: week.mon) { render() }
    }

    @MainActor private func render() {
        guard let share = week.share else { return }
        let r = ImageRenderer(content: WeekShareCard(week: week, share: share, keyPlanned: keyPlanned)
            .environment(\.locale, Locale.current))
        r.scale = 1                       // the card is already 1080 x 1350 points
        if let ui = r.uiImage { image = Image(uiImage: ui) }
    }
}
