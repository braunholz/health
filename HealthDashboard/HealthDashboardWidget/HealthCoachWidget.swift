import WidgetKit
import SwiftUI

// Home-screen widget (B14): today's session with the readiness dot, plus tomorrow's session in the medium size.
// Reads the snapshot the app writes into the App Group container (SharedBrief.swift); never touches the network.
// The app reloads the timelines whenever it writes; the midnight entries below keep "today" correct without the app.

struct BriefEntry: TimelineEntry {
    let date: Date
    let snapshot: BriefSnapshot?
}

private enum Day {
    static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
    static func iso(_ date: Date) -> String { formatter.string(from: date) }
    static func tomorrow(of date: Date) -> Date { Calendar.current.date(byAdding: .day, value: 1, to: date) ?? date }
}

struct BriefProvider: TimelineProvider {
    func placeholder(in context: Context) -> BriefEntry {
        BriefEntry(date: Date(), snapshot: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (BriefEntry) -> Void) {
        completion(BriefEntry(date: Date(), snapshot: context.isPreview ? .sample : BriefStore.read()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<BriefEntry>) -> Void) {
        let snapshot = BriefStore.read()
        let cal = Calendar.current
        let now = Date()
        var entries = [BriefEntry(date: now, snapshot: snapshot)]
        var midnight = cal.startOfDay(for: now)
        for _ in 0..<3 {
            midnight = cal.date(byAdding: .day, value: 1, to: midnight) ?? midnight.addingTimeInterval(86_400)
            entries.append(BriefEntry(date: midnight, snapshot: snapshot))
        }
        let refresh = cal.date(byAdding: .hour, value: 6, to: now) ?? now.addingTimeInterval(6 * 3600)
        completion(Timeline(entries: entries, policy: .after(refresh)))
    }
}

// MARK: - Views

private extension Color {
    init(briefHex hex: String) {
        var v: UInt64 = 0
        Scanner(string: hex).scanHexInt64(&v)
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }

    /// Same colours as Palette.level in the app: g(ood) / a(mber) / r(ed) / n(o reading)
    static func briefLevel(_ level: String) -> Color {
        switch level {
        case "g": return Color(briefHex: "4E6B3F")
        case "a": return Color(briefHex: "A87C12")
        case "r": return Color(briefHex: "B4532A")
        default: return .secondary
        }
    }
}

struct BriefWidgetView: View {
    let entry: BriefEntry
    @Environment(\.widgetFamily) private var family

    private var todayISO: String { Day.iso(entry.date) }
    private var today: BriefDay? { entry.snapshot?.day(todayISO) }
    private var tomorrow: BriefDay? { entry.snapshot?.day(Day.iso(Day.tomorrow(of: entry.date))) }

    /// Readiness belongs to the day the coach model was computed for; on later days the dot is not shown.
    private var readiness: (level: String, label: String)? {
        guard let s = entry.snapshot, s.today == todayISO, s.readinessLevel != "n" else { return nil }
        return (s.readinessLevel, s.readinessLabel ?? "")
    }

    var body: some View {
        Group {
            if entry.snapshot == nil {
                message("Open Health Coach to load your plan.")
            } else if today == nil {
                message("Plan is out of date. Open Health Coach to refresh.")
            } else if family == .systemMedium {
                HStack(alignment: .top, spacing: 12) {
                    block(heading: "TODAY", day: today, showReadiness: true)
                    Divider()
                    block(heading: "TOMORROW", day: tomorrow, showReadiness: false)
                }
            } else {
                block(heading: "TODAY", day: today, showReadiness: true)
            }
        }
        .containerBackground(.fill.tertiary, for: .widget)
    }

    private func message(_ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Health Coach", systemImage: "figure.outdoor.cycle")
                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(LocalizedStringKey(text)).font(.footnote)
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func block(heading: String, day: BriefDay?, showReadiness: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Text(heading).font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                Spacer(minLength: 0)
                if showReadiness, let r = readiness {
                    Circle().fill(Color.briefLevel(r.level)).frame(width: 9, height: 9)
                    if !r.label.isEmpty {
                        Text(r.label).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            if let day {
                Text(day.title)
                    .font(.headline)
                    .lineLimit(family == .systemSmall ? 3 : 2)
                    .minimumScaleFactor(0.8)
                if let detail = day.detail, !detail.isEmpty {
                    Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(3)
                }
            } else {
                Text("No plan yet").font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Widget

@main
struct HealthCoachWidget: Widget {
    let kind = "HealthCoachBrief"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: BriefProvider()) { entry in
            BriefWidgetView(entry: entry)
        }
        .configurationDisplayName("Today's session")
        .description("Today's training session with your readiness, and tomorrow's session.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

// MARK: - Sample (widget gallery and placeholder only)

private extension BriefSnapshot {
    static var sample: BriefSnapshot {
        let now = Date()
        return BriefSnapshot(
            written: now, today: Day.iso(now), readinessLevel: "g", readinessLabel: "Good",
            days: [
                BriefDay(date: Day.iso(now), weekday: "Today", title: "Threshold intervals 1h15",
                         detail: "3\u{00D7}12 min at 279\u{2013}298 W", kind: "session", key: true),
                BriefDay(date: Day.iso(Day.tomorrow(of: now)), weekday: "Tomorrow", title: "Rest day",
                         detail: nil, kind: "rest", key: false),
            ])
    }
}
