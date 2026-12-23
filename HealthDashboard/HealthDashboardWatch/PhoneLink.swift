import Combine
import Foundation
import WatchConnectivity
import WidgetKit

/// Watch side of WatchBridge (B113): keeps the last snapshot from the iPhone and sends answers back. No other connection:
/// the watch app never talks to a server.
@MainActor
final class PhoneLink: NSObject, ObservableObject {
    static let shared = PhoneLink()

    @Published private(set) var snapshot: WatchSnapshot?
    /// Answers given here that the iPhone's snapshot does not contain yet.
    @Published private(set) var sent: [WatchFeedback]
    private static let sentKey = "sentFeedback"

    private override init() {
        snapshot = WatchStore.read()
        sent = UserDefaults.standard.data(forKey: Self.sentKey).flatMap { try? JSONDecoder().decode([WatchFeedback].self, from: $0) } ?? []
        super.init()
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Background wake for WatchConnectivity: stay until the delivery is in (at most 10 s), so the complication gets it.
    func finishBackgroundDelivery() async {
        for _ in 0..<50 {
            let session = WCSession.default
            if session.activationState == .activated, !session.hasContentPending { break }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
    }

    // MARK: From the iPhone

    private func receive(_ message: WatchMessage) {
        switch message {
        case .snapshot(let s):
            guard s != snapshot else { return }
            snapshot = s
            WatchStore.write(s)
            // an answer stays on screen until the iPhone has it: tapped after this snapshot, or still on its way
            let onTheWay = WCSession.default.outstandingUserInfoTransfers.compactMap { WatchMessage.feedback($0.userInfo) }
            keep(sent.filter { $0.owner == s.owner && ($0.at > s.written || onTheWay.contains($0)) })
        case .clear:
            snapshot = nil
            WatchStore.clear()
            keep([])
            WCSession.default.outstandingUserInfoTransfers.forEach { $0.cancel() }     // answers of the signed-out account
        }
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: To the iPhone

    func sendFeel(_ value: Int) {
        send(.feel, value: value, date: WatchDay.iso(Date()), activity: nil)
    }

    func sendRating(_ value: Int, ride: WatchSnapshot.Ride) {
        send(.rpe, value: value, date: ride.date, activity: ride.activity)
    }

    private func send(_ kind: WatchFeedback.Kind, value: Int, date: String, activity: Int?) {
        guard let owner = snapshot?.owner else { return }
        let f = WatchFeedback(kind: kind, value: value, date: date, activity: activity, at: Date(), owner: owner)
        keep(sent.filter { !($0.kind == kind && $0.date == date && $0.activity == activity) } + [f])
        WCSession.default.transferUserInfo(WatchMessage.userInfo(f))
    }

    private func keep(_ list: [WatchFeedback]) {
        sent = list
        UserDefaults.standard.set(try? JSONEncoder().encode(list), forKey: Self.sentKey)
    }

    // MARK: Answers to show: the one just given here, else what the iPhone knows

    func feel(at now: Date) -> Int? {
        let today = WatchDay.iso(now)
        return sent.last { $0.kind == .feel && $0.date == today }?.value ?? (snapshot?.isOld(at: now) == false ? snapshot?.feel : nil)
    }

    func rating(_ ride: WatchSnapshot.Ride) -> Int? {
        sent.last { $0.kind == .rpe && $0.activity == ride.activity }?.value ?? ride.rating
    }
}

extension PhoneLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        // the newest context may have arrived while the app was not running
        guard let message = WatchMessage(context: session.receivedApplicationContext) else { return }
        Task { @MainActor in self.receive(message) }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        guard let message = WatchMessage(context: applicationContext) else { return }
        Task { @MainActor in self.receive(message) }
    }
}
