import Foundation

// View model produced by coach_engine.js → CoachEngine.model(coach, today).
// The same engine renders the Coach tab on the web, so both always agree.

struct CoachModel: Decodable {
    let version: Int
    let today: String
    let generated: String
    let sub: String
    let ftp: Int
    let maxHr: Int
    let kpis: [CoachKPI]
    let plan: CoachPlan
    let weeks: [CoachWeek]
    let chart: [CoachChartWeek]
    let activityWeeks: [CoachActivityWeek]
    let commuteCount: Int
    let zones: CoachZones
    let readiness: CoachReadiness?
    // Power / heart-rate mode and threshold HR (B01, B32); optional so older engines still decode
    let mode: String?             // "power" | "hr"
    let lthr: Int?                // threshold HR in use (bpm)
    let lthrMethod: String?       // override | power-calibrated | hr-estimate | default
    let lthrSource: String?       // human-readable method, e.g. "calibrated from your power data"
    let lthrAuto: Int?            // calibrated value without a manual override ("Automatic")
    let lthrAutoMethod: String?
    let modePref: String?         // "auto" | "hr" | "power" (app setting / config)
    let modeNote: String?         // why the mode differs from the preference, if it does
    // Threshold estimate with confidence (B09); absent from older engines and from rides without power data
    let ftpInfo: CoachFtpInfo?
    // Races and events (B08); absent when no events are entered (and from older engines)
    let events: [CoachEvent]?     // upcoming and the last 14 days, soonest first
    let phase: CoachPhase?        // season phase relative to the next A race
    // Health trends (B45); absent from older engines
    let trends: CoachTrends?
    // Planned vs done (B07): rides of the last days scored against the plan; absent without recent rides / from older engines
    var compliance: CoachComplianceSummary? = nil
    // Coach tab redesign (engine v8, additive): every field is optional so an older engine still decodes and the screen falls back.
    var todayCard: CoachTodayCard? = nil      // headline, reason, chips and the next session (NOT `today`, which is the ISO date)
    var insights: [CoachInsight]? = nil       // at most 3, red before amber
    var glance: CoachGlance? = nil            // week ring and form gauge numbers
    var season: SeasonModel? = nil            // season plan (B59, engine v11); absent from older engines
    var raceDay: RaceDayGuide? = nil          // B73 (engine v13): next A/B race within 21 days
    var scores: CoachScores? = nil            // B58: sleep, strain, stress, energy of today; absent from older engines
    // Focus (B62–B64, engine v16): absent from older engines; the Coach tab then keeps its fixed layout and rings
    var focus: String? = nil                  // performance | fitness | health
    var terms: String? = nil                  // expert | plain, as the engine resolved it (own choice, else the focus default)
    var layout: [CoachModule]? = nil          // Coach-tab modules in display order, with visibility
    var rings: [CoachRing]? = nil             // the three hero rings
    var focusOptions: [CoachFocusOption]? = nil
    var durability: CoachDurability? = nil    // B78 (engine v20): fatigue resistance after 2000 kJ; absent without power data
    var week: CoachWeekStyle? = nil           // B80/B81 (engine v21): training style, time-crunched, recovery rhythm, planned zone mix
    // Sport mode (B85, B17; engine v22): all optional; without them the app shows the cycling UI as before
    var sport: String? = nil                  // cycling | running | both
    var sportOptions: [CoachSportOption]? = nil
    var thresholds: CoachThresholds? = nil    // bike { ftp, lthr } and run { pace, paceText, ... }
    var load: CoachSportLoad? = nil           // combined / bike / run fitness, fatigue, form
    var runZones: CoachRunZones? = nil
    var runProgression: [CoachRunProgression]? = nil
    var sportLayout: CoachSportLayout? = nil
    // Morning brief (B14 v2, engine v26): the morning notification, worded by the engine; absent from older engines
    var brief: CoachBrief? = nil
    // Fitness tab (engine v36): seconds per zone over 7 / 28 / 42 days; absent from older engines
    var zoneTime: CoachZoneTime? = nil
    // Strength and equipment (B93, engine v37): the stored profile, a summary and the options; absent from older engines
    var strength: CoachStrength? = nil
    // Fitness tab hero (engine v40): fitness now vs 6 weeks ago with a 43-day sparkline; absent from older engines
    var fitnessTrend: CoachFitnessTrend? = nil
    // Now message (B110, engine v43): the facts behind the status line; CoachEngine.nowJSON words them for the current time
    var nowCtx: CoachNowContext? = nil

    var todayPlan: CoachPlanDay? { plan.days.first { $0.isToday } }

    /// "cycling" for an older engine
    var sportMode: String { sport ?? "cycling" }
    /// Sport icons on sessions and days only outside cycling mode (cycling mode looks as before)
    var showsSportIcons: Bool { sportMode != "cycling" }
    /// sportLayout.power; true without it. The Power tab is hidden in running mode.
    var powerVisible: Bool { sportLayout?.power ?? true }
}

/// Fitness (CTL) now, 42 days ago and the daily values between (coach_engine.js `_fitnessTrend`, engine v40).
struct CoachFitnessTrend: Decodable {
    var ctl: Double? = nil
    var ctl42: Double? = nil
    var delta42: Double? = nil
    var spark: [Double?]? = nil
}

/// model.nowCtx (B110, engine v43): today's state and session, usual start, when training ended, hold back (sick | mild | easy),
/// usual bedtime and wake time ("HH:mm"), tomorrow. Encoded back to JSON for CoachEngine.nowJSON, so it is Codable.
struct CoachNowContext: Codable, Hashable {
    var date: String? = nil
    var lang: String? = nil
    var state: String? = nil              // session | done | rest | race
    var name: String? = nil
    var minutes: Int? = nil
    var key: Bool? = nil
    var start: String? = nil
    var doneAt: String? = nil
    var holdBack: String? = nil
    var bed: String? = nil
    var wake: String? = nil
    var tomorrow: CoachNowDay? = nil
}

struct CoachNowDay: Codable, Hashable {
    var state: String? = nil
    var name: String? = nil
    var minutes: Int? = nil
    var key: Bool? = nil
    var start: String? = nil
}

/// CoachEngine.now(…): the line, its kind (plan | prepare | late | skip | refuel | recover | rest | race | winddown | sleep)
/// and the local time ("HH:mm") when it may change.
struct CoachNowMessage: Decodable, Hashable {
    let text: String
    var kind: String? = nil
    var until: String? = nil
}

/// model.brief (B14 v2): title, at most 4 short lines, whether today's plan was changed and why, and whether last night's
/// health data is there (fresh). The notification shows it as is; BriefText is the fallback for older engines.
struct CoachBrief: Decodable, Hashable {
    let title: String
    let lines: [String]
    var adjusted: Bool? = nil
    var reason: String? = nil
    var fresh: Bool? = nil
    var lastHealth: String? = nil         // newest day with health data (yyyy-MM-dd), nil without any
}

/// model.zoneTime (engine v36): seconds per zone in a window ending today. Power Z1–Z7 from rides with a power stream;
/// heart rate Z1–Z5 by each session's average HR (rides against threshold HR, runs against run threshold HR).
struct CoachZoneTime: Decodable {
    struct Window: Decodable, Identifiable {
        let days: Int
        var from: String? = nil
        var power: [Double]? = nil
        var powerRides: Int? = nil
        var hr: [Double]? = nil
        var hrRides: Int? = nil
        var runHr: [Double]? = nil
        var hrRuns: Int? = nil
        var id: Int { days }
    }
    var windows: [Window] = []
}

struct CoachSportOption: Decodable, Identifiable, Hashable { let key: String; let label: String; var id: String { key } }

struct CoachThresholds: Decodable {
    struct Bike: Decodable { var ftp: Int? = nil; var lthr: Int? = nil }
    struct RunBest: Decodable { var date: String? = nil; var dist: String? = nil; var seconds: Double? = nil; var time: String? = nil }
    struct Run: Decodable {
        var pace: Double? = nil               // s/km
        var paceText: String? = nil           // "4:33 /km"
        var paceMethod: String? = nil         // override | best-efforts | hr-estimate
        var paceSource: String? = nil
        var paceConfidence: String? = nil     // high | medium | low
        var best: RunBest? = nil
        var paceOverride: Double? = nil
        var lthr: Int? = nil
        var lthrMethod: String? = nil
        var lthrSource: String? = nil
    }
    var bike: Bike? = nil
    var run: Run? = nil
}

struct CoachLoadValues: Decodable {
    var ctl: Double? = nil, atl: Double? = nil, tsb: Double? = nil, ramp7: Double? = nil
    var weekMin: Double? = nil, avgWeekMin: Double? = nil, lastWeekMin: Double? = nil
}
struct CoachSportLoad: Decodable {
    var combined: CoachLoadValues? = nil
    var bike: CoachLoadValues? = nil
    var run: CoachLoadValues? = nil
}

/// Run zones: pace rows [zone, range, label], heart-rate rows [zone, range]
struct CoachRunZones: Decodable {
    var pace: [[String]] = []
    var hr: [[String]] = []
}

struct CoachRunProgression: Decodable, Identifiable {
    let family: String, name: String, step: String
    var level: Double? = nil
    var id: String { family }
}

struct CoachSportLayout: Decodable {
    var power: Bool? = nil
    var bikeZones: Bool? = nil
    var runZones: Bool? = nil
    var note: String? = nil
}

/// A pace or heart-rate range of a session target (pace in s/km)
struct CoachRange: Decodable, Hashable { let lo: Double?; let hi: Double? }
struct CoachTargets: Decodable { var pace: CoachRange? = nil; var hr: CoachRange? = nil }
/// A brick: the run straight after the ride of the same session
struct CoachBrick: Decodable { let run: Int; var pace: CoachRange? = nil }

enum RunFmt {
    /// 285 -> "4:45"
    static func pace(_ s: Double) -> String { let t = Int(s.rounded()); return String(format: "%d:%02d", t / 60, t % 60) }
    /// "4:45–5:10 /km"
    static func range(_ r: CoachRange?) -> String? {
        guard let r, let lo = r.lo, let hi = r.hi else { return nil }
        return "\(pace(lo))\u{2013}\(pace(hi)) /km"
    }
    /// 125 -> "2 h 05", 40 -> "40 min"
    static func minutes(_ m: Double) -> String {
        let t = Int(m.rounded())
        return t < 60 ? "\(t) min" : t % 60 == 0 ? "\(t / 60) h" : String(format: "%d h %02d", t / 60, t % 60)
    }
    static func isRunCode(_ c: String) -> Bool {
        c.range(of: "^(ENDR|LONGR|RECR|OPENR|PRER|RVO2|RTHR|RTMP|RHIL)[0-9]*$", options: .regularExpression) != nil
    }
}

/// model.week (B80, B81). Every field optional: older engines leave the whole block out.
struct CoachWeekStyle: Decodable {
    struct Rhythm: Decodable { var n: Int?; var label: String?; var source: String?; var why: String?; var setting: String?; var text: String? }
    struct Dist: Decodable { var low: Double?; var mid: Double?; var high: Double? }
    var style: String? = nil
    var styleLabel: String? = nil
    var timeCrunched: Bool? = nil
    var crunchApplied: Bool? = nil
    var crunchSuggested: Bool? = nil
    var crunchNote: String? = nil
    var rhythm: Rhythm? = nil
    var dist: Dist? = nil
    var venue: Venue? = nil               // B82: indoor / outdoor per weekday
    struct Venue: Decodable {
        struct Day: Decodable { var weekday: Int?; var setting: String?; var venue: String?; var source: String?; var text: String? }
        var setting: [String: String]? = nil
        var days: [Day]? = nil
    }
}

/// How far to trust the FTP in use (coach_engine.js _ftpInfo). A manual FTP is "manual" and never questioned.
struct CoachFtpInfo: Decodable {
    let ftp: Int
    let source: String            // auto | manual
    let confidence: String?       // high | medium | low | manual
    let label: String?            // "high", "medium", "low", "set manually"
    let note: String?             // plain-language reason
    let breakthrough: String?     // new best effort lifted the estimate (last 3 weeks)
    let testSuggested: Bool       // an FTP test is planned this week
    var short: String? = nil      // "FTP 211 W · medium confidence" (<= 40 characters)
    var shortNote: String? = nil  // "1 hard effort in 12 weeks"
}

struct CoachKPI: Decodable, Identifiable {
    var id: String { key }
    let key: String
    let label: String
    let short: String
    let value: String
    let sub: String
    let level: String
    let bands: [Double]?
}

struct CoachPlan: Decodable {
    let type: String          // build | maintain | recovery
    let typeLabel: String
    let typeLevel: String
    let why: [String]         // may contain **bold** markdown
    let notes: [String]
    let target: Double
    let trainTarget: Double
    let commuteWk: Double
    let doneTss: Double
    let plannedTss: Double
    let expected: Double
    let pctDone: Double
    let days: [CoachPlanDay]
    var changes: [String]? = nil          // what your feedback changed this week
    var feedback: CoachFeedbackState? = nil
}

/// What the coach knows from your feedback (see coach_engine.js _feedback).
struct CoachFeedbackState: Decodable {
    struct Feel: Decodable { let value: Int; let label: String?; let tags: [String]?; let text: String?; let chip: String? }
    struct Sick: Decodable { let since: String; let sinceLabel: String; let severity: String }
    let feel: Feel?
    let sick: Sick?
    let illToday: String?
    let coreTarget: Int
    let coreDone: Int
    let corePlanned: Int
}

/// A race / event as the engine sees it (coach_engine.js _evOut).
struct CoachEvent: Decodable, Identifiable, Hashable {
    let id: String
    let date: String
    let label: String
    let name: String
    let priority: String          // A | B | C
    let sport: String             // road | gravel | mtb | granfondo | tt | run | other
    let sportLabel: String
    let hours: Double
    let dur: String
    var estimated: Bool? = nil    // duration estimated from distance / type
    var distanceKm: Double? = nil
    var elevationM: Double? = nil
    var notes: String? = nil
    let tss: Double
    let daysTo: Int
    var weeksTo: Int? = nil
    let past: Bool
    var taperDays: Int? = nil
    var recoveryDays: Int? = nil
    var mode: String? = nil       // normal | taper (inside an A taper) | easy (too close to an A race)
    var conflictWith: String? = nil
    var fuel: String? = nil
    var raceDistance: String? = nil       // B85: 5k | 10k | hm | m | sprint | olympic | 70.3 | full | standard
}

struct CoachPhase: Decodable {
    let key: String               // base | build | peak | taper | raceweek | race | recovery
    let label: String
    let text: String
    var weeksToRace: Int? = nil
    var daysToRace: Int? = nil
    var ramp: Double? = nil       // CTL points per build week
    var event: CoachEvent? = nil
    var next: CoachEvent? = nil
    var short: String? = nil      // "Base · 15 weeks · Sun 28 Feb" (<= 40 characters)
}

struct CoachExtra: Decodable {
    let code: String                      // CORE | STR | MOB (B18)
    let name: String
    let dur: String?
    let minutes: Double?
    let desc: String
    var exercises: [CoachExercise]? = nil  // the checklist (older engines: none)
    var rounds: Int? = nil                 // core: rounds of the circuit
    var step: Int? = nil                   // progression step 0–2
    var deload: Bool? = nil                // recovery week: mobility as the deload
    var maintenance: Bool? = nil           // build-week strength, two sets
    // B93 (strength profile only; nil for the default sessions and older engines)
    var why: String? = nil                 // one line: why this session this week
    var place: String? = nil               // home | gym
    var block: String? = nil               // aa | max | maint | deload | core | mob
    var level: Int? = nil                  // progression step + 1
}

/// Indoor rowing alternative (B93): easy row or rower intervals, with its own TSS estimate.
struct CoachRow: Decodable {
    let kind: String                      // z2 | int
    let name: String
    let minutes: Int
    let tss: Int
    let text: String
}

/// A swap for an exercise that fits the day's equipment (B93).
struct CoachExerciseSub: Decodable, Hashable {
    let id: String
    let name: String
    let equip: String
}

/// Strength and equipment settings as the engine sees them (B93): stored profile (defaults when never set), summary, options.
struct CoachStrength: Decodable {
    let set: Bool
    let count: Int
    let stored: StrengthProfile
    let summary: String
    let options: CoachStrengthOptions
}

struct CoachStrengthOptions: Decodable {
    struct Opt: Decodable, Hashable { let key: String; let label: String }
    let `where`: [Opt]
    let equip: [Opt]
    let focus: [Opt]
    let exp: [Opt]
    let areas: [Opt]
    let minutes: [Int]
    let exercises: [Opt]
}

/// One line of the core, strength or mobility checklist (coach_engine.js _strSess).
struct CoachExercise: Decodable, Identifiable {
    let id: String
    let name: String
    let focus: String
    let equip: String
    let cue: String
    let sets: Int
    let reps: String
    let dose: String                      // "3 × 8 per side", "2 × 30 s"
    var warm: Bool? = nil                 // warm-up drill
    // B93 (strength profile only)
    var load: String? = nil               // load guidance: reps in reserve / RPE, or form cues
    var rest: Int? = nil                  // seconds after the set (pair)
    var restText: String? = nil           // "Rest 2 min 30 s"
    var pattern: String? = nil            // squat | hinge | single | push | pull | carry | anti_ext | …
    var group: String? = nil              // pair label "A1", "A2" (strength)
    var subs: [CoachExerciseSub]? = nil   // swaps for the day's equipment
}

struct CoachStrengthDone: Decodable, Identifiable {
    let id: Int
    let name: String
    let dur: String
}

struct CoachPlanDay: Decodable, Identifiable {
    var id: String { date }
    let date: String
    let label: String
    let weekday: String
    let dayNum: Int
    let status: String        // past | today | today-done | future
    let isToday: Bool
    let isPast: Bool
    let rest: Bool
    let done: [CoachDoneSession]
    let commutes: CoachCommutes?
    let sess: CoachSession?
    var strength: [CoachStrengthDone]? = nil
    var extra: CoachExtra? = nil          // planned core session
    var coreDone: Bool? = nil
    var cap: Int? = nil                   // minutes available (nil = no limit)
    var ill: String? = nil                // neck | body | return
    var adj: String? = nil                // note for a day without a planned session
    var event: CoachEvent? = nil          // race on this day (B08)
    var eventRole: String? = nil          // race | opener | rest | tkey | easy | recovery
    var compliance: CoachCompliance? = nil   // a key session planned for this day that nobody rode (B07)
    var weather: CoachWeather? = nil      // forecast for the riding window (B16; absent without a home location)
    var planned: CoachSession? = nil      // B112: done and past days: the session planned that morning (sess is nil there)
    var plannedLine: String? = nil        // B112: "Planned: Threshold intervals · 1 h 05" / "Planned: Rest day"
    var unplanned: CoachUnplanned? = nil  // B116: training on a rest day, or a run instead of the planned ride

    var hasTraining: Bool { !done.isEmpty }
}

/// Forecast of one remaining day, as the best riding window of the planned session (coach_engine.js _wxDay).
struct CoachWeather: Decodable {
    let line: String                      // e.g. "6–9 °C · rain 3.6 mm (90 %) · wind 15 km/h · 8.7 h daylight"
    let icon: String                      // sun | cloud | rain | wind | ice | heat
    var alert: [String]? = nil            // why the outdoor ride is unfit: rain | ice | gust | dark (nil = fine)
    var alt: CoachWeatherAlt? = nil       // the indoor version of the ride (only with an alert)
    var heat: Bool? = nil                 // 25 °C or more in the window (fuelling notes are adjusted)
    var from: String? = nil               // riding window, "09:00"
    var to: String? = nil
}

struct CoachWeatherAlt: Decodable {
    let text: String                      // "2 h 15 indoors, steady Z2 (about 120 TSS)"
    var minutes: Int? = nil
    var tss: Int? = nil
}

/// B116: training off the plan, worded by the engine (coach_engine.js _unplanned).
struct CoachUnplanned: Decodable {
    let title: String                     // "Run on a rest day"
    let lines: [String]                   // how hard it was, what it means for the legs, what it changes
}

struct CoachDoneSession: Decodable, Identifiable {
    let id: Int
    let name: String
    let sport: String?
    let type: String
    let dur: String
    let tss: Double
    let intensity: Double?
    var compliance: CoachCompliance? = nil   // planned vs done (B07)
    var vs: CoachPlannedVs? = nil            // B112: duration, load (and intervals) against the planned session
    var typeLabel: String? = nil             // B116: type in the output language
    var askFeel: Bool? = nil                 // B117: a run of 20 min or more: ask how it felt
    var typeText: String { typeLabel ?? type }

    enum CodingKeys: String, CodingKey {
        case id, name, sport, type, dur, tss, compliance, vs, typeLabel, askFeel
        case intensity = "if"
    }
}

/// B112: a done training against the session planned for it (coach_engine.js _plannedVs). Rows: label, done, planned.
struct CoachPlannedVs: Decodable {
    let name: String                      // the planned session's name
    var plannedDate: String? = nil
    var head: String? = nil               // "Done / planned"
    let rows: [CoachPlannedVsRow]
}

struct CoachPlannedVsRow: Decodable, Identifiable {
    var id: String { label }
    let label: String                     // Duration | Training load | Intervals | Power vs target | Time in target range
    let done: String
    let planned: String
}

struct CoachCommutes: Decodable {
    let n: Int
    let tss: Double
}

struct CoachSession: Decodable {
    let code: String          // REST | REC | END | LONG | OPEN | VO2 | THR | SST
    let name: String
    let zone: String
    let zi: Int               // zone colour index, -1 = rest
    let key: Bool
    let dur: String?
    let minutes: Double?
    let tss: Double
    let desc: String
    let pw: String?
    let hr: String?
    let alt: String?
    let adj: String?          // readiness / feedback adjustment for this day
    var why: String? = nil    // one sentence, cause then action (<= 90 characters); older engines have none
    var `struct`: CoachStruct? = nil      // key sessions: exact structure (used for the .zwo export)
    var short: Bool? = nil
    var test: Bool? = nil                 // 20-min FTP test instead of the threshold session (B09)
    var reduced: Bool? = nil              // main set cut by a third today (reduced readiness)
    var workouts: [CoachWorkoutMatch]? = nil   // matching Zwift / MyWhoosh workouts
    var fuel: CoachFuel? = nil            // carbs, fluid and a bottle/gel plan (B15; older engines have none)
    var level: Double? = nil              // progression level of this workout (B76; key sessions and long rides)
    var levelText: String? = nil          // "Threshold level 4.5" (B76)
    var late: CoachLate? = nil            // long ride: efforts in the last hour (B76)
    var cadence: String? = nil            // "55–65 rpm" when the session has a cadence target (B78)
    var sport: String? = nil              // B85: bike | run | multi (nil on rest days and from older engines)
    var venue: String? = nil              // B82: indoor | outdoor (bike sessions; nil from older engines)
    var pace: String? = nil               // B85: run pace range "5:10–5:50 /km"
    var targets: CoachTargets? = nil      // B85: pace and heart-rate ranges as numbers
    var brick: CoachBrick? = nil          // B85: the ride ends with a short run
    var format: CoachFormat? = nil        // session format (variety): id, label, why (engine 34+)
    var row: CoachRow? = nil              // B93: indoor rowing alternative (only with a rower in the strength profile)

    /// bike | run | multi; nil on rest days. A brick counts as both.
    var sportKind: String? { code == "REST" ? nil : brick != nil ? "multi" : (sport ?? "bike") }

    /// "Level 4.5", nil for older engines and sessions without a level
    var levelLabel: String? { level.map { String(format: String(localized: "Level %.1f"), locale: Locale.current, $0) } }
}

/// Late efforts of a long ride (B76): reps × on min at p (fractions of FTP), off min easy between.
struct CoachLate: Decodable {
    let reps: Int, on: Int, off: Int
    let p: Double, lo: Double, hi: Double
    var kind: String? = nil               // tempo | sst
}

/// Fuelling for a planned session or race (coach_engine.js _sessFuel).
struct CoachFuel: Decodable {
    let carbs: String                     // e.g. "45–60 g carbs per hour", or "No food needed"
    let fluid: String?                    // e.g. "500–750 ml per hour"; nil for short easy rides
    let plan: String                      // bottle and gel plan per hour
    let timing: String?
    let pre: String?                      // before the ride
    var notes: [String]? = nil
    var totalG: Int? = nil                // carbs over the whole session, from the plan
}

struct CoachWorkoutMatch: Decodable, Identifiable {
    var id: String { platform + name }
    let name: String
    let platform: String
    let mins: Double?
    let src: String                       // history (you rode it) | library
    let meta: String
    let activity: Int?
    var url: String? = nil                // whatsonzwift.com page (Zwift workouts)
}

struct CoachStruct: Decodable {
    let wu: Int, reps: Int, on: Int, off: Int, cd: Int
    let p: Double                         // interval power as a fraction of FTP
    var lo: Double? = nil                 // target range as fractions of FTP (B07; older engines have none)
    var hi: Double? = nil
    var onS: Int? = nil                   // B76: rep and recovery in seconds when not whole minutes
    var offS: Int? = nil
    var sub: CoachStructSub? = nil        // B76: each rep as n × (a s at aP, b s at bP): 30/15s, over-unders, bursts
    var cad: [Int]? = nil                 // B78: cadence target [low, high] rpm (low-cadence torque)
    var tp: Int? = nil                    // B85 runs: threshold pace (s/km), threshold heart rate, hill reps, rep distance in m
    var lthr: Int? = nil
    var hill: Bool? = nil
    var m: Int? = nil
    var fmt: String? = nil                // session format (variety): long, 3015, 3030, 4020, hs, mix, ou, desc, surge, sup, steady, burst, prog
    var blocks: [CoachStructBlock]? = nil // mixed formats (pyramid, 30/30 set + 3-min reps, descending blocks); reps / on / off above are the aggregate
    var gapS: Int? = nil                  // easy seconds between blocks
}

/// One block of a mixed session (variety): reps × (onS at p, offS easy), optionally each rep as a sub set.
struct CoachStructBlock: Decodable {
    let reps: Int, onS: Int, offS: Int
    let p: Double
    var lo: Double? = nil
    var hi: Double? = nil
    var sub: CoachStructSub? = nil
}

/// The session's format (variety): id, short label and why this week has it (engine 34+).
struct CoachFormat: Decodable {
    let id: String
    var label: String? = nil
    var why: String? = nil
}

/// Durability (B78, coach_engine.js _durOut): best 20 / 5 min power after 2000 kJ as % of the fresh best, last 90 days.
/// ready == false: fewer than 3 rides past 2000 kJ; `text` then gives the reason.
struct CoachDurability: Decodable {
    let ready: Bool
    var window: Int? = nil
    var rides: Int? = nil
    var pct20After2000: Int? = nil
    var pct5After2000: Int? = nil
    var trend: String? = nil              // up | down | steady
    var trendText: String? = nil
    var level: String? = nil              // g | a | r
    let text: String
}

struct CoachStructSub: Decodable {
    let n: Int, aS: Int, aP: Double, bS: Int, bP: Double
    var kind: String? = nil
}

// MARK: - Planned vs done (B07)

/// How a ride went against the session the coach planned for it (coach_engine.js _compRun).
struct CoachCompliance: Decodable, Hashable {
    var id: Int? = nil                    // the ride; nil for a key session nobody rode
    let status: String                    // completed | partly | missed | tooeasy | toohard
    let label: String                     // Completed | Partly done | Missed | Too easy | Too hard
    let level: String                     // g | a | r (colour of the badge)
    let score: Int                        // 0 to 100
    let line: String                      // one plain-language line, e.g. "5 of 5 intervals, 4 at 99% of target; the last faded to 91%."
    let method: String                    // power | summary | hr | time | none
    let code: String                      // planned session: VO2 | THR | SST | END | LONG | REC
    let name: String
    let key: Bool
    var date: String? = nil               // day of the ride
    let plannedDate: String               // day the session was planned for (differs when moved)
    var dayLabel: String? = nil
    var moved: Bool? = nil
    var intervals: CoachComplianceIntervals? = nil
    var short: String? = nil              // one line of 60 characters or fewer; older engines have none

    /// The short line when the engine has one, otherwise the long one.
    var shortLine: String { short ?? line }

    /// "Completed · 92"; a session nobody rode has no score.
    var badgeText: String { method == "none" ? label : "\(label) · \(score)" }
}

struct CoachComplianceIntervals: Decodable, Hashable {
    let planned: Int
    let done: Int
    let pct: [Int]                        // average % of target per interval found
    let inRangeMin: Int
    let plannedMin: Int
}

struct CoachComplianceSummary: Decodable {
    let days: Int
    let sessions: [CoachCompliance]
    let keyTotal: Int
    let keyCompleted: Int

    /// "3 of 4 key sessions completed as planned in the last 10 days"
    var text: String {
        "\(keyCompleted) of \(keyTotal) key session\(keyTotal == 1 ? "" : "s") completed as planned in the last \(days) days"
    }
}

struct CoachFlag: Decodable, Hashable {
    let level: String
    let badge: String
    let text: String?
}

struct CoachWeek: Decodable, Identifiable {
    var id: String { mon }
    let mon: String
    let label: String
    let labelLong: String
    let partial: Bool
    let hTrain: String
    let hCommute: String
    let sessions: Int
    let commutes: Int
    let tss: Double
    let tssTrain: Double
    let tssCommute: Double
    let ctl: Double
    let dCtl: Double?
    let tsb: Double
    let acwr: Double?
    let low: Double?
    let mid: Double?
    let high: Double?
    let bands: [Double]
    let keys: Int
    let longest: String?
    let restDays: Int
    let monotony: Double?
    let ef: Double?
    let hrv: Double?
    let rhr: Double?
    let sleep: Double?
    let grade: String
    let gradeLevel: String
    let flags: [CoachFlag]
    let text: String
    var chips: [String]? = nil            // findings that need attention (what changed since the week before)
    var share: CoachWeekShare? = nil      // engine v31 (B25): numbers for the shareable week card
}

/// Training-only numbers for the share card (B25). No health, sleep or location fields by design.
struct CoachWeekShare: Decodable {
    struct Day: Decodable, Identifiable {
        var id: String { date }
        let date: String
        let min: Int
        let sport: String?        // bike | run | nil on a rest day
        let zone: Int             // 0 rest, 1 easy, 2 moderate, 3 hard
    }
    struct Longest: Decodable {
        let name: String
        let dur: String
        let km: Double?
        let elev: Int?
        let sport: String
    }
    let rides: Int
    let runs: Int
    let hours: String
    let km: Int
    let elev: Int
    let days: [Day]
    let longest: Longest?
}

struct CoachChartWeek: Decodable, Identifiable {
    var id: String { label }
    let label: String
    let mon: String?
    let train: Double
    let commute: Double
    let ctl: Double
    let tsb: Double
}

struct CoachActivityWeek: Decodable, Identifiable {
    var id: String { mon }
    let mon: String
    let label: String
    let summary: String
    let commuteSummary: String?
    let acts: [CoachActivity]
}

struct CoachVerdict: Decodable, Hashable {
    let level: String
    let text: String
}

struct CoachActivity: Decodable, Identifiable, Hashable {
    let id: Int
    let name: String
    let sport: String?
    let date: String
    let dayLabel: String
    let time: String
    let kind: String          // training | commute
    let type: String
    let key: Bool
    let verdict: [CoachVerdict]
    let line1: String
    let line2: String
    let line3: String
    let tss: Double
    let dur: String
    let zones: [Double]?
    let zoneKind: String?     // power | hr | nil
    var compliance: CoachCompliance? = nil   // planned vs done (B07)
    var typeLabel: String? = nil             // B116: type in the output language
    var askFeel: Bool? = nil                 // B117: a run of 20 min or more: ask how it felt
    var typeText: String { typeLabel ?? type }

    var isCommute: Bool { kind == "commute" }
    var shareText: String {
        ([name, "\(dayLabel) · \(typeText)", line1, line2] + verdict.map { "• " + $0.text }).filter { !$0.isEmpty }.joined(separator: "\n")
    }
    var stravaURL: URL? { id > 0 ? URL(string: "https://www.strava.com/activities/\(id)") : nil }
    /// Most important verdict line: red, then amber, then green.
    var headline: CoachVerdict? {
        verdict.first { $0.level == "r" } ?? verdict.first { $0.level == "a" } ?? verdict.first { $0.level == "g" } ?? verdict.first
    }
}

struct CoachReadiness: Decodable {
    let hasData: Bool
    let level: String         // g | a | r | n
    let label: String
    let summary: String
    let items: [CoachReadinessItem]
    // B10: how much the data supports today's reading. Absent from engines older than v5.
    var confidence: String? = nil      // high | medium | low | none
    var confidenceNote: String? = nil  // why it is not high, empty when high
    var strain: Bool? = nil            // breathing rate / wrist temperature / sleep quality point to strain
    var hrvMethod: String? = nil       // overnight | spot
    // Engine v8: a 0 to 100 score for the ring; every field is absent from older engines (the ring then shows the band word only)
    var score: Int? = nil              // nil without data
    var raw: Int? = nil                // before the clamp into the band of `level`
    var band: String? = nil            // g | a | r | n
    var bandLabel: String? = nil       // Ready | Ease off | Recover
    var approx: Bool? = nil            // low confidence: show "~69" and a dashed ring
    var contributors: [CoachReadinessContributor]? = nil
    var history: [CoachReadinessDay]? = nil   // 14 days, oldest first

    /// "Confidence: high · overnight HRV", nil when the engine gives none or there is no reading.
    var confidenceText: String? {
        guard hasData, let c = confidence, ["high", "medium", "low"].contains(c) else { return nil }
        let how = hrvMethod == "overnight" ? " · overnight HRV" : hrvMethod == "spot" ? " · daytime HRV samples" : ""
        return "Confidence: \(c)\(how)"
    }
}

/// One signal behind the score (HRV, resting heart rate, sleep, optional strain signals).
struct CoachReadinessContributor: Decodable, Identifiable {
    var id: String { key }
    let key: String
    let label: String
    let value: String
    let detail: String                // one sentence
    var normal: String? = nil         // "56–64 ms": the athlete's own normal range
    let level: String                 // g | a | r
    var score: Int? = nil             // 0 to 100
    var weight: Double? = nil
    var penalty: Double? = nil        // points taken off the total (strain signals)
}

struct CoachReadinessDay: Decodable, Identifiable {
    var id: String { date }
    let date: String
    var score: Int? = nil             // nil for a day without a reading
    let band: String
    var approx: Bool? = nil
}

struct CoachReadinessItem: Decodable, Identifiable {
    var id: String { key }
    let key: String
    let label: String
    let value: String
    let detail: String
    let level: String
}

// MARK: - Health trends (B45): HRV, resting HR, sleep, weight and VO2max, computed by coach_engine.js

struct CoachTrends: Decodable {
    let asOf: String
    let hasData: Bool
    let level: String                 // g | a | n
    let summary: String
    let warning: CoachTrendWarning?   // two or more recovery markers drifting the wrong way together
    let metrics: [CoachTrendMetric]
}

struct CoachTrendWarning: Decodable {
    let level: String
    let keys: [String]
    let text: String
}

struct CoachTrendChange: Decodable {
    let a: Double                     // newer window mean
    let b: Double                     // older window mean
    let dir: String                   // up | down | flat
    let delta: Double
    let pct: Double
}

struct CoachTrendBand: Decodable {
    let lo: Double
    let hi: Double
    let mid: Double
}

struct CoachTrendYear: Decodable {
    let value: Double
    let delta: Double
    let pct: Double
    let dir: String
}

struct CoachTrendMetric: Decodable, Identifiable {
    var id: String { key }
    let key: String                   // hrv | rhr | sleep | weight | vo2
    let label: String
    let unit: String
    let dec: Int
    let chart: String?                // Health-tab chart this metric belongs to (hrv | rhr | sleep | vo2)
    let status: String                // ok | insufficient | stale
    let dir: String?                  // up | down | flat
    let level: String                 // g | a | n (a = moving the wrong way)
    let value: Double?
    let valueText: String?
    let changeText: String?
    let short: CoachTrendChange?      // 7-day vs 28-day
    let long: CoachTrendChange?       // 28-day vs 90-day
    let band: CoachTrendBand?
    let lastYear: CoachTrendYear?
    let spark: [Double?]              // 7-day rolling mean of the last 90 days, oldest first
    let text: String
    let yearText: String?
    let drift: Bool?
}

struct CoachZones: Decodable {
    let power: [[String]]
    let hr: [[String]]
}

// MARK: - Coach tab first screen (engine v8)

/// Headline and one-line reasons for today (coach_engine.js `todayCard`).
struct CoachTodayCard: Decodable {
    struct Next: Decodable {
        let weekday: String           // "Sat"
        let title: String
        var sub: String? = nil
    }
    var headline: String? = nil       // <= 40 characters, a decision
    var reason: String? = nil         // <= 90 characters, cause then action
    var chips: [String]? = nil        // targets and cautions, <= 40 characters each, at most 4
    var next: Next? = nil
}

/// A finding worth a card on the main screen; `route` names the sheet behind it.
struct CoachInsight: Decodable, Identifiable {
    var id: String { key }
    let key: String                   // mix | strain | trends | ftp | missed
    let level: String                 // r | a
    let title: String                 // <= 28 characters
    let text: String                  // <= 90 characters
    var route: String? = nil          // readiness | form | week | fuel | workouts | trends | ftp | day:<date>
}

/// Numbers for the week ring and the form gauge (coach_engine.js `glance`).
struct CoachGlance: Decodable {
    struct Week: Decodable {
        var pct: Double? = nil        // done as % of the week target (nil without a target)
        var plannedPct: Double? = nil // done plus the planned rest, as % of the target
        let done: Double
        let target: Double
        let expected: Double
        var keyDone: Int? = nil
        var keyPlanned: Int? = nil
    }
    struct Form: Decodable {
        let tsb: Double
        let zone: String              // overreaching | productive | neutral | fresh | detraining
        let label: String
        let ctl: Double
        var ctlDelta7: Double? = nil
    }
    var week: Week? = nil
    var form: Form? = nil

    /// Zone limits of the form gauge (same as the engine's _FORM_ZONE): upper limit, key, label.
    static let formZones: [(hi: Double, key: String, label: String)] = [
        (-30, "overreaching", "Overreaching"), (-10, "productive", "Productive"), (5, "neutral", "Neutral"),
        (25, "fresh", "Fresh"), (.infinity, "detraining", "Very fresh")]

    static func zone(for tsb: Double) -> (key: String, label: String) {
        let z = formZones.first { tsb <= $0.hi } ?? formZones[formZones.count - 1]
        return (z.key, z.label)
    }

    /// Built from the older fields when the engine has no `glance`.
    static func fallback(plan: CoachPlan, kpis: [CoachKPI]) -> CoachGlance {
        let target = plan.target
        let week = Week(pct: target > 0 ? (plan.doneTss / target * 100).rounded() : nil,
                        plannedPct: target > 0 ? (plan.expected / target * 100).rounded() : nil,
                        done: plan.doneTss.rounded(), target: target.rounded(), expected: plan.expected.rounded(),
                        keyDone: nil, keyPlanned: nil)
        func number(_ key: String) -> Double? {
            guard let v = kpis.first(where: { $0.key == key })?.value else { return nil }
            return Double(v.replacingOccurrences(of: "+", with: "").replacingOccurrences(of: "\u{2212}", with: "-"))
        }
        var form: Form?
        if let tsb = number("tsb") {
            let z = zone(for: tsb)
            form = Form(tsb: tsb, zone: z.key, label: z.label, ctl: number("ctl") ?? 0, ctlDelta7: nil)
        }
        return CoachGlance(week: week, form: form)
    }
}

// MARK: - Daily scores (B58, coach_engine.js `_scores`)

struct CoachScores: Decodable {
    var sleep: CoachScore? = nil
    var strain: CoachScore? = nil
    var stress: CoachScore? = nil
    var energy: CoachScore? = nil
}

/// One score. `score` is nil when the data is not enough; `text` then says what is missing.
struct CoachScore: Decodable {
    var score: Int? = nil
    var label: String? = nil
    var confidence: String? = nil     // high | medium | low | none
    var drivers: [CoachScoreDriver]? = nil
    var text: String? = nil
    var target: CoachStrainTarget? = nil   // strain only
    var history: [CoachScoreRow]? = nil    // B86: last 30 days, oldest first, today last
}

/// One day of a score's history (B86): `score` is nil on a day without data. `values` holds the day's raw driver values
/// by field name (hours, need, debt, tss, hrv, start, ...); a field the day does not have is simply absent, never 0.
struct CoachScoreRow: Decodable, Identifiable {
    var id: String { date }
    let date: String
    let score: Int?
    let values: [String: Double]

    private struct AnyKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        date = try c.decode(String.self, forKey: AnyKey(stringValue: "date")!)
        score = try c.decodeIfPresent(Int.self, forKey: AnyKey(stringValue: "score")!)
        var v: [String: Double] = [:]
        for k in c.allKeys where k.stringValue != "date" && k.stringValue != "score" {
            if let x = try? c.decode(Double.self, forKey: k) { v[k.stringValue] = x }
        }
        values = v
    }
}

/// How a driver is drawn (B86): `keys` = row fields to plot, `ref` = row field of a reference line, `fmt` = value format.
struct CoachScorePlot: Decodable {
    var keys: [String] = []
    var labels: [String]? = nil
    var ref: String? = nil
    var refLabel: String? = nil
    var band: [String]? = nil         // [low, high] row fields of a shaded band (today's strain target)
    var bandLabel: String? = nil
    var fmt: String? = nil            // h | min | pct | clock | tss | num | ms | bpm
    var kind: String? = nil           // bar | line
}

struct CoachStrainTarget: Decodable {
    let low: Int
    let high: Int
    var why: String? = nil
}

struct CoachScoreDriver: Decodable, Identifiable {
    var id: String { name }
    let name: String
    var value: String? = nil
    var effect: String? = nil         // positive | negative | neutral
    var text: String? = nil
    var key: String? = nil            // B86: identifier of the driver inside its score
    var explain: String? = nil        // B86: one plain sentence about the last 30 days
    var plot: CoachScorePlot? = nil   // B86
}

// MARK: - Focus (B62–B64)

/// One Coach-tab module of `model.layout` (coach_engine.js `_layout`). The app keeps a registry id → view and skips ids it does not know.
struct CoachModule: Decodable, Identifiable, Hashable {
    let id: String               // rings | scores | chatPrompt | today | week | insights | season | raceDay | loadChart | fuel | ftp | rides | pastWeeks | trends
    let label: String
    let visible: Bool
    var preset: Bool? = nil      // what the focus preset alone would show

    /// The layout before B62 (older engine): everything, in this order.
    static let fallback: [CoachModule] = ["rings", "scores", "chatPrompt", "today", "week", "insights", "season", "raceDay",
                                          "loadChart", "fuel", "ftp", "rides", "pastWeeks", "trends"]
        .map { CoachModule(id: $0, label: $0, visible: true, preset: true) }
}

/// One hero ring of `model.rings`. readiness / week / form have their own drawing; any other id is a plain 0–max ring.
struct CoachRing: Decodable, Identifiable {
    struct Target: Decodable { let low: Int; let high: Int }
    let id: String               // readiness | week | form | strain | sleep | healthTrend
    let label: String
    var value: Double? = nil
    var min: Double? = nil
    var max: Double? = nil
    var planned: Double? = nil   // week: done plus the planned rest, %
    var word: String? = nil
    var caption: String? = nil
    var level: String? = nil     // g | a | r | n
    var zone: String? = nil      // form zone
    var sheet: String? = nil     // readiness | week | form | trends | score:<kind>
    var target: Target? = nil    // strain: today's range
}

/// Settings → Focus: one choice with its one-line text and the modules its preset shows.
struct CoachFocusOption: Decodable, Identifiable {
    let id: String
    let label: String
    let text: String
    let modules: [String]
}
