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
