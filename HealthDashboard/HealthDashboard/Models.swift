import Foundation
import SwiftUI

// Data published by export_static.py next to the web dashboard
// (<data address>/app/*.json on the Worker). Field names follow the JSON.

// MARK: - Activity (activities.json)

struct Activity: Codable, Identifiable, Hashable {
    let id: Int
    let name: String?
    let sport_type: String?
    let start_date_local: String?
    let distance: Double?
    let moving_time: Int?
    let total_elevation_gain: Double?
    let average_heartrate: Double?
    let average_watts: Double?
    let tss: Double?
    let commute: Int?
    let trainer: Int?
    let kudos_count: Int?
    /// B83: "metrics" = ignored for FTP, power curve and peaks; `suspect` = looks like someone else's ride (a hint only).
    let excl: String?
    let suspect: Bool?

    /// Local start date, parsed once by DataStore after decoding (not part of the JSON).
    var date: Date?

    enum CodingKeys: String, CodingKey {
        case id, name, sport_type, start_date_local, distance, moving_time, total_elevation_gain,
             average_heartrate, average_watts, tss, commute, trainer, kudos_count, excl, suspect
    }
    var distanceKm: Double { (distance ?? 0) / 1000 }
    var isCommute: Bool { commute == 1 || sport_type == "EBikeRide" }
    var isRide: Bool { (sport_type ?? "").hasSuffix("Ride") }
    /// Run, TrailRun, VirtualRun (B85)
    var isRun: Bool { (sport_type ?? "").hasSuffix("Run") }
    /// "4:45 /km" for runs with distance and time
    var paceText: String? {
        guard isRun, distanceKm > 0.2, let mt = moving_time, mt > 0 else { return nil }
        return RunFmt.pace(Double(mt) / distanceKm) + " /km"
    }
    var sportColor: Color { Palette.sport(sport_type) }
    var symbol: String { sportSymbol(sport_type) }
    /// Strava ids are positive; negative ids are imports from older apps (no Strava page).
    var stravaURL: URL? { id > 0 ? URL(string: "https://www.strava.com/activities/\(id)") : nil }
    var shareText: String {
        var parts = [name ?? sportDisplayName(sport_type), Fmt.dayMonth(date)]
        if distanceKm > 0 { parts.append(String(format: "%.1f km", distanceKm)) }
        if let mt = moving_time { parts.append(Fmt.duration(mt)) }
        if let e = total_elevation_gain, e > 0 { parts.append(String(format: "%.0f m", e)) }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Summary (summary.json)

struct PMCData: Codable {
    let dates: [String]?
    let tss: [Double?]?
    let ctl: [Double?]?
    let atl: [Double?]?
    let tsb: [Double?]?
}

struct HealthMetric: Codable, Identifiable {
    var id: String { date }
    let date: String
    let hrv_ms: Double?
    let resting_hr: Double?
    let sleep_hours: Double?
    let steps: Int?
    var vo2max: Double? = nil       // Apple Watch estimate (ml/kg/min)
    var weight_kg: Double? = nil
    // Sleep detail and overnight vitals per night (B57), filed under the wake-up date. All nil without a watch
    // or from servers that don't have them yet. Same names as cloud/src/model/health_ingest.js.
    var sleep_core_min: Double? = nil
    var sleep_deep_min: Double? = nil
    var sleep_rem_min: Double? = nil
    var sleep_unspec_min: Double? = nil     // asleep without a stage (iPhone only, or older sources)
    var sleep_awake_min: Double? = nil      // awake between falling asleep and waking up
    var sleep_inbed_min: Double? = nil
    var sleep_awakenings: Int? = nil
    var sleep_onset_min: Double? = nil      // minutes since 00:00 of the wake-up date (negative = evening before)
    var sleep_wake_min: Double? = nil
    var resp_rate: Double? = nil            // breaths per minute while asleep
    var spo2_pct: Double? = nil             // average blood oxygen while asleep
    var wrist_temp_c: Double? = nil         // sleeping wrist temperature
    var hrv_night_ms: Double? = nil         // average HRV while asleep
    var hr_night_min: Double? = nil         // lowest heart rate while asleep
    var wrist_temp_dev_c: Double? = nil     // computed by the server: vs the median of the previous nights
    // Daily scores (B58), per day: average heart rate 08:00-20:00 outside workouts, active energy.
    var hr_day_bpm: Double? = nil
    var active_kcal: Double? = nil

    var day: Date? { Fmt.localDate(date) }

    /// This value where it has one, otherwise `old`'s (used to lay this phone's fresh values over the server's).
    func preferring(over old: HealthMetric) -> HealthMetric {
        HealthMetric(date: date, hrv_ms: hrv_ms ?? old.hrv_ms, resting_hr: resting_hr ?? old.resting_hr,
                     sleep_hours: sleep_hours ?? old.sleep_hours, steps: steps ?? old.steps,
                     vo2max: vo2max ?? old.vo2max, weight_kg: weight_kg ?? old.weight_kg,
                     sleep_core_min: sleep_core_min ?? old.sleep_core_min,
                     sleep_deep_min: sleep_deep_min ?? old.sleep_deep_min,
                     sleep_rem_min: sleep_rem_min ?? old.sleep_rem_min,
                     sleep_unspec_min: sleep_unspec_min ?? old.sleep_unspec_min,
                     sleep_awake_min: sleep_awake_min ?? old.sleep_awake_min,
                     sleep_inbed_min: sleep_inbed_min ?? old.sleep_inbed_min,
                     sleep_awakenings: sleep_awakenings ?? old.sleep_awakenings,
                     sleep_onset_min: sleep_onset_min ?? old.sleep_onset_min,
                     sleep_wake_min: sleep_wake_min ?? old.sleep_wake_min,
                     resp_rate: resp_rate ?? old.resp_rate,
                     spo2_pct: spo2_pct ?? old.spo2_pct,
                     wrist_temp_c: wrist_temp_c ?? old.wrist_temp_c,
                     hrv_night_ms: hrv_night_ms ?? old.hrv_night_ms,
                     hr_night_min: hr_night_min ?? old.hr_night_min,
                     wrist_temp_dev_c: wrist_temp_dev_c ?? old.wrist_temp_dev_c,
                     hr_day_bpm: hr_day_bpm ?? old.hr_day_bpm,
                     active_kcal: active_kcal ?? old.active_kcal)
    }
}

/// Weekly VO2max from the dashboard: cycling estimate (best 5-min power / kg,
/// last 90 days) merged with Apple Watch's running estimate. See vo2max.py.
struct VO2Data: Codable {
    let weeks: [VO2Week]
    let latest: VO2Latest?
}

struct VO2Week: Codable, Identifiable {
    let mon: String
    let cyc: Double?
    let apple: Double?
    let apple_cal: Double?
    let merged: Double?
    let src: String?
    let p5: Double?
    let effort: String?
    let kg: Double?

    var id: String { mon }
    var date: Date? { Fmt.localDate(mon) }
}

struct VO2Latest: Codable {
    let value: Double?
    let source: String?
    let cycling: Double?
    let p5: Double?
    let effort_date: String?
    let effort_name: String?
    let apple: Double?
    let apple_date: String?
    let offset: Double?
    let pairs: Int?
    let weight_kg: Double?
    let weight_source: String?
    let window_days: Int?
}

/// One part changed on a bike (gear_service table). km_since / km_remaining / status are computed by the Worker.
struct GearService: Codable, Identifiable {
    let id: Int
    let part: String
    let label: String?
    let done_at: String
    let interval_km: Double?
    let note: String?
    let km_since: Double?
    let km_remaining: Double?
    let pct: Int?
    let status: String?              // none | ok | soon | due
    let current: Bool?

    static let partNames: [String: String] = ["chain": "Chain", "brake_pads": "Brake pads", "tyres": "Tyres",
                                              "cassette": "Cassette", "chainring": "Chainring", "custom": "Other"]
    var partName: String {
        if part == "custom" { return label?.isEmpty == false ? label! : "Other" }
        return Self.partNames[part] ?? part
    }
    var isDue: Bool { status == "due" }
    var isSoon: Bool { status == "soon" }
}

struct GearItem: Codable, Identifiable {
    let id: String
    let name: String?
    let brand_name: String?
    let model_name: String?
    let gear_type: String?
    let frame_type: Int?
    let retired: Int?
    let primary_gear: Int?
    let strava_distance: Double?
    let activity_count: Int?
    let tracked_distance: Double?
    let moving_time: Int?
    let elevation: Double?
    let first_used: String?
    let last_used: String?
    let services: [GearService]?     // B49 service log (current entry per part is marked `current`)

    var isRetired: Bool { retired == 1 }
    var isPrimary: Bool { primary_gear == 1 }
    var isBike: Bool { gear_type == "bike" }
    var distanceKm: Double { (tracked_distance ?? strava_distance ?? 0) / 1000 }
    var brandModel: String {
        [brand_name, model_name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
    }
    var frameTypeName: String? {
        guard isBike, let ft = frame_type else { return nil }
        switch ft {
        case 1: return "MTB"
        case 2: return "Cross"
        case 3: return "Road"
        case 4: return "TT"
        case 5: return "Gravel"
        default: return nil
        }
    }
}

struct Summary: Codable {
    let version: Int?
    let exported_at: String?
    let last_sync: String?
    let activity_count: Int?
    let ftp: Double?
    let max_hr: Double?
    let pmc: PMCData?
    let health: [HealthMetric]?
    let health_until: String?
    let vo2: VO2Data?
    let gear: [GearItem]?
    let sync: SyncHealth?
    /// B83: activities kept out of everything (summary.json "excluded"); optional, older outputs lack it.
    let excluded: [ExcludedActivity]?

    var exportedDate: Date? { Fmt.timestamp(exported_at) }
    var lastSyncDate: Date? { Fmt.timestamp(last_sync) }
}

struct ExcludedActivity: Codable, Identifiable, Hashable {
    let id: Int
    let date: String?
    let name: String?
    let sport: String?
    let reason: String?     // "not_mine" or "rule"
}

/// Per-source sync health (summary.json "sync", B11). Optional throughout: older outputs lack it.
struct SyncHealth: Codable {
    let strava: StravaSyncHealth?
    let apple_health: AppleHealthSyncHealth?
}

struct StravaSyncHealth: Codable {
    let enabled: Bool?
    let deauthorized: Bool?
    let last_ok: String?
    let last_attempt: String?
    let last_attempt_ok: Bool?
    let last_activity: String?
}

struct AppleHealthSyncHealth: Codable {
    let last_day: String?
    let received_at: String?
}

// MARK: - Sport helpers

func sportSymbol(_ sport: String?) -> String {
    switch sport ?? "" {
    case "Run", "TrailRun", "VirtualRun": return "figure.run"
    case "Ride", "VirtualRide", "GravelRide", "EBikeRide", "MountainBikeRide": return "bicycle"
    case "Swim": return "figure.pool.swim"
    case "Hike": return "figure.hiking"
    case "Walk": return "figure.walk"
    case "AlpineSki", "BackcountrySki", "Snowboard": return "figure.skiing.downhill"
    case "NordicSki": return "figure.skiing.crosscountry"
    case "Workout", "WeightTraining", "HighIntensityIntervalTraining": return "figure.strengthtraining.functional"
    case "Yoga": return "figure.yoga"
    case "Rowing", "VirtualRow": return "figure.rower"
    case "Kayaking", "Canoeing", "StandUpPaddling": return "figure.water.fitness"
    case "InlineSkate": return "figure.skating"
    case "RockClimbing": return "figure.climbing"
    default: return "figure.mixed.cardio"
    }
}

func sportDisplayName(_ sport: String?) -> String {
    switch sport ?? "" {
    case "EBikeRide": return "E-bike"
    case "MountainBikeRide": return "MTB"
    case "GravelRide": return "Gravel"
    case "VirtualRide": return "Indoor ride"
    case "VirtualRow": return "Indoor row"
    case "TrailRun": return "Trail run"
    case "NordicSki": return "Nordic ski"
    case "BackcountrySki": return "Backcountry ski"
    case "AlpineSki": return "Alpine ski"
    case "WeightTraining": return "Weights"
    case "HighIntensityIntervalTraining": return "HIIT"
    case "StandUpPaddling": return "SUP"
    case "InlineSkate": return "Inline skate"
    case "RockClimbing": return "Climbing"
    case "": return "Activity"
    default: return sport ?? "Activity"
    }
}
