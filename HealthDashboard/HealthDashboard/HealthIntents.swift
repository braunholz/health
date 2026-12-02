import AppIntents

/// Shortcuts action "Sync Apple Health data". Use it in a personal automation
/// (Shortcuts → Automation → Alarm → "Is Stopped") so the sync runs every morning
/// while the phone is unlocked.
struct SyncHealthIntent: AppIntent {
    static var title: LocalizedStringResource = "Sync Apple Health data"
    static var description = IntentDescription(
        "Sends the last days of HRV, resting heart rate, sleep and steps to your training dashboard.")
    static var openAppWhenRun: Bool = false

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let sync = HealthSync.shared
        guard sync.connected else {
            return .result(dialog: "Open Health Coach once and tap \"Connect Apple Health\" first.")
        }
        let count = await sync.sync(force: true)
        if let error = sync.lastError {
            return .result(dialog: "Health sync failed: \(error)")
        }
        // two literals instead of a ternary: a ternary is inferred as String, which IntentDialog does not accept (newer Xcode)
        if count > 0 { return .result(dialog: "Sent \(count) days to your dashboard.") }
        return .result(dialog: "Health data is up to date.")
    }
}

/// "What's my workout today?" for Siri, Shortcuts, Spotlight and the Action button.
struct TodayWorkoutIntent: AppIntent {
    static var title: LocalizedStringResource = "Today's workout"
    static var description = IntentDescription("Tells you today's planned session and your readiness.")
    static var openAppWhenRun: Bool = false

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let store = DataStore()            // saved data, no network needed
        await store.rebuildCoach()
        guard let model = store.coach, let day = model.todayPlan else {
            return .result(dialog: "Open Health Coach once so it can load your plan.")
        }
        var parts: [String] = []
        if let s = day.sess, s.code != "REST" {
            parts.append("Today: \(s.name)\(s.dur.map { ", \($0)" } ?? "").")
            if let pw = s.pw { parts.append("Power \(pw).") }
            if let adj = s.adj { parts.append(adj) }
        } else if let done = day.done.first {
            parts.append("Done today: \(done.type), \(done.dur).")
        } else {
            parts.append("Today is a rest day.")
        }
        if let r = model.readiness, r.hasData { parts.append("Readiness: \(r.label).") }
        return .result(dialog: IntentDialog(stringLiteral: parts.joined(separator: " ")))
    }
}

struct HealthCoachShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: TodayWorkoutIntent(),
                    phrases: ["What's my workout in \(.applicationName)", "Today's training in \(.applicationName)"],
                    shortTitle: "Today's workout", systemImageName: "figure.outdoor.cycle")
        AppShortcut(intent: SyncHealthIntent(),
                    phrases: ["Sync health data with \(.applicationName)"],
                    shortTitle: "Sync Apple Health", systemImageName: "heart.text.square")
    }
}
