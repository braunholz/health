import Foundation

// The data the iPhone app hands to the Apple Watch (B113), compiled into the app, the watch app and the watch complication,
// so it uses Foundation only. The phone runs the coach engine, words everything and sends one snapshot
// (WatchBridge.swift, WCSession application context); the watch caches the last one in its App Group and only draws it.
// Never put a token, key, address, e-mail or position in here (scripts/check_ios_release_keys.py looks for them).

struct WatchSnapshot: Codable, Equatable {
    /// Readiness of the day the coach model was computed for.
    struct Readiness: Codable, Equatable {
        var level: String            // g | a | r
        var label: String            // short word: "Ready", "Ease off", "Recover"
        var score: Int?              // 0 to 100
        var approx: Bool             // low confidence: "~69"
    }

    /// The engine's line for the time of day (B110), worked out ahead on the phone: the watch does not run the engine.
    struct NowLine: Codable, Equatable {
        var from: Date
        var until: Date
        var text: String
    }

    struct Part: Codable, Hashable {
        var name: String             // "Work"
        var dur: String              // "12 min"
        var target: String?          // "279–298 W", "150–160 bpm", "4:45–5:10 /km"; nil = by feel
        var note: String?
        var zone: Int                // 0...6 = Z1...Z7
    }

    /// One row of the session: `n` times the parts.
    struct Step: Codable, Hashable {
        var n: Int
        var parts: [Part]
    }

    struct Day: Codable, Hashable, Identifiable {
        enum Kind: String, Codable { case session, rest, race, done, missed }
        var id: String { date }
        var date: String             // yyyy-MM-dd
        var weekday: String          // "Mon"
        var kind: Kind
        var title: String?           // nil on rest days
        var dur: String?             // "1 h 05"
        var main: String?            // main set or target: "3 × 12 min · 279–298 W"
        var sport: String?           // bike | run | multi
        var key: Bool
        var extra: String?           // planned strength / core session
        var steps: [Step]
    }

    /// The last key session, to ask how it felt (feedback type `rpe`).
    struct Ride: Codable, Hashable {
        var activity: Int
        var date: String
        var name: String
        var rating: Int?             // 1...5
    }

    var owner: String                // random tag of the signed-in account on this phone; feedback has to carry it back
    var written: Date
    var today: String                // the day the coach model was computed for
    var readiness: Readiness?
    var now: [NowLine]
    var days: [Day]                  // this week, Monday to Sunday
    var feel: Int?                   // today's answer, 2...5
    var sick: Bool
    var ride: Ride?

    func day(at date: Date) -> Day? { days.first { $0.date == WatchDay.iso(date) } }
    /// True when the snapshot was made on an earlier day: plan still shown, readiness not.
    func isOld(at date: Date) -> Bool { today != WatchDay.iso(date) }
    func readiness(at date: Date) -> Readiness? { isOld(at: date) ? nil : readiness }
    func nowText(at date: Date) -> String? { now.last { $0.from <= date && date < $0.until }?.text }
}

/// An answer given on the watch, in the terms of the existing feedback types.
struct WatchFeedback: Codable, Equatable {
    enum Kind: String, Codable { case feel, rpe }
    var kind: Kind
    var value: Int                   // feel 2...5, rpe 1...5
    var date: String                 // yyyy-MM-dd: today (feel) or the ride's day (rpe)
    var activity: Int?               // rpe only
    var at: Date                     // when it was tapped: a newer answer on the phone wins
    var owner: String

    var isValid: Bool {
        guard WatchDay.isDay(date) else { return false }
        switch kind {
        case .feel: return (2...5).contains(value) && activity == nil
        case .rpe: return (1...5).contains(value) && activity != nil
        }
    }
}

/// What travels through WatchConnectivity: property-list dictionaries with one JSON blob.
enum WatchMessage: Equatable {
    case snapshot(WatchSnapshot)
    case clear                       // signed out or account deleted: the watch drops its copy

    private static let snapshotKey = "snapshot", clearKey = "clear", feedbackKey = "feedback"

    var context: [String: Any] {
        switch self {
        case .snapshot(let s):
            guard let data = try? JSONEncoder().encode(s) else { return [:] }
            return [Self.snapshotKey: data]
        case .clear:
            return [Self.clearKey: true]
        }
    }

    init?(context: [String: Any]) {
        if context[Self.clearKey] as? Bool == true { self = .clear; return }
        guard let data = context[Self.snapshotKey] as? Data,
              let s = try? JSONDecoder().decode(WatchSnapshot.self, from: data) else { return nil }
        self = .snapshot(s)
    }

    static func userInfo(_ f: WatchFeedback) -> [String: Any] {
        guard let data = try? JSONEncoder().encode(f) else { return [:] }
        return [feedbackKey: data]
    }

    static func feedback(_ userInfo: [String: Any]) -> WatchFeedback? {
        guard let data = userInfo[feedbackKey] as? Data,
              let f = try? JSONDecoder().decode(WatchFeedback.self, from: data), f.isValid else { return nil }
        return f
    }
}

enum WatchDay {
    private static let parser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = Calendar(identifier: .gregorian)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
    static func iso(_ date: Date) -> String { parser.string(from: date) }
    static func isDay(_ s: String) -> Bool { s.count == 10 && parser.date(from: s) != nil }
}

/// The watch's cached copy, shared by the watch app (writes) and the complication (reads). Not used on the phone.
enum WatchStore {
    private static var fileURL: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "HCAppGroup") as? String, !group.isEmpty, !group.contains("$(") else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("watch.json")
    }

    static func write(_ s: WatchSnapshot) {
        guard let url = fileURL, let data = try? JSONEncoder().encode(s) else { return }
        try? data.write(to: url, options: .atomic)
    }

    static func read() -> WatchSnapshot? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(WatchSnapshot.self, from: data)
    }

    static func clear() {
        guard let url = fileURL else { return }
        try? FileManager.default.removeItem(at: url)
    }
}
