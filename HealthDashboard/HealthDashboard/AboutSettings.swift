import SwiftUI

extension AppConfig {
    /// Support address shown under Settings > About. Placeholder until the real mailbox exists.
    static let supportEmail = "support@braunholz.com"
    /// Public site with the legal pages (served by cloud/src/site.js).
    static let siteBase = "https://braunholz.com"
}

/// Settings > About: version, legal links, support contact, method (App Review: privacy policy and support contact in the app).
struct AboutSettingsPage: View {
    private var version: String {
        let v = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "–"
        let b = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "–"
        return "\(v) (\(b))"
    }

    private func site(_ path: String) -> URL { URL(string: AppConfig.siteBase + path)! }

    private var supportURL: URL {
        let subject = "Pacivo \(version)".addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "Pacivo"
        return URL(string: "mailto:\(AppConfig.supportEmail)?subject=\(subject)")!
    }

    var body: some View {
        Form {
            Section {
                LabeledContent("Version", value: version)
            }
            Section {
                Link(destination: site("/privacy")) { Label("Privacy policy", systemImage: "hand.raised") }
                Link(destination: site("/terms")) { Label("Terms", systemImage: "doc.text") }
                Link(destination: site("/imprint")) { Label("Imprint", systemImage: "building.2") }
            }
            Section {
                Link(destination: supportURL) { Label("Contact support", systemImage: "envelope") }
            } footer: {
                Text(AppConfig.supportEmail)
            }
            Section {
                NavigationLink {
                    HowItWorksView()
                } label: {
                    Label("How it works", systemImage: "questionmark.circle")
                }
            }
        }
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
    }
}
