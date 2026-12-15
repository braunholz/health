import Foundation
import UIKit
import HealthKit
import BackgroundTasks

/// Reads daily HRV, resting heart rate, sleep (with stages and overnight vitals), steps, VO2max and body weight from Apple Health and
/// uploads them to health_upload.php next to the web dashboard. The Cloudflare Worker
/// stores them with the other data.
///
/// Triggers: opening the app, background refresh (best effort, iOS decides when),
/// and the "Sync Apple Health data" Shortcuts action (e.g. when the wake-up alarm stops).
/// Health data can only be read while the iPhone is unlocked.
@MainActor
final class HealthSync: ObservableObject {
    static let shared = HealthSync()
    nonisolated static let refreshTaskID = "healthcoach.healthsync"

    @Published private(set) var isSyncing = false
    @Published private(set) var connected: Bool
    @Published private(set) var lastSync: Date?
    @Published private(set) var lastResult: String?
    @Published private(set) var lastError: String?
    /// Days read from Apple Health on this phone (shown immediately, before the server has them).
    @Published private(set) var localDays: [HealthMetric] = []

    private let healthStore = HKHealthStore()
    private let defaults = UserDefaults.standard

    var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    private init() {
        connected = defaults.bool(forKey: "healthConnected")
        lastSync = defaults.object(forKey: "healthLastSync") as? Date
        if let data = defaults.data(forKey: "healthLocalDays"),
           let days = try? JSONDecoder().decode([HealthMetric].self, from: data) {
            localDays = days
        }
    }

    /// Sign-out / account deletion (B105): forget this account's Health days and sync state (the keys are already removed).
    func resetLocal() {
        connected = false
        lastSync = nil
        lastResult = nil
        lastError = nil
        localDays = []
    }

    private var readTypes: Set<HKObjectType> {
        [HKQuantityType(.heartRateVariabilitySDNN), HKQuantityType(.restingHeartRate),
         HKQuantityType(.stepCount), HKCategoryType(.sleepAnalysis),
         HKQuantityType(.vo2Max), HKQuantityType(.bodyMass),
         // sleep detail (B57): iOS only shows the sheet for types it hasn't asked about yet
         HKQuantityType(.heartRate), HKQuantityType(.respiratoryRate), HKQuantityType(.oxygenSaturation),
         HKQuantityType(.appleSleepingWristTemperature),
         // daily scores (B58): active energy (heart rate is already above)
         HKQuantityType(.activeEnergyBurned), HKObjectType.workoutType()]
    }

    /// 2 = VO2max and body weight added (Nov 2026), 3 = sleep detail and overnight vitals added, 4 = active energy and workouts (daily scores).
    /// Older installs are asked once more (iOS only lists the new types).
    private static let authVersion = 4
    private static var vo2Unit: HKUnit {
        HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute()))
    }

    private var uploadURL: URL? {
        guard let base = DataStore.effectiveBaseURL else { return nil }
        return URL(string: base + "health_upload.php")
    }

    // MARK: - Public

    /// Asks for read access (iOS shows its Health permission sheet once), then syncs.
    func connect(serverHealthUntil: String?) async {
        guard isAvailable else { lastError = "Apple Health isn't available on this device."; return }
        guard Consent.isCurrent(.healthData) else { return }      // B106: callers show the consent sheet first
        do {
            try await healthStore.requestAuthorization(toShare: [], read: readTypes)
            connected = true
            defaults.set(true, forKey: "healthConnected")
            defaults.set(Self.authVersion, forKey: "healthAuthVersion")
            BriefTrigger.install()                    // morning brief wake (B14 v2) from the first connection on
            await sync(force: true, serverHealthUntil: serverHealthUntil)
        } catch {
            lastError = error.localizedDescription
        }
    }

    /// Withdrawal of the health data consent (B106): records it, stops reading and sending. Data already on the server stays until the account is deleted.
    func withdrawConsent() async {
        connected = false
        defaults.set(false, forKey: "healthConnected")
        await ConsentClient.record(.healthData, granted: false)
    }

    /// Reads and uploads the recent days. The first run fills the gap since the
    /// dashboard's last health day; later runs resend the last 7 days so late
    /// Watch data (sleep, HRV) is picked up. Returns the number of days sent.
    @discardableResult
    func sync(force: Bool = false, serverHealthUntil: String? = nil) async -> Int {
        guard connected, isAvailable, !isSyncing, Consent.isCurrent(.healthData) else { return 0 }   // no consent (B106): nothing is read or sent
        if !force, let last = lastSync, Date().timeIntervalSince(last) < 2 * 60 { return 0 }
        isSyncing = true
        lastError = nil
        defer { isSyncing = false }

        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())

        await backfillVO2WeightIfNeeded()
        await backfillSleepDetailIfNeeded()
        await backfillDayActivityIfNeeded()

        var start: Date
        if let lastDay = defaults.string(forKey: "healthLastDay"), let d = Fmt.localDate(lastDay) {
            start = cal.date(byAdding: .day, value: -7, to: d) ?? d
        } else if let until = serverHealthUntil, let d = Fmt.localDate(until) {
            start = cal.date(byAdding: .day, value: -3, to: d) ?? d
        } else {
            start = cal.date(byAdding: .day, value: -30, to: today) ?? today
        }
        if let earliest = cal.date(byAdding: .day, value: -400, to: today), start < earliest { start = earliest }

        do {
            let days = try await readDays(from: cal.startOfDay(for: start), through: today)
            guard !days.isEmpty else {
                lastResult = "No Health data found. Check that Health Coach may read Heart Rate Variability, Resting Heart Rate, Sleep, Steps, VO2 Max and Weight (Health app → Sharing → Apps). Sleep stages and overnight values need an Apple Watch; without one only sleep totals appear."
                return 0
            }
            mergeLocal(days)              // first: the coach on this phone uses the new night even when the upload fails
            try await upload(days)
            defaults.set(Fmt.isoDay(today), forKey: "healthLastDay")
            let now = Date()
            lastSync = now
            defaults.set(now, forKey: "healthLastSync")
            lastResult = "Sent \(days.count) day\(days.count == 1 ? "" : "s") to the dashboard. They appear on the web after the next daily update."
            return days.count
        } catch {
            lastError = describe(error)
            return 0
        }
    }

    /// Latest body weight this phone knows (Apple Health or entered in the app), last 365 days.
    var localWeight: Double? {
        let cutoff = Fmt.isoDay(Calendar.current.date(byAdding: .day, value: -365, to: Date()) ?? Date())
        return localDays.last { $0.date >= cutoff && $0.weight_kg != nil }?.weight_kg
    }

    /// Weight typed in by the user (when neither Apple Health nor Strava has one).
    /// Sent like an Apple Health day, so the server stores it with the other values.
    func saveManualWeight(_ kg: Double) async throws {
        let day = HealthMetric(date: Fmt.isoDay(Date()), hrv_ms: nil, resting_hr: nil, sleep_hours: nil,
                               steps: nil, vo2max: nil, weight_kg: (kg * 10).rounded() / 10)
        try await upload([day])
        mergeLocal([day])
    }

    /// Asks for the data types added since the first connection (VO2 Max, Weight, sleep detail).
    /// Call from the app's foreground path (app open), never from background refresh:
    /// iOS can only show its permission sheet while the app is on screen.
    func upgradeAuthorizationIfNeeded() async {
        guard connected, isAvailable, Consent.isCurrent(.healthData), defaults.integer(forKey: "healthAuthVersion") < Self.authVersion else { return }
        do {
            try await healthStore.requestAuthorization(toShare: [], read: readTypes)
            // Only installs that never had VO2 Max / Weight access redo that backfill (the flag stays set otherwise).
            if defaults.integer(forKey: "healthAuthVersion") < 2 { defaults.set(false, forKey: "healthVO2Backfilled") }
            defaults.set(Self.authVersion, forKey: "healthAuthVersion")
            await backfillVO2WeightIfNeeded()
            await backfillSleepDetailIfNeeded()
            await backfillDayActivityIfNeeded()
        } catch {
            lastError = describe(error)
        }
    }

    /// Two years of VO2max and body weight, sent once after access was granted.
    private func backfillVO2WeightIfNeeded() async {
        guard defaults.integer(forKey: "healthAuthVersion") >= Self.authVersion,
              !defaults.bool(forKey: "healthVO2Backfilled") else { return }
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        guard let from = cal.date(byAdding: .day, value: -730, to: today) else { return }
        do {
            let hist = try await readVO2Weight(from: from, through: today)
            if !hist.isEmpty { try await upload(hist); mergeLocal(hist) }
            defaults.set(true, forKey: "healthVO2Backfilled")
        } catch {
            lastError = describe(error)
        }
    }

    /// 90 nights of sleep detail, sent once after access to the sleep-detail types was granted (version 3).
    private func backfillSleepDetailIfNeeded() async {
        guard defaults.integer(forKey: "healthAuthVersion") >= 3,
              !defaults.bool(forKey: "healthSleepDetailBackfilled") else { return }
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        guard let from = cal.date(byAdding: .day, value: -90, to: today),
              let end = cal.date(byAdding: .day, value: 1, to: today) else { return }
        do {
            let hist = Array(try await sleepDetails(start: from, end: end).values).sorted { $0.date < $1.date }
            if !hist.isEmpty { try await upload(hist); mergeLocal(hist) }
            defaults.set(true, forKey: "healthSleepDetailBackfilled")
        } catch {
            lastError = describe(error)
        }
    }

    /// 90 days of daytime heart rate and active energy, sent once after access to active energy was granted (version 4).
    private func backfillDayActivityIfNeeded() async {
        guard defaults.integer(forKey: "healthAuthVersion") >= 4,
              !defaults.bool(forKey: "healthDayActivityBackfilled") else { return }
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        guard let from = cal.date(byAdding: .day, value: -90, to: today),
              let end = cal.date(byAdding: .day, value: 1, to: today) else { return }
        let act = await dayActivity(start: from, end: end)
        let hist = act.keys.sorted().map { d in
            HealthMetric(date: d, hrv_ms: nil, resting_hr: nil, sleep_hours: nil, steps: nil,
                         hr_day_bpm: act[d]?.hr, active_kcal: act[d]?.kcal)
        }
        do {
            if !hist.isEmpty { try await upload(hist); mergeLocal(hist) }
            defaults.set(true, forKey: "healthDayActivityBackfilled")
        } catch {
            lastError = describe(error)
        }
    }

    /// Morning brief (B14 v2): reads the last 3 days from Apple Health into `localDays` only (no upload, no sync stamps),
    /// so the coach model on this phone can be rebuilt from last night right away. False when nothing could be read
    /// (not connected, phone locked: Health data is encrypted while the iPhone is locked).
    @discardableResult
    func refreshLocal() async -> Bool {
        guard connected, isAvailable, UIApplication.shared.isProtectedDataAvailable else { return false }
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        guard let start = cal.date(byAdding: .day, value: -2, to: today),
              let days = try? await readDays(from: start, through: today), !days.isEmpty else { return false }
        mergeLocal(days)
        return true
    }

    /// Whether last night looks finished (B14 v2): a sleep sample (asleep or in bed) ended today, the last one at least
    /// `quietMinutes` ago (so the watch is not still recording), and some time asleep was recorded.
    func nightComplete(quietMinutes: Double = 20, now: Date = Date()) async -> Bool {
        guard connected, isAvailable, UIApplication.shared.isProtectedDataAvailable else { return false }
        let cal = Calendar.current
        let today = cal.startOfDay(for: now)
        let from = today.addingTimeInterval(-6 * 3600)                  // 18:00 the evening before
        let query = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: HKQuery.predicateForSamples(withStart: from, end: now))],
            sortDescriptors: [SortDescriptor(\HKCategorySample.endDate, order: .reverse)])
        guard let samples = try? await query.result(for: healthStore), let last = samples.first else { return false }
        let asleep = Set(HKCategoryValueSleepAnalysis.allAsleepValues.map(\.rawValue))
        guard samples.contains(where: { asleep.contains($0.value) }) else { return false }
        return last.endDate >= today && now.timeIntervalSince(last.endDate) >= quietMinutes * 60
    }

    /// Called by the background refresh task.
    static func backgroundSync() async {
        await shared.sync()
    }

    nonisolated static func scheduleBackgroundRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshTaskID)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 4 * 3600)
        try? BGTaskScheduler.shared.submit(request)
    }

    // MARK: - Reading Apple Health

    private func readDays(from start: Date, through today: Date) async throws -> [HealthMetric] {
        guard let end = Calendar.current.date(byAdding: .day, value: 1, to: today) else { return [] }
        async let hrvQ = dailyStatistic(.heartRateVariabilitySDNN, options: .discreteAverage,
                                        unit: HKUnit.secondUnit(with: .milli), start: start, end: end)
        async let rhrQ = dailyStatistic(.restingHeartRate, options: .discreteAverage,
                                        unit: HKUnit.count().unitDivided(by: .minute()), start: start, end: end)
        async let stepsQ = dailyStatistic(.stepCount, options: .cumulativeSum,
                                          unit: .count(), start: start, end: end)
        async let sleepQ = dailySleepHours(start: start, end: end)
        async let vo2Q = dailyStatistic(.vo2Max, options: .discreteAverage, unit: Self.vo2Unit, start: start, end: end)
        async let kgQ = dailyStatistic(.bodyMass, options: .discreteAverage,
                                       unit: .gramUnit(with: .kilo), start: start, end: end)
        async let detailQ = sleepDetails(start: start, end: end)
        async let actQ = dayActivity(start: start, end: end)
        // A metric without data (or without permission) must not block the others.
        let hrv = (try? await hrvQ) ?? [:]
        let rhr = (try? await rhrQ) ?? [:]
        let steps = (try? await stepsQ) ?? [:]
        let sleep = (try? await sleepQ) ?? [:]
        let vo2 = (try? await vo2Q) ?? [:]
        let kg = (try? await kgQ) ?? [:]
        let detail = (try? await detailQ) ?? [:]
        let act = await actQ

        let dates = Set(hrv.keys).union(rhr.keys).union(steps.keys).union(sleep.keys).union(vo2.keys).union(kg.keys)
            .union(detail.keys).union(act.keys)
        return dates.sorted().map { d in
            let base = HealthMetric(date: d,
                                    hrv_ms: hrv[d].map { ($0 * 10).rounded() / 10 },
                                    resting_hr: rhr[d].map { ($0 * 10).rounded() / 10 },
                                    sleep_hours: sleep[d],
                                    steps: steps[d].map { Int($0.rounded()) },
                                    vo2max: vo2[d].map { ($0 * 10).rounded() / 10 },
                                    weight_kg: kg[d].map { ($0 * 10).rounded() / 10 },
                                    hr_day_bpm: act[d]?.hr, active_kcal: act[d]?.kcal)
            return detail[d].map { $0.preferring(over: base) } ?? base
        }
    }

    /// History of the two slow-moving values only (one-time backfill).
    private func readVO2Weight(from start: Date, through today: Date) async throws -> [HealthMetric] {
        guard let end = Calendar.current.date(byAdding: .day, value: 1, to: today) else { return [] }
        async let vo2Q = dailyStatistic(.vo2Max, options: .discreteAverage, unit: Self.vo2Unit, start: start, end: end)
        async let kgQ = dailyStatistic(.bodyMass, options: .discreteAverage,
                                       unit: .gramUnit(with: .kilo), start: start, end: end)
        let vo2 = (try? await vo2Q) ?? [:]
        let kg = (try? await kgQ) ?? [:]
        return Set(vo2.keys).union(kg.keys).sorted().map { d in
            HealthMetric(date: d, hrv_ms: nil, resting_hr: nil, sleep_hours: nil, steps: nil,
                         vo2max: vo2[d].map { ($0 * 10).rounded() / 10 },
                         weight_kg: kg[d].map { ($0 * 10).rounded() / 10 })
        }
    }

    /// One value per calendar day. Statistics queries merge iPhone and Watch, so steps aren't double counted.
    private func dailyStatistic(_ id: HKQuantityTypeIdentifier, options: HKStatisticsOptions, unit: HKUnit,
                                start: Date, end: Date) async throws -> [String: Double] {
        let type = HKQuantityType(id)
        let predicate = HKSamplePredicate.quantitySample(
            type: type, predicate: HKQuery.predicateForSamples(withStart: start, end: end))
        let query = HKStatisticsCollectionQueryDescriptor(
            predicate: predicate, options: options, anchorDate: start,
            intervalComponents: DateComponents(day: 1))
        let collection = try await query.result(for: healthStore)
        var out: [String: Double] = [:]
        collection.enumerateStatistics(from: start, to: end) { stats, _ in
            let q = options.contains(.cumulativeSum) ? stats.sumQuantity() : stats.averageQuantity()
            if let q { out[Fmt.isoDay(stats.startDate)] = q.doubleValue(for: unit) }
        }
        return out
    }

    /// Hours asleep per night (core + deep + REM + unspecified, overlaps from several
    /// sources merged). A night belongs to the day you wake up; Apple's "sleep day"
    /// runs from 18:00 to 18:00.
    private func dailySleepHours(start: Date, end: Date) async throws -> [String: Double] {
        let type = HKCategoryType(.sleepAnalysis)
        let from = start.addingTimeInterval(-6 * 3600)
        let query = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: type, predicate: HKQuery.predicateForSamples(withStart: from, end: end))],
            sortDescriptors: [SortDescriptor(\HKCategorySample.startDate)])
        let samples = try await query.result(for: healthStore)
        let asleep = Set(HKCategoryValueSleepAnalysis.allAsleepValues.map(\.rawValue))

        var byDay: [String: [(Date, Date)]] = [:]
        for s in samples where asleep.contains(s.value) {
            let day = Fmt.isoDay(s.endDate.addingTimeInterval(6 * 3600))
            byDay[day, default: []].append((s.startDate, s.endDate))
        }
        let first = Fmt.isoDay(start)
        var out: [String: Double] = [:]
        for (day, intervals) in byDay where day >= first {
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
            if total > 0 { out[day] = (total / 3600 * 100).rounded() / 100 }
        }
        return out
    }

    /// Sleep stages and overnight vitals per night (filed under the wake-up date, same 18:00 to 18:00 sleep day as
    /// `dailySleepHours`). Rows carry only the sleep-detail fields. A night or a value without data (no Watch, no
    /// permission) is simply missing, never an error.
    private func sleepDetails(start: Date, end: Date) async throws -> [String: HealthMetric] {
        let type = HKCategoryType(.sleepAnalysis)
        let from = start.addingTimeInterval(-6 * 3600)
        let query = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: type, predicate: HKQuery.predicateForSamples(withStart: from, end: end))],
            sortDescriptors: [SortDescriptor(\HKCategorySample.startDate)])
        let samples = try await query.result(for: healthStore)

        var byDay: [String: [SleepSegment]] = [:]
        for s in samples {
            guard let value = HKCategoryValueSleepAnalysis(rawValue: s.value) else { continue }
            let kind: SleepSegment.Kind
            switch value {
            case .inBed: kind = .inBed
            case .awake: kind = .awake
            case .asleepCore: kind = .core
            case .asleepDeep: kind = .deep
            case .asleepREM: kind = .rem
            default: kind = .unspecified            // asleepUnspecified (the old "asleep")
            }
            let day = Fmt.isoDay(s.endDate.addingTimeInterval(6 * 3600))
            byDay[day, default: []].append(SleepSegment(start: s.startDate, end: s.endDate, kind: kind))
        }

        let cal = Calendar.current
        let first = Fmt.isoDay(start)
        let perMin = HKUnit.count().unitDivided(by: .minute())
        func r1(_ v: Double?) -> Double? { v.map { ($0 * 10).rounded() / 10 } }
        var out: [String: HealthMetric] = [:]
        for (day, segments) in byDay where day >= first {
            guard let night = SleepAnalysis.analyze(segments), night.asleepMin > 0,
                  let onset = night.onset, let wake = night.wake, let dayDate = Fmt.localDate(day) else { continue }
            let resp = await nightStatistic(.respiratoryRate, options: .discreteAverage, unit: perMin, from: onset, to: wake)
            let spo2 = await nightStatistic(.oxygenSaturation, options: .discreteAverage, unit: .percent(), from: onset, to: wake)
            let temp = await nightStatistic(.appleSleepingWristTemperature, options: .discreteAverage,
                                            unit: .degreeCelsius(), from: onset, to: wake)
            let hrv = await nightStatistic(.heartRateVariabilitySDNN, options: .discreteAverage,
                                           unit: HKUnit.secondUnit(with: .milli), from: onset, to: wake)
            let hrMin = await nightStatistic(.heartRate, options: .discreteMin, unit: perMin, from: onset, to: wake)
            out[day] = HealthMetric(
                date: day, hrv_ms: nil, resting_hr: nil, sleep_hours: nil, steps: nil,
                sleep_core_min: night.coreMin.rounded(), sleep_deep_min: night.deepMin.rounded(),
                sleep_rem_min: night.remMin.rounded(), sleep_unspec_min: night.unspecifiedMin.rounded(),
                sleep_awake_min: night.awakeMin.rounded(), sleep_inbed_min: night.inBedMin.map { $0.rounded() },
                sleep_awakenings: night.awakenings,
                sleep_onset_min: SleepAnalysis.minutesSinceMidnight(onset, relativeTo: dayDate, calendar: cal),
                sleep_wake_min: SleepAnalysis.minutesSinceMidnight(wake, relativeTo: dayDate, calendar: cal),
                resp_rate: r1(resp), spo2_pct: r1(spo2.map { $0 * 100 }),
                wrist_temp_c: temp.map { ($0 * 100).rounded() / 100 },
                hrv_night_ms: r1(hrv), hr_night_min: hrMin.map { $0.rounded() })
        }
        return out
    }

    /// Daily scores (B58), per calendar day: average heart rate between 08:00 and 20:00 without the time inside
    /// workouts (needs a few readings, so a day without a watch stays empty) and active energy in kcal.
    /// A value without data or permission is simply missing.
    private func dayActivity(start: Date, end: Date) async -> [String: (hr: Double?, kcal: Double?)] {
        let cal = Calendar.current
        let kcal = (try? await dailyStatistic(.activeEnergyBurned, options: .cumulativeSum,
                                              unit: .kilocalorie(), start: start, end: end)) ?? [:]
        let workoutQuery = HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForSamples(withStart: start, end: end))],
            sortDescriptors: [SortDescriptor(\HKWorkout.startDate)])
        let workouts: [HKWorkout] = (try? await workoutQuery.result(for: healthStore)) ?? []
        let perMin = HKUnit.count().unitDivided(by: .minute())
        var out: [String: (hr: Double?, kcal: Double?)] = [:]
        var day = start
        while day < end {
            let key = Fmt.isoDay(day)
            var hr: Double? = nil
            if let from = cal.date(bySettingHour: 8, minute: 0, second: 0, of: day),
               let to = cal.date(bySettingHour: 20, minute: 0, second: 0, of: day) {
                let hrQuery = HKSampleQueryDescriptor(
                    predicates: [.quantitySample(type: HKQuantityType(.heartRate),
                                                 predicate: HKQuery.predicateForSamples(withStart: from, end: to))],
                    sortDescriptors: [SortDescriptor(\HKQuantitySample.startDate)])
                let samples: [HKQuantitySample] = (try? await hrQuery.result(for: healthStore)) ?? []
                let rest = samples.filter { s in !workouts.contains { s.startDate < $0.endDate && s.endDate > $0.startDate } }
                if rest.count >= 5 {
                    let mean = rest.reduce(0.0) { $0 + $1.quantity.doubleValue(for: perMin) } / Double(rest.count)
                    hr = (mean * 10).rounded() / 10
                }
            }
            let k = kcal[key].map { $0.rounded() }
            if hr != nil || k != nil { out[key] = (hr, k) }
            guard let next = cal.date(byAdding: .day, value: 1, to: day) else { break }
            day = next
        }
        return out
    }

    /// Average (or minimum) of a quantity between falling asleep and waking up; nil without data or permission.
    private func nightStatistic(_ id: HKQuantityTypeIdentifier, options: HKStatisticsOptions, unit: HKUnit,
                                from: Date, to: Date) async -> Double? {
        guard to > from else { return nil }
        let predicate = HKSamplePredicate.quantitySample(
            type: HKQuantityType(id), predicate: HKQuery.predicateForSamples(withStart: from, end: to))
        let query = HKStatisticsQueryDescriptor(predicate: predicate, options: options)
        let stats: HKStatistics? = try? await query.result(for: healthStore)
        let q = options.contains(.discreteMin) ? stats?.minimumQuantity() : stats?.averageQuantity()
        return q?.doubleValue(for: unit)
    }

    // MARK: - Upload

    private struct Payload: Encodable {
        let source: String
        let days: [HealthMetric]
    }

    enum SyncError: LocalizedError {
        case server(Int, String)
        var errorDescription: String? {
            switch self {
            case .server(let code, let body):
                return code == 403 ? "The dashboard rejected the upload token (403)." : "Upload failed (\(code)): \(body.prefix(120))"
            }
        }
    }

    func post(_ path: String, body: Data) async throws -> Data {
        guard let base = DataStore.effectiveBaseURL else { throw DataStore.DataError.noURL }
        guard let url = URL(string: base + path) else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        APIAccess.authorize(&request)
        request.httpBody = body
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard http.statusCode == 200 else {
            throw SyncError.server(http.statusCode, String(data: data, encoding: .utf8) ?? "")
        }
        return data
    }

    private func upload(_ days: [HealthMetric]) async throws {
        // A dev build runs on the same phone as the real app and reads the same Apple Health data:
        // it must never upload it to staging (data rule: no real data outside production).
        guard !AppConfig.isDev else { return }
        guard let url = uploadURL else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        APIAccess.authorize(&request)
        request.httpBody = try JSONEncoder().encode(Payload(source: "iphone", days: days))
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard http.statusCode == 200 else {
            throw SyncError.server(http.statusCode, String(data: data, encoding: .utf8) ?? "")
        }
    }

    private func mergeLocal(_ days: [HealthMetric]) {
        var byDate = Dictionary(localDays.map { ($0.date, $0) }, uniquingKeysWith: { _, new in new })
        for d in days { byDate[d.date] = byDate[d.date].map { merge(d, over: $0) } ?? d }
        localDays = Array(byDate.values.sorted { $0.date < $1.date }.suffix(800))
        if let data = try? JSONEncoder().encode(localDays) { defaults.set(data, forKey: "healthLocalDays") }
    }

    private func merge(_ new: HealthMetric, over old: HealthMetric) -> HealthMetric {
        new.preferring(over: old)
    }

    private func describe(_ error: Error) -> String {
        let ns = error as NSError
        if ns.domain == HKErrorDomain, ns.code == HKError.Code.errorDatabaseInaccessible.rawValue {
            return "Apple Health is locked while the iPhone is locked. It will sync next time you open the app."
        }
        return error.localizedDescription
    }
}

/// Asks the Cloudflare Worker for a fresh Strava sync (POST sync_request.php: it syncs at once; the hourly cron
/// does the rest), then polls the small summary.json every ~20 s for up to ~3 minutes and reloads the dashboard
/// data once the export date is newer.
@MainActor
final class ServerSync: ObservableObject {
    static let shared = ServerSync()

    enum State: Equatable { case idle, waiting(Date), updated(Date), noNewRides, failed(String) }
    @Published private(set) var state: State = .idle
    private var lastRequest: Date?
    private var pollTask: Task<Void, Never>?

    /// The Worker rate-limits sync requests: never send more than one per 2 minutes.
    static let minRequestInterval: TimeInterval = 120
    private static let pollInterval = 20
    private static let pollCount = 9               // 9 x 20 s = 3 minutes

    var isWaiting: Bool { if case .waiting = state { return true }; return false }

    /// Called on every app open. Skips the request when the data is fresh or a request is under way.
    func requestIfNeeded(store: DataStore) async {
        if isWaiting { return }
        if let last = lastRequest, Date().timeIntervalSince(last) < 10 * 60 { return }
        if let synced = store.summary?.lastSyncDate, Date().timeIntervalSince(synced) < 10 * 60 { return }
        await request(store: store, userInitiated: false)
    }

    /// "Sync now" button.
    func requestNow(store: DataStore) async {
        await request(store: store, userInitiated: true)
    }

    private func request(store: DataStore, userInitiated: Bool) async {
        if isWaiting { return }
        if let last = lastRequest, Date().timeIntervalSince(last) < Self.minRequestInterval {
            if userInitiated { state = .failed("Please wait a moment: a sync can be requested once every 2 minutes.") }
            return
        }
        guard DataStore.effectiveBaseURL != nil else {
            if userInitiated { state = .failed(DataStore.noURLMessage) }
            return
        }
        let now = Date()
        lastRequest = now                          // also counts failed attempts: protects the rate limit
        do {
            _ = try await HealthSync.shared.post("sync_request.php", body: Data("{}".utf8))
        } catch {
            if userInitiated {
                if case HealthSync.SyncError.server(let code, _) = error, code == 429 {
                    state = .failed("The server limits sync requests. Try again in a few minutes.")
                } else {
                    state = .failed("Sync request failed: \(DataStore.describe(error))")
                }
            }
            return                                 // offline: the hourly cloud sync still happens
        }
        state = .waiting(now)
        let baseline = store.summary?.exportedDate
        pollTask?.cancel()
        pollTask = Task { await self.poll(store: store, since: now, baseline: baseline) }
    }

    private func poll(store: DataStore, since: Date, baseline: Date?) async {
        for _ in 0..<Self.pollCount {
            try? await Task.sleep(for: .seconds(Self.pollInterval))
            if Task.isCancelled { return }
            // Only the small summary is checked; everything is reloaded once it's new.
            if let exported = await remoteExportDate(),
               exported > (baseline ?? since.addingTimeInterval(-30)) {
                await store.refresh()
                state = .updated(exported)
                try? await Task.sleep(for: .seconds(6))
                if case .updated = state { state = .idle }
                return
            }
        }
        state = .noNewRides
    }

    func dismiss() { state = .idle }

    /// One-line status for Settings (nil when idle).
    var statusText: String? {
        switch state {
        case .idle: return nil
        case .waiting: return "Sync requested \u{2013} waiting for new data\u{2026}"
        case .updated: return "\u{2713} Updated"
        case .noNewRides: return "No new rides."
        case .failed(let msg): return msg
        }
    }

    private struct Stamp: Decodable { let exported_at: String? }

    private func remoteExportDate() async -> Date? {
        guard let base = DataStore.effectiveBaseURL, let url = URL(string: base + "summary.json") else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.httpMethod = "GET"
        APIAccess.authorize(&request)
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let stamp = try? JSONDecoder().decode(Stamp.self, from: data) else { return nil }
        return Fmt.timestamp(stamp.exported_at)
    }
}

/// Server values with this phone's fresher values on top (by date).
func mergedHealth(server: [HealthMetric], local: [HealthMetric]) -> [HealthMetric] {
    var byDate = Dictionary(server.map { ($0.date, $0) }, uniquingKeysWith: { _, new in new })
    for d in local {
        if let s = byDate[d.date] {
            byDate[d.date] = d.preferring(over: s)
        } else {
            byDate[d.date] = d
        }
    }
    return byDate.values.sorted { $0.date < $1.date }
}
