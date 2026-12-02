import XCTest
@testable import HealthDashboard

// Tests for the free-text check-in parser (B22). The project has no test target yet: add a unit-test
// target "HealthDashboardTests" (Xcode: File > New > Target > Unit Testing Bundle), add this file to it,
// and run with Cmd-U. Today is fixed to Monday 2026-11-30 in Europe/Berlin.
final class CheckInParserTests: XCTestCase {
    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/Berlin")!
        return c
    }()
    private var today: Date { cal.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: 9))! }

    private func kinds(_ text: String, canRate: Bool = true) -> [CheckInItem.Kind] {
        CheckInParser.parse(text, today: today, calendar: cal, canRate: canRate).items.map(\.kind)
    }

    func testNoTimeFridayKneeSore() {
        XCTAssertEqual(kinds("No time Friday, knee sore"),
                       [.unavailable(date: "2026-12-04"), .feel(date: "2026-11-30", value: 2, tags: ["sore"])])
    }
    func testGermanEquivalent() {
        XCTAssertEqual(kinds("Freitag keine Zeit, Knie tut weh"),
                       [.unavailable(date: "2026-12-04"), .feel(date: "2026-11-30", value: 2, tags: ["sore"])])
    }
    func testTomorrowAndWeekday() {
        XCTAssertEqual(kinds("morgen keine Zeit"), [.unavailable(date: "2026-12-01")])
        XCTAssertEqual(kinds("can't ride Saturday and Sunday"),
                       [.unavailable(date: "2026-12-05"), .unavailable(date: "2026-12-06")])
    }
    func testLimitedTime() {
        XCTAssertEqual(kinds("only 45 min on Wednesday"), [.limited(date: "2026-12-02", minutes: 45)])
        XCTAssertEqual(kinds("Mittwoch nur 1 Stunde"), [.limited(date: "2026-12-02", minutes: 60)])
    }
    func testSick() {
        XCTAssertEqual(kinds("I'm sick, runny nose"), [.sick(severity: "neck")])
        XCTAssertEqual(kinds("bin krank mit Fieber"), [.sick(severity: "body")])
        XCTAssertEqual(kinds("wieder gesund"), [.well])
        XCTAssertEqual(kinds("not sick, just tired"), [.feel(date: "2026-11-30", value: 2, tags: [])])
    }
    func testFeel() {
        XCTAssertEqual(kinds("felt great today"), [.feel(date: "2026-11-30", value: 5, tags: [])])
        XCTAssertEqual(kinds("heute müde"), [.feel(date: "2026-11-30", value: 2, tags: [])])
        XCTAssertEqual(kinds("schwere Beine"), [.feel(date: "2026-11-30", value: 2, tags: ["legs"])])
        XCTAssertEqual(kinds("nicht gut geschlafen"), [.feel(date: "2026-11-30", value: 2, tags: ["sleep"])])
        XCTAssertEqual(kinds("knee better"), [.feel(date: "2026-11-30", value: 3, tags: [])])
    }
    func testRPE() {
        XCTAssertEqual(kinds("RPE 8 on the ride"), [.rpe(4)])
        XCTAssertTrue(kinds("RPE 8", canRate: false).isEmpty)
    }
    func testNothingUnderstood() {
        XCTAssertTrue(kinds("hello there").isEmpty)
        XCTAssertTrue(kinds("").isEmpty)
    }
    func testSummary() {
        let p = CheckInParser.parse("No time Friday, knee sore", today: today, calendar: cal)
        XCTAssertEqual(p.summary, "Friday unavailable · knee sore (easier session today)")
    }
    func testValidatorRejectsOutOfRange() {
        let dates = CheckInDates(today: today, calendar: cal)
        let raws = [RawCheckInEntry(kind: "feel", value: 9), RawCheckInEntry(kind: "limited_time", date: "2026-12-04", minutes: 5),
                    RawCheckInEntry(kind: "unavailable", date: "2031-01-01"), RawCheckInEntry(kind: "bogus")]
        XCTAssertTrue(CheckInValidator.validate(raws, dates: dates, canRate: true).isEmpty)
    }
}
