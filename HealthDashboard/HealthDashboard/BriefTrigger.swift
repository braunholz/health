import Foundation
import UIKit
import HealthKit

// Morning brief, data trigger (B14 v2). Instead of a fixed clock time, the app asks HealthKit to wake it when new
// sleep, HRV or resting heart rate samples arrive (HKObserverQuery + background delivery). On such a wake in the
// morning window it checks that the night is finished, reads the new days from Apple Health into this phone's
// health days, rebuilds the coach model on the device (no server round trip: DataStore injects the local days)
// and lets MorningBrief send the one notification of the day. The upload to the Worker follows when time is left.
//
// iOS decides when (and whether) a wake happens: HealthKit data is encrypted while the iPhone is locked, so most
// mornings the wake comes right after the first unlock; Low Power Mode, a force-quit app or Background App Refresh
// switched off can delay or stop it. The pre-scheduled fallback at "At the latest" (MorningBrief) always fires.

@MainActor
enum BriefTrigger {
    /// Separate store for the observer queries (HKHealthStore is cheap; HealthSync keeps its own for reading).
    private static let store = HKHealthStore()
    private static var observing = false
    private static var running = false

    /// Wake on these types. Sleep is the main one (the watch writes it when you wake up); HRV and resting heart rate
    /// arrive with or after it and give a second chance when the sleep wake came too early.
    private static var types: [HKSampleType] {
        [HKCategoryType(.sleepAnalysis), HKQuantityType(.heartRateVariabilitySDNN), HKQuantityType(.restingHeartRate)]
    }

    /// Called at every launch (AppDelegate didFinishLaunching, also on background launches) and when the brief is
    /// switched on. Observer queries must exist before HealthKit hands over a background update.
    static func install() {
        guard HKHealthStore.isHealthDataAvailable(), UserDefaults.standard.bool(forKey: "healthConnected") else { return }
        if !observing {
            observing = true
            for type in types {
                let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
                    // HealthKit retries with back-off and finally stops waking the app when completion is not called
                    guard error == nil else { completion(); return }
                    Task { @MainActor in
                        await BriefTrigger.dataArrived()
                        completion()
                    }
                }
                store.execute(query)
            }
        }
        if MorningBrief.enabled {
            // needs the com.apple.developer.healthkit.background-delivery entitlement; without it this fails quietly
            // and only the fallback and the background refresh remain
            for type in types { store.enableBackgroundDelivery(for: type, frequency: .immediate) { _, _ in } }
        } else {
            store.disableAllBackgroundDelivery { _, _ in }
        }
    }

    /// New samples arrived (app in the background or open). Cheap checks first; the work has a hard deadline.
    static func dataArrived() async {
        guard MorningBrief.enabled, !running else { return }
        let now = Date()
        guard MorningBrief.wantsFreshBrief(now: now) else { return }
        let c = Calendar.current.dateComponents([.hour, .minute], from: now)
        let mins = (c.hour ?? 0) * 60 + (c.minute ?? 0)
        guard mins >= 3 * 60, mins <= BriefConfig.latest else { return }     // a wake at 01:00 is not the morning yet
        guard await HealthSync.shared.nightComplete(now: now) else { return }
        running = true
        defer { running = false }
        await withBackgroundTime { await run(download: false) }
    }

    /// The common path of a data wake and the background refresh: local Health days → coach model → notification.
    /// download = also fetch the newest export from the Worker first (background refresh; slower, network).
    static func run(download: Bool) async {
        await HealthSync.shared.refreshLocal()
        let data = DataStore()
        if download { await data.refresh() } else { await data.rebuildCoach() }
        if let model = data.coach { await MorningBrief.publish(model) }
        await HealthSync.shared.sync()                 // upload last; skipped when it ran less than 2 min ago
    }

    /// Runs `work` inside a UIKit background task with a 25 s deadline (iOS grants about 30 s). Past the deadline the
    /// caller stops waiting (and HealthKit gets its completion call); the work is not killed, iOS suspends the app.
    static func withBackgroundTime(_ work: @escaping @MainActor () async -> Void) async {
        let task = BackgroundTaskBox()
        task.id = UIApplication.shared.beginBackgroundTask(withName: "morning-brief") { task.end() }
        let once = Once()
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            Task { @MainActor in
                await work()
                if once.claim() { cont.resume() }
            }
            Task {
                try? await Task.sleep(nanoseconds: 25_000_000_000)
                if once.claim() { cont.resume() }
            }
        }
        task.end()
    }
}

/// Resumes a continuation exactly once (work finished or deadline, whichever comes first).
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false
    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// The UIKit background task id, ended once (by the expiration handler or after the work).
private final class BackgroundTaskBox: @unchecked Sendable {
    var id: UIBackgroundTaskIdentifier = .invalid
    func end() {
        Task { @MainActor in
            guard self.id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(self.id)
            self.id = .invalid
        }
    }
}
