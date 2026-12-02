import Foundation

// MARK: - Free-text check-in (B22): structure, rules-based parser, validation
//
// "No time Friday, knee sore" becomes a proposal of ordinary feedback entries (avail, feel, sick,
// well, rpe) that the person confirms before anything is stored. This file is pure Foundation
// (no SwiftUI, no store) so it can be unit-tested; see tests/swift/CheckInParserTests.swift.
// The free text itself is never stored or uploaded, only the confirmed entries.
//
// Mapping to existing feedback types:
//   unavailable day        -> avail  {date, minutes: 0}
//   "only 45 min"          -> avail  {date, minutes: 45}
//   tired / sore / knee    -> feel   {date, value 2, tags}   (there is no injury type: "sore" tag, today's session only)
//   felt great / good      -> feel   {date, value 5 / 4 / 3}
//   sick / krank           -> sick   {value neck | body}
//   well again             -> well
//   RPE n / "too hard"     -> rpe    {value 1...5} for the newest unrated key session

struct CheckInItem: Identifiable, Equatable {
    enum Kind: Equatable {
        case unavailable(date: String)
        case limited(date: String, minutes: Int)
        case feel(date: String, value: Int, tags: [String])
        case sick(severity: String)          // "neck" | "body"
        case well
        case rpe(Int)                        // 1...5
    }
    let id = UUID()
    var kind: Kind
    /// Display only (for example "knee sore"); never stored or uploaded.
    var detail: String? = nil
}

struct CheckInProposal: Identifiable {
    enum Source { case deviceModel, rules }
    let id = UUID()
    var items: [CheckInItem]
    var source: Source
    var notes: [String] = []
    var today: Date = Date()
    var calendar: Calendar = .current

    func label(_ item: CheckInItem) -> String {
        CheckInLabels.label(item, dates: CheckInDates(today: today, calendar: calendar))
    }
    /// "Friday unavailable · knee sore (easier session today)"
    var summary: String { items.map(label).joined(separator: " · ") }
}

/// Dates relative to today in the person's calendar and time zone.
struct CheckInDates {
    let today: Date
    let calendar: Calendar
    private let start: Date
    private let formatter: DateFormatter

    init(today: Date, calendar: Calendar) {
        self.today = today
        self.calendar = calendar
        self.start = calendar.startOfDay(for: today)
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "yyyy-MM-dd"
        self.formatter = f
    }

    var todayISO: String { formatter.string(from: start) }
    /// 1 = Sunday … 7 = Saturday
    var todayWeekday: Int { calendar.component(.weekday, from: start) }

    func iso(offset: Int) -> String {
        formatter.string(from: calendar.date(byAdding: .day, value: offset, to: start) ?? start)
    }
    func date(fromISO s: String) -> Date? { formatter.date(from: s) }
    /// Days from today (negative = past); nil when not a valid yyyy-MM-dd date.
    func offset(ofISO s: String) -> Int? {
        guard s.count == 10, let d = formatter.date(from: s), formatter.string(from: d) == s else { return nil }
        return calendar.dateComponents([.day], from: start, to: calendar.startOfDay(for: d)).day
    }
    /// Days until the next given weekday (0 = today).
    func nextOffset(weekday: Int) -> Int { (weekday - todayWeekday + 7) % 7 }
}

enum CheckInLabels {
    static func dayName(_ iso: String, dates: CheckInDates) -> String {
        guard let off = dates.offset(ofISO: iso), let d = dates.date(fromISO: iso) else { return iso }
        switch off {
        case 0: return "today"
        case 1: return "tomorrow"
        case -1: return "yesterday"
        default:
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US")
            f.calendar = dates.calendar
            f.timeZone = dates.calendar.timeZone
            f.dateFormat = (off > 1 && off < 7) ? "EEEE" : "EEE d MMM"
            return f.string(from: d)
        }
    }

    static func label(_ item: CheckInItem, dates: CheckInDates) -> String {
        switch item.kind {
        case .unavailable(let d):
            let n = dayName(d, dates: dates)
            return (n == "today" || n == "tomorrow" || n == "yesterday") ? "No time \(n)" : "\(n) unavailable"
        case .limited(let d, let m):
            return "Only \(m >= 60 && m % 60 == 0 ? "\(m / 60) h" : "\(m) min") \(dayName(d, dates: dates) == "today" ? "today" : "on \(dayName(d, dates: dates))")"
        case .feel(let d, let v, let tags):
            let n = dayName(d, dates: dates)
            let tagNames = ["legs": "heavy legs", "stress": "stressed", "sleep": "slept badly", "sore": "sore"]
            var what = item.detail ?? tags.compactMap { tagNames[$0] }.joined(separator: ", ")
            if what.isEmpty { what = ["2": "feeling worse than usual", "3": "feeling normal", "4": "feeling good", "5": "feeling great"][String(v)] ?? "feeling off" }
            let when = n == "today" ? "" : "\(n): "
            if v <= 2 || !tags.isEmpty {
                return "\(when)\(what) (easier session \(n == "today" ? "today" : "that day"))"
            }
            return "\(when)\(what)"
        case .sick(let s):
            return s == "body" ? "Sick: fever or body aches (full rest)" : "Sick: above the neck (easy riding at most)"
        case .well:
            return "Well again (gradual return)"
        case .rpe(let v):
            let names = [1: "easy", 2: "moderate", 3: "hard", 4: "very hard", 5: "too hard to finish"]
            return "Last key session felt \(names[v] ?? "hard")"
        }
    }
}

// MARK: - Validation of model output (the on-device model never writes entries directly)

struct RawCheckInEntry {
    var kind: String            // unavailable | limited_time | feel | sick | well | rpe
    var date: String = ""       // yyyy-MM-dd
    var minutes: Int = 0
    var value: Int = 0
    var tags: [String] = []
    var severity: String = ""
    var detail: String = ""
}

enum CheckInValidator {
    static let tags = ["legs", "stress", "sleep", "sore"]

    /// Keeps only entries that fit the existing feedback types and value ranges.
    static func validate(_ raws: [RawCheckInEntry], dates: CheckInDates, canRate: Bool) -> [CheckInItem] {
        var out: [CheckInItem] = []
        func validDate(_ s: String) -> String? {
            guard let off = dates.offset(ofISO: s), (-7...60).contains(off) else { return nil }
            return s
        }
        for r in raws {
            let detail = cleanDetail(r.detail)
            switch r.kind {
            case "unavailable":
                if let d = validDate(r.date) { out.append(CheckInItem(kind: .unavailable(date: d))) }
            case "limited_time":
                if let d = validDate(r.date), (10...600).contains(r.minutes) {
                    out.append(CheckInItem(kind: .limited(date: d, minutes: r.minutes)))
                }
            case "feel":
                let d = validDate(r.date) ?? dates.todayISO
                guard (2...5).contains(r.value) else { continue }
                let t = r.tags.filter { tags.contains($0) }
                out.append(CheckInItem(kind: .feel(date: d, value: r.value, tags: Array(Set(t)).sorted()), detail: detail))
            case "sick":
                if r.severity == "neck" || r.severity == "body" { out.append(CheckInItem(kind: .sick(severity: r.severity))) }
            case "well":
                out.append(CheckInItem(kind: .well))
            case "rpe":
                if canRate, (1...5).contains(r.value) { out.append(CheckInItem(kind: .rpe(r.value))) }
            default:
                continue
            }
        }
        return CheckInParser.merge(out)
    }

    /// Short display text only: letters, spaces and hyphens, at most 30 characters.
    static func cleanDetail(_ s: String) -> String? {
        let t = String(s.filter { $0.isLetter || $0 == " " || $0 == "-" }.prefix(30)).trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? nil : t
    }
}

// MARK: - Deterministic parser (English + German)

enum CheckInParser {
    static func parse(_ text: String, today: Date = Date(), calendar: Calendar = .current, canRate: Bool = true) -> CheckInProposal {
        let dates = CheckInDates(today: today, calendar: calendar)
        var items: [CheckInItem] = []
        var notes: [String] = []
        var pending: [String] = []          // dates from a clause that said nothing else ("Friday? no time")

        let prepared = prepare(fold(text), dates: dates)
        for raw in splitClauses(prepared) {
            let c = Clause(raw)
            if c.tokens.isEmpty { continue }
            let clauseDates = resolveDates(c.tokens, dates: dates)
            var produced = false

            // well again
            if c.hasPhrase(wellPhrases) || (c.has(["gesund", "genesen"]) && !c.hasPhrase(["nicht gesund"])) {
                items.append(CheckInItem(kind: .well)); produced = true
            }

            // sick
            var sick = false
            if !c.hasPhrase(notSickPhrases) && !produced {
                let words = c.has(sickWords) || c.hasPrefix(sickStems) || c.hasPhrase(sickPhrases)
                let sickOf = c.hasPhrase(["sick of", "ill of", "krank von"])
                if words && !sickOf {
                    sick = true
                    let body = c.has(bodyWords) || c.hasPrefix(bodyStems) || c.hasPhrase(bodyPhrases)
                    items.append(CheckInItem(kind: .sick(severity: body ? "body" : "neck")))
                    produced = true
                }
            }

            // availability
            var unavailableHit = false
            if let m = limitedMinutes(c) {
                let ds = !clauseDates.isEmpty ? clauseDates : (pending.isEmpty ? [dates.todayISO] : pending)
                for d in ds { items.append(CheckInItem(kind: .limited(date: d, minutes: m))) }
                unavailableHit = true; produced = true
            } else if c.hasPhrase(unavailablePhrases) {
                let ds = !clauseDates.isEmpty ? clauseDates : (pending.isEmpty ? [dates.todayISO] : pending)
                for d in ds { items.append(CheckInItem(kind: .unavailable(date: d))) }
                unavailableHit = true; produced = true
            }

            // how a session felt
            if let r = rpeValue(c) {
                if canRate { items.append(CheckInItem(kind: .rpe(r))); produced = true }
                else { notes.append("No recent key session to rate, so the session rating was skipped.") }
            }

            // how you feel
            if !sick, let f = feel(c) {
                let d = unavailableHit ? dates.todayISO : (clauseDates.first ?? dates.todayISO)
                items.append(CheckInItem(kind: .feel(date: d, value: f.value, tags: f.tags), detail: f.detail))
                produced = true
            }

            if produced { pending = [] }
            else if !clauseDates.isEmpty { pending = clauseDates }
        }
        return CheckInProposal(items: merge(items), source: .rules, notes: Array(Set(notes)).sorted(), today: today, calendar: calendar)
    }

    // MARK: Merging

    /// One availability entry and one feel entry per day, one sick / well entry; later clauses win for
    /// availability, the lowest feel value counts, tags are combined.
    static func merge(_ items: [CheckInItem]) -> [CheckInItem] {
        var out: [CheckInItem] = []
        for it in items {
            switch it.kind {
            case .unavailable(let d), .limited(let d, _):
                out.removeAll { o in
                    switch o.kind { case .unavailable(let x), .limited(let x, _): return x == d; default: return false }
                }
                out.append(it)
            case .feel(let d, let v, let t):
                if let i = out.firstIndex(where: { if case .feel(let x, _, _) = $0.kind { return x == d } else { return false } }),
                   case .feel(_, let v0, let t0) = out[i].kind {
                    let det = [out[i].detail, it.detail].compactMap { $0 }.filter { !$0.isEmpty }
                    var seen = Set<String>()
                    let joined = det.filter { seen.insert($0).inserted }.joined(separator: ", ")
                    out[i] = CheckInItem(kind: .feel(date: d, value: min(v, v0), tags: Array(Set(t + t0)).sorted()),
                                         detail: joined.isEmpty ? nil : joined)
                } else { out.append(it) }
            case .sick(let s):
                if let i = out.firstIndex(where: { if case .sick = $0.kind { return true } else { return false } }) {
                    if s == "body" { out[i] = it }
                } else { out.append(it) }
            case .well:
                if !out.contains(where: { $0.kind == .well }) { out.append(it) }
            case .rpe:
                out.removeAll { if case .rpe = $0.kind { return true } else { return false } }
                out.append(it)
            }
        }
        // sick and well in one message: the later statement is not knowable; keep both out of the way
        if out.contains(where: { if case .sick = $0.kind { return true } else { return false } }) && out.contains(where: { $0.kind == .well }) {
            out.removeAll { $0.kind == .well }
        }
        return out
    }

    // MARK: Vocabulary (folded: lowercase, no diacritics, ß = ss, no apostrophes)

    private static let wellPhrases = ["well again", "healthy again", "wieder gesund", "wieder fit", "recovered", "nicht mehr krank",
                                      "no longer sick", "not sick anymore", "over the flu", "over my cold", "fully recovered"]
    private static let notSickPhrases = ["not sick", "nicht krank", "no fever", "kein fieber", "keine erkaltung"]
    private static let sickWords: Set<String> = ["sick", "ill", "flu", "fever", "feverish", "cough", "coughing", "husten", "schnupfen",
                                                 "krank", "erkaltet", "grippe", "fieber", "nauseous", "vomiting", "diarrhea", "durchfall"]
    private static let sickStems = ["krank", "erkalt", "grippe", "fieber", "halsschmerz"]
    private static let sickPhrases = ["sore throat", "runny nose", "a cold", "have a cold", "got a cold", "stomach bug", "magen darm"]
    private static let bodyWords: Set<String> = ["fever", "feverish", "fieber", "flu", "grippe", "chest", "brust", "cough", "coughing", "husten",
                                                 "vomiting", "diarrhea", "durchfall"]
    private static let bodyStems = ["fieber", "grippe", "gliederschmerz"]
    private static let bodyPhrases = ["body aches", "aching body", "chest cold"]

    private static let unavailablePhrases = ["no time", "not time", "keine zeit", "kein zeit", "no training", "kein training", "no riding", "no ride",
                                             "no cycling", "no workout", "no workouts", "cant ride", "cant train", "cant make it", "cannot ride",
                                             "cannot train", "couldnt ride", "not available", "unavailable", "busy", "day off", "rest day",
                                             "ruhetag", "kann nicht fahren", "kann nicht trainieren", "kann nicht radeln", "geht nicht",
                                             "nicht moglich", "nicht verfugbar", "beschaftigt", "verhindert", "kein sport", "skip", "fallt aus",
                                             "nicht fahren", "nicht trainieren"]

    private static let tiredWords: Set<String> = ["tired", "exhausted", "fatigued", "fatigue", "knackered", "drained", "wiped", "shattered",
                                                  "mude", "muede", "erschopft", "erschoepft", "kaputt", "platt", "fertig", "schlapp", "worse",
                                                  "schlechter", "miserable", "awful", "terrible", "elend"]
    private static let lowPhrases = ["feel bad", "feeling bad", "felt bad", "fuhle mich schlecht", "fuhl mich schlecht", "geht mir schlecht",
                                     "gehts mir schlecht", "mir gehts nicht gut"]
    private static let sleepPhrases = ["slept badly", "slept bad", "bad sleep", "poor sleep", "didnt sleep", "little sleep", "schlecht geschlafen", "nicht gut geschlafen",
                                       "wenig schlaf", "kaum geschlafen", "schlechter schlaf", "nicht geschlafen", "short night"]
    private static let heavyWords: Set<String> = ["heavy", "schwer", "schwere", "schweren", "tired", "mude", "muede", "dead", "leer", "lead"]
    private static let legWords: Set<String> = ["leg", "legs", "bein", "beine", "beinen"]
    private static let symptomWords: Set<String> = ["sore", "pain", "painful", "pains", "hurts", "hurt", "hurting", "ache", "aches", "aching", "achy",
                                                    "weh", "wehtut", "zerrung", "gezerrt", "verletzt", "verletzung", "injured", "injury", "strained",
                                                    "strain", "stiff", "steif", "muskelkater", "entzundet", "swollen", "geschwollen", "tender",
                                                    "twinge", "stechen", "sticht", "ziehen", "zieht"]
    private static let painWords: Set<String> = ["pain", "painful", "pains", "schmerz", "schmerzen", "hurts", "hurt", "hurting", "weh"]
    private static let improveWords: Set<String> = ["better", "besser", "fine", "ok", "okay", "gone", "weg", "healed", "ausgeheilt", "fixed", "good", "gut"]
    private static let improvePhrases = ["no pain", "pain free", "painfree", "not sore", "no longer sore", "kein schmerz", "keine schmerzen",
                                         "nicht mehr weh", "schmerzfrei", "tut nicht mehr weh"]
    private static let weakParts: Set<String> = ["back", "hand", "arm", "neck", "leg", "legs"]
    private static let parts: [String: String] = [
        "knee": "knee", "knees": "knee", "knie": "knee", "ankle": "ankle", "knochel": "ankle", "knoechel": "ankle",
        "achilles": "achilles", "achillessehne": "achilles", "hip": "hip", "hufte": "hip", "huefte": "hip",
        "shoulder": "shoulder", "schulter": "shoulder", "calf": "calf", "wade": "calf", "waden": "calf",
        "hamstring": "hamstring", "hamstrings": "hamstring", "muscle": "muscle", "muskel": "muscle", "muskeln": "muscle",
        "back": "back", "rucken": "back", "ruecken": "back", "foot": "foot", "fuss": "foot", "neck": "neck", "nacken": "neck",
        "thigh": "thigh", "oberschenkel": "thigh", "leg": "leg", "legs": "legs", "bein": "leg", "beine": "legs",
        "wrist": "wrist", "handgelenk": "wrist", "elbow": "elbow", "ellbogen": "elbow", "ellenbogen": "elbow",
        "arm": "arm", "hand": "hand", "shin": "shin", "schienbein": "shin"]
    private static let greatWords: Set<String> = ["great", "fantastic", "awesome", "excellent", "super", "topfit", "prima", "hervorragend", "bestens", "amazing"]
    private static let goodWords: Set<String> = ["good", "gut", "strong"]
    private static let normalWords: Set<String> = ["ok", "okay", "fine", "normal", "soso"]
    private static let negations: Set<String> = ["not", "nicht", "never", "nie", "kaum", "isnt", "wasnt", "arent", "werent", "dont"]
    private static let sessionWords: Set<String> = ["ride", "workout", "session", "training", "einheit", "ausfahrt", "intervals", "intervalle",
                                                    "run", "lauf", "fahrt", "interval", "rennen", "race", "trainingseinheit"]

    // MARK: Clauses and normalisation

    struct Clause {
        let s: String               // tokens joined by single spaces
        let tokens: [String]
        init(_ raw: String) {
            tokens = raw.split { !$0.isLetter && !$0.isNumber }.map(String.init)
            s = tokens.joined(separator: " ")
        }
        func has(_ words: Set<String>) -> Bool { tokens.contains { words.contains($0) } }
        func hasPrefix(_ stems: [String]) -> Bool { tokens.contains { t in stems.contains { t.hasPrefix($0) } } }
        func hasPhrase(_ phrases: [String]) -> Bool {
            let padded = " \(s) "
            return phrases.contains { padded.contains(" \($0) ") }
        }
        func previous(of i: Int) -> String { i > 0 ? tokens[i - 1] : "" }
    }

    static func fold(_ s: String) -> String {
        var t = s.lowercased().replacingOccurrences(of: "ß", with: "ss")
        t = t.folding(options: [.diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        for ch in ["'", "\u{2019}", "`"] { t = t.replacingOccurrences(of: ch, with: "") }
        return t
    }

    /// Dates become one-word placeholders (datetag20261203) and decimals are protected from sentence splitting.
    private static func prepare(_ s: String, dates: CheckInDates) -> String {
        var out = replace(s, pattern: #"\b(\d{4})-(\d{2})-(\d{2})\b"#) { g in
            let iso = "\(g[1])-\(g[2])-\(g[3])"
            return dates.offset(ofISO: iso) != nil ? " datetag\(g[1])\(g[2])\(g[3]) " : " "
        }
        out = replace(out, pattern: #"\b(\d{1,2})\.(\d{1,2})\.(?!\d)"#) { g in
            guard let day = Int(g[1]), let month = Int(g[2]) else { return " " }
            let year = dates.calendar.component(.year, from: dates.today)
            for y in [year, year + 1] {
                let iso = String(format: "%04d-%02d-%02d", y, month, day)
                if let off = dates.offset(ofISO: iso), off >= -30 { return " datetag\(String(format: "%04d%02d%02d", y, month, day)) " }
            }
            return " "
        }
        out = replace(out, pattern: #"(\d)[.,](\d)"#) { g in "\(g[1])x\(g[2])" }
        return out
    }

    private static func splitClauses(_ s: String) -> [String] {
        var t = s
        for sep in [" but ", " aber ", " however ", " doch ", " sonst "] { t = t.replacingOccurrences(of: sep, with: ",") }
        return t.components(separatedBy: CharacterSet(charactersIn: ",;.!?\n:()"))
    }

    private static func replace(_ s: String, pattern: String, _ transform: ([String]) -> String) -> String {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return s }
        let ns = s as NSString
        var out = s as NSString
        for m in re.matches(in: s, range: NSRange(location: 0, length: ns.length)).reversed() {
            var groups: [String] = []
            for i in 0..<m.numberOfRanges {
                let r = m.range(at: i)
                groups.append(r.location == NSNotFound ? "" : ns.substring(with: r))
            }
            out = out.replacingCharacters(in: m.range, with: transform(groups)) as NSString
        }
        return out as String
    }

    private static func captures(_ s: String, pattern: String) -> [String]? {
        guard let re = try? NSRegularExpression(pattern: pattern) else { return nil }
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return (0..<m.numberOfRanges).map { i in
            let r = m.range(at: i)
            return r.location == NSNotFound ? "" : ns.substring(with: r)
        }
    }

    // MARK: Dates

    private static let weekdayWords: [(Int, [String])] = [
        (2, ["monday", "mon", "montag", "montags", "mondays"]),
        (3, ["tuesday", "tue", "tues", "dienstag", "dienstags", "tuesdays"]),
        (4, ["wednesday", "wed", "mittwoch", "mittwochs", "wednesdays"]),
        (5, ["thursday", "thu", "thur", "thurs", "donnerstag", "donnerstags", "thursdays"]),
        (6, ["friday", "fri", "freitag", "freitags", "fridays"]),
        (7, ["saturday", "samstag", "samstags", "sonnabend", "saturdays"]),
        (1, ["sunday", "sonntag", "sonntags", "sundays"])]

    private static func resolveDates(_ tokens: [String], dates: CheckInDates) -> [String] {
        var out: [String] = []
        func add(_ iso: String) { if !out.contains(iso) { out.append(iso) } }
        for (i, t) in tokens.enumerated() {
            let prev = i > 0 ? tokens[i - 1] : ""
            if t.hasPrefix("datetag"), t.count == 15 {
                let d = String(t.dropFirst(7))
                add("\(d.prefix(4))-\(d.dropFirst(4).prefix(2))-\(d.suffix(2))")
            } else if t == "today" || t == "heute" || t == "tonight" {
                add(dates.iso(offset: 0))
            } else if t == "tomorrow" {
                add(dates.iso(offset: prev == "after" ? 2 : 1))
            } else if t == "morgen" {
                if prev != "heute" && prev != "gestern" { add(dates.iso(offset: 1)) }
            } else if t == "ubermorgen" || t == "uebermorgen" {
                add(dates.iso(offset: 2))
            } else if t == "yesterday" || t == "gestern" {
                add(dates.iso(offset: -1))
            } else if t == "weekend" || t == "wochenende" {
                if dates.todayWeekday != 1 { add(dates.iso(offset: dates.nextOffset(weekday: 7))) }
                add(dates.iso(offset: dates.nextOffset(weekday: 1)))
            } else if let wd = weekdayWords.first(where: { $0.1.contains(t) })?.0 {
                var off = dates.nextOffset(weekday: wd)
                if off == 0 && ["next", "nachsten", "nachste", "kommenden", "kommende"].contains(prev) { off = 7 }
                add(dates.iso(offset: off))
            }
        }
        return out
    }

    // MARK: Numbers

    private static func limitedMinutes(_ c: Clause) -> Int? {
        let hourUnits: Set<String> = ["h", "hr", "hrs", "hour", "hours", "stunde", "stunden", "std"]
        let units = "min|mins|minutes|minuten|h|hr|hrs|hour|hours|stunde|stunden|std"
        func minutes(_ g: [String], _ ni: Int, _ ui: Int) -> Int? {
            guard let n = Int(g[ni]) else { return nil }
            let m = hourUnits.contains(g[ui]) ? n * 60 : n
            return (10...600).contains(m) ? m : nil
        }
        if let g = captures(c.s, pattern: "\\b(?:only|just|nur|max|maximal|maximum|hochstens|bis zu|up to|at most) (\\d{1,3}) ?(\(units))\\b"),
           let m = minutes(g, 1, 2) { return m }
        if let g = captures(c.s, pattern: "\\b(\\d{1,3}) ?(\(units)) (?:only|max|maximum|nur)\\b"),
           let m = minutes(g, 1, 2) { return m }
        if c.hasPhrase(["half an hour", "halbe stunde", "halbstunde", "nur ne halbe stunde"]) && c.hasPhrase(["only", "just", "nur", "max"]) { return 30 }
        if captures(c.s, pattern: "\\b(?:only|just|nur) (?:an|a|one|eine|ne|1) (?:hour|stunde)\\b") != nil { return 60 }
        return nil
    }

    /// RPE on a 1…10 scale ("RPE 7", "7/10") or in words; mapped to the app's 1…5 scale.
    private static func rpeValue(_ c: Clause) -> Int? {
        func scale(_ n: Int) -> Int? {
            guard (1...10).contains(n) else { return nil }
            return [1, 1, 1, 2, 2, 3, 3, 4, 4, 5][n - 1]
        }
        if let g = captures(c.s, pattern: "\\brpe (\\d{1,2})\\b"), let n = Int(g[1]) { return scale(n) }
        let hasSession = c.has(sessionWords)
        if let g = captures(c.s, pattern: "\\b(\\d{1,2}) ?(?:von|of|out of) ?10\\b"), hasSession, let n = Int(g[1]) { return scale(n) }
        guard hasSession, !c.has(legWords) else { return nil }
        if c.hasPhrase(["too hard", "couldnt finish", "could not finish", "zu hart", "nicht geschafft", "abgebrochen", "aufgegeben", "gave up", "bonked"]) { return 5 }
        if c.hasPhrase(["very hard", "sehr hart", "sehr anstrengend", "brutal", "brutally hard"]) { return 4 }
        if c.has(["hard", "hart", "anstrengend", "tough", "schwer"]) { return 3 }
        if c.has(["easy", "leicht", "locker"]) { return 1 }
        return nil
    }

    // MARK: How you feel

    private struct Feel { var value: Int; var tags: [String]; var detail: String? }

    private static func feel(_ c: Clause) -> Feel? {
        var value: Int? = nil
        var tags: [String] = []
        var details: [String] = []
        func low(_ v: Int) { value = min(value ?? v, v) }

        // heavy legs
        let legsHeavy = c.has(legWords) && c.has(heavyWords)
        if legsHeavy { low(2); tags.append("legs"); details.append("heavy legs") }

        // injury / pain / soreness
        let part = c.tokens.compactMap { parts[$0] }.first
        let symptom = c.has(symptomWords) || c.hasPrefix(["schmerz"])
        let trigger = symptom || (part != nil && !weakParts.contains(part!))
        var improved = false
        if trigger {
            if c.hasPhrase(improvePhrases) || (c.has(improveWords) && !c.hasPhrase(["not good", "nicht gut"])) {
                improved = true
                details.append("\(part ?? "pain") better")
            } else {
                low(2); tags.append("sore")
                let kind = (c.has(painWords) || c.hasPrefix(["schmerz"])) ? "pain" : "sore"
                details.append(part.map { "\($0) \(kind)" } ?? kind)
            }
        }

        if c.hasPhrase(sleepPhrases) { low(2); tags.append("sleep"); details.append("slept badly") }
        if c.hasPrefix(["stress"]) { low(2); tags.append("stress"); details.append("stressed") }
        if c.has(tiredWords) || c.hasPhrase(lowPhrases) {
            low(2)
            if details.isEmpty { details.append("tired") }
        }

        if value == nil && !improved {
            for (i, t) in c.tokens.enumerated() {
                let neg = negations.contains(c.previous(of: i))
                if greatWords.contains(t) { value = neg ? 2 : 5; if neg { details.append("not feeling great") }; break }
                if goodWords.contains(t) { value = neg ? 2 : 4; if neg { details.append("not feeling good") }; break }
                if normalWords.contains(t) && c.hasPhrase(["feel", "feeling", "felt", "fuhle", "fuhl", "geht", "gehts", "bin", "ist"]) {
                    value = neg ? 2 : 3; break
                }
            }
        }
        if improved && value == nil { value = 3 }
        guard let v = value else { return nil }
        var seen = Set<String>()
        let uniqueTags = tags.filter { seen.insert($0).inserted }.sorted()
        return Feel(value: v, tags: uniqueTags, detail: details.isEmpty ? nil : details.joined(separator: ", "))
    }
}
