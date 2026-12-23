import SwiftUI
import HealthKit
import WorkoutKit

/// The planned session for Apple's Workout app (B113), from the same engine blocks as the profile chart and the FIT file:
/// warm-up, repeated blocks, cool-down, each with its time and target range. One sport per workout, so a brick has none.
enum AppleWorkout {
    static func plan(_ profile: WorkoutProfile, session: CoachSession) -> WorkoutPlan? {
        var segs = profile.segs
        guard let first = segs.first, session.brick == nil, segs.allSatisfy({ $0.sport == first.sport }) else { return nil }
        let activity: HKWorkoutActivityType = first.sport == "run" ? .running : .cycling
        let location: HKWorkoutSessionLocationType = session.venue == "indoor" ? .indoor : .outdoor

        func step(_ g: WorkoutBlock) -> WorkoutStep {
            let goal = WorkoutGoal.time(Double(g.sec), .seconds)
            let alert = target(g, basis: profile.basis, activity: activity, location: location)
            if #available(iOS 18.0, *) { return WorkoutStep(goal: goal, alert: alert, displayName: ProfileText.local(g.name)) }
            return WorkoutStep(goal: goal, alert: alert)
        }

        var warmup: WorkoutStep?, cooldown: WorkoutStep?
        if segs.count > 1, first.int == "warmup" { warmup = step(segs.removeFirst()) }
        if segs.count > 1, let last = segs.last, last.int == "cooldown" { cooldown = step(segs.removeLast()) }
        let blocks = ProfileText.groups(segs).map { row in
            IntervalBlock(steps: row.parts.map { g in
                IntervalStep(g.int == "recovery" || g.int == "rest" ? .recovery : .work, step: step(g))
            }, iterations: row.n)
        }
        let workout = CustomWorkout(activity: activity, location: location, displayName: session.name,
                                    warmup: warmup, blocks: blocks, cooldown: cooldown)
        return WorkoutPlan(.custom(workout), id: UUID())
    }

    /// Target range in the athlete's basis, heart rate when the Workout app has no such alert here; none for steps ridden by feel.
    private static func target(_ g: WorkoutBlock, basis: String, activity: HKWorkoutActivityType,
                              location: HKWorkoutSessionLocationType) -> (any WorkoutAlert)? {
        if g.open == true { return nil }
        func range(_ a: [Int]?) -> ClosedRange<Double>? {
            guard let a, a.count == 2, a[0] > 0, a[0] <= a[1] else { return nil }
            return Double(a[0])...Double(a[1])
        }
        var options: [any WorkoutAlert] = []
        if basis != "hr" {
            if g.sport == "run", let pace = range(g.pace) {
                let speed = (1000 / pace.upperBound)...(1000 / pace.lowerBound)
                options.append(SpeedRangeAlert.speed(speed, unit: .metersPerSecond, metric: .current))
            } else if let watts = range(g.w) {
                options.append(PowerRangeAlert.power(watts, unit: .watts))
            }
        }
        if let bpm = range(g.bpm) { options.append(HeartRateRangeAlert.heartRate(bpm, unit: WorkoutAlertMetric.countPerMinute)) }
        return options.first { CustomWorkout.supportsAlert($0, activity: activity, location: location) }
    }
}

/// Opens the system preview of the workout; its own button there sends it to the watch. Nothing is scheduled by Pacivo.
struct AppleWorkoutButton: View {
    let session: CoachSession
    let date: String
    let context: WorkoutContext
    @EnvironmentObject var store: DataStore
    @State private var plan: WorkoutPlan?
    @State private var shown = false

    var body: some View {
        if WorkoutScheduler.isSupported, session.brick == nil {
            Button { shown = true } label: { Label("Apple Watch", systemImage: "applewatch") }
                .disabled(plan == nil)
                .accessibilityHint("Preview the session and send it to the Workout app on your watch")
                .onAppear {
                    guard plan == nil else { return }
                    plan = ProfileCache.profile(session: session, date: date, context: context, sources: store.workoutEngineSources)
                        .flatMap { AppleWorkout.plan($0, session: session) }
                }
                .background { if let plan { Color.clear.workoutPreview(plan, isPresented: $shown) } }
        }
    }
}
