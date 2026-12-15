import SwiftUI

// MARK: - Consent (B106): third-party AI and health data
//
// App Review 5.1.2(i): say where personal data goes (Anthropic, Claude) and ask first; GDPR Art. 9(2)(a): explicit consent for health data.
// The server keeps the log (`GET|POST app/consent`, cloud/README.md §Consent, newest row per kind decides); this device keeps the
// version it last saw agreed (UserDefaults) so a screen can decide offline. `Consent.version` is the date of the wording below and must
// equal CONSENT_VERSION in cloud/src/consent.js and dashboard.html: change the wording, bump all three, everybody is asked again.

enum ConsentKind: String {
    case healthData = "health_data"
    case aiCoach = "ai_coach_anthropic"
    fileprivate var defaultsKey: String { self == .healthData ? "consentHealthVersion" : "consentAIVersion" }
}

@MainActor
enum Consent {
    static let version = "2026-12-15"

    /// Agreed to the present wording ("legacy" = the owner's chat use from before consents existed, accepted by the server).
    static func isCurrent(_ kind: ConsentKind) -> Bool {
        if kind == .healthData && !APIAccess.signedIn { return true }      // Debug developer mode (legacy data address): the owner's own data, no account
        let v = UserDefaults.standard.string(forKey: kind.defaultsKey)
        return v == version || v == "legacy"
    }

    fileprivate static func setLocal(_ kind: ConsentKind, granted: Bool, version v: String?) {
        UserDefaults.standard.set(granted ? (v ?? version) : "", forKey: kind.defaultsKey)
    }
}

@MainActor
enum ConsentClient {
    private static func request(_ method: String, body: [String: Any]? = nil) -> URLRequest? {
        guard let base = DataStore.effectiveBaseURL, let url = URL(string: base + "consent") else { return nil }
        var r = URLRequest(url: url, timeoutInterval: 20)
        r.httpMethod = method
        APIAccess.authorize(&r)
        if let body {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        return r
    }

    private static func apply(_ data: Data) -> Bool {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], (obj["ok"] as? Bool) == true,
              let all = obj["consents"] as? [String: Any] else { return false }
        for kind in [ConsentKind.healthData, .aiCoach] {
            if let c = all[kind.rawValue] as? [String: Any], (c["granted"] as? Bool) == true {
                Consent.setLocal(kind, granted: true, version: c["version"] as? String)
            } else {
                Consent.setLocal(kind, granted: false, version: nil)
            }
        }
        return true
    }

    /// Writes the choice to the server first; only a stored choice counts on this device. Returns false when it could not be saved.
    @discardableResult
    static func record(_ kind: ConsentKind, granted: Bool) async -> Bool {
        if !granted { Consent.setLocal(kind, granted: false, version: nil) }     // a withdrawal counts at once, even when the server is out of reach
        guard let r = request("POST", body: ["kind": kind.rawValue, "granted": granted, "version": Consent.version, "client": "ios"]),
              let (data, response) = try? await URLSession.shared.data(for: r),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return false }
        if apply(data) { return true }
        Consent.setLocal(kind, granted: granted, version: Consent.version)
        return true
    }

    /// Takes the server's log as the truth (a new phone, a withdrawal on the web). Offline: keeps what this device knows.
    static func refresh() async {
        guard AccountSession.shared.isSignedIn || DataStore.effectiveBaseURL != nil, let r = request("GET"),
              let (data, response) = try? await URLSession.shared.data(for: r),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return }
        _ = apply(data)
    }
}

// MARK: - Sheets

private struct ConsentPoint: View {
    let title: LocalizedStringKey
    let text: LocalizedStringKey
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline)
            Text(text).font(.body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ConsentLayout<Content: View>: View {
    let title: LocalizedStringKey
    let symbol: String
    let info: Bool
    let busy: Bool
    let failed: Bool
    let onDecision: (Bool) -> Void
    @ViewBuilder let content: Content

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Image(systemName: symbol).font(.largeTitle).foregroundStyle(Palette.accent)
                    Text(title).font(.title2.bold())
                    content
                    Link(destination: URL(string: AppConfig.siteBase + "/privacy")!) {
                        Label("Privacy policy", systemImage: "hand.raised")
                    }
                    if failed {
                        Text("Could not save your choice. Check your connection and try again.")
                            .font(.footnote).foregroundStyle(Palette.levelText("r"))
                    }
                }
                .padding(20)
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if info {
                        Button { onDecision(false) } label: { Text("Done").frame(maxWidth: .infinity) }
                            .buttonStyle(.borderedProminent)
                    } else {
                        Button { onDecision(true) } label: {
                            Group { if busy { ProgressView() } else { Text("Agree and continue") } }.frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent).disabled(busy)
                        Button { onDecision(false) } label: { Text("Not now").frame(maxWidth: .infinity) }
                            .buttonStyle(.bordered).disabled(busy)
                    }
                }
                .controlSize(.large)
                .tint(Palette.accent)
                .padding(.horizontal, 20).padding(.vertical, 12)
                .background(.bar)
            }
        }
        .interactiveDismissDisabled(!info)
    }
}

/// Before the first message goes to Claude. `info` = read-only view (already agreed): one "Done" button.
/// `onFinish(agreed)`: agreed = the choice is stored on the server; false = Not now / Done.
struct AIConsentSheet: View {
    var info = false
    let onFinish: (Bool) -> Void
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        ConsentLayout(title: "Coach chat with Claude", symbol: "sparkles", info: info, busy: busy, failed: failed, onDecision: decide) {
            Text("To answer you, Pacivo sends your message and a short training summary to Claude, an AI model from Anthropic (USA). This is what happens:")
                .fixedSize(horizontal: false, vertical: true)
            ConsentPoint(title: "What is sent", text: "Your message, plus a short summary: your plan, training load, readiness and sleep figures, and your recent sessions. No GPS tracks, no names, no e-mail address.")
            ConsentPoint(title: "What for", text: "Only to write your coach\u{2019}s reply.")
            ConsentPoint(title: "Training and storage", text: "Anthropic does not use it to train its models. Anthropic keeps it for a limited time under its own policy.")
            ConsentPoint(title: "Your choice", text: "Sharing is optional. You can switch it off any time in Settings \u{203A} Coach chat. Without it Pacivo still works; the message bar saves your text as a note.")
        }
    }

    private func decide(_ agree: Bool) {
        guard agree, !info else { onFinish(false); return }
        busy = true; failed = false
        Task {
            let ok = await ConsentClient.record(.aiCoach, granted: true)
            busy = false
            if ok { onFinish(true) } else { failed = true }
        }
    }
}

/// Before Apple Health is read: once per account (and again when the wording changes).
struct HealthConsentSheet: View {
    let onFinish: (Bool) -> Void
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        ConsentLayout(title: "Your health data", symbol: "heart.text.square", info: false, busy: busy, failed: failed, onDecision: decide) {
            Text("Health data is sensitive. Pacivo uses it only with your explicit consent.")
                .fixedSize(horizontal: false, vertical: true)
            ConsentPoint(title: "What Pacivo reads", text: "From Apple Health: heart rate variability, resting and daytime heart rate, sleep, steps, VO2 max, body weight, active energy and overnight values such as breathing rate and wrist temperature.")
            ConsentPoint(title: "Where it goes", text: "It is sent to Pacivo\u{2019}s server (Cloudflare, EU) and stored with your account.")
            ConsentPoint(title: "Why", text: "To measure your recovery and plan your training. Nothing else. It is never sold and never used for advertising.")
            ConsentPoint(title: "Withdraw any time", text: "In Settings \u{203A} Apple Health: syncing stops, and you can delete your account and everything stored on the server.")
        }
    }

    private func decide(_ agree: Bool) {
        guard agree else { onFinish(false); return }
        busy = true; failed = false
        Task {
            let ok = await ConsentClient.record(.healthData, granted: true)
            busy = false
            if ok { onFinish(true) } else { failed = true }
        }
    }
}

extension View {
    /// Health data consent before Apple Health access. `onAgree` runs after the consent is stored.
    func healthConsentSheet(isPresented: Binding<Bool>, onAgree: @escaping () -> Void) -> some View {
        sheet(isPresented: isPresented) {
            HealthConsentSheet { agreed in
                isPresented.wrappedValue = false
                if agreed { onAgree() }
            }
        }
    }
}
