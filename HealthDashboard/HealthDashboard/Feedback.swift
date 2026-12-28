import Foundation
import SwiftUI
import CoreLocation

// MARK: - Feedback for the coach
//
// Available time, how you feel, illness, how a session felt and core sessions per week.
// Stored on the phone so the plan changes at once (the coach engine runs here), sent to
// feedback.php and published with the dashboard by the server. Entries with
// the same id replace each other (one per day / activity / setting); the newest wins.

enum FeedbackValue: Codable, Equatable {
    case number(Double), text(String)
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let d = try? c.decode(Double.self) { self = .number(d) } else { self = .text(try c.decode(String.self)) }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self { case .number(let d): try c.encode(d); case .text(let s): try c.encode(s) }
    }
    var int: Int? { if case .number(let d) = self { return Int(d) }; return nil }
    var string: String? { if case .text(let s) = self { return s }; return nil }
}

struct FeedbackEntry: Codable, Identifiable, Equatable {
    var id: String
    var type: String               // avail | pattern | feel | sick | well | rpe | core | lthr | hrmode | terms | focus | modules | sport | runpace | event | home_location
    var created: String
    var date: String? = nil
    var minutes: Int? = nil        // avail (absent = clear)
    var value: FeedbackValue? = nil
    var tags: [String]? = nil
    var activity: Int? = nil
    var days: [String: Int]? = nil // pattern: weekday 1…7 → minutes
    // event (races, B08): value = priority as well; delete = same id without priority / value
    var name: String? = nil
    var priority: String? = nil    // A | B | C
    var sport: String? = nil       // road | gravel | mtb | granfondo | tt | run | other
    var durationH: Double? = nil
    var distanceKm: Double? = nil
    var elevationM: Double? = nil
    var raceDistance: String? = nil // B85: 5k | 10k | hm | m (run, trail), sprint | olympic | 70.3 | full (triathlon), sprint | standard (duathlon)
    var notes: String? = nil
    // home_location (weather, B16): rounded to 2 decimals (about 1 km) before it is stored or sent; no coordinates = cleared
    var lat: Double? = nil
    var lon: Double? = nil
    // season plan inputs (B59): block {from, to, reason}, week_easy {monday}, long_day {weekday}, hours_week {monday?, hours},
    // move {from, to}, skip {date}. Delete = same id with "value": null (`removed`).
    var from: String? = nil
    var to: String? = nil
    var reason: String? = nil
    var monday: String? = nil
    var weekday: Int? = nil
    var hours: Double? = nil
    var text: String? = nil        // note (B75): free text ≤ 280 characters, context for the engine only
    var modules: [String: Bool]? = nil // Coach module overrides (B62): id → shown; reset = same id with "value": null
    var venue: [String: String]? = nil // indoor / outdoor per weekday (B82): "1"…"7" → auto | indoor | outdoor
    var strength: StrengthProfile? = nil // strength profile (B93): the whole profile; cleared = same id with "value": null
    /// Plan input deleted: sent as `"value": null` (the cleaners and the engine read that as delete); also kept locally.
    var removed: Bool? = nil

    enum CodingKeys: String, CodingKey {
        case id, type, created, date, minutes, value, tags, activity, days, name, priority, sport, notes, lat, lon
        case from, to, reason, monday, weekday, hours, removed, text, modules, venue, strength
        case durationH = "duration_h", distanceKm = "distance_km", elevationM = "elevation_m", raceDistance = "race_distance"
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id); try c.encode(type, forKey: .type); try c.encode(created, forKey: .created)
        try c.encodeIfPresent(date, forKey: .date); try c.encodeIfPresent(minutes, forKey: .minutes)
        if let value { try c.encode(value, forKey: .value) }
        else if removed == true { try c.encodeNil(forKey: .value) }                  // deleted plan input
        try c.encodeIfPresent(tags, forKey: .tags); try c.encodeIfPresent(activity, forKey: .activity)
        try c.encodeIfPresent(days, forKey: .days); try c.encodeIfPresent(name, forKey: .name)
        try c.encodeIfPresent(priority, forKey: .priority); try c.encodeIfPresent(sport, forKey: .sport)
        try c.encodeIfPresent(notes, forKey: .notes); try c.encodeIfPresent(lat, forKey: .lat)
        try c.encodeIfPresent(lon, forKey: .lon); try c.encodeIfPresent(durationH, forKey: .durationH)
        try c.encodeIfPresent(distanceKm, forKey: .distanceKm); try c.encodeIfPresent(elevationM, forKey: .elevationM)
        try c.encodeIfPresent(from, forKey: .from); try c.encodeIfPresent(to, forKey: .to)
        try c.encodeIfPresent(reason, forKey: .reason); try c.encodeIfPresent(monday, forKey: .monday)
        try c.encodeIfPresent(weekday, forKey: .weekday); try c.encodeIfPresent(hours, forKey: .hours)
        try c.encodeIfPresent(text, forKey: .text); try c.encodeIfPresent(modules, forKey: .modules)
        try c.encodeIfPresent(venue, forKey: .venue)
        try c.encodeIfPresent(strength, forKey: .strength)
        try c.encodeIfPresent(raceDistance, forKey: .raceDistance)
        if removed == true { try c.encode(true, forKey: .removed) }
    }

    /// An event that hasn't been deleted
    var isActiveEvent: Bool {
        guard type == "event", date != nil else { return false }
        return FeedbackStore.eventPriorities.contains(priority ?? value?.string ?? "")
    }
}

@MainActor
final class FeedbackStore: ObservableObject {
    static let shared = FeedbackStore()

    /// Entries made on this phone (kept until the published data contains them)
    @Published private(set) var entries: [FeedbackEntry] = []
    /// Entries already in the published dashboard data
    @Published private(set) var server: [FeedbackEntry] = []
    @Published private(set) var uploadError: String?
    private var pending: Set<String>
    private let defaults = UserDefaults.standard

    private init() {
        if let d = defaults.data(forKey: "feedbackEntries"), let e = try? JSONDecoder().decode([FeedbackEntry].self, from: d) {
            entries = e
        }
        pending = Set(defaults.stringArray(forKey: "feedbackPending") ?? [])
        defaults.set(effectiveTerms == "plain", forKey: Terms.key)
    }

    /// Sign-out / account deletion (B105): drop this account's feedback (the keys are already removed).
    func resetLocal() {
        entries = []
        server = []
        uploadError = nil
        pending = []
    }

    private var all: [FeedbackEntry] {
        var byId = Dictionary(server.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        for e in entries { byId[e.id] = e }
        return byId.values.sorted { $0.created < $1.created }
    }

    // MARK: Reading

    func availability(for date: String) -> Int? {
        all.last { $0.type == "avail" && $0.date == date }?.minutes
    }
    var pattern: [String: Int] { all.last { $0.type == "pattern" }?.days ?? [:] }
    var coreTarget: Int { all.last { $0.type == "core" }?.value?.int ?? 2 }
    func feel(on date: String) -> FeedbackEntry? { all.last { $0.type == "feel" && $0.date == date && $0.value != nil } }
    func rating(for activity: Int) -> Int? { all.last { $0.type == "rpe" && $0.activity == activity }?.value?.int }
    /// Threshold HR setting: nil = never set here (the published data decides), .some(nil) = Automatic
    var lthrSetting: Int?? {
        guard let e = all.last(where: { $0.type == "lthr" }) else { return nil }
        return .some(e.value?.int)
    }
    /// "auto" | "hr" | "power", nil = never set here
    var hrModeSetting: String? { all.last { $0.type == "hrmode" }?.value?.string }
    /// "expert" (default) | "plain" (B65: everyday words instead of TSS / CTL / ATL / TSB / ACWR / IF)
    var termsSetting: String { all.last { $0.type == "terms" }?.value?.string ?? "expert" }
    /// Terms in use: the athlete's own choice, else the focus default (plain for fitness and health), like the engine's _prefs
    var effectiveTerms: String {
        if let t = all.last(where: { $0.type == "terms" })?.value?.string, Self.termsModes.contains(t) { return t }
        return focusSetting == "performance" ? "expert" : "plain"
    }
    /// "performance" (default) | "fitness" | "health" (B62)
    var focusSetting: String {
        let v = all.last { $0.type == "focus" && Self.focusModes.contains($0.value?.string ?? "") }?.value?.string
        return v ?? "performance"
    }
    /// true once the athlete answered the focus question or picked a focus in Settings
    var focusChosen: Bool { all.contains { $0.type == "focus" } }
    /// Per-module overrides (B62): id → shown; empty = the preset
    var moduleOverrides: [String: Bool] {
        guard let e = all.last(where: { $0.type == "modules" }), e.removed != true else { return [:] }
        return e.modules ?? [:]
    }
    /// Home location for the weather forecast (B16): already rounded to 2 decimals. nil = weather is off.
    var homeLocation: (lat: Double, lon: Double)? {
        guard let e = all.last(where: { $0.type == "home_location" }), let la = e.lat, let lo = e.lon else { return nil }
        return (la, lo)
    }
    /// 2 decimals is about 1 km: precise enough for a forecast, too coarse to find a house.
    nonisolated static func roundedCoordinate(_ v: Double) -> Double {
        let r = (v * 100).rounded() / 100
        return r == 0 ? 0 : r
    }
    static let lthrRange = 120...210
    static let hrModes = ["auto", "hr", "power"]
    static let termsModes = ["expert", "plain"]
    static let focusModes = ["performance", "fitness", "health"]
    static let styleModes = ["balanced", "polarised", "sweetspot"]   // B80
    static let rhythmModes = ["auto", "2+1", "3+1"]                  // B81
    /// "balanced" (default) | "polarised" | "sweetspot" (B80)
    var styleSetting: String { all.last { $0.type == "style" && Self.styleModes.contains($0.value?.string ?? "") }?.value?.string ?? "balanced" }
    /// time-crunched mode on or off (B80; default off)
    var crunchSetting: Bool { all.last { $0.type == "crunch" && ["on", "off"].contains($0.value?.string ?? "") }?.value?.string == "on" }
    /// "auto" (default) | "2+1" | "3+1" (B81)
    var rhythmSetting: String { all.last { $0.type == "rhythm" && Self.rhythmModes.contains($0.value?.string ?? "") }?.value?.string ?? "auto" }
    /// Indoor / outdoor per weekday (B82): only the days set to indoor or outdoor ("1" = Monday); the rest is automatic
    static let venueModes = ["auto", "indoor", "outdoor"]
    var venueSetting: [String: String] {
        (all.last { $0.type == "venue" }?.venue ?? [:]).filter { Self.venueModes.contains($0.value) && $0.value != "auto" }
    }
    /// Strength profile (B93): nil = never set or cleared (the engine then plans the default bodyweight sessions)
    var strengthProfile: StrengthProfile? {
        guard let e = all.last(where: { $0.type == "strength" }), e.removed != true else { return nil }
        return e.strength
    }
    /// Races and events (B08): upcoming and the last 14 days, soonest first
    var events: [FeedbackEntry] {
        let cutoff = Fmt.isoDay(Calendar.current.date(byAdding: .day, value: -14, to: Date()) ?? Date())
        return all.filter { $0.isActiveEvent && ($0.date ?? "") >= cutoff }.sorted { ($0.date ?? "") < ($1.date ?? "") }
    }
    nonisolated static let eventPriorities = ["A", "B", "C"]
    static let eventSports: [(String, String)] = [("road", "Road race"), ("gravel", "Gravel"), ("granfondo", "Gran fondo"),
                                                  ("mtb", "MTB"), ("tt", "Time trial"), ("run", "Run"), ("trail", "Trail run"),
                                                  ("duathlon", "Duathlon"), ("triathlon", "Triathlon"), ("other", "Other")]
    /// Standard distances per race sport (B85): key and label, as `race_distance` in the engine. Sports without an entry have none.
    static let raceDistances: [String: [(String, String)]] = [
        "run": [("5k", "5 km"), ("10k", "10 km"), ("hm", "Half marathon"), ("m", "Marathon")],
        "trail": [("5k", "5 km"), ("10k", "10 km"), ("hm", "Half marathon"), ("m", "Marathon")],
        "triathlon": [("sprint", "Sprint"), ("olympic", "Olympic"), ("70.3", "70.3"), ("full", "Full distance")],
        "duathlon": [("sprint", "Sprint"), ("standard", "Standard")],
    ]
    static func raceDistanceLabel(sport: String?, key: String?) -> String? {
        guard let sport, let key else { return nil }
        return raceDistances[sport]?.first { $0.0 == key }?.1
    }
    static let sportModes = ["cycling", "running", "both"]
    static let runPaceRange = 150...600     // s/km, as the engine accepts
    /// "cycling" (default) | "running" | "both" (B85)
    var sportSetting: String { all.last { $0.type == "sport" && Self.sportModes.contains($0.value?.string ?? "") }?.value?.string ?? "cycling" }
    /// true once the athlete answered the sport question
    var sportChosen: Bool { all.contains { $0.type == "sport" } }
    /// Run threshold pace override in s/km: nil = never set here (the published data decides), .some(nil) = Automatic
    var runPaceSetting: Double?? {
        guard let e = all.last(where: { $0.type == "runpace" }) else { return nil }
        if case .number(let d)? = e.value { return .some(d) }
        return .some(nil)
    }

    // MARK: Writing (each call updates the plan right away and uploads in the background)

    func setAvailability(_ date: String, minutes: Int?, store: DataStore) async {
        await record(FeedbackEntry(id: "avail-\(date)", type: "avail", created: Self.now, date: date, minutes: minutes), store: store)
    }
    func setFeel(_ value: Int?, tags: [String] = [], date: String? = nil, store: DataStore) async {
        let d = date ?? Fmt.isoDay(Date())
        await record(FeedbackEntry(id: "feel-\(d)", type: "feel", created: Self.now, date: d,
                                   value: value.map { .number(Double($0)) }, tags: tags.isEmpty ? nil : tags), store: store)
    }
    func reportSick(_ severity: String, store: DataStore) async {
        await record(FeedbackEntry(id: "sick-\(UUID().uuidString.prefix(8))", type: "sick", created: Self.now,
                                   date: Fmt.isoDay(Date()), value: .text(severity)), store: store)
    }
    func reportWell(store: DataStore) async {
        await record(FeedbackEntry(id: "well-\(UUID().uuidString.prefix(8))", type: "well", created: Self.now,
                                   date: Fmt.isoDay(Date())), store: store)
    }
    func rate(activity: Int, date: String, value: Int?, store: DataStore) async {
        await record(FeedbackEntry(id: "rpe-\(activity)", type: "rpe", created: Self.now, date: date,
                                   value: value.map { .number(Double($0)) }, activity: activity), store: store)
    }
    /// Free-text note for the coach (B75); also the fallback when coach chat is off or unreachable.
    func saveNote(_ text: String, date: String? = nil, store: DataStore) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        await record(FeedbackEntry(id: "note-\(UUID().uuidString.prefix(8).lowercased())", type: "note", created: Self.now,
                                   date: date ?? Fmt.isoDay(Date()), text: String(t.prefix(280))), store: store)
    }
    func setCoreTarget(_ n: Int, store: DataStore) async {
        await record(FeedbackEntry(id: "core", type: "core", created: Self.now, value: .number(Double(n))), store: store)
    }
    /// Threshold HR in bpm (120–210), or nil for Automatic (clears a manual value, also on the server).
    func setLTHR(_ bpm: Int?, store: DataStore) async {
        if let b = bpm, !Self.lthrRange.contains(b) { return }
        await record(FeedbackEntry(id: "lthr", type: "lthr", created: Self.now, value: bpm.map { .number(Double($0)) }), store: store)
    }
    /// "auto" (from the data) | "hr" (always heart rate) | "power" (prefer power)
    func setHRMode(_ mode: String, store: DataStore) async {
        guard Self.hrModes.contains(mode) else { return }
        await record(FeedbackEntry(id: "hrmode", type: "hrmode", created: Self.now, value: .text(mode)), store: store)
    }
    /// "expert" | "plain": Settings > Show training terms. The engine words its texts from this entry; the app's own labels use Terms.t.
    func setTerms(_ mode: String, store: DataStore) async {
        guard Self.termsModes.contains(mode) else { return }
        UserDefaults.standard.set(mode == "plain", forKey: Terms.key)
        await record(FeedbackEntry(id: "terms", type: "terms", created: Self.now, value: .text(mode)), store: store)
    }
    /// Focus preset (B62): which Coach modules show and what the rings measure. Without an own terms choice it also sets the terms.
    func setFocus(_ focus: String, store: DataStore) async {
        guard Self.focusModes.contains(focus) else { return }
        await record(FeedbackEntry(id: "focus", type: "focus", created: Self.now, value: .text(focus)), store: store)
        UserDefaults.standard.set(effectiveTerms == "plain", forKey: Terms.key)
    }
    /// Sport mode (B85): cycling, running or both. The plan is rebuilt at once.
    func setSport(_ sport: String, store: DataStore) async {
        guard Self.sportModes.contains(sport) else { return }
        await record(FeedbackEntry(id: "sport", type: "sport", created: Self.now, value: .text(sport)), store: store)
    }
    /// Run threshold pace in s/km (150–600), or nil for Automatic (clears the override, also on the server).
    func setRunPace(_ secPerKm: Int?, store: DataStore) async {
        if let s = secPerKm, !Self.runPaceRange.contains(s) { return }
        await record(FeedbackEntry(id: "runpace", type: "runpace", created: Self.now,
                                   value: secPerKm.map { .number(Double($0)) }, removed: secPerKm == nil ? true : nil), store: store)
    }
    /// Training style (B80): which key sessions a week gets.
    func setStyle(_ style: String, store: DataStore) async {
        guard Self.styleModes.contains(style) else { return }
        await record(FeedbackEntry(id: "style", type: "style", created: Self.now, value: .text(style)), store: store)
    }
    /// Time-crunched mode (B80): fewer hours, more intensity, same safety rules.
    func setCrunch(_ on: Bool, store: DataStore) async {
        await record(FeedbackEntry(id: "crunch", type: "crunch", created: Self.now, value: .text(on ? "on" : "off")), store: store)
    }
    /// Recovery rhythm (B81): automatic, or a fixed 2+1 / 3+1.
    func setRhythm(_ rhythm: String, store: DataStore) async {
        guard Self.rhythmModes.contains(rhythm) else { return }
        await record(FeedbackEntry(id: "rhythm", type: "rhythm", created: Self.now, value: .text(rhythm)), store: store)
    }
    /// Indoor / outdoor for one weekday (1 = Monday); "auto" goes back to the history default. The entry always carries all seven days.
    func setVenue(weekday: Int, mode: String, store: DataStore) async {
        guard (1...7).contains(weekday), Self.venueModes.contains(mode) else { return }
        var cur = venueSetting
        if mode == "auto" { cur.removeValue(forKey: String(weekday)) } else { cur[String(weekday)] = mode }
        var e = FeedbackEntry(id: "venue", type: "venue", created: Self.now)
        e.venue = Dictionary(uniqueKeysWithValues: (1...7).map { (String($0), cur[String($0)] ?? "auto") })
        await record(e, store: store)
    }
    /// Strength profile (B93): one entry with the whole profile; nil clears it (back to the default sessions).
    func setStrength(_ p: StrengthProfile?, store: DataStore) async {
        var e = FeedbackEntry(id: "strength", type: "strength", created: Self.now)
        if let p { e.strength = p.cleaned } else { e.removed = true }
        await record(e, store: store)
    }
    /// "Customise Coach": overrides for single modules; an empty map (or reset) goes back to the preset.
    func setModuleOverrides(_ m: [String: Bool], store: DataStore) async {
        var e = FeedbackEntry(id: "modules", type: "modules", created: Self.now)
        if m.isEmpty { e.removed = true } else { e.modules = m }
        await record(e, store: store)
    }
    /// Weather location (B16). The position is rounded here, on the phone; only the rounded pair is stored and uploaded.
    func setHomeLocation(lat: Double, lon: Double, store: DataStore) async {
        guard abs(lat) <= 90, abs(lon) <= 180 else { return }
        await record(FeedbackEntry(id: "home_location", type: "home_location", created: Self.now,
                                   lat: Self.roundedCoordinate(lat), lon: Self.roundedCoordinate(lon)), store: store)
    }
    /// Turns the weather off: the same id without coordinates (the server then deletes the stored position).
    func clearHomeLocation(store: DataStore) async {
        await record(FeedbackEntry(id: "home_location", type: "home_location", created: Self.now), store: store)
    }
    func setPattern(_ days: [String: Int], store: DataStore) async {
        await record(FeedbackEntry(id: "pattern", type: "pattern", created: Self.now, days: days), store: store)
    }
    /// Adds a race (id nil) or replaces one (same id).
    func saveEvent(id: String?, date: String, name: String, priority: String, sport: String, durationH: Double?,
                   distanceKm: Double?, elevationM: Double?, notes: String?, raceDistance: String? = nil, store: DataStore) async {
        guard Self.eventPriorities.contains(priority) else { return }
        let eid = id ?? "event-\(UUID().uuidString.prefix(8).lowercased())"
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let n = notes?.trimmingCharacters(in: .whitespacesAndNewlines)
        await record(FeedbackEntry(id: eid, type: "event", created: Self.now, date: date, value: .text(priority),
                                   name: trimmed.isEmpty ? nil : String(trimmed.prefix(80)), priority: priority, sport: sport,
                                   durationH: durationH, distanceKm: distanceKm, elevationM: elevationM, raceDistance: raceDistance,
                                   notes: (n?.isEmpty ?? true) ? nil : String(n!.prefix(500))), store: store)
    }
    /// Deletes a race: the same id without a priority (the server stores it as value null).
    func deleteEvent(_ e: FeedbackEntry, store: DataStore) async {
        await record(FeedbackEntry(id: e.id, type: "event", created: Self.now, date: e.date), store: store)
    }

    // MARK: Season plan inputs (B59). One id per entry; delete = the same id without a value (sent as null).

    /// Time off: id nil adds a block, an existing id replaces it. 1–60 days.
    func saveBlock(id: String?, from: String, to: String, reason: String, store: DataStore) async {
        guard from <= to else { return }
        let bid = id ?? "block-\(UUID().uuidString.prefix(8).lowercased())"
        await record(FeedbackEntry(id: bid, type: "block", created: Self.now, date: to, from: from, to: to,
                                   reason: ["holiday", "travel", "illness", "other"].contains(reason) ? reason : "other"), store: store)
    }
    func deleteBlock(id: String, store: DataStore) async {
        await record(FeedbackEntry(id: id, type: "block", created: Self.now, removed: true), store: store)
    }
    func setWeekEasy(monday: String, on: Bool, store: DataStore) async {
        let id = "easy-\(monday)"
        await record(on ? FeedbackEntry(id: id, type: "week_easy", created: Self.now, date: monday, monday: monday)
                        : FeedbackEntry(id: id, type: "week_easy", created: Self.now, removed: true), store: store)
    }
    /// Weekday 1 (Mon) … 7 (Sun); nil = automatic.
    func setLongDay(_ weekday: Int?, store: DataStore) async {
        if let w = weekday, (1...7).contains(w) {
            await record(FeedbackEntry(id: "long_day", type: "long_day", created: Self.now, weekday: w), store: store)
        } else {
            await record(FeedbackEntry(id: "long_day", type: "long_day", created: Self.now, removed: true), store: store)
        }
    }
    /// Hours per week: monday nil = the default. hours nil = back to automatic. Quarter hours, 0–40.
    func setHours(monday: String?, hours: Double?, store: DataStore) async {
        let id = monday.map { "hours-\($0)" } ?? "hours-default"
        guard let h = hours else {
            await record(FeedbackEntry(id: id, type: "hours_week", created: Self.now, date: monday, removed: true), store: store)
            return
        }
        let q = (min(40, max(0, h)) * 4).rounded() / 4
        await record(FeedbackEntry(id: id, type: "hours_week", created: Self.now, date: monday, monday: monday, hours: q), store: store)
    }
    func moveSession(from: String, to: String, store: DataStore) async {
        guard from != to else { return }
        await record(FeedbackEntry(id: "move-\(from)", type: "move", created: Self.now, date: max(from, to), from: from, to: to), store: store)
    }
    func clearMove(id: String, store: DataStore) async {
        await record(FeedbackEntry(id: id, type: "move", created: Self.now, removed: true), store: store)
    }
    func setSkip(date: String, on: Bool, store: DataStore) async {
        let id = "skip-\(date)"
        await record(on ? FeedbackEntry(id: id, type: "skip", created: Self.now, date: date)
                        : FeedbackEntry(id: id, type: "skip", created: Self.now, date: date, removed: true), store: store)
    }

    /// Applies the entries of a confirmed free-text check-in (B22) through the normal setters.
    /// `activity` is the session an rpe item refers to (newest key session without a rating).
    func apply(_ items: [CheckInItem], rate activity: CoachActivity?, store: DataStore) async {
        for item in items {
            switch item.kind {
            case .unavailable(let d): await setAvailability(d, minutes: 0, store: store)
            case .limited(let d, let m): await setAvailability(d, minutes: m, store: store)
            case .feel(let d, let v, let tags): await setFeel(v, tags: tags, date: d, store: store)
            case .sick(let s): await reportSick(s, store: store)
            case .well: await reportWell(store: store)
            case .rpe(let v):
                if let a = activity { await rate(activity: a.id, date: a.date, value: v, store: store) }
            }
        }
    }

    private func record(_ e: FeedbackEntry, store: DataStore) async {
        entries.removeAll { $0.id == e.id }
        entries.append(e)
        pending.insert(e.id)
        save()
        await store.rebuildCoach()
        await flush()
    }

    /// Sends entries that haven't reached the server yet (also called on every app open).
    func flush() async {
        let send = entries.filter { pending.contains($0.id) }
        guard !send.isEmpty, let body = try? JSONEncoder().encode(["entries": send]) else { return }
        do {
            _ = try await HealthSync.shared.post("feedback.php", body: body)
            pending.subtract(send.map(\.id))
            uploadError = nil
            save()
        } catch {
            uploadError = "Feedback saved on this phone; it reaches the website once the upload works (\(error.localizedDescription))."
        }
    }

    /// The published coach data arrived: forget local copies the server already has.
    func serverDidPublish(_ coachJSON: String?) {
        guard let data = coachJSON?.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let fb = obj["feedback"], let fbData = try? JSONSerialization.data(withJSONObject: fb),
              let list = try? JSONDecoder().decode([FeedbackEntry].self, from: fbData) else { return }
        server = list
        defaults.set(effectiveTerms == "plain", forKey: Terms.key)   // B65: a choice made on another device
        let published = Dictionary(list.map { ($0.id, $0.created) }, uniquingKeysWith: { _, b in b })
        entries.removeAll { published[$0.id] == $0.created && !pending.contains($0.id) }
        save()
    }

    /// Adds this phone's entries to the coach input (same id → the phone's newer entry wins).
    nonisolated static func inject(_ json: String, local: [FeedbackEntry]) -> String {
        guard !local.isEmpty, let data = json.data(using: .utf8),
              var obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let localData = try? JSONEncoder().encode(local),
              let localObjs = (try? JSONSerialization.jsonObject(with: localData)) as? [[String: Any]] else { return json }
        var list = (obj["feedback"] as? [[String: Any]]) ?? []
        let ids = Set(local.map(\.id))
        list.removeAll { ($0["id"] as? String).map(ids.contains) ?? false }
        list.append(contentsOf: localObjs)
        obj["feedback"] = list
        guard let out = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: out, encoding: .utf8) else { return json }
        return s
    }

    private func save() {
        if let d = try? JSONEncoder().encode(entries) { defaults.set(d, forKey: "feedbackEntries") }
        defaults.set(Array(pending), forKey: "feedbackPending")
    }

    private static var now: String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: Date())
    }
}

// MARK: - "Feeling?" row inside the Today card

/// One compact row: how do you feel today. After an answer it collapses into "Feeling: Good ✓" (tap Change to redo it).
/// "Sick" and the free-text check-in sit behind the ellipsis menu. How a ride felt (RPE) is asked on the ride itself: see `RPEPrompt`.
struct FeelRow: View {
    let model: CoachModel
    var onTellCoach: () -> Void = {}
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var askSick = false
    @State private var changing = false

    private static let feels: [(Int, String)] = [(2, "Worse"), (3, "OK"), (4, "Good"), (5, "Great")]
    private static let tags: [(String, String)] = [("legs", "Heavy legs"), ("stress", "Stressed"), ("sleep", "Slept badly"), ("sore", "Sore")]

    private var today: String { Fmt.isoDay(Date()) }
    private var state: CoachFeedbackState? { model.plan.feedback }
    private var current: FeedbackEntry? { fb.feel(on: today) }
    private var currentValue: Int? { current?.value?.int }
    private var currentTags: [String] { current?.tags ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let sick = state?.sick {
                sickRow(sick)
            } else {
                if state?.illToday == "return" {
                    Text("Back from illness").font(.caption).foregroundStyle(.secondary)
                }
                if let v = currentValue, !changing {
                    answeredRow(v)
                } else {
                    askRow
                }
                if let v = currentValue, v <= 3 {
                    FlowLayout(spacing: 6) {
                        ForEach(Self.tags, id: \.0) { t in
                            let key = t.0
                            chip(t.1, on: currentTags.contains(key)) {
                                var set = Set(currentTags)
                                if set.contains(key) { set.remove(key) } else { set.insert(key) }
                                Task { await fb.setFeel(v, tags: Array(set).sorted(), store: store) }
                            }
                        }
                    }
                }
            }
            if let err = fb.uploadError {
                Text(err).font(.caption2).foregroundStyle(.secondary)
            }
        }
        .confirmationDialog("Where are your symptoms?", isPresented: $askSick, titleVisibility: .visible) {
            Button("Above the neck: runny nose, sore throat") { Task { await fb.reportSick("neck", store: store) } }
            Button("Fever, chest or body aches") { Task { await fb.reportSick("body", store: store) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Above the neck: easy riding at most. Fever or below the neck: full rest. Tap \"I'm well again\" when you're better and the coach eases you back in.")
        }
    }

    // MARK: States

    private var askRow: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 8) {
                    HStack { question; Spacer(minLength: 0); moreMenu }
                    FlowLayout(spacing: 6) { feelChips }
                }
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 6) {
                        question
                        Spacer(minLength: 4)
                        feelChips.fixedSize()
                        moreMenu
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        HStack { question; Spacer(minLength: 0); moreMenu }
                        HStack(spacing: 6) { feelChips }
                    }
                }
            }
        }
    }

    private var question: some View {
        Text("Feeling?").font(.subheadline.weight(.semibold))
    }

    private var feelChips: some View {
        ForEach(Self.feels, id: \.0) { f in
            let v = f.0
            chip(f.1, on: currentValue == v) {
                changing = false
                Task { await fb.setFeel(currentValue == v ? nil : v, tags: currentValue == v ? [] : currentTags, store: store) }
            }
        }
    }

    private func answeredRow(_ v: Int) -> some View {
        let name = Self.feels.first { $0.0 == v }?.1 ?? "Noted"
        return HStack(spacing: 8) {
            Label("Feeling: \(name)", systemImage: "checkmark.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.levelText("g"))
            Spacer(minLength: 4)
            Button("Change") { changing = true }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Palette.tintText)
                .frame(minHeight: 44)
            moreMenu
        }
        .accessibilityElement(children: .contain)
    }

    private func sickRow(_ sick: CoachFeedbackState.Sick) -> some View {
        HStack(alignment: .top, spacing: 10) {
            IllustrationView(kind: .sick, caption: "", size: 40)   // V7
            VStack(alignment: .leading, spacing: 2) {
                Text("Sick since \(sick.sinceLabel)").font(.subheadline.weight(.semibold))
                Text(sick.severity == "body" ? "Fever or below the neck: full rest." : "Above the neck: easy riding at most.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Button("I'm well again") { Task { await fb.reportWell(store: store) } }
                .buttonStyle(.bordered).tint(Palette.tint).controlSize(.small)   // B86: the card has one filled button
        }
    }

    private var moreMenu: some View {
        Menu {
            Button { askSick = true } label: { Label("I'm sick", systemImage: "facemask") }
            Button { onTellCoach() } label: { Label("Tell your coach…", systemImage: "text.bubble") }
        } label: {
            Image(systemName: "ellipsis.circle")
                .font(.title3)
                .foregroundStyle(Palette.tintText)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("More check-in options")
    }

    private func chip(_ label: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.footnote.weight(.semibold))
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .frame(minHeight: 32)
                .foregroundStyle(on ? Palette.onTint : Color.primary)
                .background(on ? Palette.tint : Color(.tertiarySystemFill), in: RoundedRectangle.chip)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: on)
    }
}

// MARK: - How did a session feel? (RPE): key sessions and every run of 20 min or more (B117)

struct RPEPrompt: View {
    let activity: Int
    let date: String
    /// A run (`askFeel`): the answer also counts for its label and for the estimated run threshold.
    let isRun: Bool
    var onTell: (() -> Void)? = nil
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    private static let rpe: [(Int, String)] = [(1, "Easy"), (2, "Moderate"), (3, "Hard"), (4, "Very hard"), (5, "Couldn't finish")]

    init(activity: CoachActivity) {
        self.init(activity: activity.id, date: activity.date, isRun: activity.askFeel == true)
    }
    init(activity: Int, date: String, isRun: Bool, onTell: (() -> Void)? = nil) {
        self.activity = activity
        self.date = date
        self.isRun = isRun
        self.onTell = onTell
    }

    /// Sessions that can be rated: key sessions, and runs of 20 min or more in every sport mode.
    static func canRate(_ a: CoachActivity) -> Bool { (a.key || a.askFeel == true) && !a.isCommute }

    /// A session of the last 3 days that can be rated and has no rating yet.
    @MainActor
    static func isDue(_ a: CoachActivity, fb: FeedbackStore) -> Bool {
        let cutoff = Fmt.isoDay(Calendar.current.date(byAdding: .day, value: -3, to: Date()) ?? Date())
        return canRate(a) && a.date >= cutoff && fb.rating(for: a.id) == nil
    }

    private var rating: Int? { fb.rating(for: activity) }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Group {
                if isRun {
                    if rating == nil { Text("How did the run feel?") } else { Text("How the run felt") }
                } else {
                    if rating == nil { Text("How did it feel?") } else { Text("How it felt") }
                }
            }
            .font(.subheadline.weight(.semibold))
            FlowLayout(spacing: 6) {
                ForEach(Self.rpe, id: \.0) { r in
                    let on = rating == r.0
                    Button {
                        Task { await fb.rate(activity: activity, date: date, value: on ? nil : r.0, store: store) }
                    } label: {
                        Text(LocalizedStringKey(r.1))
                            .font(.footnote.weight(.semibold))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .frame(minHeight: 32)
                            .foregroundStyle(on ? Palette.onTint : Color.primary)
                            .background(on ? Palette.tint : Color(.tertiarySystemFill), in: RoundedRectangle.chip)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .sensoryFeedback(.selection, trigger: on)
                }
            }
            if let onTell {
                Button("Tell your coach\u{2026}") { onTell() }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.tintText)
                    .frame(minHeight: 32)
            }
            Group {
                if isRun { Text("Helps to judge this run. Several answers can adjust an estimated run threshold.") }
                else { Text("Adjusts the targets of your next session of this kind.") }
            }
            .font(.caption2).foregroundStyle(.secondary)
        }
    }
}

// MARK: - Free-text check-in (the "Tell your coach" sheet)

/// Free text ("no time Friday, knee sore"), read on the phone and confirmed before anything changes (B22).
/// The quick feel row is in the Today card; how a ride felt is asked on the ride (`RPEPrompt`); what the answers changed
/// is listed in the week sheet.
struct CheckInCard: View {
    let model: CoachModel
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @State private var note = ""
    @State private var lastNote = ""
    @State private var thinking = false
    @State private var proposal: CheckInProposal?
    @FocusState private var noteFocused: Bool

    /// Newest key session of the last 3 days without a rating (the free text may carry one)
    private var toRate: CoachActivity? {
        let cutoff = Fmt.isoDay(Calendar.current.date(byAdding: .day, value: -3, to: Date()) ?? Date())
        return model.activityWeeks.flatMap(\.acts)
            .filter { $0.key && $0.date >= cutoff && fb.rating(for: $0.id) == nil }
            .max { $0.date < $1.date }
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                noteField
                if let err = fb.uploadError {
                    Text(err).font(.caption2).foregroundColor(.secondary)
                }
            }
        }
        .sheet(item: $proposal) { p in
            CheckInConfirmSheet(proposal: p, onEdit: {
                note = lastNote
                noteFocused = true
            }, onConfirm: { items in
                let activity = toRate
                note = ""
                Task { await fb.apply(items, rate: activity, store: store) }
            })
        }
    }

    // MARK: Free-text check-in (B22)

    private var noteField: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .bottom, spacing: 8) {
                TextField("Tell your coach…", text: $note, axis: .vertical)
                    .lineLimit(1...3)
                    .focused($noteFocused)
                    .submitLabel(.send)
                    .onSubmit { sendNote() }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                Button { sendNote() } label: {
                    if thinking {
                        ProgressView().frame(width: 30, height: 30)
                    } else {
                        Image(systemName: "arrow.up.circle.fill").font(.title).foregroundStyle(Palette.training)
                    }
                }
                .buttonStyle(.plain)
                .disabled(thinking || note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityLabel("Send to coach")
            }
            Text("For example \"no time Friday, knee sore\". Read on this phone only; you confirm before anything changes.")
                .font(.caption2).foregroundColor(.secondary)
        }
    }

    private func sendNote() {
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !thinking else { return }
        thinking = true
        noteFocused = false
        lastNote = text
        let canRate = toRate != nil
        Task {
            let p = await CheckInInterpreter.interpret(text, canRate: canRate)
            thinking = false
            proposal = p
        }
    }
}

// MARK: - Confirmation sheet for the free-text check-in (B22)

struct CheckInConfirmSheet: View {
    @State private var proposal: CheckInProposal
    let onEdit: () -> Void
    let onConfirm: ([CheckInItem]) -> Void
    @Environment(\.dismiss) private var dismiss

    init(proposal: CheckInProposal, onEdit: @escaping () -> Void, onConfirm: @escaping ([CheckInItem]) -> Void) {
        _proposal = State(initialValue: proposal)
        self.onEdit = onEdit
        self.onConfirm = onConfirm
    }

    private func icon(_ item: CheckInItem) -> String {
        switch item.kind {
        case .unavailable, .limited: return "clock.badge.xmark"
        case .feel: return "heart.text.square"
        case .sick: return "facemask"
        case .well: return "checkmark.circle"
        case .rpe: return "gauge.with.dots.needle.50percent"
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if proposal.items.isEmpty {
                    Section {
                        Text("I couldn't pick out anything I can use from that, so nothing was changed.")
                        Text("Try something like \"no time Friday, knee sore\", or use the normal buttons on the Coach tab: how you feel, Sick, and the time on each day.")
                            .font(.footnote).foregroundColor(.secondary)
                    }
                } else {
                    Section("I understood") {
                        ForEach(proposal.items) { item in
                            HStack(spacing: 10) {
                                Image(systemName: icon(item)).foregroundStyle(Palette.training).frame(width: 24)
                                Text(proposal.label(item))
                                Spacer()
                                Button {
                                    proposal.items.removeAll { $0.id == item.id }
                                } label: {
                                    Image(systemName: "xmark.circle.fill").foregroundColor(.secondary)
                                }
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Remove")
                            }
                        }
                    }
                }
                if !proposal.notes.isEmpty {
                    Section { ForEach(proposal.notes, id: \.self) { Text($0).font(.footnote).foregroundColor(.secondary) } }
                }
                Section {
                    EmptyView()
                } footer: {
                    Text(proposal.source == .deviceModel
                         ? "Understood by the on-device model. Your text stays on this phone; only the entries you confirm are saved and uploaded."
                         : "Understood by simple rules on this phone. Your text stays here; only the entries you confirm are saved and uploaded.")
                }
            }
            .navigationTitle("Check-in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .safeAreaInset(edge: .bottom) {
                HStack(spacing: 12) {
                    Button("Edit") { dismiss(); onEdit() }
                        .floatingButtonStyle()
                    if !proposal.items.isEmpty {
                        Button("Confirm") { let items = proposal.items; dismiss(); onConfirm(items) }
                            .floatingButtonStyle(prominent: true)
                    }
                }
                .controlSize(.large)
                .frame(maxWidth: .infinity)
                .padding()
                .floatingBarBackground()
            }
        }
        .presentationDetents([.medium, .large])
    }
}

// MARK: - Time available on a day (menu on the day card)

struct DayTimeMenu: View {
    let day: CoachPlanDay
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    private static let options = [30, 45, 60, 90, 120, 180]

    var body: some View {
        Menu {
            Button { set(0) } label: { Label("No time this day", systemImage: "xmark.circle") }
            ForEach(Self.options, id: \.self) { m in
                Button { set(m) } label: { Text("Only \(m >= 60 && m % 60 == 0 ? "\(m / 60) h" : "\(m) min")") }
            }
            if fb.availability(for: day.date) != nil {
                Divider()
                Button(role: .destructive) { set(nil) } label: { Label("Reset to usual", systemImage: "arrow.uturn.backward") }
            }
        } label: {
            Label(label, systemImage: "clock.badge")
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(day.cap != nil ? Palette.levelFill("a") : Color(.tertiarySystemFill), in: RoundedRectangle.tag)
        }
        .accessibilityLabel("Time available on \(day.label)")
    }

    private var label: String {
        guard let c = day.cap else { return "Time" }
        return c == 0 ? "No time" : "\(c) min"
    }

    private func set(_ m: Int?) { Task { await fb.setAvailability(day.date, minutes: m, store: store) } }
}

// MARK: - Settings: usual week and core

struct TrainingSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    private static let names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    private static let choices: [Int] = [-1, 0, 30, 45, 60, 90, 120, 180, 240]

    var body: some View {
        Section {
            ForEach(1...7, id: \.self) { wd in
                Picker(Self.names[wd - 1], selection: Binding(
                    get: { fb.pattern[String(wd)] ?? -1 },
                    set: { v in
                        var p = fb.pattern
                        if v < 0 { p.removeValue(forKey: String(wd)) } else { p[String(wd)] = v }
                        Task { await fb.setPattern(p, store: store) }
                    })) {
                    ForEach(Self.choices, id: \.self) { m in
                        Text(m < 0 ? "Any time" : m == 0 ? "No training" : m % 60 == 0 ? "up to \(m / 60) h" : "up to \(m) min").tag(m)
                    }
                }
            }
        } header: {
            Text("Training week")
        } footer: {
            Text("Your usual time per day. The coach plans around it; single days can be changed on the Coach tab. Core sessions (20 min) are placed at least 48 h apart, preferably on easy days.")
        }
    }
}

// MARK: - Settings: training style and recovery rhythm (B80, B81)

struct TrainingStyleSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    var body: some View {
        Section {
            Picker("Training style", selection: Binding(
                get: { fb.styleSetting },
                set: { v in Task { await fb.setStyle(v, store: store) } })) {
                Text("Balanced").tag("balanced")
                Text("Polarised").tag("polarised")
                Text("Sweet spot").tag("sweetspot")
            }
            Toggle("Time-crunched", isOn: Binding(
                get: { fb.crunchSetting },
                set: { v in Task { await fb.setCrunch(v, store: store) } }))
            Picker("Recovery rhythm", selection: Binding(
                get: { fb.rhythmSetting },
                set: { v in Task { await fb.setRhythm(v, store: store) } })) {
                Text("Auto").tag("auto")
                Text("2+1").tag("2+1")
                Text("3+1").tag("3+1")
            }
        } header: {
            Text("Training style")
        } footer: {
            Text([store.coach?.week?.crunchNote,
                  store.coach?.week?.rhythm?.text.map { String(localized: "Rhythm") + " " + $0 },
                  String(localized: "Polarised: hard key sessions, everything else easy. Sweet spot: more sweet spot, fewer VO2max. Time-crunched: shorter rides, more intensity.")]
                .compactMap { $0 }.joined(separator: " "))
        }
    }
}

// MARK: - Settings: indoor or outdoor per weekday (B82)

/// Seven small menus, one per weekday: Auto (from your last 8 weeks of rides), Indoor or Outdoor.
struct VenueSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    private let names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    private func symbol(_ mode: String) -> String { mode == "indoor" ? "house" : mode == "outdoor" ? "sun.max" : "wand.and.stars" }

    var body: some View {
        let set = fb.venueSetting
        let auto = store.coach?.week?.venue?.days?.filter { $0.setting == "auto" } ?? []
        Section {
            HStack(spacing: 0) {
                ForEach(1...7, id: \.self) { wd in
                    let mode = set[String(wd)] ?? "auto"
                    VStack(spacing: 4) {
                        Text(LocalizedStringKey(names[wd - 1])).font(.caption2).foregroundStyle(.secondary)
                        Menu {
                            Picker("Indoor or outdoor", selection: Binding(
                                get: { mode },
                                set: { v in Task { await fb.setVenue(weekday: wd, mode: v, store: store) } })) {
                                Label("Auto", systemImage: "wand.and.stars").tag("auto")
                                Label("Indoor", systemImage: "house").tag("indoor")
                                Label("Outdoor", systemImage: "sun.max").tag("outdoor")
                            }
                        } label: {
                            Image(systemName: symbol(mode)).frame(width: 36, height: 32)
                        }
                        .accessibilityLabel(Text(LocalizedStringKey(names[wd - 1])))
                        .accessibilityValue(Text(LocalizedStringKey(mode == "indoor" ? "Indoor" : mode == "outdoor" ? "Outdoor" : "Auto")))
                    }
                    .frame(maxWidth: .infinity)
                }
            }
        } header: {
            Text("Indoor or outdoor")
        } footer: {
            Text(auto.isEmpty ? String(localized: "Auto uses your last 8 weeks of rides. Indoor sessions get ERG files and exact intervals, outdoor ones wider ranges and FIT files.")
                              : auto.compactMap { $0.text }.joined(separator: ". "))
        }
    }
}

// MARK: - Settings: training terms (Coach page)

struct TrainingTermsSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    var body: some View {
        Section {
            Picker("Show training terms", selection: Binding(
                get: { fb.effectiveTerms },
                set: { m in Task { await fb.setTerms(m, store: store) } })) {
                Text("Expert").tag("expert")
                Text("Plain").tag("plain")
            }
            .pickerStyle(.segmented)
        } header: {
            Text("Training terms")
        } footer: {
            Text("Swaps TSS, fitness (CTL), fatigue (ATL) and form (TSB) for everyday words; only the words change.")
        }
    }
}

// MARK: - Settings: sport (B85, B17)

enum SportCopy {
    /// One line per sport mode; the engine only sends key and label, so the sentences live here (and in the string catalog).
    static func text(_ key: String) -> String {
        switch key {
        case "running": return String(localized: "Run-only weeks with pace and heart-rate targets.")
        case "both": return String(localized: "Bike and run in one plan with one combined load budget.")
        default: return String(localized: "The plan as before: rides, power and FTP.")
        }
    }
    static func label(_ key: String) -> String {
        switch key {
        case "running": return String(localized: "Running")
        case "both": return String(localized: "Bike and run")
        default: return String(localized: "Cycling")
        }
    }
    /// The options of the model, else the three fixed ones (older engine: the choice is stored and takes effect with the next engine)
    static func options(_ coach: CoachModel?) -> [String] {
        (coach?.sportOptions?.map(\.key) ?? FeedbackStore.sportModes).filter { FeedbackStore.sportModes.contains($0) }
    }
    static func symbol(_ kind: String?) -> String? {
        switch kind {
        case "run": return "figure.run"
        case "multi": return "figure.run.circle"
        case "bike": return "bicycle"
        default: return nil
        }
    }
    static func word(_ kind: String?) -> String {
        switch kind {
        case "run": return String(localized: "Run")
        case "multi": return String(localized: "Bike and run")
        default: return String(localized: "Ride")
        }
    }
}

/// The sport choices as radio rows: used in Settings → Training and under the focus question.
struct SportChoiceList: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    var showText = true

    var body: some View {
        ForEach(SportCopy.options(store.coach), id: \.self) { key in
            let on = fb.sportSetting == key
            Button { Task { await fb.setSport(key, store: store) } } label: {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                        .foregroundStyle(on ? Palette.tint : Color.secondary)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(SportCopy.label(key)).foregroundStyle(.primary)
                        if showText { Text(SportCopy.text(key)).font(.footnote).foregroundStyle(.secondary) }
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        }
    }
}

struct SportSettingsSection: View {
    @EnvironmentObject var store: DataStore

    var body: some View {
        Section {
            SportChoiceList()
        } header: {
            Text("Sport")
        } footer: {
            Text(store.coach?.sportLayout?.note ?? String(localized: "Thresholds, zones, load and sessions are kept per sport. Changes apply to the plan at once."))
        }
    }
}

/// Run threshold pace next to FTP: Automatic (best efforts, then heart rate) or a manual pace in 5 s steps.
struct RunPaceSettingRows: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @State private var draft: Int?

    private var run: CoachThresholds.Run? { store.coach?.thresholds?.run }
    /// Manual pace in effect: the phone's setting, else a manual value in the published data
    private var manual: Int? {
        if let s = fb.runPaceSetting { return s.map { Int($0) } }
        return run?.paceOverride.map { Int($0) }
    }
    private func text(_ s: Int) -> String { RunFmt.pace(Double(s)) + " /km" }

    var body: some View {
        if run != nil {
            Toggle("Automatic run pace", isOn: Binding(
                get: { manual == nil },
                set: { on in
                    let v: Int? = on ? nil : (draft ?? run?.pace.map { Int($0) } ?? 300)
                    Task { await fb.setRunPace(v.map { min(max($0, FeedbackStore.runPaceRange.lowerBound), FeedbackStore.runPaceRange.upperBound) }, store: store) }
                }))
            if let m = manual {
                Stepper(value: Binding(get: { draft ?? m }, set: { draft = $0 }), in: FeedbackStore.runPaceRange, step: 5) {
                    LabeledContent("Run threshold pace", value: text(draft ?? m))
                }
                .accessibilityValue(text(draft ?? m))
                if let d = draft, d != m {
                    Button("Use \(text(d))") { Task { await fb.setRunPace(d, store: store); draft = nil } }
                }
            } else {
                LabeledContent("Run threshold pace", value: run?.paceText ?? String(localized: "not known yet"))
                if let src = run?.paceSource {
                    Text(src.prefix(1).uppercased() + src.dropFirst()).font(.footnote).foregroundColor(.secondary)
                }
            }
        }
    }
}

/// Section footer with a short text and an optional "Learn more" disclosure for the long version.
struct FooterNote: View {
    let short: String
    let more: String
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(expanded ? short + " " + more : short)
            Button(expanded ? "Show less" : "Learn more") { withAnimation { expanded.toggle() } }
                .font(.footnote)
        }
    }
}

// MARK: - Settings: threshold HR and power / heart-rate mode

struct HeartRateSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @State private var draft: Int?

    private static let modeLabels: [(String, String)] = [("auto", "Automatic"), ("hr", "Always heart rate"), ("power", "Prefer power")]
    private static let methods = ["power-calibrated": "calibrated from power", "hr-estimate": "estimated from heart rate",
                                  "default": "89% of max HR", "override": "set manually"]

    private var coach: CoachModel? { store.coach }
    /// Manual threshold HR in effect: the phone's setting, else a manual value in the published data.
    private var manual: Int? {
        if let s = fb.lthrSetting { return s }
        return coach?.lthrMethod == "override" ? coach?.lthr : nil
    }
    private var autoText: String {
        guard let v = coach?.lthrAuto else { return "not known yet" }
        let how = coach?.lthrAutoMethod.flatMap { Self.methods[$0] }
        return how.map { "\(v) bpm · \($0)" } ?? "\(v) bpm"
    }
    private var mode: String { fb.hrModeSetting ?? coach?.modePref ?? "auto" }

    var body: some View {
        Section {
            Toggle("Automatic threshold HR", isOn: Binding(
                get: { manual == nil },
                set: { on in
                    let v: Int? = on ? nil : (draft ?? coach?.lthrAuto ?? coach?.lthr ?? 160)
                    Task { await fb.setLTHR(v.map { min(max($0, FeedbackStore.lthrRange.lowerBound), FeedbackStore.lthrRange.upperBound) }, store: store) }
                }))
            if let m = manual {
                Stepper(value: Binding(get: { draft ?? m }, set: { draft = $0 }), in: FeedbackStore.lthrRange) {
                    LabeledContent("Threshold HR", value: "\(draft ?? m) bpm")
                }
                if let d = draft, d != m {
                    Button("Use \(d) bpm") {
                        Task { await fb.setLTHR(d, store: store); draft = nil }
                    }
                }
                LabeledContent("Automatic would be", value: autoText).foregroundColor(.secondary)
            } else {
                LabeledContent("Threshold HR", value: autoText)
            }
            if let f = coach?.ftpInfo {
                LabeledContent("FTP", value: "\(f.ftp) W" + (f.label.map { " · \($0)" } ?? ""))
                if let note = f.note {
                    Text(note).font(.footnote).foregroundColor(.secondary)
                }
            }
            RunPaceSettingRows()
            Picker("Coaching mode", selection: Binding(
                get: { mode },
                set: { m in Task { await fb.setHRMode(m, store: store) } })) {
                ForEach(Self.modeLabels, id: \.0) { Text($0.1).tag($0.0) }
            }
            if let c = coach, let now = c.mode {
                LabeledContent("Now", value: now == "hr" ? "Heart rate" : "Power")
            }
            if let note = coach?.modeNote {
                Text(note).font(.footnote).foregroundColor(.secondary)
            }
        } header: {
            Text("Heart rate")
        } footer: {
            FooterNote(short: "Heart-rate targets use zones of your threshold heart rate, in power mode as well.",
                       more: "Z2 is 81\u{2013}89 %, threshold 95\u{2013}100 %. Automatic calibrates it from your rides; set it manually (120\u{2013}210 bpm) if you know it from a lab or field test. Automatic mode uses power when you've ridden with a power meter in the last 60 days. Changes apply to the plan at once and reach the website after the next sync.")
        }
    }
}

// MARK: - Settings: weather location (B16)

/// One-shot location for the weather: asks for permission the first time, takes one coarse fix and hands over the
/// position already rounded to 2 decimals (about 1 km). Nothing is kept here and no position is tracked.
@MainActor
final class HomeLocationFetcher: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var isBusy = false
    @Published private(set) var message: String?
    private let manager = CLLocationManager()
    private var onFix: ((Double, Double) -> Void)?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    private static let deniedText = "Location access is off for this app. Allow it in the iOS Settings, or enter a place below."

    func request(_ done: @escaping (Double, Double) -> Void) {
        onFix = done
        message = nil
        switch manager.authorizationStatus {
        case .notDetermined:
            isBusy = true
            manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways:
            isBusy = true
            manager.requestLocation()
        default:
            message = Self.deniedText
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            guard self.isBusy else { return }
            switch self.manager.authorizationStatus {
            case .authorizedWhenInUse, .authorizedAlways: self.manager.requestLocation()
            case .denied, .restricted: self.isBusy = false; self.message = Self.deniedText
            default: break
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let fix = locations.last?.coordinate else { return }
        let lat = FeedbackStore.roundedCoordinate(fix.latitude), lon = FeedbackStore.roundedCoordinate(fix.longitude)
        Task { @MainActor in
            self.isBusy = false
            let done = self.onFix
            self.onFix = nil
            done?(lat, lon)
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            self.isBusy = false
            self.message = "Couldn't get your location. Try again, or enter a place below."
        }
    }
}

struct WeatherSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @StateObject private var locator = HomeLocationFetcher()
    @State private var latText = ""
    @State private var lonText = ""
    @State private var manualError: String?

    private static func number(_ s: String) -> Double? {
        Double(s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: "."))
    }

    var body: some View {
        Section {
            if let h = fb.homeLocation {
                LabeledContent("Weather location", value: String(format: "%.2f, %.2f", h.lat, h.lon))
                Button("Turn weather off", role: .destructive) {
                    Task { await fb.clearHomeLocation(store: store) }
                }
            }
            Button {
                locator.request { lat, lon in
                    Task { await fb.setHomeLocation(lat: lat, lon: lon, store: store) }
                }
            } label: {
                HStack {
                    Label("Use my current location for weather", systemImage: "location")
                    Spacer()
                    if locator.isBusy { ProgressView() }
                }
            }
            .disabled(locator.isBusy)
            if let m = locator.message {
                Text(m).font(.footnote).foregroundColor(Palette.level("a"))
            }
            DisclosureGroup("Enter a place instead") {
                TextField("Latitude, e.g. 48.81", text: $latText).keyboardType(.numbersAndPunctuation)
                TextField("Longitude, e.g. 9.07", text: $lonText).keyboardType(.numbersAndPunctuation)
                Button("Use these coordinates") {
                    if let la = Self.number(latText), let lo = Self.number(lonText), abs(la) <= 90, abs(lo) <= 180 {
                        manualError = nil
                        Task { await fb.setHomeLocation(lat: la, lon: lo, store: store) }
                    } else {
                        manualError = "Latitude must be between -90 and 90, longitude between -180 and 180."
                    }
                }
                if let e = manualError { Text(e).font(.footnote).foregroundColor(Palette.level("r")) }
            }
        } header: {
            Text("Weather")
        } footer: {
            Text("With a location the coach reads the forecast (Open-Meteo, no account) and suggests an indoor ride or a dry day when rain, ice, strong gusts or too little daylight would spoil the long ride; on hot days it adjusts the fluid advice. Only a rounded position (about 1 km) is saved and sent to your server; the exact position never leaves the phone. Without a location there is no weather.")
        }
    }
}

// MARK: - Settings: races and events (B08)

struct EventDraft: Identifiable {
    var id: String
    var existing: Bool
    var date: Date
    var name: String
    var priority: String
    var sport: String
    var byDistance: Bool
    var hours: Double
    var distanceKm: Double
    var elevationM: Double
    var notes: String
    var raceDistance: String? = nil   // B85: a standard distance replaces duration and distance

    static func new() -> EventDraft {
        EventDraft(id: UUID().uuidString, existing: false,
                   date: Calendar.current.date(byAdding: .day, value: 56, to: Date()) ?? Date(),
                   name: "", priority: "A", sport: "gravel", byDistance: false, hours: 4, distanceKm: 100, elevationM: 0, notes: "")
    }
    init(id: String, existing: Bool, date: Date, name: String, priority: String, sport: String, byDistance: Bool,
         hours: Double, distanceKm: Double, elevationM: Double, notes: String) {
        self.id = id; self.existing = existing; self.date = date; self.name = name; self.priority = priority; self.sport = sport
        self.byDistance = byDistance; self.hours = hours; self.distanceKm = distanceKm; self.elevationM = elevationM; self.notes = notes
    }
    /// Distances on offer for the chosen sport (empty for road, gravel and the like)
    var standardOptions: [(String, String)] { FeedbackStore.raceDistances[sport] ?? [] }
    /// true when a standard distance is chosen and the sport has them
    var usesStandard: Bool { raceDistance != nil && standardOptions.contains { $0.0 == raceDistance } }
    init(_ e: FeedbackEntry) {
        self.init(id: e.id, existing: true, date: Fmt.localDate(e.date) ?? Date(), name: e.name ?? "",
                  priority: e.priority ?? e.value?.string ?? "A", sport: e.sport ?? "other",
                  byDistance: e.durationH == nil && e.distanceKm != nil, hours: e.durationH ?? 3,
                  distanceKm: e.distanceKm ?? 100, elevationM: e.elevationM ?? 0, notes: e.notes ?? "")
        self.raceDistance = e.raceDistance
    }
}

struct EventsSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @State private var draft: EventDraft?

    var body: some View {
        Section {
            ForEach(fb.events) { e in
                Button { draft = EventDraft(e) } label: { EventRow(entry: e) }
                    .foregroundStyle(.primary)
            }
            .onDelete { offsets in
                let list = fb.events
                let gone = offsets.map { list[$0] }
                Task { for e in gone { await fb.deleteEvent(e, store: store) } }
            }
            Button { draft = EventDraft.new() } label: { Label("Add race or event", systemImage: "plus.circle") }
        } header: {
            Text("Races and events")
        } footer: {
            FooterNote(short: "A = season goal, B = important, C = training race. Swipe to delete.",
                       more: "A: the coach builds up to it (base, build, peak, taper) and plans recovery after it. B: 2\u{2013}3 lighter days and an opener before it. C: counts as a hard day, no taper.")
        }
        .sheet(item: $draft) { d in EventEditor(draft: d) }
    }
}

struct EventRow: View {
    let entry: FeedbackEntry

    private var detail: String {
        let sport = FeedbackStore.eventSports.first { $0.0 == entry.sport }.map { String(localized: String.LocalizationValue($0.1)) } ?? String(localized: "Event")
        var parts = [Fmt.dayMonth(Fmt.localDate(entry.date)), sport]
        if let d = FeedbackStore.raceDistanceLabel(sport: entry.sport, key: entry.raceDistance) { parts.append(String(localized: String.LocalizationValue(d))) }
        else if let h = entry.durationH { parts.append(Self.hoursText(h)) }
        else if let km = entry.distanceKm { parts.append("\(Int(km)) km") }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 10) {
            Text(entry.priority ?? entry.value?.string ?? "?")
                .font(.caption.weight(.heavy))
                .frame(width: 24, height: 24)
                .foregroundColor(.white)
                .background(EventRow.color(entry.priority ?? entry.value?.string), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name ?? "Race").font(.body)
                Text(detail).font(.caption).foregroundColor(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    static func hoursText(_ h: Double) -> String {
        let m = Int((h * 60).rounded()), hh = m / 60, mm = m % 60
        return hh == 0 ? "\(mm) min" : mm == 0 ? "\(hh) h" : "\(hh) h \(mm) min"
    }

    static func color(_ p: String?) -> Color {
        p == "A" ? Palette.level("r") : p == "B" ? Palette.fatigue : Color(.systemGray)
    }
}

struct EventEditor: View {
    @State var draft: EventDraft
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name (e.g. Gravel race Schwarzwald)", text: $draft.name)
                    DatePicker("Date", selection: $draft.date, displayedComponents: .date)
                    Picker("Priority", selection: $draft.priority) {
                        Text("A · season goal").tag("A")
                        Text("B · important").tag("B")
                        Text("C · training race").tag("C")
                    }
                    Picker("Type", selection: $draft.sport) {
                        ForEach(FeedbackStore.eventSports, id: \.0) { Text(LocalizedStringKey($0.1)).tag($0.0) }
                    }
                    .onChange(of: draft.sport) { _, _ in
                        // a distance of another sport does not apply; a sport with standard distances starts on the first one
                        if !draft.standardOptions.contains(where: { $0.0 == draft.raceDistance }) { draft.raceDistance = draft.standardOptions.first?.0 }
                    }
                }
                Section {
                    if !draft.standardOptions.isEmpty {
                        Picker("Length by", selection: Binding(
                            get: { draft.usesStandard ? 0 : draft.byDistance ? 2 : 1 },
                            set: { v in
                                if v == 0 { draft.raceDistance = draft.raceDistance ?? draft.standardOptions.first?.0 }
                                else { draft.raceDistance = nil; draft.byDistance = (v == 2) }
                            })) {
                            Text("Standard").tag(0)
                            Text("Duration").tag(1)
                            Text("Distance").tag(2)
                        }
                        .pickerStyle(.segmented)
                        if draft.usesStandard {
                            Picker("Race distance", selection: Binding(get: { draft.raceDistance ?? "" }, set: { draft.raceDistance = $0 })) {
                                ForEach(draft.standardOptions, id: \.0) { Text(LocalizedStringKey($0.1)).tag($0.0) }
                            }
                        }
                    } else {
                        Picker("Length by", selection: $draft.byDistance) {
                            Text("Duration").tag(false)
                            Text("Distance").tag(true)
                        }
                        .pickerStyle(.segmented)
                    }
                    if draft.usesStandard {
                        EmptyView()
                    } else if draft.byDistance {
                        Stepper(value: $draft.distanceKm, in: 5...600, step: ["run", "trail"].contains(draft.sport) ? 1 : 5) {
                            LabeledContent("Distance", value: "\(Int(draft.distanceKm)) km")
                        }
                    } else {
                        Stepper(value: $draft.hours, in: 0.25...24, step: 0.25) {
                            LabeledContent("Expected duration", value: EventRow.hoursText(draft.hours))
                        }
                    }
                    Stepper(value: $draft.elevationM, in: 0...10000, step: 100) {
                        LabeledContent("Climbing", value: "\(Int(draft.elevationM)) m")
                    }
                } footer: {
                    Text(draft.usesStandard ? "The coach estimates the time from the distance (for runs from your threshold pace). Climbing sets the taper length and the recovery after the race."
                                            : "Duration and climbing set the taper length, the recovery after the race and the fuelling advice.")
                }
                Section("Notes") {
                    TextField("Optional", text: $draft.notes, axis: .vertical).lineLimit(1...4)
                }
                if draft.existing {
                    Section {
                        Button("Delete race", role: .destructive) {
                            let d = draft
                            Task {
                                if let e = fb.events.first(where: { $0.id == d.id }) { await fb.deleteEvent(e, store: store) }
                                dismiss()
                            }
                        }
                    }
                }
            }
            .navigationTitle(draft.existing ? "Edit race" : "New race")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let d = draft
                        Task {
                            await fb.saveEvent(id: d.existing ? d.id : nil, date: Fmt.isoDay(d.date), name: d.name, priority: d.priority,
                                               sport: d.sport, durationH: d.byDistance || d.usesStandard ? nil : d.hours,
                                               distanceKm: d.byDistance && !d.usesStandard ? d.distanceKm : nil,
                                               elevationM: d.elevationM > 0 ? d.elevationM : nil, notes: d.notes,
                                               raceDistance: d.usesStandard ? d.raceDistance : nil, store: store)
                            dismiss()
                        }
                    }
                }
            }
        }
    }
}
