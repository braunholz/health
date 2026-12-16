import SwiftUI

// MARK: - Launch gate and sign-in flow (B36)
//
// RootView: no session (and not a Debug legacy setup) → SignInView; signed in → the tabs (ContentView).
// SignInView: Welcome → "Continue with e-mail" → 6-digit code → create a passkey → signed in.
// Returning users: "Sign in with passkey" (discoverable assertion, no e-mail). Client contract: cloud/README.md §Accounts and sign-in.

struct RootView: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var account = AccountSession.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if account.showsApp {
                ContentView()
                    .task { await account.refreshIfNeeded() }
            } else {
                SignInView()
            }
        }
        .animation(.default, value: account.showsApp)
        .onReceive(NotificationCenter.default.publisher(for: .accountDataWiped)) { _ in store.clearCache() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await account.refreshIfNeeded() } }
        }
    }
}

@MainActor
final class SignInModel: ObservableObject {
    enum Step: Equatable { case welcome, email, code, passkey }
    @Published var step: Step = .welcome
    @Published var email = ""
    @Published var code = ""
    @Published var busy = false
    @Published var error: String?
    private var registrationToken: String?
    private let ceremony = PasskeyCeremony()

    var emailValid: Bool {
        let e = email.trimmingCharacters(in: .whitespaces)
        return e.count <= 254 && e.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$"#, options: .regularExpression) != nil
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do { try await work() }
            catch let e as AuthError { error = e.errorDescription }
            catch { self.error = AuthError.signInFailed.errorDescription }
        }
    }

    func sendCode() {
        run {
            try await AuthClient.startEmail(self.email.trimmingCharacters(in: .whitespaces))
            self.code = ""
            self.step = .code
        }
    }

    func verifyCode() {
        guard code.count == 6 else { return }
        run {
            self.registrationToken = try await AuthClient.verifyEmail(self.email.trimmingCharacters(in: .whitespaces), code: self.code)
            self.step = .passkey
        }
    }

    func createPasskey() {
        guard let reg = registrationToken else { step = .email; return }
        run {
            let options = try await AuthClient.registerOptions(reg)
            let credential = try await self.ceremony.register(options: options)
            let session = try await AuthClient.registerVerify(reg, credential: credential)
            self.registrationToken = nil
            AccountSession.shared.signedIn(session)
        }
    }

    /// No passkey (build without Associated Domains, no iCloud Keychain, or the user declines): sign in with the proven e-mail alone.
    func continueWithoutPasskey() {
        guard let reg = registrationToken else { step = .email; return }
        run {
            let session = try await AuthClient.emailSession(reg)
            self.registrationToken = nil
            AccountSession.shared.signedIn(session)
        }
    }

    func signInWithPasskey() {
        run {
            let options = try await AuthClient.loginOptions()
            let credential = try await self.ceremony.assert(options: options)
            AccountSession.shared.signedIn(try await AuthClient.loginVerify(credential))
        }
    }

    func back() {
        error = nil
        switch step {
        case .welcome: break
        case .email: step = .welcome
        case .code: step = .email
        case .passkey: step = .email; registrationToken = nil
        }
    }
}

struct SignInView: View {
    @StateObject private var model = SignInModel()
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Spacing.l) {
                    switch model.step {
                    case .welcome: welcome
                    case .email: emailStep
                    case .code: codeStep
                    case .passkey: passkeyStep
                    }
                    if let error = model.error {
                        Label(error, systemImage: "exclamationmark.triangle")
                            .font(.footnote)
                            .foregroundStyle(Palette.levelText("r"))
                            .accessibilityLabel(error)
                    }
                }
                .padding(Tokens.Spacing.l)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .background(Palette.background.ignoresSafeArea())
            .toolbar {
                if model.step != .welcome {
                    ToolbarItem(placement: .navigationBarLeading) {
                        Button { model.back() } label: { Label("Back", systemImage: "chevron.left") }
                            .disabled(model.busy)
                    }
                }
            }
            .animation(.default, value: model.step)
        }
        .tint(Palette.accent)
    }

    // MARK: Steps

    private var welcome: some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.l) {
            Spacer(minLength: 40)
            Image(systemName: "figure.outdoor.cycle")
                .font(.system(size: 56, weight: .semibold))
                .foregroundStyle(Palette.accent)
                .accessibilityHidden(true)
            Text("Pacivo")
                .font(.largeTitle.weight(.bold))
                .accessibilityAddTraits(.isHeader)
            Text("Your training coach. A plan built from your rides, runs and recovery.")
                .font(.body)
                .foregroundStyle(.secondary)
            Spacer(minLength: 24)
            Button { model.step = .email } label: {
                Text("Continue with e-mail").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            Button { model.signInWithPasskey() } label: {
                HStack {
                    if model.busy { ProgressView() }
                    Label("Sign in with passkey", systemImage: "person.badge.key").frame(maxWidth: .infinity)
                }
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(model.busy)
            Text("New here? Continue with e-mail. You confirm it once with a code, then sign in with a passkey: no password.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            #if DEBUG
            DevLegacyEntry()
            #endif
        }
    }

    private var emailStep: some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.m) {
            Text("Your e-mail")
                .font(.title2.weight(.bold))
                .accessibilityAddTraits(.isHeader)
            Text("We send you a 6-digit code. Your e-mail is only used to sign in and to recover your account.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            TextField("name@example.com", text: $model.email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.send)
                .focused($focused)
                .onSubmit { if model.emailValid { model.sendCode() } }
                .padding(Tokens.Spacing.m)
                .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.buttonRadius))
                .accessibilityLabel("E-mail address")
            Button { model.sendCode() } label: {
                HStack {
                    if model.busy { ProgressView() }
                    Text("Send code").frame(maxWidth: .infinity)
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(!model.emailValid || model.busy)
        }
        .onAppear { focused = true }
    }

    private var codeStep: some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.m) {
            Text("Enter the code")
                .font(.title2.weight(.bold))
                .accessibilityAddTraits(.isHeader)
            Text(String(localized: "We sent a 6-digit code to \(model.email). It is valid for 10 minutes."))
                .font(.subheadline)
                .foregroundStyle(.secondary)
            TextField("123456", text: $model.code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .font(.title2.monospacedDigit())
                .focused($focused)
                .padding(Tokens.Spacing.m)
                .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.buttonRadius))
                .accessibilityLabel("6-digit code")
                .onChange(of: model.code) { _, v in
                    let digits = String(v.filter(\.isNumber).prefix(6))
                    if digits != v { model.code = digits }
                    if digits.count == 6 { model.verifyCode() }
                }
            Button { model.verifyCode() } label: {
                HStack {
                    if model.busy { ProgressView() }
                    Text("Continue").frame(maxWidth: .infinity)
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.code.count != 6 || model.busy)
            Button("Send a new code") { model.sendCode() }
                .font(.footnote)
                .disabled(model.busy)
        }
        .onAppear { focused = true }
    }

    private var passkeyStep: some View {
        VStack(alignment: .leading, spacing: Tokens.Spacing.m) {
            Image(systemName: "person.badge.key.fill")
                .font(.system(size: 44))
                .foregroundStyle(Palette.accent)
                .accessibilityHidden(true)
            Text("Create a passkey")
                .font(.title2.weight(.bold))
                .accessibilityAddTraits(.isHeader)
            Text("A passkey signs you in with Face ID or Touch ID. It is saved in your iCloud Keychain, so it works on your other devices too. No password to remember.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button { model.createPasskey() } label: {
                HStack {
                    if model.busy { ProgressView() }
                    Text("Create passkey").frame(maxWidth: .infinity)
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(model.busy)
            Button("Continue without passkey") { model.continueWithoutPasskey() }
                .frame(maxWidth: .infinity)
                .disabled(model.busy)
            Text("You can add a passkey the next time you sign in with your e-mail.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }
}

#if DEBUG
/// Debug builds only (owner / dev mode): use the legacy data address with the read key from Local.xcconfig or Settings › Advanced.
private struct DevLegacyEntry: View {
    @ObservedObject private var account = AccountSession.shared
    var body: some View {
        if APIAccess.legacyBase != nil {
            Button("Developer: use the data address of this build") { account.setLegacyMode(true) }
                .font(.footnote)
                .padding(.top, Tokens.Spacing.m)
        }
    }
}
#endif
