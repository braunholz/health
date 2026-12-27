import SwiftUI

// MARK: - Today

struct TodayView: View {
    @EnvironmentObject private var link: PhoneLink

    var body: some View {
        TimelineView(.everyMinute) { timeline in
            if let snapshot = link.snapshot {
                TodayList(snapshot: snapshot, now: timeline.date)
            } else {
                Notice(symbol: "iphone", title: "No plan yet", text: "Open Pacivo on your iPhone to load your plan.")
            }
        }
        .navigationTitle("Today")
    }
}

private struct TodayList: View {
    let snapshot: WatchSnapshot
    let now: Date

    var body: some View {
        List {
            if let day = snapshot.day(at: now) {
                if let line = snapshot.nowText(at: now) {
                    Text(line).font(.footnote).listRowBackground(Color.clear)
                }
                if day.kind == .session, !day.steps.isEmpty {
                    NavigationLink { SessionView(day: day) } label: { DayCard(day: day) }
                } else {
                    DayCard(day: day)
                }
                if let extra = day.extra {
                    Label { Text("Also today: \(extra)") } icon: { Image(systemName: "figure.strengthtraining.functional") }
                        .font(.footnote)
                }
                ReadinessRow(readiness: snapshot.readiness(at: now))
                NavigationLink { WeekView(snapshot: snapshot, now: now) } label: { Label("This week", systemImage: "calendar") }
                NavigationLink { FeedbackView(snapshot: snapshot, now: now) } label: { Label("Feedback", systemImage: "face.smiling") }
            } else {
                Notice(symbol: "arrow.clockwise", title: "Plan is out of date", text: "Open Pacivo on your iPhone to refresh.")
                    .listRowBackground(Color.clear)
            }
            if snapshot.isOld(at: now) || now.timeIntervalSince(snapshot.written) > 12 * 3600 {
                Text("As of \(snapshot.written.formatted(.dateTime.weekday(.abbreviated).hour().minute()))")
                    .font(.caption2).foregroundStyle(.secondary).listRowBackground(Color.clear)
            }
        }
    }
}

/// Name, duration and main target of the day; the state word on rest, race, done and missed days.
private struct DayCard: View {
    let day: WatchSnapshot.Day

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                Image(systemName: day.symbol).foregroundStyle(Tokens.Colors.accent).accessibilityHidden(true)
                if let state = day.stateText { Text(state).fontWeight(.semibold) }
                if let dur = day.dur { Text(dur).monospacedDigit() }
                if day.key { Image(systemName: "star.fill").font(.caption2).foregroundStyle(Tokens.Colors.accent).accessibilityLabel("Key session") }
            }
            .font(.footnote)
            if let title = day.title { Text(title).font(.headline).fixedSize(horizontal: false, vertical: true) }
            if let main = day.main { Text(main).font(.footnote).monospacedDigit().foregroundStyle(.secondary) }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

private struct ReadinessRow: View {
    let readiness: WatchSnapshot.Readiness?

    var body: some View {
        HStack(spacing: 8) {
            if let r = readiness {
                Image(systemName: WatchPalette.levelSymbol(r.level)).foregroundStyle(WatchPalette.level(r.level)).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Readiness").font(.caption2).foregroundStyle(.secondary)
                    Text(r.label).font(.subheadline.weight(.semibold))
                }
                Spacer(minLength: 4)
                if let score = r.scoreText { Text(score).font(.title3.weight(.semibold)).monospacedDigit() }
            } else {
                Image(systemName: "minus").foregroundStyle(.secondary).accessibilityHidden(true)
                Text("No readiness yet").font(.footnote).foregroundStyle(.secondary)
            }
        }
        .privacySensitive()
        .accessibilityElement(children: .combine)
    }
}

private struct Notice: View {
    let symbol: String
    let title: LocalizedStringKey
    let text: LocalizedStringKey

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.title2).foregroundStyle(Tokens.Colors.accent).accessibilityHidden(true)
            Text(title).font(.headline)
            Text(text).font(.footnote).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Session

/// The steps in order, the target large enough to read on the bike.
struct SessionView: View {
    let day: WatchSnapshot.Day

    var body: some View {
        List {
            DayCard(day: day).listRowBackground(Color.clear)
            if day.steps.isEmpty {
                Text("No steps for this session.").font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(Array(day.steps.enumerated()), id: \.offset) { _, step in StepRow(step: step) }
        }
        .navigationTitle(day.weekday)
    }
}

private struct StepRow: View {
    let step: WatchSnapshot.Step

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if step.n > 1 { Text(verbatim: "\(step.n) \u{00D7}").font(.headline).monospacedDigit() }
            ForEach(Array(step.parts.enumerated()), id: \.offset) { _, part in
                HStack(alignment: .top, spacing: 7) {
                    RoundedRectangle(cornerRadius: 2).fill(WatchPalette.zone(part.zone)).frame(width: 4)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(verbatim: "\(part.name) \u{00B7} \(part.dur)").font(.footnote).monospacedDigit().foregroundStyle(.secondary)
                        Group {
                            if let target = part.target { Text(target).monospacedDigit() } else { Text("by feel") }
                        }
                        .font(.title3.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7)
                        if let note = part.note { Text(note).font(.caption2).foregroundStyle(.secondary) }
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Week

struct WeekView: View {
    let snapshot: WatchSnapshot
    let now: Date

    var body: some View {
        List(snapshot.days) { day in
            if day.kind == .session, !day.steps.isEmpty {
                NavigationLink { SessionView(day: day) } label: { row(day) }
            } else {
                row(day)
            }
        }
        .navigationTitle("This week")
    }

    private func row(_ day: WatchSnapshot.Day) -> some View {
        HStack(spacing: 7) {
            Text(day.weekday).font(.footnote.weight(.semibold)).frame(width: 30, alignment: .leading)
                .foregroundStyle(day.date == WatchDay.iso(now) ? Tokens.Colors.accent : Color.primary)
            VStack(alignment: .leading, spacing: 1) {
                Group {
                    if let title = day.title { Text(title) } else if let state = day.stateText { Text(state).foregroundStyle(.secondary) }
                }
                .font(.footnote).lineLimit(2)
                HStack(spacing: 4) {
                    if day.title != nil, let state = day.stateText { Text(state) }
                    if let dur = day.dur { Text(dur).monospacedDigit() }
                }
                .font(.caption2).foregroundStyle(.secondary)
            }
            Spacer(minLength: 2)
            Image(systemName: day.symbol).font(.caption)
                .foregroundStyle(day.kind == .done ? Tokens.Colors.ready : Tokens.Colors.secondary)
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Feedback

/// The two quick questions of the iPhone app with the same values: how you feel today (2...5) and how the last key session
/// felt (1...5). Everything else (tags, sick, notes) stays on the phone.
struct FeedbackView: View {
    let snapshot: WatchSnapshot
    let now: Date
    @EnvironmentObject private var link: PhoneLink

    private static let feels: [(Int, LocalizedStringKey)] = [(5, "Great"), (4, "Good"), (3, "OK"), (2, "Worse")]
    private static let efforts: [(Int, LocalizedStringKey)] = [(1, "Easy"), (2, "Moderate"), (3, "Hard"), (4, "Very hard"), (5, "Couldn't finish")]

    var body: some View {
        List {
            Section {
                if snapshot.sick {
                    Text("You reported being sick. Change it on your iPhone.").font(.footnote)
                } else {
                    choices(Self.feels, selected: link.feel(at: now)) { link.sendFeel($0) }
                }
            } header: { Text("How do you feel?") }
            if let ride = snapshot.ride {
                Section {
                    choices(Self.efforts, selected: link.rating(ride)) { link.sendRating($0, ride: ride) }
                } header: {
                    VStack(alignment: .leading) {
                        Text("How did it feel?")
                        Text(ride.name).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            Text("Reaches your plan through your iPhone.").font(.caption2).foregroundStyle(.secondary).listRowBackground(Color.clear)
        }
        .navigationTitle("Feedback")
        .sensoryFeedback(.success, trigger: link.sent.last?.at)
    }

    private func choices(_ options: [(Int, LocalizedStringKey)], selected: Int?, pick: @escaping (Int) -> Void) -> some View {
        ForEach(options, id: \.0) { option in
            Button { pick(option.0) } label: {
                HStack {
                    Text(option.1)
                    Spacer()
                    if selected == option.0 { Image(systemName: "checkmark").foregroundStyle(Tokens.Colors.accent).accessibilityHidden(true) }
                }
            }
            .accessibilityAddTraits(selected == option.0 ? .isSelected : [])
        }
    }
}
