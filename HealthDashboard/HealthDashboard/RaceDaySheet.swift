import SwiftUI

// MARK: - Race day (B73)
//
// One screen per A / B race: countdown and taper, pacing guide, fuel plan, checklists and the race-day forecast.
// Everything comes from the engine (`model.raceDay`, coach_engine.js `_raceDay`); this file only renders it.
// Opened from the insight route `race:<id>` and from the season sheet.

struct RaceDayGuide: Decodable, Identifiable {
    struct Countdown: Decodable {
        let days: Int
        let text: String
        let phaseLabel: String
        let taper: String
        let week: String
        let lines: [String]
    }
    struct Segment: Decodable, Identifiable {
        let key: String
        let label: String
        let `if`: String
        let watts: String?
        let hr: String
        let note: String
        var id: String { key }
    }
    struct Pacing: Decodable {
        let mode: String
        let summary: String
        let segments: [Segment]
        let lines: [String]
    }
    struct Hour: Decodable, Identifiable {
        let hour: String
        let text: String
        var id: String { hour }
    }
    struct Heat: Decodable { let level: Int; let line: String }
    struct Load: Decodable { let twoDays: String?; let dayBefore: String; let note: String? }
    struct Fuel: Decodable {
        let carbs: String
        let fluid: String?
        let sodium: String?
        let perHour: [Hour]
        let total: String?
        let heat: Heat?
        let load: Load
        let breakfast: String
        let lines: [String]
    }
    struct Checklist: Decodable { let dayBefore: [String]; let morning: [String] }
    struct Weather: Decodable { let line: String; let icon: String }

    let id: String
    let name: String
    let label: String
    let priority: String
    let sportLabel: String
    let dur: String
    let daysTo: Int
    let countdown: Countdown
    let pacing: Pacing
    let fuel: Fuel
    let checklist: Checklist
    let weather: Weather?
    let notes: [String]
}

/// The sheet opened from an insight (`race:<id>`): wraps the content in the usual frame.
struct RaceDaySheet: View {
    let model: CoachModel
    let raceID: String

    var body: some View {
        CoachSheetFrame(title: "Race day") {
            RaceDayContent(guide: model.raceDay?.id == raceID ? model.raceDay : nil)
        }
    }
}

/// The content alone, so the season sheet can push it inside its own navigation stack.
struct RaceDayContent: View {
    let guide: RaceDayGuide?

    var body: some View {
        if let g = guide {
            header(g)
            section("Pacing")
            Card {
                VStack(alignment: .leading, spacing: 10) {
                    Text(g.pacing.summary).font(.subheadline.weight(.semibold))
                    ForEach(g.pacing.segments) { s in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.label).font(.subheadline.weight(.semibold))
                            Text([s.watts, s.hr, Terms.t("IF \(s.if)")].compactMap { $0 }.joined(separator: " · ")).font(.subheadline)
                            Text(s.note).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    lines(g.pacing.lines)
                }
            }
            section("Fuel plan")
            Card {
                VStack(alignment: .leading, spacing: 8) {
                    row("Carbs", g.fuel.carbs)
                    if let f = g.fuel.fluid { row("Fluid", f) }
                    if let s = g.fuel.sodium { row("Sodium", s) }
                    if let h = g.fuel.heat { Text(h.line).font(.footnote).foregroundStyle(h.level > 0 ? Palette.level("a") : .secondary) }
                    ForEach(g.fuel.perHour) { h in row(h.hour, h.text) }
                    if let t = g.fuel.total { Text(t).font(.footnote).foregroundStyle(.secondary) }
                    Divider()
                    if let two = g.fuel.load.twoDays { Text(two).font(.subheadline) }
                    Text(g.fuel.load.dayBefore).font(.subheadline)
                    Text(g.fuel.breakfast).font(.subheadline)
                    lines(g.fuel.lines)
                }
            }
            section("Day before")
            checklist(g.checklist.dayBefore)
            section("Race morning")
            checklist(g.checklist.morning)
            if let w = g.weather {
                section("Weather on race day")
                Card { Text(w.line).font(.subheadline) }
            }
            lines(g.notes)
        } else {
            Card { Text("The race-day guide opens 21 days before an A or B race.").font(.subheadline) }
        }
    }

    private func header(_ g: RaceDayGuide) -> some View {
        Card {
            VStack(alignment: .leading, spacing: 6) {
                Text("\(g.priority) race · \(g.sportLabel) · \(g.dur)").font(.footnote).foregroundStyle(.secondary)
                Text(g.countdown.text).font(.title3.weight(.bold))
                Text("\(g.countdown.phaseLabel) · \(g.countdown.taper)").font(.subheadline)
                Text(g.countdown.week).font(.subheadline).foregroundStyle(.secondary)
                lines(g.countdown.lines)
            }
        }
    }

    private func section(_ t: String) -> some View {
        Text(t).font(.footnote.weight(.semibold)).foregroundStyle(.secondary).textCase(.uppercase)
            .padding(.top, 4).accessibilityAddTraits(.isHeader)
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(k).font(.subheadline.weight(.semibold)).frame(width: 74, alignment: .leading)
            Text(v).font(.subheadline).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func lines(_ l: [String]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(l, id: \.self) { Text($0).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
        }
    }

    private func checklist(_ items: [String]) -> some View {
        Card {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(items, id: \.self) { i in
                    Label(i, systemImage: "checkmark.circle").font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}
