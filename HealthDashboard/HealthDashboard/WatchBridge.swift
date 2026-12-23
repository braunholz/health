import Foundation
import WatchConnectivity

/// iPhone side of the watch app (B113). Out: after every coach rebuild the newest WatchSnapshot as application context (only the
/// latest counts, delivered when the watch is in reach). In: feedback from the watch as user info (queued by the system, survives
/// being offline), recorded through FeedbackStore like an answer given on the phone. Sign-out and account deletion send `clear`.
@MainActor
final class WatchBridge: NSObject {
    static let shared = WatchBridge()

    private static let ownerKey = "watchOwnerTag"
    private weak var store: DataStore?           // the store that rebuilt last (the app's, or a background one)
    private var building = false
    private var again = false
    private var generation = 0                   // raised by a wipe: a snapshot being built for the old account is dropped
    private var clearPending = false

    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }

    /// Called at every launch, also when the system starts the app in the background to deliver feedback.
    func activate() {
        guard let session, session.delegate == nil else { return }
        NotificationCenter.default.addObserver(forName: .accountDataWiped, object: nil, queue: nil) { _ in
            MainActor.assumeIsolated { WatchBridge.shared.clear() }       // LocalData.wipe() posts on the main actor
        }
        session.delegate = self
        session.activate()
    }

    // MARK: Out

    func publish(from store: DataStore) async {
        self.store = store
        if building { again = true; return }
        building = true
        repeat {
            again = false
            await send()
        } while again
        building = false
    }

    private func send() async {
        guard let session, session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
              AccountSession.shared.showsApp, let store, let model = store.coach else { return }
        let started = generation
        let feedback = FeedbackStore.shared
        let input = WatchSnapshotBuilder.Input(owner: owner, feel: feedback.feel(on: model.today)?.value?.int,
                                               ride: ride(model, feedback: feedback), sources: store.workoutEngineSources)
        let snapshot = await WatchSnapshotBuilder.make(model, input: input)
        guard started == generation, AccountSession.shared.showsApp else { return }
        try? session.updateApplicationContext(WatchMessage.snapshot(snapshot).context)
    }

    /// The newest key session of the last 3 days (the rule of RPEPrompt), rated or not.
    private func ride(_ model: CoachModel, feedback: FeedbackStore) -> WatchSnapshot.Ride? {
        let cutoff = Fmt.isoDay(Calendar.current.date(byAdding: .day, value: -3, to: Date()) ?? Date())
        let rides = model.activityWeeks.flatMap(\.acts).filter { $0.key && !$0.isCommute && $0.date >= cutoff }
        guard let a = rides.max(by: { ($0.date, $0.time) < ($1.date, $1.time) }) else { return nil }
        return .init(activity: a.id, date: a.date, name: a.name, rating: feedback.rating(for: a.id))
    }

    /// Random per signed-in account, replaced by every wipe, so a queued answer of a previous account is not taken over.
    private var owner: String {
        if let tag = UserDefaults.standard.string(forKey: Self.ownerKey) { return tag }
        let tag = UUID().uuidString
        UserDefaults.standard.set(tag, forKey: Self.ownerKey)
        return tag
    }

    private func clear() {
        generation += 1
        UserDefaults.standard.removeObject(forKey: Self.ownerKey)
        clearPending = true
        sendClear()
    }

    private func sendClear() {
        guard clearPending, let session, session.activationState == .activated else { return }
        // fails without a paired watch or without the watch app: there is nothing to clear then
        try? session.updateApplicationContext(WatchMessage.clear.context)
        clearPending = false
    }

    /// Session active, or the watch app was just installed.
    private func sessionChanged() {
        // signed out while the session was not active (or the app was stopped before it could send): catch up
        if !AccountSession.shared.showsApp, let last = session?.applicationContext, !last.isEmpty, WatchMessage(context: last) != .clear {
            clearPending = true
        }
        sendClear()
        if let store { Task { await publish(from: store) } }
    }

    // MARK: In

    private func receive(_ f: WatchFeedback) async {
        guard AccountSession.shared.showsApp, f.owner == owner else { return }
        let feedback = FeedbackStore.shared
        let id = f.kind == .feel ? "feel-\(f.date)" : "rpe-\(f.activity ?? 0)"
        if let newest = (feedback.entries + feedback.server).filter({ $0.id == id }).compactMap({ Fmt.timestamp($0.created) }).max(),
           newest > f.at { return }                                        // answered again on the phone in the meantime
        await BriefTrigger.withBackgroundTime {
            let store = self.store ?? DataStore()                          // started in the background: saved data, no UI
            switch f.kind {
            case .feel:
                await feedback.setFeel(f.value, tags: feedback.feel(on: f.date)?.tags ?? [], date: f.date, store: store)
            case .rpe:
                guard let activity = f.activity else { return }
                await feedback.rate(activity: activity, date: f.date, value: f.value, store: store)
            }
            await self.publish(from: store)
        }
    }
}

extension WatchBridge: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        Task { @MainActor in self.sessionChanged() }
    }

    nonisolated func sessionWatchStateDidChange(_ session: WCSession) {
        Task { @MainActor in self.sessionChanged() }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }      // another watch was paired

    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
        guard let f = WatchMessage.feedback(userInfo) else { return }
        Task { @MainActor in await self.receive(f) }
    }
}
