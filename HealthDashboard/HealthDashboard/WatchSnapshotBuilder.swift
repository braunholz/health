import Foundation

/// CoachModel → WatchSnapshot (B113). Only picks and formats what the engine already decided; no coaching logic here.
enum WatchSnapshotBuilder {
    /// Everything the builder needs besides the model, read on the main actor.
    struct Input {
        let owner: String
        let feel: Int?
        let ride: WatchSnapshot.Ride?
        let sources: [String]        // engine sources, downloaded one first
    }

    static func make(_ model: CoachModel, input: Input, at now: Date = Date()) async -> WatchSnapshot {
        let context = WorkoutContext(ftp: model.ftp, mode: model.mode, lthr: model.lthr)
        // off the main thread: one engine call per remaining session of the week
        let days = await CoachEngineHost.shared.performValue {
            model.plan.days.map { day($0, model: model, context: context, sources: input.sources) }
        }
        return WatchSnapshot(owner: input.owner, written: now, today: model.today, readiness: readiness(model.readiness),
                             now: await nowLines(model, sources: input.sources, at: now), days: days,
                             feel: input.feel, sick: model.plan.feedback?.sick != nil, ride: input.ride)
    }

    private static func readiness(_ r: CoachReadiness?) -> WatchSnapshot.Readiness? {
        guard let r, r.hasData else { return nil }
        let level = r.band ?? r.level
        guard ["g", "a", "r"].contains(level) else { return nil }
        return .init(level: level, label: r.bandLabel ?? r.label, score: r.score, approx: r.approx == true)
    }

    /// The engine's time-of-day lines from now until noon tomorrow (each line says when it may change).
    private static func nowLines(_ model: CoachModel, sources: [String], at now: Date) async -> [WatchSnapshot.NowLine] {
        guard let context = model.nowCtx,
              let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: now),
              let end = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: tomorrow) else { return [] }
        var out: [WatchSnapshot.NowLine] = []
        var from = now
        while from < end, out.count < 16 {
            guard let line = await CoachNowLoader.load(context: context, now: from, sources: sources),
                  let wait = line.until.flatMap({ CoachNowLoader.seconds(until: $0, from: from) }) else { break }
            let until = from.addingTimeInterval(wait)
            out.append(.init(from: from, until: until, text: line.text))
            from = until
        }
        return out
    }

    static func day(_ d: CoachPlanDay, model: CoachModel, context: WorkoutContext, sources: [String]) -> WatchSnapshot.Day {
        func make(_ kind: WatchSnapshot.Day.Kind, title: String? = nil, dur: String? = nil, main: String? = nil,
                  sport: String? = nil, key: Bool = false, steps: [WatchSnapshot.Step] = []) -> WatchSnapshot.Day {
            let extra = d.isPast || d.coreDone == true ? nil : d.extra?.name
            return .init(date: d.date, weekday: d.weekday, kind: kind, title: title, dur: dur.map { Fmt.spokenDuration($0) }, main: main,
                         sport: sport, key: key, extra: extra, steps: steps)
        }
        let ridden = d.done.first
        if let race = d.event, d.eventRole == "race", ridden == nil {
            return make(.race, title: race.name, dur: race.dur, key: true)
        }
        if d.status != "today-done", let s = d.sess, s.code != "REST" {
            // same rule as ProfileCache: a session cut for readiness gets the shorter main set
            let reduced = s.reduced ?? (s.key && (s.adj?.hasPrefix("Readiness is reduced") ?? false))
            let profile = d.isPast ? nil : WorkoutExporter.profile(for: s, date: d.date, reduced: reduced, context: context, sources: sources)
            var steps = profile.map(self.steps) ?? []
            let plain = s.sport == "run" ? (s.pace ?? s.hr) : model.mode == "hr" ? (s.hr ?? s.pw) : (s.pw ?? s.hr)
            // a session of one block without a target of its own (long run): the session's range
            if steps.count == 1, steps[0].parts.count == 1, steps[0].parts[0].target == nil, profile?.segs.first?.open != true {
                steps[0].parts[0].target = plain
            }
            return make(.session, title: s.name, dur: s.dur, main: mainSet(steps) ?? plain, sport: s.sportKind, key: s.key, steps: steps)
        }
        if let ridden {
            return make(.done, title: ridden.name, dur: ridden.dur, main: ridden.compliance?.label, key: ridden.compliance?.key ?? false)
        }
        if let c = d.compliance, c.status == "missed" { return make(.missed, title: c.name, key: c.key) }
        return make(.rest)
    }

    /// The engine's blocks, repeats folded like in the session sheet.
    static func steps(_ p: WorkoutProfile) -> [WatchSnapshot.Step] {
        ProfileText.groups(p.segs).map { row in
            .init(n: row.n, parts: row.parts.map { g in
                .init(name: ProfileText.local(g.name), dur: ProfileText.duration(g), target: target(g, basis: p.basis),
                      note: g.note.flatMap { $0.isEmpty ? nil : Terms.t($0) }, zone: g.zi)
            })
        }
    }

    /// One target per step, short enough for the wrist: the athlete's basis first, then what is known.
    static func target(_ g: WorkoutBlock, basis: String) -> String? {
        func range(_ a: [Int]?, _ unit: String) -> String? {
            guard let a, a.count == 2 else { return nil }
            return a[0] == a[1] ? "\(a[0]) \(unit)" : "\(a[0])\u{2013}\(a[1]) \(unit)"
        }
        let watts = range(g.w, "W"), bpm = range(g.bpm, "bpm")
        let pace = g.pace.flatMap { $0.count == 2 ? RunFmt.range(CoachRange(lo: Double($0[0]), hi: Double($0[1]))) : nil }
        return basis == "hr" ? (bpm ?? pace ?? watts) : g.sport == "run" ? (pace ?? bpm) : (watts ?? bpm)
    }

    /// "3 × 12 min · 279–298 W": the hardest row; only the target when it is a single block.
    private static func mainSet(_ steps: [WatchSnapshot.Step]) -> String? {
        func top(_ s: WatchSnapshot.Step) -> WatchSnapshot.Part? { s.parts.max { $0.zone < $1.zone } }
        var best: (n: Int, part: WatchSnapshot.Part)?
        for s in steps { if let p = top(s), p.zone > (best?.part.zone ?? -1) { best = (s.n, p) } }
        guard let best else { return nil }
        guard best.n > 1 else { return best.part.target }
        return ["\(best.n) \u{00D7} \(best.part.dur)", best.part.target].compactMap { $0 }.joined(separator: " \u{00B7} ")
    }
}
