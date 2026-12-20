import SwiftUI
import UserNotifications
import BackgroundTasks
import WidgetKit

// Morning notification and widget snapshot (B14, data-triggered since B14 v2). Both are built from the CoachModel the
// app already computes: DataStore.coach's didSet calls MorningBrief.publish(_:), which writes the App Group snapshot
// for the widget, reloads the widget timelines, sends today's brief when last night's data is in (model.brief.fresh)
// and keeps one pre-scheduled fallback per day at "At the latest". BriefTrigger wakes the app when Apple Health gets
// new sleep / HRV data; the BGAppRefreshTask is an extra chance before the deadline.

/// Plain constants (no actor isolation) so background code and the settings view can share them.
enum BriefConfig {
    static let enabledKey = "briefEnabled"
    static let minutesKey = "briefMinutes"            // B14: the single fixed time; migrated into latestKey once
    static let notBeforeKey = "briefNotBefore"        // minutes after midnight; default 06:00
    static let latestKey = "briefLatest"              // minutes after midnight; default 08:00 (or the old briefMinutes)
    static let sentDayKey = "briefSentDay"            // yyyy-MM-dd whose fresh brief was sent (or queued for "not before")
    static let defaultNotBefore = 6 * 60
    static let defaultLatest = 8 * 60
    static let idPrefix = "brief-"                    // one request per day: "brief-yyyy-MM-dd" (fresh replaces fallback)
    static let taskID = "healthcoach.morningbrief"    // also listed in Info.plist BGTaskSchedulerPermittedIdentifiers
    static let daysAhead = 3

    /// The old single time becomes "At the latest"; "Not before" never lies after it. Safe to call often.
    static func migrate() {
        let d = UserDefaults.standard
        guard d.object(forKey: latestKey) == nil else { return }
        let old = d.object(forKey: minutesKey) as? Int
        let latest = old ?? defaultLatest
        d.set(latest, forKey: latestKey)
        if d.object(forKey: notBeforeKey) == nil { d.set(min(defaultNotBefore, latest), forKey: notBeforeKey) }
    }

    static var notBefore: Int {
        migrate()
        return UserDefaults.standard.object(forKey: notBeforeKey) as? Int ?? defaultNotBefore
    }
    static var latest: Int {
        migrate()
        return max(notBefore, UserDefaults.standard.object(forKey: latestKey) as? Int ?? defaultLatest)
    }

    /// `minutes` after midnight on the day of `day` (device time zone).
    static func time(_ minutes: Int, on day: Date) -> Date? {
        Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: day)
    }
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
        if let st = s.struct, st.blocks == nil, ["VO2", "THR", "SST"].contains(s.code), let range {   // mixed formats: no single reps × min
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

    /// True while today's fresh brief is still worth building: not sent yet, or queued for "not before" (newer data
    /// replaces its text), and the deadline has not passed (then the fallback went out: one notification a day).
    static func wantsFreshBrief(now: Date = Date()) -> Bool {
        guard enabled, let deadline = BriefConfig.time(BriefConfig.latest, on: now), now <= deadline else { return false }
        if UserDefaults.standard.string(forKey: BriefConfig.sentDayKey) != Fmt.isoDay(now) { return true }
        guard let notBefore = BriefConfig.time(BriefConfig.notBefore, on: now) else { return false }
        return now < notBefore
    }

    /// Sends today's brief and re-plans the fallbacks. Calls that overlap are folded into one more pass.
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
            await removePending(center, keeping: [])
            return
        }
        guard let model else { return }
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }

        let now = Date()
        let today = Fmt.isoDay(now)
        await sendFresh(model, center: center, now: now)
        let sentToday = UserDefaults.standard.string(forKey: BriefConfig.sentDayKey) == today
        await removePending(center, keeping: sentToday ? [BriefConfig.idPrefix + today] : [])

        // Fallbacks: one per day at "At the latest", with what is known (today: the engine's brief, which then says
        // that last night's data is missing; later days: the planned session). A fresh brief replaces today's.
        let upcoming = model.plan.days.filter { $0.date >= today }.prefix(BriefConfig.daysAhead)
        for day in upcoming {
            if day.date == today && sentToday { continue }
            guard day.status != "today-done", let d = Fmt.localDate(day.date),
                  let fire = BriefConfig.time(BriefConfig.latest, on: d), fire > now else { continue }
            let content = fallbackContent(day, model: model, today: today)
            let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: fire)
            let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
            try? await center.add(UNNotificationRequest(identifier: BriefConfig.idPrefix + day.date, content: content, trigger: trigger))
        }
    }

    /// Today's brief from fresh data: now, or at "not before" when the data came earlier. Claimed in UserDefaults
    /// before the first await, so two rebuilds in a row cannot send it twice.
    private static func sendFresh(_ model: CoachModel, center: UNUserNotificationCenter, now: Date) async {
        let today = Fmt.isoDay(now)
        guard model.today == today, let brief = model.brief, brief.fresh == true, wantsFreshBrief(now: now),
              let notBefore = BriefConfig.time(BriefConfig.notBefore, on: now) else { return }
        let defaults = UserDefaults.standard
        let previous = defaults.string(forKey: BriefConfig.sentDayKey)
        defaults.set(today, forKey: BriefConfig.sentDayKey)
        let trigger: UNNotificationTrigger
        if now < notBefore {
            let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: notBefore)
            trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
        } else {
            trigger = UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false)
        }
        let request = UNNotificationRequest(identifier: BriefConfig.idPrefix + today,
                                            content: content(title: brief.title, lines: brief.lines), trigger: trigger)
        do { try await center.add(request) } catch { defaults.set(previous, forKey: BriefConfig.sentDayKey) }
    }

    private static func content(title: String, lines: [String]) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = lines.prefix(4).joined(separator: "\n")
        content.sound = .default
        content.userInfo = ["open": "coach"]
        return content
    }

    private static func fallbackContent(_ day: CoachPlanDay, model: CoachModel, today: String) -> UNMutableNotificationContent {
        // today with a v26+ engine: its brief already says what is missing ("No sleep data from last night yet")
        if day.date == model.today, let brief = model.brief { return content(title: brief.title, lines: brief.lines) }
        // an older engine (no model.brief) or a later day: the planned session, and say that the night is not in yet
        let text = BriefText.day(day, model: model)
        var lines: [String] = []
        if let detail = text.detail, !detail.isEmpty { lines.append(detail) }
        lines.append(noNightLine)
        return content(title: text.kind == "race" ? text.title : String(localized: "Today: \(text.title)"), lines: lines)
    }

    /// Fallback line when last night's data has not reached the phone (the engine words it itself in model.brief).
    private static var noNightLine: String { String(localized: "No sleep data from last night yet") }

    private static func removePending(_ center: UNUserNotificationCenter, keeping keep: Set<String>) async {
        let ids = await center.pendingNotificationRequests().map(\.identifier)
            .filter { $0.hasPrefix(BriefConfig.idPrefix) && !keep.contains($0) }
        center.removePendingNotificationRequests(withIdentifiers: ids)
    }

    // MARK: Background refresh

    /// Best-effort BGAppRefreshTask: from an hour before "not before" (or in about 6 hours when the brief is off, so
    /// the widget stays fresh), iOS may wake the app to read Apple Health, reload the data and send the brief.
    /// iOS decides if and when; the HealthKit wake (BriefTrigger) and the fallback do not depend on it.
    nonisolated static func scheduleBackgroundRefresh() {
        let d = UserDefaults.standard
        let request = BGAppRefreshTaskRequest(identifier: BriefConfig.taskID)
        if d.bool(forKey: BriefConfig.enabledKey) {
            let start = (BriefConfig.notBefore - 60 + 1440) % 1440
            var comps = DateComponents()
            comps.hour = start / 60
            comps.minute = start % 60
            request.earliestBeginDate = Calendar.current.nextDate(after: Date(), matching: comps, matchingPolicy: .nextTime)
        } else {
            request.earliestBeginDate = Date(timeIntervalSinceNow: 6 * 3600)
        }
        try? BGTaskScheduler.shared.submit(request)
    }

    /// Body of the background task. Brief on: Apple Health first, then the newest export, rebuild and send (25 s
    /// deadline). Brief off: only reload the data (widget), as before.
    static func backgroundRefresh() async {
        if enabled {
            await BriefTrigger.withBackgroundTime { await BriefTrigger.run(download: true) }
        } else {
            let store = DataStore()
            await store.refresh()
        }
    }
}

// MARK: - Notification tap -> Coach tab

final class NotificationRouter: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationRouter()
    /// Incremented when the user taps the morning notification; ContentView switches to the Coach tab.
    @Published var openCoachTick = 0
    /// The tapped brief exactly as it was delivered; the Coach tab shows it in a sheet (a tap used to land on Coach without the text).
    @Published var openedBrief: BriefText.Shown?

    func install() { UNUserNotificationCenter.current().delegate = self }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.notification.request.identifier.hasPrefix(BriefConfig.idPrefix) else { return }
        let c = response.notification.request.content
        let shown = BriefText.Shown(title: c.title, lines: c.body.split(separator: "\n").map(String.init))
        await MainActor.run { self.openCoachTick += 1; self.openedBrief = shown }
    }

    /// No banner while the app is open (same as before this delegate existed).
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        []
    }
}

// MARK: - Brief sheet (notification tap, or "Morning brief" on the Coach tab)

extension BriefText {
    struct Shown: Identifiable, Hashable {
        let id = UUID()
        let title: String
        let lines: [String]
    }
}

struct MorningBriefSheet: View {
    let brief: BriefText.Shown
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(brief.title).font(.title3.weight(.semibold))
                    ForEach(Array(brief.lines.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.body).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .navigationTitle("Morning notification")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

// MARK: - Settings

struct MorningBriefSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @AppStorage(BriefConfig.enabledKey) private var enabled = false
    @AppStorage(BriefConfig.notBeforeKey) private var notBefore = BriefConfig.defaultNotBefore
    @AppStorage(BriefConfig.latestKey) private var latest = BriefConfig.defaultLatest
    @State private var denied = false

    /// A time picker bound to minutes after midnight; `order` keeps "not before" at or before "at the latest".
    private func time(_ value: Binding<Int>, order: @escaping (Int) -> Void) -> Binding<Date> {
        Binding(
            get: { BriefConfig.time(value.wrappedValue, on: Date()) ?? Date() },
            set: { newValue in
                let c = Calendar.current.dateComponents([.hour, .minute], from: newValue)
                value.wrappedValue = (c.hour ?? 7) * 60 + (c.minute ?? 0)
                order(value.wrappedValue)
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
                        BriefTrigger.install()                 // background delivery on (needs the entitlement)
                        await MorningBrief.reschedule(from: store.coach)
                        MorningBrief.scheduleBackgroundRefresh()
                    }
                } else {
                    enabled = false
                    denied = false
                    BriefTrigger.install()                     // background delivery off
                    Task { await MorningBrief.reschedule(from: store.coach) }
                }
            })
    }

    var body: some View {
        Section {
            Toggle("Morning notification", isOn: toggle)
            if enabled {
                DatePicker("Not before", selection: time($notBefore) { v in if latest < v { latest = v } },
                           displayedComponents: .hourAndMinute)
                DatePicker("At the latest", selection: time($latest) { v in if notBefore > v { notBefore = v } },
                           displayedComponents: .hourAndMinute)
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
            Text("Sent once your watch has synced last night's sleep, with your readiness, sleep and the session as the coach adjusted it. Never before \u{201C}Not before\u{201D}; without new sleep data by \u{201C}At the latest\u{201D} you get the plan with a note. iOS decides when the app may wake: it is often right after you first unlock the iPhone. Widget: touch and hold the Home Screen, tap +, and add \u{201C}Health Coach\u{201D}.")
        }
    }
}
