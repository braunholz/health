import Foundation
import SwiftUI
import CoreLocation

/// Build-time environment (Config/Debug.xcconfig, Config/Release.xcconfig -> Info.plist keys).
/// Debug = "dev" (staging Worker, synthetic data), Release = "prod". Athlete data comes from the signed-in account
/// (APIAccess in AccountSession.swift). The legacy data address with a read key and the upload token exist in Debug builds only.
enum AppConfig {
    static let environment: String = (Bundle.main.object(forInfoDictionaryKey: "HCEnvironment") as? String).flatMap { $0.isEmpty || $0.hasPrefix("$(") ? nil : $0 } ?? "prod"
    static var isDev: Bool { environment == "dev" }

    #if DEBUG
    /// Debug only: default legacy data address from Local.xcconfig (nil = not configured; ".../k//app/" = empty key, also nil).
    static var dataBaseURL: String? {
        guard let v = Bundle.main.object(forInfoDictionaryKey: "HCDataBaseURL") as? String,
              !v.isEmpty, !v.contains("$("), !v.contains("/k//") else { return nil }
        return v
    }

    /// Debug only: the staging upload token from Local.xcconfig (DEV_UPLOAD_TOKEN). Release builds have no token at all.
    static var uploadToken: String? {
        if let t = Bundle.main.object(forInfoDictionaryKey: "HCUploadTokenOverride") as? String, !t.isEmpty, !t.hasPrefix("$(") { return t }
        return nil
    }
    #endif
}

/// Loads the data the export publishes next to the web dashboard
/// (summary.json, activities.json, coach.json, coach_engine.js, tracks.json).
/// Works anywhere (no local server), shows cached data instantly and offline,
/// and refreshes on launch, on pull-to-refresh and when the app returns to the foreground.
@MainActor
final class DataStore: ObservableObject {
    /// Debug only: default legacy data address from the build configuration; empty when the build has none. Always empty in Release.
    #if DEBUG
    static let defaultURL = AppConfig.dataBaseURL ?? ""
    #else
    static let defaultURL = ""
    #endif
    nonisolated static let noURLMessage = String(localized: "Not signed in. Sign in again to load your data.")

    /// Base address ("…/app/") of every athlete call: the account's /me/app/ when signed in, else (Debug only) the legacy address.
    static var effectiveBaseURL: String? { APIAccess.appBase }

    /// The old braunholz.com site (http or https, /health/...) is gone: such a saved address is replaced by the default.
    /// Any other saved address is kept.
    nonisolated static func migratedURL(saved: String?, default def: String) -> String {
        guard let saved, !saved.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return def }
        if let u = URL(string: saved.trimmingCharacters(in: .whitespacesAndNewlines)),
           let host = u.host?.lowercased(), host == "braunholz.com" || host == "www.braunholz.com" {
            return def
        }
        return saved
    }

    /// Web dashboard for the current data address: the same URL without the trailing "app/".
    /// nil when signed in: the web needs its own sign-in (cookie), the app's Bearer token is never put into a URL.
    var dashboardURL: URL? {
        if APIAccess.signedIn { return nil }
        var base = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !base.hasSuffix("/") { base += "/" }
        if base.hasSuffix("/app/") { base = String(base.dropLast(4)) }
        guard let u = URL(string: base), let scheme = u.scheme?.lowercased(),
              scheme == "http" || scheme == "https", u.host != nil else { return nil }
        return u
    }

    enum DataError: LocalizedError {
        case noURL
        case http(Int)
        var errorDescription: String? {
            switch self {
            case .noURL: return DataStore.noURLMessage
            case .http(let code):
                switch code {
                case 401, 403: return "Access denied (HTTP \(code)). Hint: the key in the data address is probably wrong."
                case 404: return "Not found (HTTP 404). Hint: check the data address (key and the trailing /app/)."
                case 429: return "Too many requests (HTTP 429). Hint: wait a few minutes and try again."
                case 500...599: return "Server error (HTTP \(code)). Hint: try again later."
                default: return "Unexpected answer (HTTP \(code)). Hint: check the data address."
                }
            }
        }
    }

    /// Error text with a hint for the common network failures.
    nonisolated static func describe(_ error: Error) -> String {
        if let e = error as? URLError {
            switch e.code {
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed:
                return "No internet connection (\(e.localizedDescription)). Hint: check Wi-Fi or mobile data."
            case .cannotFindHost, .dnsLookupFailed, .badURL, .unsupportedURL:
                return "\(e.localizedDescription) Hint: the data address looks wrong, it should be like https://\u{2026}/app/"
            case .appTransportSecurityRequiresSecureConnection:
                return "\(e.localizedDescription) Hint: use an https:// address."
            case .timedOut:
                return "The server did not answer in time. Hint: try again."
            default: break
            }
        }
        if error is DecodingError {
            return "The answer is not valid dashboard data. Hint: the address should end with /app/ and point to the Worker."
        }
        return error.localizedDescription
    }

    @Published var baseURL: String {
        didSet { UserDefaults.standard.set(baseURL, forKey: "dataURL") }
    }
    @Published private(set) var summary: Summary?
    @Published private(set) var activities: [Activity] = []
    @Published private(set) var coach: CoachModel? {
        // morning notification + widget snapshot follow every rebuild of the plan (B14)
        didSet {
            guard let model = coach else { return }
            Task { await MorningBrief.publish(model) }
            Task { await WatchBridge.shared.publish(from: self) }      // Apple Watch snapshot (B113)
        }
    }
    @Published private(set) var coachError: String?
    /// app/power.json for the Power tab (B77): text, because the shared engine parses it; nil until downloaded once.
    @Published private(set) var powerSource: PowerSource?
    private var powerRev = 0
    @Published private(set) var isLoading = false
    @Published private(set) var error: String?
    @Published private(set) var lastLoaded: Date?
    /// Signed in, but the server has not built anything for this account yet (new account, no data): not an error, the
    /// Coach tab shows "Connect Apple Health to start" (B36).
    @Published private(set) var awaitingFirstData = false

    /// Map tracks live in their own observable object: loading them (Map tab) no longer redraws the Coach tab.
    let trackState = TrackState()
    var tracks: [TrackLine] { trackState.tracks }
    var tracksLoading: Bool { trackState.loading }
    var tracksError: String? { trackState.error }

    private var coachJSON: String?
    private var engineSource: String?
    private var coachDay: String?
    private var tracksRequested = false
    /// Input of the coach model on screen. Same input again (app returns to the foreground, a second rebuild in
    /// openSync) → no engine run, no `coach` publish (which redrew the whole Coach tab and reloaded the widget).
    private var lastCoachInput: CoachInput?

    private struct CoachInput: Equatable {
        let source: String?
        let json: String
        let today: String
    }

    init() {
        #if !DEBUG
        UserDefaults.standard.removeObject(forKey: "dataURL")      // Release: no legacy data address (it carried the read key)
        #endif
        let saved = UserDefaults.standard.string(forKey: "dataURL")
        baseURL = Self.migratedURL(saved: saved, default: Self.defaultURL)
        loadFromCache()
    }

    var hasData: Bool { summary != nil || !activities.isEmpty }

    /// Strava data older than ~1.5 days means the cloud sync (hourly) isn't running.
    /// Only for outputs without the sync block (B11); with it, `sourceWarnings` decides.
    var syncIsStale: Bool {
        guard summary?.sync == nil, let d = summary?.lastSyncDate else { return false }
        return Date().timeIntervalSince(d) > 36 * 3600
    }

    // MARK: - Cache

    private var cacheDir: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("health-data", isDirectory: true)
    }

    private func cached(_ name: String) -> Data? {
        try? Data(contentsOf: cacheDir.appendingPathComponent(name))
    }

    private func store(_ data: Data, as name: String) {
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        try? data.write(to: cacheDir.appendingPathComponent(name), options: .atomic)
    }

    func clearCache() {
        try? FileManager.default.removeItem(at: cacheDir)
        summary = nil
        activities = []
        coach = nil
        powerSource = nil
        trackState.tracks = []
        lastCoachInput = nil
        coachJSON = nil
        engineSource = nil
        lastLoaded = nil
        error = nil
        coachError = nil
        awaitingFirstData = false
    }

    /// The coach input is read synchronously (intents and the background refresh call `rebuildCoach()` right after
    /// `init`); the MB-sized summary/activities decode runs off the main thread, so launch is not blocked by it.
    private func loadFromCache() {
        coachJSON = cached("coach.json").flatMap { String(data: $0, encoding: .utf8) }
        engineSource = cached("coach_engine.js").flatMap { String(data: $0, encoding: .utf8) }
        let summaryData = cached("summary.json"), activitiesData = cached("activities.json")
        let powerURL = cacheDir.appendingPathComponent("power.json")
        Task {
            // power.json can be large: read and convert it off the main thread
            let powerText = await Task.detached(priority: .userInitiated) { try? String(contentsOf: powerURL, encoding: .utf8) }.value
            if powerSource == nil, let powerText { setPower(powerText) }
            if summaryData != nil || activitiesData != nil {
                let sp = Perf.begin("Decode cache")
                let (s, a) = await Task.detached(priority: .userInitiated) { () -> (Summary?, [Activity]?) in
                    let dec = JSONDecoder()
                    let s = summaryData.flatMap { try? dec.decode(Summary.self, from: $0) }
                    let a = activitiesData.flatMap { try? dec.decode([Activity].self, from: $0) }.map { Self.prepared($0) }
                    return (s, a)
                }.value
                Perf.end("Decode cache", sp)
                // a refresh that finished first has newer data: keep it
                if summary == nil, let s { summary = s }
                if activities.isEmpty, let a { activities = a }
            }
            await rebuildCoach()
        }
    }

    // MARK: - Network

    private func fileURL(_ name: String) -> URL? {
        guard let base = Self.effectiveBaseURL else { return nil }
        return URL(string: base + name)
    }

    private func download(_ name: String) async throws -> Data {
        guard Self.effectiveBaseURL != nil else { throw DataError.noURL }
        guard let url = fileURL(name) else { throw URLError(.badURL) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        APIAccess.authorize(&request)
        let (data, response) = try await URLSession.shared.data(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw DataError.http(http.statusCode)
        }
        store(data, as: name)
        return data
    }

    /// Pull-to-refresh (`.refreshable`) and `.task` run `refresh()` inside a task that SwiftUI owns and cancels when
    /// the view re-renders mid-refresh. With real data (MB-sized files) that happened every time: URLSession failed
    /// with "cancelled" after the first two downloads. The download now runs in its own task, so a cancelled caller
    /// only stops waiting; the refresh itself always finishes.
    func refresh() async {
        await Task { await self.performRefresh() }.value
    }

    private func performRefresh() async {
        guard !isLoading else { return }
        guard Self.effectiveBaseURL != nil else {
            error = Self.noURLMessage
            return
        }
        isLoading = true
        if error != nil { error = nil }
        defer { isLoading = false }
        do {
            async let s = download("summary.json")
            async let a = download("activities.json")
            async let c = download("coach.json")
            async let e = download("coach_engine.js")
            async let p: Data? = try? download("power.json")      // an older Worker has no power.json: not an error
            let (sd, ad, cd, ed) = try await (s, a, c, e)
            let pd = await p
            // decode off the main thread (MB-sized files), then publish both
            let sp = Perf.begin("Decode download")
            let (s2, a2) = try await Task.detached(priority: .userInitiated) { () throws -> (Summary, [Activity]) in
                let dec = JSONDecoder()
                return (try dec.decode(Summary.self, from: sd), Self.prepared(try dec.decode([Activity].self, from: ad)))
            }.value
            Perf.end("Decode download", sp)
            summary = s2
            activities = a2
            coachJSON = String(data: cd, encoding: .utf8)
            FeedbackStore.shared.serverDidPublish(coachJSON)
            engineSource = String(data: ed, encoding: .utf8)
            if let pd, let text = String(data: pd, encoding: .utf8) { setPower(text) }
            lastLoaded = Date()
            awaitingFirstData = false
            coachDay = nil
            await rebuildCoach()
            if tracksRequested { await loadTracks(force: true) }
        } catch let e as URLError where e.code == .cancelled {
            _ = e        // never shown as an error: the next refresh simply retries
        } catch is CancellationError {
        } catch DataError.http(let code) where code == 404 && APIAccess.signedIn && !hasData {
            awaitingFirstData = true                 // new account: nothing built yet (the Worker answers 404 "not built yet")
            lastLoaded = Date()
        } catch {
            let text = Self.describe(error)
            self.error = hasData ? "Couldn't refresh (\(text)). Showing saved data." : text
        }
    }

    /// Publishes a new power.json only when its content changed (a same-content refresh must not redraw the Power tab).
    private func setPower(_ text: String) {
        guard powerSource?.json != text else { return }
        powerRev += 1
        powerSource = PowerSource(json: text, rev: powerRev)
    }

    /// B83: mark an activity "not mine" (reason "not_mine"), "ignore for power" ("exclude_metrics") or include it again (nil).
    /// The Worker rebuilds within a minute; the list drops a "not mine" ride right away and reloads shortly after.
    func markActivity(_ id: Int, reason: String?) async -> Bool {
        // base already ends in ".../app/" (the old "app/activity_exclude" gave ".../app/app/…", which the Worker does not route)
        guard let base = Self.effectiveBaseURL, let url = URL(string: base + "activity_exclude") else { return false }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        APIAccess.authorize(&request)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = ["id": id, "reason": reason ?? NSNull()]
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return false }
        request.httpBody = data
        guard let (_, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return false }
        if reason == "not_mine" { activities.removeAll { $0.id == id } }
        Task {
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            await self.refresh()
        }
        return true
    }

    /// The plan depends on today's date, so re-run the engine when the day changed.
    func refreshIfNeeded() async {
        if let lastLoaded, Date().timeIntervalSince(lastLoaded) < 10 * 60 {
            if coachDay != Fmt.isoDay(Date()) { await rebuildCoach() }
            return
        }
        await refresh()
    }

    // MARK: - Coach

    /// Engine sources for the workout export: the downloaded one first, then the bundled copy.
    var workoutEngineSources: [String] {
        [engineSource, CoachEngineRunner.bundledSource].compactMap { $0 }
    }

    /// coach.json plus this phone's Apple Health days and local feedback, built off the main thread
    /// (two JSON parse/serialise passes over an MB-sized file).
    private func engineInput(_ exported: String) async -> String {
        let local = HealthSync.shared.localDays
        let entries = FeedbackStore.shared.entries
        return await Task.detached(priority: .userInitiated) {
            FeedbackStore.inject(Self.injectHealth(exported, local: local), local: entries)
        }.value
    }

    func rebuildCoach() async {
        guard let exported = coachJSON else { return }
        let sp = Perf.begin("Rebuild coach")
        defer { Perf.end("Rebuild coach", sp) }
        // this phone's newest Apple Health days → readiness uses this morning's values
        let json = await engineInput(exported)
        let downloaded = engineSource
        let bundled = CoachEngineRunner.bundledSource
        let today = Fmt.isoDay(Date())
        let input = CoachInput(source: downloaded ?? bundled, json: json, today: today)
        if coach != nil, coachError == nil, input == lastCoachInput {
            coachDay = today
            return
        }
        do {
            guard let source = downloaded ?? bundled else { throw CoachEngineRunner.EngineError.noEngine }
            let model = try await CoachEngineRunner.runAsync(engineSource: source, coachJSON: json, today: today)
            coach = model
            if coachError != nil { coachError = nil }
            coachDay = today
            lastCoachInput = input
        } catch {
            // A broken download must never leave the user without a plan: retry with the bundled engine.
            if downloaded != nil, let bundled,
               let model = try? await CoachEngineRunner.runAsync(engineSource: bundled, coachJSON: json, today: today) {
                coach = model
                if coachError != nil { coachError = nil }
                coachDay = today
                lastCoachInput = input
            } else {
                coachError = error.localizedDescription
                lastCoachInput = nil
            }
        }
    }

    /// The days of one season week (Plan tab sheet), run on the same input as the Coach tab. nil = engine without `season`.
    func seasonWeek(monday: String) async -> SeasonWeekDetail? {
        guard let exported = coachJSON else { return nil }
        let json = await engineInput(exported)
        let sources = workoutEngineSources
        let today = Fmt.isoDay(Date())
        return await CoachEngineHost.shared.performValue {
            for source in sources {
                if let d = CoachEngineRunner.seasonWeek(engineSource: source, coachJSON: json, monday: monday, today: today) { return d }
            }
            return nil
        }
    }

    nonisolated static func injectHealth(_ json: String, local: [HealthMetric]) -> String {
        guard !local.isEmpty, let data = json.data(using: .utf8),
              var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return json }
        var byDate: [String: [String: Any]] = [:]
        for row in (obj["health"] as? [[String: Any]]) ?? [] {
            if let d = row["date"] as? String { byDate[d] = row }
        }
        for m in local {
            var row = byDate[m.date] ?? ["date": m.date]
            if let v = m.hrv_ms { row["hrv"] = v }
            if let v = m.resting_hr { row["rhr"] = v }
            if let v = m.sleep_hours { row["sleep"] = v }
            if let v = m.steps { row["steps"] = v }
            if let v = m.vo2max { row["vo2"] = v }
            if let v = m.weight_kg { row["weight"] = v }
            // overnight detail for the readiness (B10); same compact keys as coach.json
            if let v = m.hrv_night_ms { row["hrvn"] = v }
            if let v = m.hr_night_min { row["hrmin"] = v }
            if let v = m.sleep_core_min { row["core"] = v }
            if let v = m.sleep_deep_min { row["deep"] = v }
            if let v = m.sleep_rem_min { row["rem"] = v }
            if let v = m.sleep_awake_min { row["awake"] = v }
            if let v = m.resp_rate { row["resp"] = v }
            if let v = m.wrist_temp_c { row["temp"] = v }
            // daily scores (B58): wake-ups, bed / wake time, time in bed
            if let v = m.sleep_awakenings { row["wakes"] = v }
            if let v = m.sleep_onset_min { row["onset"] = v }
            if let v = m.sleep_wake_min { row["wake"] = v }
            if let v = m.sleep_inbed_min { row["inbed"] = v }
            if let v = m.hr_day_bpm { row["hrday"] = v }
            if let v = m.active_kcal { row["kcal"] = v }
            byDate[m.date] = row
        }
        obj["health"] = byDate.keys.sorted().compactMap { byDate[$0] }
        guard let out = try? JSONSerialization.data(withJSONObject: obj),
              let s = String(data: out, encoding: .utf8) else { return json }
        return s
    }

    // MARK: - Map tracks (loaded only when the Map tab is opened)

    /// Same pattern as refresh(): the work runs in its own task, so SwiftUI cancelling the calling `.task`
    /// (view re-render) only stops waiting and cannot abort the download halfway.
    func loadTracks(force: Bool = false) async {
        await Task { await self.performLoadTracks(force: force) }.value
    }

    private func performLoadTracks(force: Bool) async {
        tracksRequested = true
        if tracksLoading || (!force && !tracks.isEmpty) { return }
        trackState.loading = true
        trackState.error = nil
        defer { trackState.loading = false }
        let byId = Dictionary(activities.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        do {
            let data: Data
            if !force, let c = cached("tracks.json") {
                data = c
            } else {
                data = try await download("tracks.json")
            }
            let lines = try await Task.detached(priority: .userInitiated) { () throws -> [TrackLine] in
                let raw = try JSONDecoder().decode([String: String].self, from: data)
                return raw.compactMap { key, poly -> TrackLine? in
                    guard let id = Int(key), let a = byId[id] else { return nil }
                    let coords = decodePolyline(poly)
                    guard coords.count >= 2 else { return nil }
                    return TrackLine(id: id, name: a.name ?? "", sport: a.sport_type ?? "",
                                     date: a.date, distance: a.distance ?? 0, coords: coords)
                }
            }.value
            trackState.tracks = lines.sorted { ($0.date ?? .distantPast) > ($1.date ?? .distantPast) }
        } catch {
            trackState.error = Self.describe(error)
        }
    }

    // MARK: - Helpers

    /// Parse dates once (not on every redraw) and sort newest first.
    nonisolated private static func prepared(_ a: [Activity]) -> [Activity] {
        a.map { var x = $0; x.date = Fmt.localDate(x.start_date_local); return x }
         .sorted { ($0.start_date_local ?? "") > ($1.start_date_local ?? "") }
    }

    /// Sports ordered by how often they occur.
    var sportsByFrequency: [String] {
        var counts: [String: Int] = [:]
        for a in activities { if let s = a.sport_type { counts[s, default: 0] += 1 } }
        return counts.sorted { $0.value > $1.value }.map(\.key)
    }
}

/// Map tab state (see `DataStore.trackState`). TrackMapView observes it directly.
@MainActor
final class TrackState: ObservableObject {
    @Published var tracks: [TrackLine] = []
    @Published var loading = false
    @Published var error: String?
}

struct TrackLine: Identifiable {
    let id: Int
    let name: String
    let sport: String
    let date: Date?
    let distance: Double
    let coords: [CLLocationCoordinate2D]
}

// MARK: - Google encoded polyline decoder (precision 5)

func decodePolyline(_ encoded: String) -> [CLLocationCoordinate2D] {
    var coords: [CLLocationCoordinate2D] = []
    let bytes = Array(encoded.utf8)
    var idx = 0
    var lat = 0, lng = 0

    func next() -> Int? {
        var result = 0, shift = 0
        while idx < bytes.count {
            let b = Int(bytes[idx]) - 63
            idx += 1
            result |= (b & 0x1F) << shift
            shift += 5
            if b < 0x20 { return (result & 1) != 0 ? ~(result >> 1) : result >> 1 }
        }
        return nil
    }

    while idx < bytes.count {
        guard let dLat = next(), let dLng = next() else { break }
        lat += dLat
        lng += dLng
        coords.append(CLLocationCoordinate2D(latitude: Double(lat) / 1e5, longitude: Double(lng) / 1e5))
    }
    return coords
}

// MARK: - Source health (B11)

/// One stale-data warning for the Coach and Health tabs.
struct SourceWarning: Identifiable {
    let id: String
    let symbol: String
    let text: String
}

extension DataStore {
    /// Strava disconnected, no Strava sync succeeded in over 3 h, Apple Health data older than 2 days.
    var sourceWarnings: [SourceWarning] {
        guard let sync = summary?.sync else { return [] }
        var out: [SourceWarning] = []
        if let strava = sync.strava {
            if strava.deauthorized == true {
                out.append(SourceWarning(id: "strava", symbol: "link.badge.plus",
                                         text: "Strava is disconnected, so new rides are not syncing."))
            } else if strava.enabled == true,
                      Date().timeIntervalSince(Fmt.timestamp(strava.last_ok) ?? .distantPast) > 3 * 3600 {
                let when = Fmt.timestamp(strava.last_ok).map { Fmt.relative($0) } ?? "never"
                out.append(SourceWarning(id: "strava-stale", symbol: "clock.badge.exclamationmark",
                                         text: "No Strava sync has succeeded in over 3 hours (last one \(when))."))
            }
        }
        if let day = sync.apple_health?.last_day, let d = Fmt.localDate(day) {
            let days = Calendar.current.dateComponents([.day], from: d, to: Date()).day ?? 0
            if days > 2 {
                out.append(SourceWarning(id: "health", symbol: "heart.slash",
                                         text: "Apple Health data is from \(Fmt.shortDate(d)), more than 2 days ago."))
            }
        }
        return out
    }

    /// Settings, Data section: "synced 12 minutes ago" or "disconnected".
    var stravaSyncText: String {
        guard let strava = summary?.sync?.strava else {
            if let last = summary?.lastSyncDate { return "synced \(Fmt.relative(last))" }
            return "unknown"
        }
        if strava.deauthorized == true { return "disconnected" }
        guard let last = Fmt.timestamp(strava.last_ok) else { return "never synced" }
        return "synced \(Fmt.relative(last))"
    }

    /// Settings, Data section: "data until today" or "data until 25 Nov 2026".
    var appleHealthSyncText: String {
        if let day = summary?.sync?.apple_health?.last_day, let d = Fmt.localDate(day) {
            return Calendar.current.isDateInToday(d) ? "data until today" : "data until \(Fmt.shortDate(d))"
        }
        if summary?.sync != nil { return "no data" }
        if let until = summary?.health_until { return "data until \(until)" }
        return "unknown"
    }
}
