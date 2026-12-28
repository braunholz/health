import SwiftUI

// MARK: - Today card: headline, the session, why, buttons, and a quick "Feeling?" row
//
// The first screen only uses the engine's short fields (todayCard.headline / reason / chips). The long texts, fuel, workouts
// and weather are one tap away in sheets. Older engines have no `todayCard`: the card then falls back to the session's own
// fields.

private func weatherSymbol(_ icon: String) -> String {
    ["sun": "sun.max", "cloud": "cloud", "rain": "cloud.rain", "wind": "wind", "ice": "snowflake",
     "heat": "thermometer.sun"][icon] ?? "cloud.sun"
}

struct TodayCard: View {
    let model: CoachModel
    let day: CoachPlanDay?
    var onSheet: (CoachSheet) -> Void = { _ in }
    var onTellCoach: () -> Void = {}

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.coachHiddenModules) private var hiddenModules     // B62: "fuel" off hides the Fuel button
    @ScaledMetric(relativeTo: .title3) private var iconSize: CGFloat = 44

    private var card: CoachTodayCard? { model.todayCard }

    private var headline: String {
        if let h = card?.headline, !h.isEmpty { return h }
        if let day { return BriefText.day(day, model: model).title }
        return "Today"
    }

    /// "TODAY · MON 14 DEC"
    private var eyebrow: String {
        let date = (day.flatMap { Fmt.localDate($0.date) } ?? Date()).formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
        return "\(L("Today")) · \(date)"
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Eyebrow(eyebrow)
                        .accessibilityHidden(true)
                    Text(headline)
                        .font(.title2.weight(.bold))
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                }
                if let day {
                    flags(day)
                    content(day)
                }
                Divider()
                FeelRow(model: model, onTellCoach: onTellCoach)
            }
        }
        .accessibilityElement(children: .contain)
    }

    // MARK: Parts

    @ViewBuilder
    private func content(_ day: CoachPlanDay) -> some View {
        if !day.done.isEmpty {
            doneRows(day)
        } else if let s = day.sess, s.code != "REST" {
            sessionBlock(s, day)
        } else {
            // V7: rest day or illness, the one place on the card with a drawing
            HStack(alignment: .top, spacing: Tokens.Spacing.m) {
                if let r = card?.reason ?? day.adj { reasonText(r) }
                Spacer(minLength: 0)
                if day.ill != nil && !day.isPast {
                    IllustrationView(kind: .sick, caption: day.ill == "return" ? "Easy days" : "Recovery first")
                } else {
                    IllustrationView(kind: .rest)
                }
            }
        }
    }

    /// Race and illness status of the day, one short line each.
    @ViewBuilder
    private func flags(_ day: CoachPlanDay) -> some View {
        if let ev = day.event, !day.isPast {
            HStack(alignment: .center, spacing: Tokens.Spacing.m) {
                Label("\(ev.priority) race: \(ev.name)", systemImage: "flag.checkered")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(EventRow.color(ev.priority))
                Spacer(minLength: 0)
                IllustrationView(kind: .race, caption: day.isToday ? "Race day" : "Race", size: 44)   // V7
            }
        }
        if let ill = day.ill, !day.isPast {
            Label(ill == "return" ? "Getting back after illness" : ill == "body" ? "Unwell: rest" : "Cold symptoms",
                  systemImage: "facemask")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Palette.levelText(ill == "body" ? "r" : "a"))
        }
    }

    private func reasonText(_ text: String) -> some View {
        Text(text)
            .font(.body)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func sessionBlock(_ s: CoachSession, _ day: CoachPlanDay) -> some View {
        let chips = chipList(s)
        let reason = card?.reason ?? s.why ?? s.adj
        let canSend = !day.isPast && (s.minutes ?? 0) > 0
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 12) {
                SessionBadge(kind: s.sportKind, zone: s.zi, size: iconSize)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Pill(text: s.zone, color: Palette.sessionZone(s.zi), textColor: Palette.onSessionZone(s.zi))
                        if s.key { KeySessionTag() }
                    }
                    HStack(spacing: 6) {
                        Text(s.name).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        if let v = s.venue, s.minutes ?? 0 > 0 {      // B82: small indoor / outdoor mark
                            Image(systemName: v == "indoor" ? "house" : "sun.max").font(.footnote).foregroundStyle(.secondary)
                                .accessibilityLabel(Text(LocalizedStringKey(v == "indoor" ? "Indoor" : "Outdoor")))
                        }
                    }
                    metaLine(s)
                }
                Spacer(minLength: 0)
                if (s.minutes ?? 0) > 0 { ChevronMark() }
            }
            .accessibilityElement(children: .combine)
            .contentShape(Rectangle())
            .onTapGesture { if (s.minutes ?? 0) > 0 { onSheet(.session(day.date)) } }        // a tap on the session opens it in full
            .accessibilityAddTraits((s.minutes ?? 0) > 0 ? .isButton : [])
            .accessibilityHint((s.minutes ?? 0) > 0 ? Text("Opens the session with its workout profile") : Text(""))
            .accessibilityAction(named: "Session details") { if (s.minutes ?? 0) > 0 { onSheet(.session(day.date)) } }
            .accessibilityAction(named: "Send workout") { if canSend { onSheet(.workouts(day.date)) } }
            .accessibilityAction(named: "Fuel") { if s.fuel != nil { onSheet(.fuel(day.date)) } }

            if !chips.isEmpty {
                FlowLayout(spacing: 6) {
                    ForEach(Array(chips.enumerated()), id: \.offset) { _, chip in chipView(chip) }
                }
            }
            SessionProfileMini(session: s, day: day, model: model) { onSheet(.session(day.date)) }
            if s.brick != nil { BrickPartsView(session: s) }
            if let reason, !reason.isEmpty {
                reasonText(reason)
                    .padding(.leading, 10)
                    .leadingRule(Tokens.Colors.tertiary)
            }
            if let w = day.weather, w.alert != nil { weatherWarning(w) }
            buttons(s, day, canSend: canSend)
        }
    }

    /// Duration in front (the number people plan around), then load and level in the secondary colour.
    private func metaLine(_ s: CoachSession) -> some View {
        let rest = meta(s, withDuration: false)
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let d = s.dur { Text(Fmt.spokenDuration(d)).font(.subheadline.weight(.semibold)) }
            if !rest.isEmpty { Text(rest).font(.subheadline).foregroundStyle(.secondary) }
        }
        .monospacedDigit()
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(meta(s))
    }

    private func meta(_ s: CoachSession, withDuration: Bool = true) -> String {
        var parts: [String] = []
        if withDuration, let d = s.dur { parts.append(Fmt.spokenDuration(d)) }
        parts.append(Terms.t("~\(Int(s.tss.rounded())) TSS"))
        if let l = s.levelLabel { parts.append(l) }              // B76 progression
        return parts.joined(separator: " · ")
    }

    /// The engine's chips (targets first, then cautions); older engines: the session's own targets.
    private func chipList(_ s: CoachSession) -> [String] {
        if let c = card?.chips, !c.isEmpty { return c }
        let hr = s.hr.map { "HR \($0)" }
        if s.sport == "run" { return [s.pace.map { "Pace \($0)" }, hr].compactMap { $0 } }      // B85
        let power = s.pw.map { "Power \($0)" }
        return (model.mode == "hr" ? [hr, power] : [power, hr]).compactMap { $0 }
    }

    private func chipView(_ text: String) -> some View {
        let symbol: String? = text.hasPrefix("Power") ? "bolt.fill" : text.hasPrefix("HR") ? "heart.fill" : text.hasPrefix("Pace") ? "speedometer" : nil
        return HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).font(.caption2).foregroundStyle(.secondary) }
            Text(text)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .fixedSize(horizontal: false, vertical: true)
        }
        .font(.footnote.weight(.semibold))
        .monospacedDigit()
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(Palette.sunken, in: RoundedRectangle.tag)
    }

    /// Only when the outdoor ride is unfit; the normal forecast is in the day sheet.
    private func weatherWarning(_ w: CoachWeather) -> some View {
        var text = w.line
        if let a = w.alt { text += " · indoors: \(a.text)" }
        return Label(text, systemImage: weatherSymbol(w.icon))
            .font(.footnote)
            .foregroundStyle(Palette.levelText("a"))
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func buttons(_ s: CoachSession, _ day: CoachPlanDay, canSend: Bool) -> some View {
        let hasFuel = !hiddenModules.contains("fuel") && (s.fuel.map { !$0.carbs.hasPrefix("No food") } ?? false)
        let workouts = s.workouts?.count ?? 0
        if canSend || hasFuel || workouts > 0 {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            layout {
                if canSend {
                    Button { onSheet(.workouts(day.date)) } label: {
                        Label("Send workout", systemImage: "square.and.arrow.up")
                            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                            .minimumScaleFactor(0.85)
                    }
                    .buttonStyle(PrimaryActionStyle())
                    .accessibilityHint("Opens the workout files for your bike computer and Zwift")
                }
                if workouts > 0 {
                    Button { onSheet(.workouts(day.date)) } label: {
                        Text("Workouts · \(workouts)").lineLimit(1).minimumScaleFactor(0.85)
                    }
                    .buttonStyle(SecondaryActionStyle())
                    .accessibilityLabel("\(workouts) matching workouts")
                }
                if hasFuel {
                    Button { onSheet(.fuel(day.date)) } label: {
                        Label("Fuel", systemImage: "fork.knife").lineLimit(1)
                    }
                    .buttonStyle(SecondaryActionStyle())
                    .accessibilityHint("Shows carbs, fluid and timing for this ride")
                }
            }
        }
    }

    /// A ride was done today: the card turns into its result, one line, tap for the assessment.
    private func doneRows(_ day: CoachPlanDay) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(day.done) { s in
                NavigationLink(value: CoachRoute.activity(s.id)) {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: (s.compliance?.displayStatus ?? .ready).symbol)
                            .font(.title2)
                            .foregroundStyle((s.compliance?.displayStatus ?? .ready).color)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text("\(s.typeText) · \(Fmt.spokenDuration(s.dur))").font(.headline)
                            if let c = s.compliance {
                                ComplianceBadge(compliance: c)
                                Text(c.shortLine).font(.footnote).foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            } else {
                                Text(Terms.t("TSS \(Int(s.tss.rounded()))")).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Shows the full assessment")
                if let vs = s.vs { PlannedVsRows(vs: vs) }
            }
            if let u = day.unplanned { UnplannedNote(note: u) }
            if let line = day.plannedLine, let p = day.planned { plannedRow(line, p, day) }
            if let r = card?.reason, day.sess == nil { reasonText(r) }
        }
    }

    /// B112: what was planned this morning, one line; a tap opens the planned session in full.
    @ViewBuilder
    private func plannedRow(_ line: String, _ p: CoachSession, _ day: CoachPlanDay) -> some View {
        let open = (p.minutes ?? 0) > 0
        HStack(spacing: 8) {
            Image(systemName: "calendar").font(.footnote).foregroundStyle(.secondary).accessibilityHidden(true)
            Text(line).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if open { ChevronMark() }
        }
        .contentShape(Rectangle())
        .onTapGesture { if open { onSheet(.session(day.date)) } }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(open ? .isButton : [])
        .accessibilityHint(open ? Text("Opens the planned session") : Text(""))
    }
}

/// B116: training on a rest day or a run instead of the ride: how hard it was and what it changes (engine text).
struct UnplannedNote: View {
    let note: CoachUnplanned

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: note.title).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            ForEach(Array(note.lines.enumerated()), id: \.offset) { _, line in
                Text(verbatim: line).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.leading, 10)
        .leadingRule(Tokens.Colors.tertiary)
        .accessibilityElement(children: .combine)
    }
}

/// B112: a done training against its planned session, one row per measure: label, done / planned (engine text).
struct PlannedVsRows: View {
    let vs: CoachPlannedVs

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let h = vs.head {
                Text(h).font(.caption.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            }
            ForEach(vs.rows) { r in
                HStack(alignment: .firstTextBaseline) {
                    Text(r.label).font(.footnote).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(r.done).font(.footnote.weight(.semibold))
                    Text(verbatim: "/ \(r.planned)").font(.footnote).foregroundStyle(.secondary)
                }
                .monospacedDigit()
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "\(r.label): \(r.done) / \(r.planned)"))
            }
        }
        .padding(.leading, 10)
        .leadingRule(Tokens.Colors.tertiary)
    }
}

// MARK: - Week dots: seven days, one symbol each

/// What a day looks like in the strip. Every state has its own shape, so colour is never the only cue.
enum DayMark: Equatable {
    case rest, done, partly, tooEasy, tooHard, missed, race
    case planned(zone: Int, key: Bool, long: Bool)

    init(day: CoachPlanDay) {
        if !day.done.isEmpty {
            let statuses = day.done.compactMap { $0.compliance?.status }
            if statuses.contains("completed") || statuses.isEmpty { self = .done }
            else if statuses.contains("tooeasy") { self = .tooEasy }
            else if statuses.contains("toohard") { self = .tooHard }
            else if statuses.contains("partly") { self = .partly }
            else { self = .done }
            return
        }
        if day.isPast {
            self = day.compliance != nil ? .missed : .rest
            return
        }
        if day.event != nil, day.eventRole == "race" { self = .race; return }
        if let s = day.sess, s.code != "REST" {
            self = .planned(zone: s.zi, key: s.key, long: s.code == "LONG")
            return
        }
        self = .rest
    }
}

/// The 22 pt symbol of one day: done = filled check, planned = outlined ring (zone colour, star for a key session),
/// missed = neutral dash, rest = moon. Every state has its own shape, so colour is never the only cue.
struct DayMarkView: View {
    let mark: DayMark
    var size: CGFloat = 22

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            switch mark {
            case .rest:
                glyph("moon", Tokens.Colors.tertiary, weight: .regular)
            case .done:
                Circle().fill(Palette.level("g"))
                glyph("checkmark", Palette.onLevel)
            case .partly:
                Circle().strokeBorder(Palette.level("g"), lineWidth: 2)
                glyph("circle.lefthalf.filled", Palette.level("g"))
            case .tooEasy:
                Circle().strokeBorder(Palette.level("a"), lineWidth: 2)
                glyph("arrow.down", Palette.levelText("a"))
            case .tooHard:
                Circle().strokeBorder(Palette.level("r"), lineWidth: 2)
                glyph("arrow.up", Palette.levelText("r"))
            case .missed:
                // neutral, not an error: a quiet dash in the secondary colour on a hairline-weight ring
                Circle().strokeBorder(Tokens.Colors.tertiary, lineWidth: Tokens.Stroke.hairline * 2)
                glyph("minus", Color(.secondaryLabel))
            case .race:
                Circle().fill(Palette.accent)
                glyph("flag.checkered", Palette.onLevel)
            case .planned(let zone, let key, _):
                Circle().strokeBorder(Palette.sessionZone(zone), lineWidth: 2.5)
                if key { glyph("star.fill", Palette.accent) }
            }
        }
        .frame(width: mark.isLong ? size * 1.18 : size, height: mark.isLong ? size * 1.18 : size)
        .frame(width: size * 1.18, height: size * 1.18)
        .animation(reduceMotion ? nil : .easeOut(duration: Tokens.Motion.base), value: mark)
        .accessibilityHidden(true)
    }

    private func glyph(_ name: String, _ color: Color, weight: Font.Weight = .bold) -> some View {
        Image(systemName: name).font(.system(size: size * (weight == .regular ? 0.7 : 0.5), weight: weight)).foregroundStyle(color)
    }
}

private extension DayMark {
    var isLong: Bool { if case .planned(_, _, let long) = self { return long }; return false }
}

struct WeekDots: View {
    let plan: CoachPlan
    let glance: CoachGlance?
    let next: CoachTodayCard.Next?
    var showSport = false                  // B85: a sport icon per day outside cycling mode
    var onDay: (String) -> Void = { _ in }
    var onWeek: () -> Void = {}

    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var markSize: CGFloat = 22
    @ScaledMetric(relativeTo: .body) private var loadHeight: CGFloat = 30

    /// Largest planned or done load of a day this week: the day columns share one scale.
    private var loadScale: Double {
        max(1, plan.days.map { max(DayLoad(day: $0).planned, DayLoad(day: $0).done) }.max() ?? 1)
    }

    private var wide: Bool { typeSize.isAccessibilitySize }

    private var keysText: String? {
        guard let w = glance?.week, let planned = w.keyPlanned, planned > 0 else { return nil }
        return "\(w.keyDone ?? 0) of \(planned) key session\(planned == 1 ? "" : "s") done"
    }

    private var nextDay: CoachPlanDay? {
        let future = plan.days.filter { !$0.isPast && !$0.isToday && $0.sess != nil && $0.sess?.code != "REST" }
        if let n = next, let d = future.first(where: { $0.weekday == n.weekday }) { return d }
        return future.first
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                header
                if wide {
                    VStack(spacing: 0) {
                        ForEach(plan.days) { day in
                            wideRow(day)
                            if day.id != plan.days.last?.id { Divider() }
                        }
                    }
                } else {
                    HStack(spacing: 2) {
                        ForEach(plan.days) { day in cell(day) }
                    }
                }
                if weekComplete { completeRow }
                if let d = nextDay { nextRow(d) }
            }
        }
    }

    /// V7: every key session of the week is done.
    private var weekComplete: Bool {
        guard let w = glance?.week, let planned = w.keyPlanned, planned > 0 else { return false }
        return (w.keyDone ?? 0) >= planned
    }

    private var completeRow: some View {
        HStack(spacing: Tokens.Spacing.m) {
            IllustrationView(kind: .weekDone, caption: "", size: 40)
            VStack(alignment: .leading, spacing: 2) {
                Text("Week complete").font(.subheadline.weight(.semibold))
                if let k = keysText { Text(k).font(.footnote).foregroundStyle(.secondary).monospacedDigit() }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: Header and next

    private var header: some View {
        Button(action: onWeek) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(plan.typeLabel).font(.headline)
                Spacer(minLength: 4)
                if let k = keysText {
                    Text(k).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
                        .multilineTextAlignment(.trailing)
                }
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([plan.typeLabel, keysText].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint("Shows the week in detail")
        .accessibilityAddTraits([.isButton, .isHeader])
    }

    private func nextRow(_ d: CoachPlanDay) -> some View {
        let s = d.sess
        let title = next.map { $0.title } ?? s?.name ?? ""
        let sub = next?.sub ?? [s?.dur.map(Fmt.spokenDuration), s?.sport == "run" ? s?.pace : s?.pw].compactMap { $0 }.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 10) {
            Divider()
            Button { onDay(d.date) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text("Next").font(.caption.weight(.bold)).foregroundStyle(.secondary).textCase(.uppercase)
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 4) {
                            Text("\(d.weekday) · \(title)").font(.subheadline.weight(.semibold))
                            if s?.key == true {
                                Image(systemName: "star.fill").font(.caption).foregroundStyle(Palette.accent)
                                    .accessibilityHidden(true)
                            }
                        }
                        if !sub.isEmpty {
                            Text(sub).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Next: \(d.weekday), \(title)\(s?.key == true ? ", key session" : ""). \(sub)")
            .accessibilityHint("Shows the day")
            .accessibilityAddTraits(.isButton)
        }
    }

    // MARK: Days

    private func cell(_ day: CoachPlanDay) -> some View {
        Button { onDay(day.date) } label: {
            VStack(spacing: 5) {
                Text(String(day.weekday.prefix(1)))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
                Text("\(day.dayNum)")
                    .font(.subheadline.weight(day.isToday ? .bold : .regular))
                    .foregroundStyle(day.isToday ? Palette.tintText : Color.primary)
                    .monospacedDigit()
                DayLoadColumn(load: DayLoad(day: day), scale: loadScale, height: loadHeight)
                DayMarkView(mark: DayMark(day: day), size: markSize)
                if showSport {
                    SportGlyph(kind: day.sportKind).font(.caption2).foregroundStyle(.secondary)
                        .frame(minHeight: 14)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .background(day.isToday ? Palette.accentWash : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(day))
        .accessibilityHint("Shows the day")
        .accessibilityAddTraits(day.isToday ? [.isButton, .isSelected] : .isButton)
    }

    /// At accessibility sizes seven columns would be unreadable: one row per day with its description.
    private func wideRow(_ day: CoachPlanDay) -> some View {
        Button { onDay(day.date) } label: {
            HStack(spacing: 12) {
                DayMarkView(mark: DayMark(day: day), size: markSize)
                if showSport { SportGlyph(kind: day.sportKind).font(.subheadline).foregroundStyle(.secondary).frame(minWidth: 22) }
                VStack(alignment: .leading, spacing: 1) {
                    Text(day.isToday ? "\(day.label) · today" : day.label).font(.subheadline.weight(.semibold))
                    Text(summary(day).capitalizedFirst).font(.footnote).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(day))
        .accessibilityHint("Shows the day")
        .accessibilityAddTraits(.isButton)
    }

    // MARK: Words

    private func spoken(_ day: CoachPlanDay) -> String {
        var date = day.label
        if let d = Fmt.localDate(day.date) { date = d.formatted(.dateTime.weekday(.wide).day().month(.wide)) }
        let sport = showSport ? day.sportKind.map { SportCopy.word($0) } : nil
        return [date, day.isToday ? "today" : nil, sport, summary(day)].compactMap { $0 }.joined(separator: ", ")
    }

    private func summary(_ day: CoachPlanDay) -> String {
        switch DayMark(day: day) {
        case .done, .partly, .tooEasy, .tooHard:
            return day.done.map { s in
                s.compliance.map { "\(s.typeText), \($0.label.lowercased())" } ?? "\(s.typeText), done"
            }.joined(separator: "; ")
        case .missed:
            return "\(day.compliance?.name ?? "key session") not done"
        case .race:
            return "race: \(day.event?.name ?? "race day")"
        case .planned(_, let key, _):
            let name = day.sess?.name ?? "session"
            return key ? "\(name), key session" : "\(name) planned"
        case .rest:
            return day.isPast ? "no ride" : "rest day"
        }
    }
}

// MARK: - Day load column (week strip)

/// Planned and done load of one day (TSS), and the zone of the planned session.
struct DayLoad {
    let planned: Double
    let done: Double
    let zone: Int

    init(day: CoachPlanDay) {
        let s = day.sess.flatMap { $0.code == "REST" || ($0.minutes ?? 0) <= 0 ? nil : $0 }
        planned = s?.tss ?? 0
        done = day.done.reduce(0) { $0 + $1.tss }
        zone = s?.zi ?? -1
    }
}

/// A small column under the date: planned load as an outline in the session's zone colour, done load filled.
/// A day without either is a short baseline. Decoration only: the day's words are in its VoiceOver label.
struct DayLoadColumn: View {
    let load: DayLoad
    let scale: Double
    let height: CGFloat

    private var color: Color { load.zone >= 0 ? Palette.sessionZone(load.zone) : Tokens.Colors.secondary }

    var body: some View {
        let ph = CGFloat(load.planned / max(1, scale)) * height
        let dh = CGFloat(load.done / max(1, scale)) * height
        ZStack(alignment: .bottom) {
            Color.clear
            if load.planned <= 0 && load.done <= 0 {
                RoundedRectangle.bar.fill(Palette.track).frame(height: 2)
            } else if load.done > 0 {
                RoundedRectangle.bar.fill(color).frame(height: max(3, min(height, dh)))
            } else {
                RoundedRectangle.bar.strokeBorder(color, lineWidth: 1.5).frame(height: max(4, min(height, ph)))
            }
        }
        .frame(width: 12, height: height)
        .accessibilityHidden(true)
    }
}

// MARK: - Sport (B85)

/// bike / run / bike and run as SF Symbols; draws nothing for a rest day (kind nil).
struct SportGlyph: View {
    let kind: String?
    var body: some View {
        switch kind {
        case "multi":
            HStack(spacing: 1) { Image(systemName: "bicycle"); Image(systemName: "figure.run") }
                .accessibilityElement(children: .ignore).accessibilityLabel(SportCopy.word("multi"))
        case "run", "bike":
            Image(systemName: SportCopy.symbol(kind) ?? "bicycle").accessibilityLabel(SportCopy.word(kind))
        default:
            EmptyView()
        }
    }
}

extension CoachPlanDay {
    /// What the day shows: a done activity's sport, else the planned session's (brick = both); nil on a rest day
    var sportKind: String? {
        if let a = done.first { return (a.sport ?? "").hasSuffix("Run") ? "run" : "bike" }
        guard let s = sess, (s.minutes ?? 0) > 0 else { return nil }
        return s.sportKind
    }
}

/// A brick as two linked parts: the ride, then the run straight after it.
struct BrickPartsView: View {
    let session: CoachSession

    private var run: Int { session.brick?.run ?? 0 }
    private var rideMinutes: Double { max(0, (session.minutes ?? 0) - Double(run)) }
    private var runDetail: String {
        [String(localized: "\(run) min easy, straight off the bike"), RunFmt.range(session.brick?.pace)].compactMap { $0 }.joined(separator: " \u{00B7} ")
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(spacing: 0) {
                Image(systemName: "bicycle").font(.footnote)
                Rectangle().fill(Color(.separator)).frame(width: 2).frame(minHeight: 16)
                Image(systemName: "figure.run").font(.footnote)
            }
            .foregroundStyle(.secondary)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 10) {
                part("Part 1: ride", RunFmt.minutes(rideMinutes))
                part("Part 2: brick run", runDetail)
            }
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Palette.sunken, in: RoundedRectangle(cornerRadius: Tokens.Radius.inner, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    private func part(_ title: LocalizedStringKey, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title).font(.footnote.weight(.semibold))
            Text(detail).font(.footnote).foregroundStyle(.secondary).monospacedDigit().fixedSize(horizontal: false, vertical: true)
        }
    }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

// MARK: - Insight card: one finding, one action

struct InsightCard: View {
    let insight: CoachInsight
    var action: (() -> Void)? = nil

    @ScaledMetric(relativeTo: .body) private var badge: CGFloat = 32

    private var spoken: String {
        "\(insight.level == "r" ? "Needs attention" : "Heads-up"): \(insight.title). \(insight.text)"
    }

    var body: some View {
        if let action {
            Button(action: action) { card(chevron: true) }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken)
                .accessibilityHint("Shows details")
                .accessibilityAddTraits(.isButton)
        } else {
            card(chevron: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken)
        }
    }

    private func card(chevron: Bool) -> some View {
        Card {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    StatusLabel(status: Status(level: insight.level), showsWord: true)
                    Text(insight.title).font(.subheadline.weight(.semibold))
                    Text(insight.text).font(.subheadline).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if chevron {
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
                        .padding(.top, 4)
                }
            }
            .contentShape(Rectangle())
        }
    }
}

// MARK: - Previews

#if DEBUG
private struct TodayPreviewHost: View {
    var model = CoachPreviewData.model()
    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                TodayCard(model: model, day: model.todayPlan)
                WeekDots(plan: model.plan, glance: model.glance, next: model.todayCard?.next)
                ForEach(model.insights ?? []) { InsightCard(insight: $0, action: {}) }
            }
            .padding()
        }
        .background(Palette.background)
        .environmentObject(DataStore())
    }
}

#Preview("Today · light") { TodayPreviewHost() }
#Preview("Today · dark") { TodayPreviewHost().preferredColorScheme(.dark) }
#Preview("Today · accessibility XXXL") { TodayPreviewHost().environment(\.dynamicTypeSize, .accessibility3) }
#Preview("Today · older engine (no short fields)") { TodayPreviewHost(model: CoachPreviewData.model(removing: .redesignFields)) }
#Preview("Today · rest day, no data") { TodayPreviewHost(model: CoachPreviewData.model(removing: .redesignFields, restDay: true)) }

#Preview("Day marks") {
    HStack(spacing: 8) {
        DayMarkView(mark: .rest); DayMarkView(mark: .done); DayMarkView(mark: .partly); DayMarkView(mark: .tooEasy)
        DayMarkView(mark: .tooHard); DayMarkView(mark: .missed); DayMarkView(mark: .race)
        DayMarkView(mark: .planned(zone: 1, key: false, long: false)); DayMarkView(mark: .planned(zone: 4, key: true, long: false))
        DayMarkView(mark: .planned(zone: 1, key: false, long: true))
    }
    .padding()
}
#endif
