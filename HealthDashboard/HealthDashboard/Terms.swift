import Foundation

/// Plain-language training terms (B65). The Coach engine already words its own texts in plain mode; this helper is
/// for the labels the app writes itself ("TSS", "Form (TSB)", chart captions). One call, `Terms.t("TSS \(n)")`.
/// The rules are the same list as `_PLAIN_RULES` in coach_engine.js and the glossary in docs/METHODOLOGY.md; keep them in sync.
enum Terms {
    static let key = "termsPlain"

    /// true when the athlete chose "Plain" (mirrored from the 'terms' setting by FeedbackStore)
    static var plain: Bool { UserDefaults.standard.bool(forKey: key) }

    private static let rules: [(NSRegularExpression, String)] = {
        let r: [(String, String)] = [
            ("\\b([fF])itness \\(CTL\\)", "$1itness"), ("\\b([fF])atigue \\(ATL\\)", "$1atigue"),
            ("\\bForm \\(TSB\\)", "Freshness"), ("\\bform \\(TSB\\)", "freshness"),
            ("\\bLoad ratio \\(ACWR\\)", "Load ramp"), ("\\bintensity factor\\b", "intensity"),
            ("\\bIF (\\d)", "intensity $1"), ("\\bIF about ", "intensity about "), ("\\bIF\\b", "intensity"),
            ("(\\d) TSS\\b", "$1 load points"), ("\\bTSS (\\d)", "load $1"), ("\\bTSS\\b", "training load"),
            ("\\bCTL\\b", "fitness"), ("\\bATL\\b", "fatigue"), ("\\bTSB\\b", "freshness"), ("\\bACWR\\b", "load ramp"),
            ("\\bNP (\\d)", "weighted power $1"), ("\\bVI (\\d)", "variability $1"),
            ("^Form$", "Freshness"), ("^Load ratio$", "Load ramp"),
        ]
        return r.compactMap { p in (try? NSRegularExpression(pattern: p.0)).map { ($0, p.1) } }
    }()

    /// The text as shown for the current setting: unchanged in Expert mode.
    static func t(_ s: String) -> String { plain ? convert(s) : s }

    static func convert(_ s: String) -> String {
        rules.reduce(s) { acc, rule in
            rule.0.stringByReplacingMatches(in: acc, range: NSRange(acc.startIndex..., in: acc), withTemplate: rule.1)
        }
    }
}
