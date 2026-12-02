import SwiftUI
import UserNotifications
import BackgroundTasks
import WidgetKit

// Morning notification and widget snapshot (B14). Both are built from the CoachModel the app already computes:
// DataStore.coach's didSet calls MorningBrief.publish(_:), which writes the App Group snapshot for the widget,
// reloads the widget timelines and re-plans the next few local notifications.

/// Plain constants (no actor isolation) so background code and the settings view can share them.
enum BriefConfig {
    static let enabledKey = "briefEnabled"
    static let minutesKey = "briefMinutes"            // minutes after midnight; default 07:00
    static let defaultMinutes = 7 * 60
    static let idPrefix = "brief-"
    static let taskID = "healthcoach.morningbrief"    // also listed in Info.plist BGTaskSchedulerPermittedIdentifiers
    static let daysAhead = 3
}

// MARK: - Wording

enum BriefText {
    /// One plan day as short display text: title, optional detail line, kind.
    static func day(_ d: CoachPlanDay, model: CoachModel) -> BriefDay {
        func make(_ title: String, _ detail: String?, _ kind: String, key: Bool = false) -> BriefDay {
            BriefDay(date: d.date, weekday: d.weekday, title: title, detail: detail, kind: kind, key: key)
        }
        if let ev = d.event, d.eventRole == "race" {
            return make("Race day: \(ev.name)", [ev.sportLabel, ev.dur].filter { !$0.isEmpty }.joined(separator: " \u{00B7} "), "race", key: true)
        }
        if let s = d.sess, s.code != "REST" {
            let title = s.dur.map { "\(s.name) \($0)" } ?? s.name
            return make(title, target(s, model: model), "session", key: s.key)
        }
        if d.sess == nil, let first = d.done.first {
            return make("Done: \(first.name)", first.dur, "done")
        }
        return make("Rest day", nil, "rest")
    }

    /// "3×12 min at 279–298 W" for structured sessions, otherwise the plain power / heart-rate target.
    private static func target(_ s: CoachSession, model: CoachModel) -> String? {
        let hrMode = model.mode == "hr"
        let plain: String? = hrMode ? (s.hr ?? s.pw) : (s.pw ?? s.hr)
        var range = plain
        if !hrMode, let st = s.struct, let lo = st.lo, let hi = st.hi, model.ftp > 0 {
            let a = Int((Double(model.ftp) * lo).rounded())
            let b = Int((Double(model.ftp) * hi).rounded())
            range = "\(a)\u{2013}\(b) W"
        }
        if let st = s.struct, ["VO2", "THR", "SST"].contains(s.code), let range {
            return "\(st.reps)\u{00D7}\(st.on) min at \(range)"
        }
        return range.map { "at \($0)" }
    }
}

// MARK: - Scheduling

@MainActor
enum MorningBrief {
    private static var inFlight = false
    private static var again = false
    private static var latest: CoachModel?

    static var enabled: Bool { UserDefaults.standard.bool(forKey: BriefConfig.enabledKey) }
    static var minutes: Int { UserDefaults.standard.object(forKey: BriefConfig.minutesKey) as? Int ?? BriefConfig.defaultMinutes }

    /// Called whenever the coach model was rebuilt.
    static func publish(_ model: CoachModel) async {
        BriefStore.write(snapshot(from: model))
        WidgetCenter.shared.reloadAllTimelines()
        await reschedule(from: model)
    }

    static func snapshot(from model: CoachModel) -> BriefSnapshot {
        let today = Fmt.isoDay(Date())
        let days = model.plan.days.filter { $0.date >= today }.prefix(7).map { BriefText.day($0, model: model) }
        let r = model.readiness
        let known = r?.hasData == true
        return BriefSnapshot(written: Date(), today: model.today,
                             readinessLevel: known ? (r?.level ?? "n") : "n",
                             readinessLabel: known ? r?.label : nil,
                             days: Array(days))
    }

    /// Asks for notification permission (only when the user switches the brief on). True when notifications are allowed.
    static func requestPermission() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        switch status {
        case .authorized, .provisional: return true
        case .denied: return false
        default: return (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
        }
    }

    /// Replaces the pending morning notifications. Calls that overlap are folded into one more pass.
    static func reschedule(from model: CoachModel?) async {
        if let model { latest = model }
        if inFlight { again = true; return }
        inFlight = true
        repeat {
            again = false
            await apply(latest)
        } while again
        inFlight = false
    }

    private static func apply(_ model: CoachModel?) async {
        let center = UNUserNotificationCenter.current()
        guard enabled else {
            await removePending(center)
            return
        }
        guard let model else { return }
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }
        await removePending(center)

        let cal = Calendar.current
        let now = Date()
        let hour = minutes / 60, minute = minutes % 60
        let today = Fmt.isoDay(now)
        let upcoming = model.plan.days.filter { $0.date >= today }.prefix(BriefConfig.daysAhead)
        for day in upcoming {
            guard day.status != "today-done", let d = Fmt.localDate(day.date) else { continue }
            var comps = cal.dateComponents([.year, .month, .day], from: d)
            comps.hour = hour
            comps.minute = minute
            guard let fire = cal.date(from: comps), fire > now else { continue }

            let text = BriefText.day(day, model: model)
            let content = UNMutableNotificationContent()
            content.title = text.kind == "race" ? text.title : "Today: \(text.title)"
            var lines: [String] = []
            if let detail = text.detail, !detail.isEmpty { lines.append(detail) }
            // readiness exists only for the day the model was computed for
            if day.date == model.today, let r = model.readiness {
                lines.append(r.hasData ? "Readiness: \(r.label)" : "Readiness: not enough data yet")
            } else {
                lines.append("Open Coach for details and readiness.")
            }
            content.body = lines.joined(separator: "\n")
            content.sound = .default
            content.userInfo = ["open": "coach"]
            let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
            try? await center.add(UNNotificationRequest(identifier: BriefConfig.idPrefix + day.date, content: content, trigger: trigger))
        }
    }

    private static func removePending(_ center: UNUserNotificationCenter) async {
        let ids = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(BriefConfig.idPrefix) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }

    // MARK: Background refresh

    /// Best-effort BGAppRefreshTask: shortly before the notification time (or in about 6 hours when the brief is off,
    /// so the widget stays fresh), iOS may wake the app to reload the data and re-plan. iOS decides if and when.
    nonisolated static func scheduleBackgroundRefresh() {
        let d = UserDefaults.standard
        let request = BGAppRefreshTaskRequest(identifier: BriefConfig.taskID)
        if d.bool(forKey: BriefConfig.enabledKey) {
            let mins = d.object(forKey: BriefConfig.minutesKey) as? Int ?? BriefConfig.defaultMinutes
            let start = (mins - 120 + 1440) % 1440
            var comps = DateComponents()
            comps.hour = start / 60
            comps.minute = start % 60
            request.earliestBeginDate = Calendar.current.nextDate(after: Date(), matching: comps, matchingPolicy: .nextTime)
        } else {
            request.earliestBeginDate = Date(timeIntervalSinceNow: 6 * 3600)
        }
        try? BGTaskScheduler.shared.submit(request)
    }

    /// Body of the background task: a throwaway DataStore loads the cache, downloads the new export and rebuilds the
    /// coach model, which publishes the snapshot and the notifications through DataStore.coach's didSet.
    static func backgroundRefresh() async {
        let store = DataStore()
        await store.refresh()
    }
}

// MARK: - Notification tap -> Coach tab

final class NotificationRouter: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationRouter()
    /// Incremented when the user taps the morning notification; ContentView switches to the Coach tab.
    @Published var openCoachTick = 0

    func install() { UNUserNotificationCenter.current().delegate = self }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.notification.request.identifier.hasPrefix(BriefConfig.idPrefix) else { return }
        await MainActor.run { self.openCoachTick += 1 }
    }

    /// No banner while the app is open (same as before this delegate existed).
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        []
    }
}

// MARK: - Settings

struct MorningBriefSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @AppStorage(BriefConfig.enabledKey) private var enabled = false
    @AppStorage(BriefConfig.minutesKey) private var minutes = BriefConfig.defaultMinutes
    @State private var denied = false

    private var time: Binding<Date> {
        Binding(
            get: { Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: Date()) ?? Date() },
            set: { newValue in
                let c = Calendar.current.dateComponents([.hour, .minute], from: newValue)
                minutes = (c.hour ?? 7) * 60 + (c.minute ?? 0)
                Task {
                    await MorningBrief.reschedule(from: store.coach)
                    MorningBrief.scheduleBackgroundRefresh()
                }
            })
    }

    private var toggle: Binding<Bool> {
        Binding(
            get: { enabled },
            set: { on in
                if on {
                    Task {
                        let ok = await MorningBrief.requestPermission()
                        denied = !ok
                        enabled = ok
                        await MorningBrief.reschedule(from: store.coach)
                        MorningBrief.scheduleBackgroundRefresh()
                    }
                } else {
                    enabled = false
                    denied = false
                    Task { await MorningBrief.reschedule(from: store.coach) }
                }
            })
    }

    var body: some View {
        Section {
            Toggle("Morning notification", isOn: toggle)
            if enabled {
                DatePicker("Time", selection: time, displayedComponents: .hourAndMinute)
            }
            if denied {
                Text("Notifications are turned off for this app in iOS Settings.")
                    .font(.footnote).foregroundColor(Palette.level("r"))
                if let url = URL(string: UIApplication.openSettingsURLString) {
                    Link("Open iOS Settings", destination: url).font(.footnote)
                }
            }
        } header: {
            Text("Today's session")
        } footer: {
            Text("A notification at this time with the day's session and your readiness. It is planned for the next 3 days from the latest coach data, so it updates whenever the app refreshes. Widget: touch and hold the Home Screen, tap +, and add \u{201C}Health Coach\u{201D}.")
        }
    }
}
