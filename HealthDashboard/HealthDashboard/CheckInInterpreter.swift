import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// MARK: - Free-text check-in (B22): on-device model with a rules fallback
//
// The text never leaves the phone: Apple's on-device model (iOS 26, Apple Intelligence) or the
// rules parser turns it into a proposal; only the confirmed, structured entries are stored and
// uploaded like any other feedback. Everything that touches FoundationModels is isolated in this
// file behind `#if canImport(FoundationModels)`, `#available(iOS 26.0, *)` and a runtime
// availability check, so the app still builds with older SDKs and runs on iOS 17.

enum CheckInInterpreter {
    static func interpret(_ text: String, today: Date = Date(), calendar: Calendar = .current, canRate: Bool) async -> CheckInProposal {
        let trimmed = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(600))
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            if let p = await OnDeviceCheckIn.propose(trimmed, today: today, calendar: calendar, canRate: canRate), !p.items.isEmpty {
                return p
            }
        }
        #endif
        return CheckInParser.parse(trimmed, today: today, calendar: calendar, canRate: canRate)
    }

    /// True when the on-device model can be used right now (for a footnote in the UI).
    static var deviceModelAvailable: Bool {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) { return OnDeviceCheckIn.isAvailable }
        #endif
        return false
    }
}

#if canImport(FoundationModels)

// Guided generation: strings with fixed choices and numeric ranges, so the output can only describe
// the existing feedback types. CheckInValidator re-checks everything afterwards.
@available(iOS 26.0, *)
@Generable
struct GeneratedCheckInEntry {
    @Guide(description: "Type of entry", .anyOf(["unavailable", "limited_time", "feel", "sick", "well", "rpe"]))
    var kind: String
    @Guide(description: "Date as yyyy-MM-dd, resolved from the calendar in the instructions. Use today's date when none is named.")
    var date: String
    @Guide(description: "Minutes available, only for limited_time (for example 45); otherwise 0", .range(0...600))
    var minutes: Int
    @Guide(description: "For feel: 2 worse than usual (tired, sore, unwell), 3 normal, 4 good, 5 great. For rpe: 1 easy, 2 moderate, 3 hard, 4 very hard, 5 too hard to finish. Otherwise 0.", .range(0...5))
    var value: Int
    @Guide(description: "For feel only: any of legs (heavy legs), stress, sleep (slept badly), sore (pain, injury, sore muscles). Empty otherwise.")
    var tags: [String]
    @Guide(description: "For sick only: neck (cold, sore throat, runny nose) or body (fever, flu, chest, body aches). Otherwise empty.")
    var severity: String
    @Guide(description: "Two or three words naming the problem, for example knee sore. Empty if none.")
    var detail: String
}

@available(iOS 26.0, *)
@Generable
struct GeneratedCheckIn {
    @Guide(description: "Only what the athlete clearly said. Empty if nothing fits.")
    var entries: [GeneratedCheckInEntry]
    @Guide(description: "One short sentence summarising what was understood")
    var summary: String
}

@available(iOS 26.0, *)
enum OnDeviceCheckIn {
    static var isAvailable: Bool {
        if case .available = SystemLanguageModel.default.availability { return true }
        return false
    }

    static func propose(_ text: String, today: Date, calendar: Calendar, canRate: Bool) async -> CheckInProposal? {
        guard isAvailable, !text.isEmpty else { return nil }
        let dates = CheckInDates(today: today, calendar: calendar)
        let instructions = """
        You turn a short message from an endurance athlete to their coach into structured check-in entries. \
        The message may be English or German. Only record what is clearly stated. Never invent entries. \
        Use only these kinds: unavailable (no time to train on a day), limited_time (only some minutes on a day), \
        feel (tired, sore, in pain, injured, stressed, slept badly, or feeling good or great), sick, well (recovered from illness), \
        rpe (how the last session felt). Pain, injury and sore muscles are kind feel with value 2 and tag sore. \
        Resolve every date from this calendar (time zone \(calendar.timeZone.identifier)):
        \(calendarLines(dates))
        """
        do {
            let session = LanguageModelSession(instructions: instructions)
            let response = try await session.respond(to: text, generating: GeneratedCheckIn.self)
            let raws = response.content.entries.map {
                RawCheckInEntry(kind: $0.kind, date: $0.date, minutes: $0.minutes, value: $0.value,
                                tags: $0.tags, severity: $0.severity, detail: $0.detail)
            }
            let items = CheckInValidator.validate(raws, dates: dates, canRate: canRate)
            // The model's own summary is not shown: the sheet describes the validated entries instead.
            return CheckInProposal(items: items, source: .deviceModel, today: today, calendar: calendar)
        } catch {
            return nil     // guardrails, context or availability problems: the rules parser takes over
        }
    }

    private static func calendarLines(_ dates: CheckInDates) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.calendar = dates.calendar
        f.timeZone = dates.calendar.timeZone
        f.dateFormat = "EEEE yyyy-MM-dd"
        return (0..<14).map { i in
            let iso = dates.iso(offset: i)
            let name = dates.date(fromISO: iso).map { f.string(from: $0) } ?? iso
            return "\(name)" + (i == 0 ? " (today)" : i == 1 ? " (tomorrow)" : "")
        }.joined(separator: "\n")
    }
}

#endif
