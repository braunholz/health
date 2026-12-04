import Foundation

// Power tab (B77): decoded output of CoachEngine.powerJSON(power.json, opts), the same engine call the web Power tab uses.
// Every field the engine may leave out is optional, so an older or newer engine still decodes.

struct PowerLabelled: Decodable, Hashable, Sendable {
    let key: String
    let label: String
}

/// Best effort of one duration: power, W/kg at that day's weight, and the ride it came from.
struct PowerBest: Decodable, Sendable {
    let d: Int?
    let w: Double
    let wkg: Double?
    let id: Int?
    let date: String?
    let name: String?
}

struct PowerCP2: Decodable, Sendable {
    let cp: Double?
    let wPrime: Double?
    let r2: Double?
    let n: Int?
}

struct PowerModelFit: Decodable, Sendable {
    let cp: Double?
    let wPrime: Double?
    let pmax: Double?
    let decay: Double?
    let ftp: Double?
    let ftpFrom: String?
    let ftpModel: Double?          // B89: the model alone at 60 min
    let ftpSource: String?         // B89: model | test | older
    let ftpDetail: String?         // B89: what the FTP rests on, worded by the engine
    let ftpConfidence: String?     // B89: high | medium | low
    let r2: Double?
    let rmsePct: Double?
    let points: Int?
    let confidence: String?
    let missing: [String]?
    let note: String?
    let curve: [Double?]?
    let cp2: PowerCP2?
}

struct PowerFtp: Decodable, Sendable {
    let modelled: Double?
    let current: Double?
    let diffPct: Double?
    let text: String?
}

struct PowerRating: Decodable, Sendable {
    let score: Double
    let pct: Double
    let band: Int
    let label: String
}

struct PowerProfileItem: Decodable, Identifiable, Sendable {
    let key: String
    let label: String
    let d: Int?
    let w: Double?
    let wkg: Double?
    let id_: Int?
    let date: String?
    let rating: PowerRating?
    var id: String { key }

    enum CodingKeys: String, CodingKey { case key, label, d, w, wkg, id_ = "id", date, rating }
}

struct PowerPhenotype: Decodable, Sendable {
    let key: String
    let label: String
    let text: String
}

struct PowerProfile: Decodable, Sendable {
    let items: [PowerProfileItem]
    let phenotype: PowerPhenotype?
    let strengths: [String]
    let limiters: [String]
    let note: String?
}

struct PowerDurabilityBest: Decodable, Sendable {
    let w: Double
    let id: Int?
    let date: String?
    let name: String?
}

struct PowerDurabilityRow: Decodable, Identifiable, Sendable {
    let kj: Int
    let n: Int
    let best: [PowerDurabilityBest?]
    let pct: [Double?]
    var id: Int { kj }
}

struct PowerDurability: Decodable, Sendable {
    let levels: [Int]
    let durations: [Int]
    let labels: [String]
    let fresh: [Double?]
    let rows: [PowerDurabilityRow]
    let text: String
    let level: String
}

struct PowerRecord: Decodable, Identifiable, Sendable {
    let d: Int
    let label: String
    let w: Double
    let wkg: Double?
    let id_: Int?
    let date: String
    let name: String?
    let gainPct: Double?
    let within: Int?
    var id: Int { d }

    enum CodingKeys: String, CodingKey { case d, label, w, wkg, id_ = "id", date, name, gainPct, within }
}

/// B89: all-time bests of one sport (road, gravel, mtb, indoor) set in the last 90 days.
struct PowerSportRecords: Decodable, Sendable {
    let sport: String
    let label: String
    let n: Int
}

struct PowerTrendSeries: Decodable, Identifiable, Sendable {
    let d: Int
    let label: String
    let w: [Double?]
    let wkg: [Double?]
    let ids: [Int?]
    var id: Int { d }
}

struct PowerTrend: Decodable, Sendable {
    let labels: [String]
    let series: [PowerTrendSeries]
}

struct PowerResult: Decodable, Sendable {
    let hasData: Bool
    let text: String?
    let rides: Int?
    let weight: Double?
    let sportLabel: String?
    let window: PowerLabelled
    let compare: PowerLabelled?
    let durations: [Int]
    let labels: [String]
    let windows: [PowerLabelled]
    let sports: [PowerLabelled]
    let curve: [PowerBest?]?
    let compareCurve: [PowerBest?]?
    let model: PowerModelFit?
    let ftp: PowerFtp?
    let profile: PowerProfile?
    let durability: PowerDurability?
    let records: [PowerRecord]?
    let recordsYear: [PowerRecord]?          // B89: bests of the last 12 months set in the last 90 days
    let recordsSport: [PowerSportRecords]?   // B89: per sport, with the filter on all bike
    let recordsText: String?                 // B89: the counts in one line, worded by the engine
    let trend: PowerTrend?

    enum CodingKeys: String, CodingKey {
        case hasData, text, rides, weight, sportLabel, window, compare, durations, labels, windows, sports
        case curve, compareCurve, model, ftp, profile, durability, records, recordsYear, recordsSport, recordsText, trend
    }

    // `window` and `compare` carry {key, label, from, to}; the extra fields are ignored by PowerLabelled.
    // `compare` may be null; `curve` entries may be null.
}

/// The options the Power tab sends to the engine. `json` is also the cache key.
struct PowerOptions: Equatable, Sendable {
    var window = "90d"
    var compare = ""          // "" = engine default (all time), prev, sameago, lastyear, none
    var sport = "all"
    var sex = "m"
    var ftp = 0
    var plain = false
    var today = ""

    var json: String {
        var o: [String: Any] = ["window": window, "sport": sport, "sex": sex, "today": today,
                                "terms": plain ? "plain" : "expert", "lang": CoachEngineHost.language]
        if !compare.isEmpty { o["compare"] = compare }
        if ftp > 0 { o["ftp"] = ftp }
        guard let data = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]),
              let s = String(data: data, encoding: .utf8) else { return "{}" }
        return s
    }
}

/// The downloaded app/power.json (kept as text: the engine parses it) and a counter that changes with every new download.
struct PowerSource: Equatable, Sendable {
    let json: String
    let rev: Int
}

/// Runs the engine for the Power tab: off the main thread on the shared engine queue, one result cached per
/// power.json revision and option set, so switching back to a window is instant.
@MainActor
final class PowerViewModel: ObservableObject {
    private var cache: [String: PowerResult] = [:]
    private var order: [String] = []

    func cached(_ source: PowerSource, _ opts: PowerOptions) -> PowerResult? {
        cache["\(source.rev)|\(opts.json)"]
    }

    func load(source: PowerSource, options: PowerOptions, engineSources: [String]) async -> PowerResult? {
        let optsJSON = options.json
        let key = "\(source.rev)|\(optsJSON)"
        if let hit = cache[key] { return hit }
        let json = source.json
        let result: PowerResult? = await CoachEngineHost.shared.performValue {
            for engine in engineSources {
                if let text = CoachEngineHost.shared.callText(source: engine, function: "powerJSON", arguments: [json, optsJSON]),
                   let r = try? JSONDecoder().decode(PowerResult.self, from: Data(text.utf8)) {
                    return r
                }
            }
            return nil
        }
        if let result {
            cache[key] = result
            order.append(key)
            if order.count > 24 { cache[order.removeFirst()] = nil }
        }
        return result
    }
}
