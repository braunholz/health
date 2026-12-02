import Foundation

// Compact snapshot of today's / the next days' sessions (B14). Compiled into BOTH the app and the widget extension,
// so it must not use any app-only type. The app writes it into the App Group container on every coach rebuild;
// the widget only reads it (no network in the widget).

/// One day of the plan, already worded for display.
struct BriefDay: Codable, Hashable {
    var date: String              // yyyy-MM-dd (device-local day)
    var weekday: String           // "Mon"
    var title: String             // "Threshold intervals 1 h 15", "Rest day", "Race day: Gran Fondo X"
    var detail: String?           // "3×12 min at 279–298 W"
    var kind: String              // session | rest | race | done
    var key: Bool                 // key session
}

struct BriefSnapshot: Codable {
    var written: Date
    var today: String             // the day the coach model was computed for
    var readinessLevel: String    // g | a | r | n (n = no reading)
    var readinessLabel: String?   // "Good", nil without a reading
    var days: [BriefDay]          // today and the following days of the plan, in order

    func day(_ iso: String) -> BriefDay? { days.first { $0.date == iso } }
}

enum BriefStore {
    /// "group.com.braunholz.HealthDashboard" (Release) / "...HealthDashboard.dev" (Debug): set per build in Info.plist
    /// (HCAppGroup, from the entitlements' $(APP_BUNDLE_SUFFIX)), so Debug and Release do not share data.
    static var groupID: String {
        if let v = Bundle.main.object(forInfoDictionaryKey: "HCAppGroup") as? String, !v.isEmpty, !v.contains("$(") { return v }
        return "group.com.braunholz.HealthDashboard"
    }

    private static var fileURL: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID)?
            .appendingPathComponent("brief.json")
    }

    static func write(_ snapshot: BriefSnapshot) {
        guard let url = fileURL else { return }       // App Group not set up for this signing identity: the widget stays empty
        let enc = JSONEncoder()
        enc.dateEncodingStrategy = .iso8601
        guard let data = try? enc.encode(snapshot) else { return }
        try? data.write(to: url, options: .atomic)
    }

    static func read() -> BriefSnapshot? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .iso8601
        return try? dec.decode(BriefSnapshot.self, from: data)
    }
}
