import SwiftUI
import WidgetKit

/// Complication (B113): today's session, with readiness while it is from today. Reads the watch app's cached snapshot.
struct ComplicationEntry: TimelineEntry {
    let date: Date
    let snapshot: WatchSnapshot?
}

struct ComplicationProvider: TimelineProvider {
    func placeholder(in context: Context) -> ComplicationEntry { ComplicationEntry(date: Date(), snapshot: .sample) }

    func getSnapshot(in context: Context, completion: @escaping (ComplicationEntry) -> Void) {
        completion(ComplicationEntry(date: Date(), snapshot: context.isPreview ? .sample : WatchStore.read()))
    }

    /// Now and the next midnights (the day changes without the app); the watch app reloads on every new snapshot.
    func getTimeline(in context: Context, completion: @escaping (Timeline<ComplicationEntry>) -> Void) {
        let snapshot = WatchStore.read(), now = Date(), today = Calendar.current.startOfDay(for: now)
        let midnights = (1...7).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: today) }
        completion(Timeline(entries: ([now] + midnights).map { ComplicationEntry(date: $0, snapshot: snapshot) }, policy: .atEnd))
    }
}

struct ComplicationView: View {
    let entry: ComplicationEntry
    @Environment(\.widgetFamily) private var family

    private var day: WatchSnapshot.Day? { entry.snapshot?.day(at: entry.date) }
    private var readiness: WatchSnapshot.Readiness? { entry.snapshot?.readiness(at: entry.date) }

    var body: some View {
        Group {
            switch family {
            case .accessoryInline: inline
            case .accessoryCircular: circular
            default: rectangular
            }
        }
        .containerBackground(.clear, for: .widget)
    }

    @ViewBuilder private var inline: some View {
        if let day {
            Label { name(day) } icon: { Image(systemName: day.symbol) }
        } else {
            Text("Open Pacivo on your iPhone")
        }
    }

    private func name(_ day: WatchSnapshot.Day) -> Text {
        if day.kind == .session, let title = day.title {
            return Text(verbatim: [day.dur, title].compactMap { $0 }.joined(separator: " \u{00B7} "))
        }
        return day.stateText.map { Text($0) } ?? Text(verbatim: day.title ?? "")
    }

    /// Readiness score as a gauge; without one today's session symbol and duration.
    @ViewBuilder private var circular: some View {
        if let r = readiness, let score = r.score {
            Gauge(value: Double(min(max(score, 0), 100)), in: 0...100) {
                Image(systemName: WatchPalette.levelSymbol(r.level))
            } currentValueLabel: {
                Text(verbatim: "\(score)")
            }
            .gaugeStyle(.accessoryCircular)
            .tint(WatchPalette.level(r.level))
            .privacySensitive()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Readiness")
            .accessibilityValue(Text(verbatim: "\(score), \(r.label)"))
        } else {
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 1) {
                    Image(systemName: day?.symbol ?? "iphone").font(.headline)
                    if let day, day.kind == .session, let dur = day.dur {
                        Text(dur).font(.caption2).monospacedDigit().minimumScaleFactor(0.6).lineLimit(1)
                    } else if day?.kind == .rest {
                        Text("Rest").font(.caption2).minimumScaleFactor(0.6).lineLimit(1)
                    }
                }
                .padding(4)
            }
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            if let day {
                Label { name(day).font(.headline).lineLimit(1) } icon: { Image(systemName: day.symbol) }
                    .widgetAccentable()
                if let line = day.kind == .session ? day.main : day.title {
                    Text(line).font(.caption).monospacedDigit().lineLimit(1)
                }
                if let r = readiness {
                    Label {
                        Text(verbatim: [r.scoreText, r.label].compactMap { $0 }.joined(separator: " \u{00B7} "))
                    } icon: { Image(systemName: WatchPalette.levelSymbol(r.level)) }
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1).privacySensitive()
                }
            } else {
                Text("Pacivo").font(.headline).widgetAccentable()
                Text("Open Pacivo on your iPhone").font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

@main
struct PacivoComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "PacivoToday", provider: ComplicationProvider()) { ComplicationView(entry: $0) }
            .configurationDisplayName("Today's session")
            .description("Today's training session and your readiness.")
            .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

private extension WatchSnapshot {
    /// Gallery preview and placeholder only.
    static var sample: WatchSnapshot {
        let today = WatchDay.iso(Date())
        return WatchSnapshot(owner: "", written: Date(), today: today, readiness: .init(level: "g", label: "Ready", score: 78, approx: false),
                             now: [], days: [.init(date: today, weekday: "", kind: .session, title: "Threshold intervals", dur: "1 h 05",
                                                   main: "3 \u{00D7} 12 min \u{00B7} 240\u{2013}255 W", sport: "bike", key: true, extra: nil, steps: [])],
                             feel: nil, sick: false, ride: nil)
    }
}
