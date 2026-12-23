import SwiftUI

/// Companion app (B113): today, the session's steps, the week and a quick answer, all from the iPhone's last snapshot.
@main
struct PacivoWatchApp: App {
    @StateObject private var link = PhoneLink.shared

    init() { PhoneLink.shared.activate() }

    var body: some Scene {
        WindowGroup {
            NavigationStack { TodayView() }
                .environmentObject(link)
                .tint(Tokens.Colors.accent)
        }
        .backgroundTask(.watchConnectivity) { await PhoneLink.shared.finishBackgroundDelivery() }
    }
}
