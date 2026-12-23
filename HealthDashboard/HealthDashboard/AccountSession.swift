import Foundation
import Security
import AuthenticationServices
import UIKit

// MARK: - Accounts (B36, B105): session, Keychain, API access, auth client, passkeys
//
// Flow (contract: cloud/README.md §Accounts and sign-in): e-mail → 6-digit code → registration token (hcr_…) → passkey registration →
// session (hcs_…). Returning users: passkey assertion (discoverable, no e-mail). The session token lives in the Keychain only, is rotated via
// /auth/session/refresh when older than a day, and every athlete call goes to https://<API host>/me/app/… with `Authorization: Bearer`.
// Debug builds keep the legacy data address with read key + DEV_UPLOAD_TOKEN (owner / dev mode, Settings › Advanced);
// Release builds contain no key: without a session there is no data address at all.

extension AppConfig {
    private static func plist(_ key: String) -> String? {
        guard let v = Bundle.main.object(forInfoDictionaryKey: key) as? String,
              !v.isEmpty, !v.contains("$(") else { return nil }
        return v
    }
    /// Worker host for /auth/* and /me/… (Debug: staging, Release: production), from API_HOST in the xcconfig.
    static var apiHost: String? { plist("HCAPIHost") }
    /// WebAuthn relying-party id; must equal the Worker's AUTH_RP_ID and the entitlement `webcredentials:<rpId>` (AUTH_RP_ID in the xcconfig).
    static var authRPID: String? { plist("HCAuthRPID") }
    static var apiBase: URL? { apiHost.flatMap { URL(string: "https://\($0)") } }
}

// MARK: Keychain

/// The stored session: token plus when it was issued (refresh after a day) and the account e-mail for Settings.
struct StoredSession: Codable, Equatable {
    var token: String
    var issued: Date
    var email: String?
}

/// Generic-password item, this device only, readable after the first unlock (background Health sync and the morning brief run locked).
enum SessionVault {
    private static let service = "com.braunholz.pacivo.session"
    private static let account = "session"
    private static let lock = NSLock()
    private static var cache: StoredSession??

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    static func load() -> StoredSession? {
        lock.lock(); defer { lock.unlock() }
        if let c = cache { return c }
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        let s = status == errSecSuccess ? (out as? Data).flatMap { try? JSONDecoder().decode(StoredSession.self, from: $0) } : nil
        // errSecInteractionNotAllowed (device locked before the first unlock): do not cache, try again later
        if status == errSecSuccess || status == errSecItemNotFound { cache = .some(s) }
        return s
    }

    static func save(_ s: StoredSession) {
        lock.lock(); defer { lock.unlock() }
        guard let data = try? JSONEncoder().encode(s) else { return }
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
        cache = .some(s)
    }

    static func clear() {
        lock.lock(); defer { lock.unlock() }
        SecItemDelete(query as CFDictionary)
        cache = .some(nil)
    }

    static var token: String? { load()?.token }
}

// MARK: Where athlete calls go, and how they are authorised

enum APIAccess {
    /// Base address ending in "app/" for every athlete call (summary.json, health_upload.php, coach_chat, export, …).
    /// Signed in: https://<API host>/me/app/. Otherwise only Debug builds have one (the legacy data address with the read key).
    static var appBase: String? {
        if SessionVault.token != nil, let host = AppConfig.apiHost { return "https://\(host)/me/app/" }
        #if DEBUG
        return legacyBase
        #else
        return nil
        #endif
    }

    static var signedIn: Bool { SessionVault.token != nil }

    #if DEBUG
    /// Debug only (owner / dev mode): the saved data address, else the build default from Local.xcconfig.
    static var legacyBase: String? {
        let saved = UserDefaults.standard.string(forKey: "dataURL")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let v = saved.isEmpty ? (AppConfig.dataBaseURL ?? "") : saved
        if v.isEmpty { return nil }
        return v.hasSuffix("/") ? v : v + "/"
    }

    /// Debug only: the build's legacy data address, to prefill "Link my existing data".
    /// The build's own address first: the claim goes to this build's API host, so a saved address of another server (e.g. production
    /// in a Debug build) would carry the wrong key. The saved address only when the build has none.
    static var legacyReadKey: String? { AppConfig.dataBaseURL.flatMap(readKey(from:)) ?? legacyBase.flatMap(readKey(from:)) }
    #endif

    /// The read key in an old data address (".../k/<key>/...") or a bare key the user pasted; nil when neither. Holds no key itself.
    static func readKey(from input: String) -> String? {
        let t = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = t.range(of: #"/k/[^/?#\s]+"#, options: .regularExpression) {
            let key = String(t[r].dropFirst(3))
            return key.isEmpty ? nil : key
        }
        guard !t.isEmpty, t.count <= 200, !t.contains("/"), !t.contains(":"), !t.contains(" ") else { return nil }
        return t
    }

    /// Adds the credentials: Bearer session when signed in; in Debug builds without a session the dev upload token.
    static func authorize(_ request: inout URLRequest) {
        if let t = SessionVault.token {
            request.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization")
            return
        }
        #if DEBUG
        if let t = AppConfig.uploadToken { request.setValue(t, forHTTPHeaderField: "X-Upload-Token") }
        #endif
    }
}

// MARK: base64url

enum B64URL {
    static func encode(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
    static func decode(_ s: String) -> Data? {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return Data(base64Encoded: t)
    }
}

// MARK: Auth client (/auth/*, GET /me)

enum AuthError: LocalizedError, Equatable {
    case notConfigured, offline, badCode, tooMany, signInFailed, cancelled, server(Int)
    /// Sign-in failed with a reason worth showing (iOS passkey error code or the server's short reason), so failures can be diagnosed.
    case failedBecause(String)
    var errorDescription: String? {
        switch self {
        case .notConfigured: return String(localized: "Sign-in is not available right now. Please try again later.")
        case .offline: return String(localized: "You seem to be offline. Check your connection and try again.")
        case .badCode: return String(localized: "That code is wrong or has expired. Check it or ask for a new one.")
        case .tooMany: return String(localized: "Too many attempts. Please wait a while and try again.")
        case .signInFailed: return String(localized: "Sign-in failed. Please try again.")
        case .failedBecause(let why): return String(localized: "Sign-in failed. Please try again.") + " (" + why + ")"
        case .cancelled: return nil
        case .server: return String(localized: "Something went wrong on our side. Please try again.")
        }
    }
}

struct AccountInfo: Decodable {
    let id: String
    let email: String
    let created_at: String?
}

enum AuthClient {
    private static func request(_ method: String, _ path: String, json: Any? = nil, bearer: String? = nil) throws -> URLRequest {
        guard let base = AppConfig.apiBase, let url = URL(string: path, relativeTo: base)?.absoluteURL else { throw AuthError.notConfigured }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        r.httpMethod = method
        if let bearer { r.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if let json {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        return r
    }

    /// JSON object of a 2xx answer; maps the status codes the auth routes use to AuthError.
    private static func call(_ r: URLRequest, failure: AuthError = .signInFailed) async throws -> [String: Any] {
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: r) } catch { throw AuthError.offline }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        switch code {
        case 200..<300: return obj
        case 429: throw AuthError.tooMany
        case 503: throw AuthError.notConfigured
        case 400, 401, 403:
            if failure == .signInFailed, let why = obj["error"] as? String, !why.isEmpty { throw AuthError.failedBecause("\(code): \(why)") }
            throw failure
        default: throw AuthError.server(code)
        }
    }

    static func startEmail(_ email: String) async throws {
        _ = try await call(try request("POST", "/auth/email/start", json: ["email": email]), failure: .signInFailed)
    }

    static func verifyEmail(_ email: String, code: String) async throws -> String {
        let o = try await call(try request("POST", "/auth/email/verify", json: ["email": email, "code": code]), failure: .badCode)
        guard let t = o["registration_token"] as? String else { throw AuthError.badCode }
        return t
    }

    /// E-mail-only sign-in (no passkey): the registration token becomes a session.
    static func emailSession(_ regToken: String) async throws -> StoredSession {
        try session(from: try await call(try request("POST", "/auth/email/session", bearer: regToken)))
    }

    static func registerOptions(_ regToken: String) async throws -> [String: Any] {
        let o = try await call(try request("POST", "/auth/passkey/register/options", bearer: regToken))
        guard let pk = o["publicKey"] as? [String: Any] else { throw AuthError.signInFailed }
        return pk
    }

    static func registerVerify(_ regToken: String, credential: [String: Any]) async throws -> StoredSession {
        try session(from: try await call(try request("POST", "/auth/passkey/register/verify", json: credential, bearer: regToken)))
    }

    static func loginOptions() async throws -> [String: Any] {
        let o = try await call(try request("POST", "/auth/passkey/login/options"))
        guard let pk = o["publicKey"] as? [String: Any] else { throw AuthError.signInFailed }
        return pk
    }

    static func loginVerify(_ credential: [String: Any]) async throws -> StoredSession {
        try session(from: try await call(try request("POST", "/auth/passkey/login/verify", json: credential)))
    }

    static func refresh(_ token: String) async throws -> StoredSession {
        try session(from: try await call(try request("POST", "/auth/session/refresh", bearer: token)))
    }

    static func logout(_ token: String) async {
        _ = try? await call(try request("POST", "/auth/logout", bearer: token))
    }

    static func deleteAccount(_ token: String) async throws {
        _ = try await call(try request("DELETE", "/auth/account", bearer: token), failure: .server(401))
    }

    /// POST /auth/claim-legacy: the signed-in account takes over the legacy athlete `default`, proven by its read key.
    /// Returns the HTTP status (200 linked, 401 no session, 403 wrong key, 409 already claimed or account has data, 429 rate limit).
    /// Status code and the server's `error` text (shown for refusals, so a failed claim says why).
    static func claimLegacy(_ token: String, readKey: String, replaceOwnData: Bool = false) async throws -> (code: Int, why: String?) {
        var r = try request("POST", "/auth/claim-legacy", bearer: token)
        r.setValue(readKey, forHTTPHeaderField: "X-Read-Key")
        if replaceOwnData { r.setValue("1", forHTTPHeaderField: "X-Replace-Own-Data") }
        do {
            let (data, resp) = try await URLSession.shared.data(for: r)
            let why = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            return ((resp as? HTTPURLResponse)?.statusCode ?? 0, why)
        } catch { throw AuthError.offline }
    }

    static func me(_ token: String) async throws -> AccountInfo {
        let r = try request("GET", "/me", bearer: token)
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: r) } catch { throw AuthError.offline }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else { throw code == 401 ? AuthError.signInFailed : AuthError.server(code) }
        return try JSONDecoder().decode(AccountInfo.self, from: data)
    }

    private static func session(from o: [String: Any]) throws -> StoredSession {
        guard let t = o["token"] as? String, t.hasPrefix("hcs_") else { throw AuthError.signInFailed }
        let email = (o["account"] as? [String: Any])?["email"] as? String
        return StoredSession(token: t, issued: Date(), email: email)
    }
}

// MARK: Passkeys (AuthenticationServices)

@MainActor
final class PasskeyCeremony: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var continuation: CheckedContinuation<ASAuthorization, Error>?
    private var controller: ASAuthorizationController?

    private func run(_ request: ASAuthorizationRequest) async throws -> ASAuthorization {
        try await withCheckedThrowingContinuation { cont in
            continuation = cont
            let c = ASAuthorizationController(authorizationRequests: [request])
            c.delegate = self
            c.presentationContextProvider = self
            controller = c
            c.performRequests()
        }
    }

    /// Registration from the server's options → PublicKeyCredential JSON for /auth/passkey/register/verify.
    func register(options pk: [String: Any]) async throws -> [String: Any] {
        guard let rpId = AppConfig.authRPID else { throw AuthError.notConfigured }
        guard let ch = (pk["challenge"] as? String).flatMap(B64URL.decode),
              let user = pk["user"] as? [String: Any],
              let uid = (user["id"] as? String).flatMap(B64URL.decode),
              let name = user["name"] as? String else { throw AuthError.signInFailed }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let req = provider.createCredentialRegistrationRequest(challenge: ch, name: name, userID: uid)
        req.userVerificationPreference = .required
        req.attestationPreference = .none
        let auth = try await run(req)
        guard let c = auth.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let att = c.rawAttestationObject else { throw AuthError.signInFailed }
        let id = B64URL.encode(c.credentialID)
        return ["id": id, "rawId": id, "type": "public-key",
                "response": ["clientDataJSON": B64URL.encode(c.rawClientDataJSON),
                             "attestationObject": B64URL.encode(att),
                             "transports": ["internal", "hybrid"]]]
    }

    /// Discoverable assertion (no allowCredentials) → PublicKeyCredential JSON for /auth/passkey/login/verify.
    func assert(options pk: [String: Any]) async throws -> [String: Any] {
        guard let rpId = AppConfig.authRPID else { throw AuthError.notConfigured }
        guard let ch = (pk["challenge"] as? String).flatMap(B64URL.decode) else { throw AuthError.signInFailed }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
        let req = provider.createCredentialAssertionRequest(challenge: ch)
        req.userVerificationPreference = .required
        let auth = try await run(req)
        guard let c = auth.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
              let ad = c.rawAuthenticatorData, let sig = c.signature else { throw AuthError.signInFailed }
        let id = B64URL.encode(c.credentialID)
        var response: [String: Any] = ["clientDataJSON": B64URL.encode(c.rawClientDataJSON),
                                       "authenticatorData": B64URL.encode(ad),
                                       "signature": B64URL.encode(sig)]
        if let uh = c.userID, !uh.isEmpty { response["userHandle"] = B64URL.encode(uh) }
        return ["id": id, "rawId": id, "type": "public-key", "response": response]
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        Task { @MainActor in
            continuation?.resume(returning: authorization)
            continuation = nil
            self.controller = nil
        }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        Task { @MainActor in
            let cancelled = (error as? ASAuthorizationError)?.code == .canceled
            let ns = error as NSError
            // e.g. "ASAuthorizationError 1004": 1004 = this build cannot use passkeys for the domain (Associated Domains entitlement or
            // apple-app-site-association), 1001 = cancelled / no passkey, 1000 = unknown. Shown so the cause is visible.
            let why = "\(ns.domain.replacingOccurrences(of: "com.apple.AuthenticationServices.", with: "")) \(ns.code)"
            continuation?.resume(throwing: cancelled ? AuthError.cancelled : AuthError.failedBecause(why))
            continuation = nil
            self.controller = nil
        }
    }

    nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            return scenes.flatMap(\.windows).first { $0.isKeyWindow } ?? scenes.first?.windows.first ?? ASPresentationAnchor()
        }
    }
}

// MARK: Session state for the UI

@MainActor
final class AccountSession: ObservableObject {
    static let shared = AccountSession()

    @Published private(set) var session: StoredSession?
    @Published private(set) var info: AccountInfo?
    #if DEBUG
    /// Debug only: the owner / dev setup with a legacy data address skips the sign-in screen.
    @Published var legacyMode: Bool = UserDefaults.standard.bool(forKey: "legacyDataMode")
    #endif

    private init() {
        session = SessionVault.load()
        #if DEBUG
        // Debug installs from before accounts had a saved data address and no flag: keep them in the legacy mode.
        let d = UserDefaults.standard
        if d.object(forKey: "legacyDataMode") == nil, !(d.string(forKey: "dataURL") ?? "").isEmpty { setLegacyMode(true) }
        #endif
    }

    var isSignedIn: Bool { session != nil }

    /// Show the tabs (signed in, or a Debug legacy setup) or the sign-in flow.
    var showsApp: Bool {
        #if DEBUG
        return isSignedIn || (legacyMode && APIAccess.legacyBase != nil)
        #else
        return isSignedIn
        #endif
    }

    #if DEBUG
    func setLegacyMode(_ on: Bool) {
        legacyMode = on
        UserDefaults.standard.set(on, forKey: "legacyDataMode")
    }
    #endif

    func signedIn(_ s: StoredSession) {
        LocalData.wipe()                             // never show a previous account's (or the Debug legacy) cache
        #if DEBUG
        legacyMode = false
        #endif
        SessionVault.save(s)
        session = s
        Task { await loadInfo() }
    }

    /// Rotates the token when it is older than a day (the server keeps 30 days, sliding). A 401 means the session is gone: sign out locally.
    func refreshIfNeeded() async {
        guard let s = session, Date().timeIntervalSince(s.issued) > 86_400 else { return }
        do {
            var n = try await AuthClient.refresh(s.token)
            n.email = n.email ?? s.email
            SessionVault.save(n)
            session = n
        } catch AuthError.signInFailed {
            clearLocal()
        } catch {}                                   // offline: keep the token, try again next time
    }

    func loadInfo() async {
        guard let t = session?.token else { return }
        do { info = try await AuthClient.me(t) } catch AuthError.signInFailed { clearLocal() } catch {}
    }

    var email: String? { info?.email ?? session?.email }

    func signOut() async {
        if let t = session?.token { await AuthClient.logout(t) }
        clearLocal()
    }

    /// DELETE /auth/account (B105), then the same local clean-up as sign-out.
    func deleteAccount() async throws {
        guard let t = session?.token else { return }
        try await AuthClient.deleteAccount(t)
        clearLocal()
    }

    /// Keychain, per-account caches and the widget snapshot. App preferences (appearance, …) stay.
    func clearLocal() {
        SessionVault.clear()
        session = nil
        info = nil
        LocalData.wipe()
        #if DEBUG
        legacyMode = false
        #endif
    }
}

/// Everything on this phone that belongs to an account's data (B105): the download cache, Apple Health days and feedback
/// kept for the engine, coach chat state, settings that came from the server, and the App Group snapshot the widget reads.
enum LocalData {
    static let defaultsKeys = [
        "healthLocalDays", "healthLastSync", "healthLastDay", "healthConnected", "healthVO2Backfilled",
        "healthSleepDetailBackfilled", "healthDayActivityBackfilled", "feedbackEntries", "feedbackPending",
        "focusAsked", "weightPromptDismissedAt", "dataURL", "legacyDataMode", "coachReviewReadId", "coachChatClaude", "consentHealthVersion", "consentAIVersion", "consentHealthAskedDay",
        "gearDueNotified", "gearAlertsAsked", "briefSentDay",
    ]

    @MainActor static func wipe() {
        if let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first {
            try? FileManager.default.removeItem(at: caches.appendingPathComponent("health-data", isDirectory: true))
        }
        let d = UserDefaults.standard
        defaultsKeys.forEach { d.removeObject(forKey: $0) }
        if let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: BriefStore.groupID),
           let items = try? FileManager.default.contentsOfDirectory(at: group, includingPropertiesForKeys: nil) {
            for url in items where url.lastPathComponent != "Library" { try? FileManager.default.removeItem(at: url) }
        }
        UserDefaults(suiteName: BriefStore.groupID)?.removePersistentDomain(forName: BriefStore.groupID)
        HealthSync.shared.resetLocal()
        FeedbackStore.shared.resetLocal()
        NotificationCenter.default.post(name: .accountDataWiped, object: nil)
    }
}

extension Notification.Name {
    static let accountDataWiped = Notification.Name("pacivo.accountDataWiped")
}
