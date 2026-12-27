import SwiftUI

@main
struct HealthDashboardApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store = DataStore()
    @StateObject private var health = HealthSync.shared
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("appearance") private var appearance: AppearanceMode = .system

    init() {
        NotificationRouter.shared.install()       // taps on the morning notification open the Coach tab (B14)
        WatchBridge.shared.activate()             // Apple Watch: snapshot out, feedback in (B113)
        BriefConfig.migrate()                     // old single brief time → "At the latest" (before the settings read it)
    }

    var body: some Scene {
        WindowGroup {
            RootView()                            // sign-in flow until there is a session (B36), then the tabs
                .environmentObject(store)
                .environmentObject(health)
                .preferredColorScheme(appearance.colorScheme)
        }
        // Best-effort background sync of Apple Health data (iOS decides when it runs).
        .backgroundTask(.appRefresh(HealthSync.refreshTaskID)) {
            await HealthSync.backgroundSync()
            HealthSync.scheduleBackgroundRefresh()
        }
        // Best-effort background reload of the coach data: refreshes the widget and re-plans the morning notifications (B14).
        .backgroundTask(.appRefresh(BriefConfig.taskID)) {
            await MorningBrief.backgroundRefresh()
            MorningBrief.scheduleBackgroundRefresh()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                HealthSync.scheduleBackgroundRefresh()
                MorningBrief.scheduleBackgroundRefresh()
            }
        }
    }
}
