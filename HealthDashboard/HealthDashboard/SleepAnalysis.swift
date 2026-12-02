import Foundation

/// One Apple Health sleep sample, reduced to what the analysis needs (no HealthKit types, so it stays pure).
struct SleepSegment: Equatable {
    enum Kind: Equatable {
        case inBed, unspecified, awake, core, rem, deep

        /// When several sources overlap (iPhone "in bed", an app's "asleep", the Watch's stages) the more
        /// specific value wins: a stage beats awake, awake beats an unspecified "asleep", which beats "in bed".
        var rank: Int {
            switch self {
            case .inBed: return 1
            case .unspecified: return 2
            case .awake: return 3
            case .core, .rem, .deep: return 4
            }
        }
        var isAsleep: Bool { self == .unspecified || self == .core || self == .rem || self == .deep }
    }
    let start: Date
    let end: Date
    let kind: Kind
}

/// One night's sleep, from the samples of one "sleep day" (18:00 to 18:00, filed under the wake-up date).
struct SleepNight: Equatable {
    var coreMin = 0.0, deepMin = 0.0, remMin = 0.0, unspecifiedMin = 0.0
    /// Awake between falling asleep and waking up (main sleep only).
    var awakeMin = 0.0
    var inBedMin: Double?
    var onset: Date?
    var wake: Date?
    /// nil when the source gave no stage data (then awake periods are unknown, not zero).
    var awakenings: Int?
    var hasStages = false
    var asleepMin: Double { coreMin + deepMin + remMin + unspecifiedMin }
}

enum SleepAnalysis {
    /// A pause longer than this between two asleep periods starts a separate sleep (a nap is not the night).
    static let sessionGap: TimeInterval = 2 * 3600
    /// Awake periods shorter than this are not counted as awakenings.
    static let minAwakening: TimeInterval = 2 * 60

    /// Overlapping samples from several sources become one gap-free timeline: for every stretch of time
    /// the highest-ranked kind that covers it. Neighbouring stretches of the same kind are joined.
    static func flatten(_ segments: [SleepSegment]) -> [SleepSegment] {
        let valid = segments.filter { $0.end > $0.start }
        let cuts = Array(Set(valid.flatMap { [$0.start, $0.end] })).sorted()
        guard cuts.count > 1 else { return [] }
        var out: [SleepSegment] = []
        for i in 0..<(cuts.count - 1) {
            let a = cuts[i], b = cuts[i + 1]
            var best: SleepSegment.Kind?
            for s in valid where s.start <= a && s.end >= b {
                if best == nil || s.kind.rank > best!.rank { best = s.kind }
            }
            guard let kind = best else { continue }
            if let last = out.last, last.kind == kind, last.end == a {
                out[out.count - 1] = SleepSegment(start: last.start, end: b, kind: kind)
            } else {
                out.append(SleepSegment(start: a, end: b, kind: kind))
            }
        }
        return out
    }

    /// Total length of the union of the given intervals, in seconds.
    static func unionSeconds(_ intervals: [(Date, Date)]) -> TimeInterval {
        var total: TimeInterval = 0
        var current: (Date, Date)?
        for iv in intervals.sorted(by: { $0.0 < $1.0 }) {
            if let c = current, iv.0 <= c.1 {
                current = (c.0, max(c.1, iv.1))
            } else {
                if let c = current { total += c.1.timeIntervalSince(c.0) }
                current = iv
            }
        }
        if let c = current { total += c.1.timeIntervalSince(c.0) }
        return total
    }

    /// Stage minutes, in bed, onset, wake time and awakenings of one sleep day. nil when nothing was asleep.
    static func analyze(_ segments: [SleepSegment]) -> SleepNight? {
        let flat = flatten(segments)
        let asleep = flat.filter { $0.kind.isAsleep }
        guard !asleep.isEmpty else { return nil }

        // Sleeps separated by a long pause; the longest one is the night.
        var sessions: [(start: Date, end: Date, asleep: TimeInterval)] = []
        for seg in asleep {
            if let last = sessions.last, seg.start.timeIntervalSince(last.end) <= sessionGap {
                sessions[sessions.count - 1] = (last.start, seg.end, last.asleep + seg.end.timeIntervalSince(seg.start))
            } else {
                sessions.append((seg.start, seg.end, seg.end.timeIntervalSince(seg.start)))
            }
        }
        guard let main = sessions.max(by: { $0.asleep < $1.asleep }) else { return nil }

        var night = SleepNight()
        night.onset = main.start
        night.wake = main.end
        for seg in flat {
            let minutes = seg.end.timeIntervalSince(seg.start) / 60
            switch seg.kind {
            case .core: night.coreMin += minutes
            case .deep: night.deepMin += minutes
            case .rem: night.remMin += minutes
            case .unspecified: night.unspecifiedMin += minutes
            case .awake, .inBed: break
            }
        }
        night.hasStages = flat.contains { $0.kind == .core || $0.kind == .deep || $0.kind == .rem || $0.kind == .awake }

        let awakeInside = flat.filter { $0.kind == .awake && $0.start >= main.start && $0.end <= main.end }
        night.awakeMin = awakeInside.reduce(0) { $0 + $1.end.timeIntervalSince($1.start) / 60 }
        if night.hasStages {
            night.awakenings = awakeInside.filter { $0.end.timeIntervalSince($0.start) >= minAwakening }.count
        }

        // In bed: the "in bed" samples when a source wrote them; otherwise first sleep to waking up.
        let inBed = unionSeconds(segments.filter { $0.kind == .inBed && $0.end > $0.start }.map { ($0.start, $0.end) })
        night.inBedMin = (inBed > 0 ? inBed : main.end.timeIntervalSince(main.start)) / 60
        return night
    }

    /// Minutes since 00:00 (local time) of `day`, negative for the evening before. Uses the calendar's clock
    /// time, so a night with a daylight-saving change still shows the clock times the person saw.
    static func minutesSinceMidnight(_ t: Date, relativeTo day: Date, calendar cal: Calendar = .current) -> Double {
        let c = cal.dateComponents([.hour, .minute], from: t)
        let dayDiff = cal.dateComponents([.day], from: cal.startOfDay(for: day), to: cal.startOfDay(for: t)).day ?? 0
        return Double(dayDiff * 1440 + (c.hour ?? 0) * 60 + (c.minute ?? 0))
    }

    /// Sleeping wrist temperature minus the median of the previous nights (up to 30 days back, at least 5 values).
    /// The server computes the same value (cloud/src/model/health_ingest.js wristTempDeviations); this is the fallback
    /// for nights only this phone has.
    static func wristTempDeviation(of m: HealthMetric, in all: [HealthMetric], calendar cal: Calendar = .current) -> Double? {
        if let d = m.wrist_temp_dev_c { return d }
        guard let t = m.wrist_temp_c, let day = m.day else { return nil }
        let base = all.compactMap { o -> Double? in
            guard let v = o.wrist_temp_c, let od = o.day, od < day,
                  let gap = cal.dateComponents([.day], from: od, to: day).day, gap <= 30 else { return nil }
            return v
        }.sorted()
        guard base.count >= 5 else { return nil }
        let mid = base.count / 2
        let median = base.count % 2 == 1 ? base[mid] : (base[mid - 1] + base[mid]) / 2
        return ((t - median) * 100).rounded() / 100
    }
}

extension HealthMetric {
    /// Minutes asleep according to the stages (nil when the night has no stage data).
    var stageAsleepMin: Double? {
        let parts = [sleep_core_min, sleep_deep_min, sleep_rem_min, sleep_unspec_min].compactMap { $0 }
        return parts.isEmpty ? nil : parts.reduce(0, +)
    }
    var hasSleepDetail: Bool { stageAsleepMin != nil }
}
