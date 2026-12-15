import SwiftUI

/// Tab order (DECISIONS 2026-12-14): Coach, Fitness, Health, Plan, More.
enum AppTab: Hashable { case coach, fitness, health, plan, more }

/// Screens behind the More tab. Our own list rather than the system "More" (which iOS adds from the sixth tab on):
/// the system one pushes each tab's NavigationStack inside its own navigation controller (two bars on iOS 17) and
/// only exists on iPhone, so iPad would show seven tabs while iPhone shows five.
enum MoreScreen: String, Hashable, CaseIterable, Identifiable {
    case activities, map, gear
    var id: String { rawValue }
    var title: String {
        switch self {
        case .activities: return String(localized: "Activities")
        case .map: return String(localized: "Map")
        case .gear: return String(localized: "Gear")
        }
    }
    var symbol: String {
        switch self {
        case .activities: return "list.bullet"
        case .map: return "map"
        case .gear: return "bicycle"
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var store: DataStore
    @EnvironmentObject var health: HealthSync
    @Environment(\.scenePhase) private var scenePhase
    @State private var tab: AppTab = .coach
    @State private var morePath: [MoreScreen] = []
    @ObservedObject private var router = NotificationRouter.shared
    @State private var showSettings = false
    @State private var showWeight = false
    @State private var showHealthConsent = false
    @AppStorage("weightPromptDismissedAt") private var weightPromptDismissedAt: Double = 0

    var body: some View {
        TabView(selection: $tab) {
            NavigationStack { CoachView().toolbar { settingsButton } }
                .tabItem { Label("Coach", systemImage: "figure.outdoor.cycle") }
                .tag(AppTab.coach)

            NavigationStack { FitnessView().toolbar { settingsButton } }
                .tabItem { Label("Fitness", systemImage: "bolt.heart") }
                .tag(AppTab.fitness)

            NavigationStack { HealthView().toolbar { settingsButton } }
                .tabItem { Label("Health", systemImage: "heart.text.square") }
                .tag(AppTab.health)

            NavigationStack { PlanView().toolbar { settingsButton } }
                .tabItem { Label("Plan", systemImage: "calendar") }
                .tag(AppTab.plan)

            NavigationStack(path: $morePath) {
                MoreView()
                    .toolbar { settingsButton }
                    .navigationDestination(for: MoreScreen.self) { screen in
                        moreScreen(screen).toolbar { settingsButton }
                    }
            }
            .tabItem { Label("More", systemImage: "ellipsis") }
            .tag(AppTab.more)
        }
        .tint(Palette.accent)                // active tab and system controls: persimmon
        .minimizingTabBar()                  // iOS 26: system Liquid Glass tab bar, shrinks on scroll down
        .sheet(isPresented: $showSettings) {
            SettingsView().environmentObject(store).environmentObject(health)
        }
        .healthConsentSheet(isPresented: $showHealthConsent) { Task { await health.sync(force: true, serverHealthUntil: store.summary?.health_until) } }
        .sheet(isPresented: $showWeight, onDismiss: { weightPromptDismissedAt = Date().timeIntervalSince1970 }) {
            WeightPromptView().environmentObject(health).presentationDetents([.medium])
        }
        .task {
            UserDefaults.standard.removeObject(forKey: "activitiesMode")   // old Activities | Power switch, gone with the Fitness tab
            await openSync(full: true)
        }
        .onChange(of: router.openCoachTick) { _, _ in      // tap on the morning notification
            showSettings = false
            tab = .coach
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await openSync(full: false) } }
        }
    }

    /// Every app open: reload the dashboard, send new Apple Health days, then check
    /// whether the VO2max estimate is missing a weight.
    private func openSync(full: Bool) async {
        if full { await store.refresh() } else { await store.refreshIfNeeded() }
        await ConsentClient.refresh()                     // B106: the server's log is the truth (new phone, withdrawal on the web)
        askHealthConsentIfNeeded()
        await health.upgradeAuthorizationIfNeeded()       // VO2 Max + Weight permission, once
        await health.sync(serverHealthUntil: store.summary?.health_until)
        await FeedbackStore.shared.flush()                // coach feedback that didn't upload yet
        await store.rebuildCoach()
        // Ask the Cloudflare Worker for a Strava sync when the data is older than 10 minutes (it also syncs hourly on its own).
        // Not awaited: the poll for the new export must not delay the weight prompt.
        Task { await ServerSync.shared.requestIfNeeded(store: store) }
        if needsWeight { showWeight = true }
    }

    /// Existing users who connected Apple Health before consents existed see the sheet once (again after a wording change, at most once a day
    /// when they say "Not now"); syncing stays paused until they agree. Not while the Settings sheet is open (it asks for itself).
    private func askHealthConsentIfNeeded() {
        guard health.connected, !Consent.isCurrent(.healthData), !showSettings, AccountSession.shared.isSignedIn else { return }
        let today = Fmt.isoDay(Date())
        guard UserDefaults.standard.string(forKey: "consentHealthAskedDay") != today else { return }
        UserDefaults.standard.set(today, forKey: "consentHealthAskedDay")
        showHealthConsent = true
    }

    /// No body weight on the server (Apple Health, app entry or Strava) nor on this phone.
    private var needsWeight: Bool {
        guard let latest = store.summary?.vo2?.latest, latest.weight_kg == nil, latest.p5 != nil,
              health.localWeight == nil, !health.isSyncing else { return false }
        return Date().timeIntervalSince1970 - weightPromptDismissedAt > 14 * 86400
    }

    @ViewBuilder
    private func moreScreen(_ screen: MoreScreen) -> some View {
        switch screen {
        case .activities: ActivitiesView()
        case .map: TrackMapView()
        case .gear: GearView()
        }
    }

    private var settingsButton: some ToolbarContent {
        ToolbarItem(placement: .navigationBarTrailing) {
            Button { showSettings = true } label: { Image(systemName: "gearshape") }
                .accessibilityLabel("Settings")
        }
    }
}

/// More tab: Activities, Map and Gear, each pushed in the tab's own navigation stack.
struct MoreView: View {
    var body: some View {
        List {
            ForEach(MoreScreen.allCases) { screen in
                NavigationLink(value: screen) {
                    Label(screen.title, systemImage: screen.symbol)
                }
            }
        }
        .navigationTitle("More")
    }
}

/// Asked once when neither Apple Health nor Strava has a body weight.
struct WeightPromptView: View {
    @EnvironmentObject var health: HealthSync
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var kg: Double? {
        Double(text.replacingOccurrences(of: ",", with: ".")).flatMap { (30...200).contains($0) ? $0 : nil }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        TextField("Weight", text: $text)
                            .keyboardType(.decimalPad)
                            .focused($focused)
                            .font(.title2.weight(.semibold))
                        Text("kg").foregroundColor(.secondary)
                    }
                } header: {
                    Text("Body weight")
                } footer: {
                    Text("Needed to turn your cycling power into a VO2max estimate. Neither Apple Health nor Strava has a weight for you. Adding weight in the Health app later updates it automatically.")
                }
                if let error {
                    Text(error).font(.footnote).foregroundColor(Palette.levelText("r"))
                }
            }
            .navigationTitle("Your weight")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Not now") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard let kg else { return }
                        saving = true
                        Task {
                            do {
                                try await health.saveManualWeight(kg)
                                dismiss()
                            } catch {
                                self.error = error.localizedDescription
                            }
                            saving = false
                        }
                    }
                    .disabled(kg == nil || saving)
                }
            }
            .onAppear { focused = true }
        }
    }
}
