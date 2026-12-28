import Foundation
import JavaScriptCore

// Season plan (B59, engine v11): model.season and CoachEngine.seasonWeekJSON, see docs/DEVELOPMENT.md §16.
// Every field is optional or has a default, and every decode is lenient: an older engine without `season`,
// or one that changes a field, gives an empty plan screen and never breaks the Coach tab.

private extension KeyedDecodingContainer {
    func opt<T: Decodable>(_ key: Key) -> T? { (try? decodeIfPresent(T.self, forKey: key)) ?? nil }
}

/// Text that the engine may send as one string or as a list of strings.
private func lenientText(_ c: KeyedDecodingContainer<SeasonDay.CodingKeys>, _ key: SeasonDay.CodingKeys) -> String? {
    if let s: String = c.opt(key) { return s }
    if let list: [String] = c.opt(key), !list.isEmpty { return list.joined(separator: " ") }
    return nil
}

struct SeasonRace: Decodable, Hashable {
    var id: String? = nil
    var name: String = ""
    var priority: String? = nil
    var date: String? = nil
    var weekday: String? = nil
    var label: String? = nil
    var weeksTo: Int? = nil
    var daysTo: Int? = nil
    var sport: String? = nil

    enum CodingKeys: String, CodingKey { case id, name, priority, date, weekday, label, weeksTo, daysTo, sport }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        id = c.opt(.id); name = c.opt(.name) ?? ""; priority = c.opt(.priority); date = c.opt(.date)
        weekday = c.opt(.weekday); label = c.opt(.label); weeksTo = c.opt(.weeksTo); daysTo = c.opt(.daysTo)
        sport = c.opt(.sport)
    }
}

struct SeasonKeySession: Decodable, Hashable {
    var date: String = ""
    var weekday: String? = nil
    var code: String? = nil
    var name: String = ""
    var minutes: Int? = nil
    var done: Bool = false

    enum CodingKeys: String, CodingKey { case date, weekday, code, name, minutes, done }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        date = c.opt(.date) ?? ""; weekday = c.opt(.weekday); code = c.opt(.code); name = c.opt(.name) ?? ""
        if let m: Double = c.opt(.minutes) { minutes = Int(m) }
        done = c.opt(.done) ?? false
    }
}

struct SeasonAdjusted: Decodable, Hashable {
    var easy = false, reentry = false, hoursCut = false, longDay = false, any = false
    var blockedDays = 0, moved = 0, moveRejected = 0, skipped = 0
    var hours: Double? = nil

    enum CodingKeys: String, CodingKey { case easy, reentry, blockedDays, hours, hoursCut, longDay, moved, moveRejected, skipped, any }
    init() {}
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        easy = c.opt(.easy) ?? false; reentry = c.opt(.reentry) ?? false; hoursCut = c.opt(.hoursCut) ?? false
        longDay = c.opt(.longDay) ?? false; any = c.opt(.any) ?? false
        blockedDays = c.opt(.blockedDays) ?? 0; moved = c.opt(.moved) ?? 0
        moveRejected = c.opt(.moveRejected) ?? 0; skipped = c.opt(.skipped) ?? 0
        hours = c.opt(.hours)
    }
}

/// Planned hours per sport of a week (engine 23+: `hoursBySport`; older engines: derive from the week's days)
struct SportHoursSplit: Decodable, Hashable {
    var bike: Double = 0
    var run: Double = 0
    enum CodingKeys: String, CodingKey { case bike, run }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        bike = c.opt(.bike) ?? 0; run = c.opt(.run) ?? 0
    }
}

struct SeasonWeek: Decodable, Identifiable, Hashable {
    var monday: String = ""
    var sunday: String = ""
    var label: String = ""
    var short: String? = nil
    var index: Int = 0
    var current = false
    var projected = false
    var phase: String? = nil
    var phaseLabel: String? = nil
    var weekType: String = ""
    var typeLabel: String? = nil
    var reason: String? = nil
    var targetTss: Double? = nil
    var plannedTss: Double? = nil
    var plannedHours: Double? = nil
    var hoursBySport: SportHoursSplit? = nil
    var keySessions: [SeasonKeySession] = []
    var races: [SeasonRace] = []
    var recovery = false
    var notes: [String] = []
    var adjusted = SeasonAdjusted()

    var id: String { monday }

    enum CodingKeys: String, CodingKey {
        case monday, sunday, label, short, index, current, projected, phase, phaseLabel, weekType, typeLabel, reason
        case targetTss, plannedTss, plannedHours, hoursBySport, keySessions, races, recovery, notes, userAdjusted
    }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        monday = c.opt(.monday) ?? ""; sunday = c.opt(.sunday) ?? ""; label = c.opt(.label) ?? monday; short = c.opt(.short)
        index = c.opt(.index) ?? 0; current = c.opt(.current) ?? false; projected = c.opt(.projected) ?? false
        phase = c.opt(.phase); phaseLabel = c.opt(.phaseLabel); weekType = c.opt(.weekType) ?? ""
        typeLabel = c.opt(.typeLabel); reason = c.opt(.reason)
        targetTss = c.opt(.targetTss); plannedTss = c.opt(.plannedTss); plannedHours = c.opt(.plannedHours); hoursBySport = c.opt(.hoursBySport)
        keySessions = c.opt(.keySessions) ?? []; races = c.opt(.races) ?? []
        recovery = c.opt(.recovery) ?? false; notes = c.opt(.notes) ?? []
        adjusted = c.opt(.userAdjusted) ?? SeasonAdjusted()
    }

    // MARK: Display helpers (short labels, sentence case)

    /// "Build", "Re-entry", "Race", "Recovery": the engine's label without the trailing " week".
    var word: String {
        var t = typeLabel ?? weekType.capitalized
        if t.lowercased().hasSuffix(" week") { t = String(t.dropLast(5)) }
        return t.isEmpty ? "Week" : t
    }
    var isBreak: Bool { weekType == "break" }
    var hoursText: String { SeasonFmt.hours(plannedHours) }
    /// Sports of the week from its key sessions, long ride and races (cheap; the exact hours need the week's days)
    func sports(mode: String) -> [String] {
        if let h = hoursBySport { return ["bike", "run"].filter { ($0 == "bike" ? h.bike : h.run) > 0 } }
        if mode == "running" { return ["run"] }
        var k = Set(keySessions.map { RunFmt.isRunCode($0.code ?? "") ? "run" : "bike" })
        for r in races {
            let s = r.sport ?? ""
            if s == "run" || s == "trail" { k.insert("run") } else if s == "triathlon" || s == "duathlon" { k.insert("bike"); k.insert("run") } else if !s.isEmpty { k.insert("bike") }
        }
        return ["bike", "run"].filter { k.contains($0) }
    }
    /// planned ÷ target, 0…1 for the bar (nil without both numbers)
    var loadRatio: Double? {
        guard let p = plannedTss, let t = targetTss, t > 0 else { return nil }
        return max(0, min(1, p / t))
    }
    var mondayDate: Date? { Fmt.localDate(monday) }
    var spoken: String {
        var parts = ["Week of \(label)", word]
        if current { parts.insert("this week", at: 1) }
        if let h = plannedHours { parts.append(Fmt.spokenDuration(SeasonFmt.hours(h))) }
        if !keySessions.isEmpty { parts.append("\(keySessions.count) key session\(keySessions.count == 1 ? "" : "s")") }
        if let r = races.first { parts.append("race \(r.name)") }
        if adjusted.blockedDays > 0 { parts.append("\(adjusted.blockedDays) blocked days") }
        return parts.joined(separator: ", ")
    }
}

struct SeasonMonth: Decodable, Hashable {
    var month: String = ""
    var label: String = ""
    var weeks: [String] = []

    enum CodingKeys: String, CodingKey { case month, label, weeks }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        month = c.opt(.month) ?? ""; label = c.opt(.label) ?? ""; weeks = c.opt(.weeks) ?? []
    }
}

struct SeasonBlock: Decodable, Identifiable, Hashable {
    var id: String = ""
    var from: String = ""
    var to: String = ""
    var days: Int = 0
    var reason: String = "other"

    enum CodingKeys: String, CodingKey { case id, from, to, days, reason }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        id = c.opt(.id) ?? ""; from = c.opt(.from) ?? ""; to = c.opt(.to) ?? ""; days = c.opt(.days) ?? 0
        reason = c.opt(.reason) ?? "other"
    }
}

struct SeasonMove: Decodable, Identifiable, Hashable {
    var id: String = ""
    var from: String = ""
    var to: String = ""

    enum CodingKeys: String, CodingKey { case id, from, to }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        id = c.opt(.id) ?? ""; from = c.opt(.from) ?? ""; to = c.opt(.to) ?? ""
    }
}

struct SeasonHoursWeek: Decodable, Hashable {
    var monday: String = ""
    var hours: Double = 0

    enum CodingKeys: String, CodingKey { case monday, hours }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        monday = c.opt(.monday) ?? ""; hours = c.opt(.hours) ?? 0
    }
}

/// What the user has set (current and future only), for the edit sheets.
struct SeasonInputs: Decodable, Hashable {
    var longDay: Int? = nil
    var hoursDefault: Double? = nil
    var hoursWeeks: [SeasonHoursWeek] = []
    var blocks: [SeasonBlock] = []
    var easyWeeks: [String] = []
    var moves: [SeasonMove] = []
    var skips: [String] = []

    enum CodingKeys: String, CodingKey { case longDay, hoursDefault, hoursWeeks, blocks, easyWeeks, moves, skips }
    init() {}
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        longDay = c.opt(.longDay); hoursDefault = c.opt(.hoursDefault); hoursWeeks = c.opt(.hoursWeeks) ?? []
        blocks = c.opt(.blocks) ?? []; easyWeeks = c.opt(.easyWeeks) ?? []; moves = c.opt(.moves) ?? []
        skips = c.opt(.skips) ?? []
    }
}

struct SeasonModel: Decodable {
    var from: String = ""
    var to: String = ""
    var horizonWeeks: Int = 12
    var basis: String = "default"
    var race: SeasonRace? = nil
    var weeks: [SeasonWeek] = []
    var months: [SeasonMonth] = []
    var notes: [String] = []
    var inputs = SeasonInputs()

    enum CodingKeys: String, CodingKey { case from, to, horizonWeeks, basis, race, weeks, months, notes, inputs }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        from = c.opt(.from) ?? ""; to = c.opt(.to) ?? ""; horizonWeeks = c.opt(.horizonWeeks) ?? 12
        basis = c.opt(.basis) ?? "default"; race = c.opt(.race); weeks = c.opt(.weeks) ?? []
        months = c.opt(.months) ?? []; notes = c.opt(.notes) ?? []; inputs = c.opt(.inputs) ?? SeasonInputs()
    }

    /// Weeks grouped by month (the engine's months; one unnamed group if it sends none).
    var groups: [(label: String, weeks: [SeasonWeek])] {
        let byMonday = Dictionary(weeks.map { ($0.monday, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [(label: String, weeks: [SeasonWeek])] = []
        var used = Set<String>()
        for m in months {
            let list = m.weeks.compactMap { byMonday[$0] }
            if !list.isEmpty { out.append((m.label, list)); used.formUnion(list.map(\.monday)) }
        }
        let rest = weeks.filter { !used.contains($0.monday) }
        if !rest.isEmpty { out.append((out.isEmpty ? "" : "Later", rest)) }
        return out
    }

    /// "Gravel Fondo Schwarzwald · 14 weeks to go", or "Next 12 weeks".
    var headline: String { race?.name.isEmpty == false ? race!.name : "Next \(horizonWeeks) weeks" }
    var subheadline: String? {
        guard let r = race, !r.name.isEmpty else { return nil }
        var parts: [String] = []
        if let w = r.weeksTo { parts.append(w <= 0 ? "This week" : "\(w) week\(w == 1 ? "" : "s") to go") }
        if let l = r.label { parts.append(l) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
    /// One line for the top: the illness note ("Assumes you're well again by …") first, else the first note.
    var topNote: String? {
        notes.first { $0.localizedCaseInsensitiveContains("well again") } ?? notes.first
    }
}

// MARK: - A week's days (CoachEngine.seasonWeekJSON)

struct SeasonSession: Decodable, Hashable {
    var code: String? = nil
    var name: String = ""
    var zone: String? = nil
    var key = false
    var race = false
    var minutes: Int? = nil
    var dur: String? = nil
    var tss: Int? = nil
    var desc: String? = nil
    var pw: String? = nil
    var hr: String? = nil
    var sport: String? = nil          // B85: bike | run | multi
    var pace: String? = nil           // B85: run pace range
    var brickRun: Int? = nil          // B85: minutes of the run that ends the ride
    var brickPace: CoachRange? = nil
    /// The session as the Coach tab decodes it (structure, targets, venue, level, late efforts): what the session detail
    /// and its workout profile need. nil when the engine's session lacks required fields (older engines).
    var engine: EngineSession? = nil

    enum CodingKeys: String, CodingKey { case code, name, zone, key, race, minutes, dur, tss, desc, pw, hr, sport, pace, brick }
    private struct Brick: Decodable { var run: Int?; var pace: CoachRange? }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        code = c.opt(.code); name = c.opt(.name) ?? ""; zone = c.opt(.zone); key = c.opt(.key) ?? false
        race = c.opt(.race) ?? false
        if let m: Double = c.opt(.minutes) { minutes = Int(m) }
        dur = c.opt(.dur)
        if let t: Double = c.opt(.tss) { tss = Int(t.rounded()) }
        desc = c.opt(.desc); pw = c.opt(.pw); hr = c.opt(.hr)
        sport = c.opt(.sport); pace = c.opt(.pace)
        if let b: Brick = c.opt(.brick) { brickRun = b.run; brickPace = b.pace }
        if let cs = try? CoachSession(from: decoder) { engine = EngineSession(cs) }
    }
    var targets: String? {
        let first = kind == "run" ? pace.map { String(localized: "Pace") + " " + $0 } : pw
        let t = [first, hr].compactMap { $0 }.filter { !$0.isEmpty }
        return t.isEmpty ? nil : t.joined(separator: " · ")
    }
    /// bike | run | multi; nil for a rest day. A brick counts as both.
    var kind: String? { code == "REST" || (minutes ?? 0) <= 0 ? nil : brickRun != nil ? "multi" : (sport ?? (RunFmt.isRunCode(code ?? "") ? "run" : "bike")) }       // season-week sessions carry no sport: by code
}

/// A CoachSession in a Hashable wrapper (SeasonSession is Hashable; two sessions are equal when they would draw the same).
struct EngineSession: Hashable {
    let value: CoachSession
    init(_ v: CoachSession) { value = v }
    private var key: String { "\(value.code)|\(value.name)|\(value.minutes ?? 0)|\(String(describing: value.struct))|\(value.venue ?? "")|\(value.level ?? 0)" }
    static func == (a: EngineSession, b: EngineSession) -> Bool { a.key == b.key }
    func hash(into h: inout Hasher) { h.combine(key) }
}

struct SeasonDone: Decodable, Hashable {
    var name: String = ""
    var dur: String? = nil
    var tss: Int? = nil
    var id: Int? = nil                   // the activity
    var askFeel: Bool? = nil             // B117: a run of 20 min or more: ask how it felt

    enum CodingKeys: String, CodingKey { case name, dur, tss, id, askFeel }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        name = c.opt(.name) ?? "Ride"; dur = c.opt(.dur)
        if let t: Double = c.opt(.tss) { tss = Int(t.rounded()) }
        id = c.opt(.id); askFeel = c.opt(.askFeel)
    }
}

struct SeasonExtra: Decodable, Hashable {
    var name: String = ""
    var minutes: Int? = nil
    /// The full session (engine 39+: exercises, desc, rounds ...); nil for older engines or a payload without `desc`.
    var full: EngineExtra? = nil

    enum CodingKeys: String, CodingKey { case name, minutes }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        name = c.opt(.name) ?? ""
        if let m: Double = c.opt(.minutes) { minutes = Int(m) }
        if let x = try? CoachExtra(from: decoder) { full = EngineExtra(x) }
    }
}

/// A CoachExtra in a Hashable wrapper (SeasonExtra is Hashable).
struct EngineExtra: Hashable {
    let value: CoachExtra
    init(_ v: CoachExtra) { value = v }
    private var key: String { "\(value.code)|\(value.name)|\(value.minutes ?? 0)|\(value.exercises?.count ?? 0)|\(value.step ?? 0)" }
    static func == (a: EngineExtra, b: EngineExtra) -> Bool { a.key == b.key }
    func hash(into h: inout Hasher) { h.combine(key) }
}

struct SeasonDay: Decodable, Identifiable, Hashable {
    var date: String = ""
    var label: String = ""
    var weekday: String = ""
    var status: String = ""
    var sess: SeasonSession? = nil
    var done: [SeasonDone] = []
    var extra: SeasonExtra? = nil
    var adj: String? = nil
    var off: String? = nil
    var planned: SeasonSession? = nil     // B112: done and past days of this week: the session planned that morning
    var plannedLine: String? = nil        // B112: "Planned: Threshold intervals · 1 h 05"

    var id: String { date }
    var isToday: Bool { status == "today" }
    var isPast: Bool { status == "past" }

    enum CodingKeys: String, CodingKey { case date, label, weekday, status, sess, done, extra, adj, off, planned, plannedLine }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        date = c.opt(.date) ?? ""; label = c.opt(.label) ?? date; weekday = c.opt(.weekday) ?? ""
        status = c.opt(.status) ?? ""; sess = c.opt(.sess); done = c.opt(.done) ?? []; extra = c.opt(.extra)
        adj = lenientText(c, .adj); off = lenientText(c, .off)
        planned = c.opt(.planned); plannedLine = c.opt(.plannedLine)
    }
}

struct SeasonWeekDetail: Decodable {
    var monday: String = ""
    var week: SeasonWeek? = nil
    var days: [SeasonDay] = []

    /// Planned minutes per sport (a brick counts its run part as run)
    var sportMinutes: (bike: Int, run: Int) {
        var b = 0, r = 0
        for d in days {
            guard let s = d.sess, let m = s.minutes, m > 0, s.code != "REST" else { continue }
            if let br = s.brickRun { r += br; b += max(0, m - br) } else if s.kind == "run" { r += m } else { b += m }
        }
        return (b, r)
    }

    enum CodingKeys: String, CodingKey { case monday, week, days }
    init(from decoder: Decoder) throws {
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else { return }
        monday = c.opt(.monday) ?? ""; week = c.opt(.week); days = c.opt(.days) ?? []
    }
}

enum SeasonFmt {
    /// 9.75 → "9 h 45", 0.5 → "30 min", nil → "–" (house style, no prime marks)
    static func hours(_ h: Double?) -> String {
        guard let h else { return "–" }
        let total = Int((h * 60).rounded())
        if total < 60 { return "\(total) min" }
        let m = total % 60
        return m == 0 ? "\(total / 60) h" : "\(total / 60) h \(String(format: "%02d", m))"
    }
    /// Quarter-hour value for the steppers: "7.5 h"
    static func hoursField(_ h: Double) -> String {
        let s = h == h.rounded() ? String(Int(h)) : String(format: "%g", h)
        return "\(s) h"
    }
    static let reasons: [(key: String, label: String)] = [("holiday", "Holiday"), ("travel", "Travel"),
                                                          ("illness", "Illness"), ("other", "Other")]
    static func reasonLabel(_ key: String) -> String { reasons.first { $0.key == key }?.label ?? "Other" }
    /// "3 Dec – 9 Dec" or "3 Dec"
    static func range(_ from: String, _ to: String) -> String {
        func f(_ s: String) -> String { Fmt.localDate(s).map { $0.formatted(.dateTime.day().month(.abbreviated)) } ?? s }
        return from == to ? f(from) : "\(f(from)) – \(f(to))"
    }
    static let weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
}

// MARK: - Engine call for one week

extension CoachEngineRunner {
    /// `CoachEngine.seasonWeekJSON(json, monday, today)`: nil for an engine without it, or a week outside the season.
    /// Uses the shared, already evaluated engine (CoachEngineHost) instead of a fresh JSContext per call. Blocking.
    static func seasonWeek(engineSource: String, coachJSON: String, monday: String, today: String) -> SeasonWeekDetail? {
        guard let json = CoachEngineHost.shared.sync({ host in
                  host.callText(source: engineSource, function: "seasonWeekJSON", arguments: [coachJSON, monday, today, CoachEngineHost.optionsJSON])
              }) else { return nil }
        return try? JSONDecoder().decode(SeasonWeekDetail.self, from: Data(json.utf8))
    }
}
