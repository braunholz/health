import SwiftUI

// MARK: - Settings › Account (B36, B105)
//
// E-mail (GET /me), sign out (POST /auth/logout) and delete account (DELETE /auth/account): the server wipes the athlete data,
// backups and exports, then the account; the app clears the Keychain session, the cached downloads, per-account UserDefaults
// and the App Group snapshot the widget reads (AccountSession.clearLocal / LocalData.wipe), which brings back the Welcome screen.

struct AccountSettingsPage: View {
    @ObservedObject private var account = AccountSession.shared
    @State private var confirmSignOut = false

    var body: some View {
        Form {
            if account.isSignedIn {
                Section {
                    LabeledContent("E-mail", value: account.email ?? "\u{2014}")
                    LabeledContent("Sign-in", value: String(localized: "Passkey"))
                } footer: {
                    Text("You sign in with the passkey saved in your iCloud Keychain. Lost it? Sign in again with your e-mail and a code.")
                }
                Section {
                    Button("Sign out") { confirmSignOut = true }
                } footer: {
                    Text("Your data stays in your account. Data cached on this phone is removed.")
                }
                Section {
                    NavigationLink {
                        DeleteAccountView()
                    } label: {
                        Text("Delete account").foregroundStyle(Palette.levelText("r"))
                    }
                }
            } else {
                #if DEBUG
                Section {
                    Text("Developer mode: this build uses the data address from Settings \u{2192} Advanced, without an account.")
                    Button("Sign in with an account instead") { AccountSession.shared.setLegacyMode(false) }
                }
                #endif
            }
        }
        .navigationTitle("Account")
        .navigationBarTitleDisplayMode(.inline)
        .task { await account.loadInfo() }
        .confirmationDialog("Sign out of Pacivo?", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await account.signOut() } }
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct DeleteAccountView: View {
    @ObservedObject private var account = AccountSession.shared
    @State private var typed = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    private var confirmed: Bool { typed.trimmingCharacters(in: .whitespaces).uppercased() == "DELETE" }

    var body: some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: Tokens.Spacing.s) {
                    Text("This deletes everything for good:")
                        .font(.body.weight(.semibold))
                    Text("\u{2022} your activities, Apple Health days and original files\n\u{2022} your plan, settings, coach notes and coach chat\n\u{2022} backups and exports on the server\n\u{2022} your account, e-mail and passkeys")
                        .font(.subheadline)
                    Text("It cannot be undone. Apple Health on this phone and your Strava account are not touched.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, Tokens.Spacing.xs)
            }

            DataExportSettingsSection()

            Section {
                TextField("Type DELETE to confirm", text: $typed)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .focused($focused)
                    .accessibilityLabel("Type DELETE to confirm")
                Button(role: .destructive) {
                    Task { await delete() }
                } label: {
                    HStack {
                        Text("Delete my account")
                        Spacer()
                        if busy { ProgressView() }
                    }
                }
                .disabled(!confirmed || busy)
                if let error {
                    Text(error).font(.footnote).foregroundStyle(Palette.levelText("r"))
                }
            } footer: {
                Text("Export your data first if you want to keep a copy.")
            }
        }
        .navigationTitle("Delete account")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func delete() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await account.deleteAccount()            // back to Welcome: RootView follows AccountSession
        } catch let e as AuthError {
            error = e == .offline ? e.errorDescription : String(localized: "The account could not be deleted. Please try again.")
        } catch {
            self.error = String(localized: "The account could not be deleted. Please try again.")
        }
    }
}

/// Settings › Advanced (all builds): "Link my existing data" = POST /auth/claim-legacy. The user pastes the old data address or the bare
/// read key; it is only parsed and sent once, never stored (field cleared after the call). One time: the signed-in account takes over
/// the legacy athlete `default`. Debug builds prefill the field from the build's data address.
struct LegacyClaimSection: View {
    @EnvironmentObject private var store: DataStore
    @ObservedObject private var account = AccountSession.shared
    @State private var input = ""
    @State private var confirm = false
    @State private var busy = false
    @State private var result: (ok: Bool, text: String)?
    /// Set when the server refused because this new account already holds data (usually the first Apple Health upload): the key is
    /// kept in memory only for the "replace" retry.
    @State private var replaceKey: String?
    @State private var confirmReplace = false

    private var key: String? { APIAccess.readKey(from: input) }

    var body: some View {
        if account.isSignedIn {
            Section {
                SecureField("Old data address or key", text: $input)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.footnote.monospaced())
                Button {
                    confirm = true
                } label: {
                    HStack {
                        Label("Link my existing data", systemImage: "link")
                        Spacer()
                        if busy { ProgressView() }
                    }
                }
                .disabled(busy || key == nil || result?.ok == true)
                if let result {
                    Text(result.text).font(.footnote)
                        .foregroundStyle(result.ok ? Palette.levelText("g") : Palette.levelText("r"))
                }
                if replaceKey != nil {
                    Button(role: .destructive) { confirmReplace = true } label: {
                        Label("Use my existing data instead", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .disabled(busy)
                }
            } header: {
                Text("Existing data")
            } footer: {
                Text("Moves the data behind your old data address into this account. One time only. The address is not saved.")
            }
            .confirmationDialog("Link your existing data to this account?", isPresented: $confirm, titleVisibility: .visible) {
                Button("Link my existing data") { if let key { Task { await claim(key) } } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("This can be done once. The data then belongs to this account; the read key no longer gives access to it from the app.")
            }
            .confirmationDialog("Replace this account's data?", isPresented: $confirmReplace, titleVisibility: .visible) {
                Button("Use my existing data", role: .destructive) { if let k = replaceKey { Task { await claim(k, replace: true) } } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("What this new account collected since you signed in is deleted. Your existing data is linked instead. Apple Health data is sent again automatically.")
            }
            .onAppear {
                #if DEBUG
                if input.isEmpty, let k = APIAccess.legacyReadKey { input = k }
                #endif
            }
        }
    }

    private func claim(_ key: String, replace: Bool = false) async {
        guard let token = SessionVault.token else { return }
        busy = true
        replaceKey = nil
        defer { busy = false; input = "" }
        do {
            let (code, why) = try await AuthClient.claimLegacy(token, readKey: key, replaceOwnData: replace)
            switch code {
            case 200:
                result = (true, String(localized: "Linked"))
                store.clearCache()
                await store.refresh()
            case 401: result = (false, String(localized: "Not signed in. Sign in again and retry."))
            case 403: result = (false, String(localized: "The read key is not accepted.") + (why.map { " (\($0), \(key.count))" } ?? ""))
            case 409 where why == "this account already has data":
                result = (false, String(localized: "This account already has its own data (for example from Apple Health)."))
                replaceKey = key
            case 409: result = (false, String(localized: "Already linked: this account uses your existing data."))
            case 429: result = (false, String(localized: "Too many attempts. Please wait a while and try again."))
            default: result = (false, String(localized: "Something went wrong on our side. Please try again."))
            }
        } catch {
            result = (false, String(localized: "You seem to be offline. Check your connection and try again."))
        }
    }
}
