import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var store: DataStore
    @EnvironmentObject var health: HealthSync
    @Environment(\.dismiss) private var dismiss
    @State private var urlText = ""
    @State private var showHealthConsent = false
    @State private var showAIConsent = false
    @State private var confirmHealthStop = false
    @ObservedObject private var server = ServerSync.shared
    @ObservedObject private var fb = FeedbackStore.shared
    @AppStorage("appearance") private var appearance: AppearanceMode = .system

    private enum Connection: Equatable { case idle, loading, ok(String), failed(String) }
    @State private var connection: Connection = .idle
    private var busy: Bool { store.isLoading || connection == .loading }

    /// Saves the data address, reloads and reports the outcome (B53).
    private func connect(to address: String) async {
        connection = .loading
        store.baseURL = address
        #if DEBUG
        if !AccountSession.shared.isSignedIn { AccountSession.shared.setLegacyMode(!address.isEmpty) }
        #endif
        guard !address.isEmpty else {
            connection = .failed(DataStore.noURLMessage)
            await store.refresh()
            return
        }
        let before = store.lastLoaded
        await store.refresh()
        if let err = store.error {
            connection = .failed(err)
        } else if let after = store.lastLoaded, before == nil || after > before! {
            connection = .ok("\u{2713} Connected (data until \(store.summary?.health_until ?? Fmt.relative(store.summary?.exportedDate)))")
        } else {
            connection = .failed("Loading was interrupted. Hint: tap the button again.")
        }
    }

    private var version: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "–"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "–"
        return "\(v) (\(b))"
    }

    // MARK: Summaries (right side of the top-level rows)

    private var focusOptions: [CoachFocusOption] { store.coach?.focusOptions ?? FocusCopy.fallback }
    private var coachSummary: String {
        focusOptions.first { $0.id == fb.focusSetting }?.label ?? fb.focusSetting.capitalized
    }
    private var trainingSummary: String {
        let mode: String
        switch fb.hrModeSetting ?? store.coach?.modePref ?? "auto" {
        case "hr": mode = "Heart rate"
        case "power": mode = "Power"
        default: mode = "Automatic"
        }
        let manual = fb.lthrSetting ?? nil
        let bpm = manual ?? store.coach?.lthr
        let base = bpm.map { "\(mode) \u{00B7} \($0) bpm" } ?? mode
        return fb.sportSetting == "cycling" ? base : "\(SportCopy.label(fb.sportSetting)) \u{00B7} \(base)"
    }
    private var sourcesSummary: String { health.connected ? "Health connected" : "Health not connected" }

    private func row<Page: View>(_ title: String, _ icon: String, _ summary: String, @ViewBuilder page: @escaping () -> Page) -> some View {
        NavigationLink {
            page()
        } label: {
            HStack {
                Label(title, systemImage: icon)
                Spacer(minLength: 8)
                Text(summary).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(title), \(summary)")
    }

    // MARK: Pages

    private var coachPage: some View {
        Form {
            FocusSettingsSection()
            TrainingTermsSettingsSection()
            CoachChatSettingsSection(showConsent: $showAIConsent)
            MorningBriefSettingsSection()
        }
        .coachChatConsentSheet(isPresented: $showAIConsent)
        .navigationTitle("Coach")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var trainingPage: some View {
        Form {
            SportSettingsSection()
            HeartRateSettingsSection()
            TrainingSettingsSection()
            StrengthSettingsSection()
            TrainingStyleSettingsSection()
            VenueSettingsSection()
            EventsSettingsSection()
            WeatherSettingsSection()
        }
        .navigationTitle("Training")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var sourcesPage: some View {
        sourcesForm
            .healthConsentSheet(isPresented: $showHealthConsent) { connectHealth() }
            .confirmationDialog("Stop sharing Apple Health data?", isPresented: $confirmHealthStop, titleVisibility: .visible) {
                Button("Stop syncing", role: .destructive) { Task { await health.withdrawConsent() } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Syncing stops. What is already stored on the server stays until you delete your account.")
            }
    }

    private func connectHealth() {
        Task {
            await health.connect(serverHealthUntil: store.summary?.health_until)
            await store.rebuildCoach()
        }
    }

    private var sourcesForm: some View {
        Form {
                Section {
                    if health.connected {
                        LabeledContent("Apple Health", value: health.lastSync.map { "synced \(Fmt.relative($0))" } ?? "connected")
                        Button {
                            Task {
                                await health.sync(force: true, serverHealthUntil: store.summary?.health_until)
                                await store.rebuildCoach()
                            }
                        } label: {
                            HStack {
                                Label("Sync Apple Health now", systemImage: "heart.text.square")
                                Spacer()
                                if health.isSyncing { ProgressView() }
                            }
                        }
                        .disabled(health.isSyncing)
                    } else {
                        Button {
                            if Consent.isCurrent(.healthData) { connectHealth() } else { showHealthConsent = true }   // B106
                        } label: {
                            Label("Connect Apple Health", systemImage: "heart.text.square")
                        }
                    }
                    if health.connected {
                        Button(role: .destructive) { confirmHealthStop = true } label: {
                            Label("Stop sharing Apple Health data", systemImage: "hand.raised.slash")
                        }
                        NavigationLink { AccountSettingsPage() } label: { Label("Delete account and data", systemImage: "trash") }
                    }
                    if let err = health.lastError {
                        Text(err).font(.footnote).foregroundColor(Palette.level("r"))
                    }
                } header: {
                    Text("Apple Health")
                } footer: {
                    Text("Tip: in the Shortcuts app add an automation \u{201C}When my wake-up alarm is stopped \u{2192} Sync Apple Health data\u{201D} so the sync runs every morning.")
                }

                Section("Data") {
                    LabeledContent("Strava", value: store.stravaSyncText)
                    LabeledContent("Apple Health", value: store.appleHealthSyncText)
                    LabeledContent("Dashboard exported", value: Fmt.relative(store.summary?.exportedDate))
                    LabeledContent("Activities", value: store.summary?.activity_count.map { Fmt.number(Double($0)) } ?? "—")
                    LabeledContent("Health data until", value: store.summary?.health_until ?? "—")
                    Button {
                        Task { await store.refresh() }
                    } label: {
                        HStack {
                            Label("Refresh now", systemImage: "arrow.clockwise")
                            Spacer()
                            if store.isLoading { ProgressView() }
                        }
                    }
                    .disabled(store.isLoading)
                    Button {
                        Task { await server.requestNow(store: store) }
                    } label: {
                        HStack {
                            Label("Sync Strava now", systemImage: "arrow.triangle.2.circlepath")
                            Spacer()
                            if server.isWaiting { ProgressView() }
                        }
                    }
                    .disabled(server.isWaiting || DataStore.effectiveBaseURL == nil)
                    if let status = server.statusText {
                        Text(status).font(.footnote).foregroundColor(.secondary)
                    }
                    if let err = store.error {
                        Text(err).font(.footnote).foregroundColor(Palette.level("r"))
                    }
                }

                if let dashboard = store.dashboardURL {
                    Section {
                        Link(destination: dashboard) {
                            Label("Open web dashboard", systemImage: "safari")
                        }
                    } footer: {
                        Text("The app shows the same data as the web dashboard. Strava is synced in the cloud every hour and right away when you tap \u{201C}Sync Strava now\u{201D}.")
                    }
                }

        }
        .navigationTitle("Data sources")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var yourDataPage: some View {
        Form {
            DataExportSettingsSection()
        }
        .navigationTitle("Your data")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var appearancePage: some View {
        Form {
            Section {
                Picker("Appearance", selection: $appearance) {
                    ForEach(AppearanceMode.allCases) { Text($0.label).tag($0) }
                }
                .pickerStyle(.segmented)
            }
        }
        .navigationTitle("Appearance")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var advancedPage: some View {
        Form {
            #if DEBUG
            // Owner / dev mode only: the legacy data address with a read key. Release builds have no data address (B36).
            Section("Data address (developer)") {
                        TextField(DataStore.defaultURL.isEmpty ? "https://\u{2026}/app/" : DataStore.defaultURL, text: $urlText)
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                            .keyboardType(.URL)
                            .font(.footnote.monospaced())
                        Button("Use this data address") {
                            let v = urlText.trimmingCharacters(in: .whitespacesAndNewlines)
                            Task { await connect(to: v.isEmpty ? DataStore.defaultURL : v) }
                        }
                        .disabled(busy)
                        Button("Reset to default") {
                            urlText = DataStore.defaultURL
                            Task { await connect(to: DataStore.defaultURL) }
                        }
                        .disabled(busy)
                        switch connection {
                        case .idle:
                            EmptyView()
                        case .loading:
                            HStack(spacing: 8) {
                                ProgressView()
                                Text("Saved \u{2013} loading\u{2026}").font(.footnote)
                            }
                        case .ok(let text):
                            Text(text).font(.footnote).foregroundColor(Palette.level("g"))
                        case .failed(let text):
                            Text(text).font(.footnote).foregroundColor(Palette.level("r"))
                        }
                        Button("Clear saved data", role: .destructive) {
                            store.clearCache()
                            connection = .idle
                            Task { await store.refresh() }
                        }
                        .disabled(busy)
            }
            #endif
            LegacyClaimSection()
                Section {
                    NavigationLink {
                        HowItWorksView()
                    } label: {
                        Label("How it works", systemImage: "questionmark.circle")
                    }
                } footer: {
                    Text("How each number is calculated: the method, the constants used, the limits and how it was checked.")
                }

                Section("About") {
                    LabeledContent("Version", value: version)
                    if AppConfig.isDev { LabeledContent("Build", value: "Dev (staging data, no Health upload)") }
                }
        }
        .navigationTitle("Advanced")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { urlText = store.baseURL }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    row("Account", "person.crop.circle", AccountSession.shared.email ?? String(localized: "Developer mode")) { AccountSettingsPage() }
                }
                Section {
                    row("Coach", "figure.run", coachSummary) { coachPage }
                    row("Training", "heart.text.square", trainingSummary) { trainingPage }
                    row("Data sources", "arrow.triangle.2.circlepath", sourcesSummary) { sourcesPage }
                    row("Your data", "square.and.arrow.up", "Export") { yourDataPage }
                    row("Appearance", "circle.lefthalf.filled", appearance.label) { appearancePage }
                    row("Advanced", "gearshape.2", version) { advancedPage }
                    row("About", "info.circle", "") { AboutSettingsPage() }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
    }
}
