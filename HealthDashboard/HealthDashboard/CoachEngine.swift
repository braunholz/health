import Foundation
import JavaScriptCore
import os

/// Runs the shared coach_engine.js (the same file the web dashboard uses) in
/// JavaScriptCore and decodes its view model. The engine is downloaded together
/// with the data, so coaching rules update without a new app build; a bundled
/// copy is the fallback when offline on first launch.
enum CoachEngineRunner {
    enum EngineError: LocalizedError {
        case noEngine, scriptError(String), noResult, incompatible(Int)

        var errorDescription: String? {
            switch self {
            case .noEngine: return "The coach engine could not be loaded."
            case .scriptError(let msg): return "Coach engine error: \(msg)"
            case .noResult: return "The coach engine returned no result."
            case .incompatible(let v): return "The downloaded coach engine (API \(v)) needs a newer app."
            }
        }
    }

    /// coach_engine.js API_COMPAT values this app can run. A downloaded engine outside this range is rejected
    /// (the caller then keeps the bundled engine). Engines without the marker are API 1.
    static let supportedAPICompat: ClosedRange<Int> = 1...1

    /// The bundled engine never changes while the app runs: read the ~280 KB file once, not on every call or redraw.
    static let bundledSource: String? = {
        guard let url = Bundle.main.url(forResource: "coach_engine", withExtension: "js") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }()

    /// - Parameters:
    ///   - engineSource: contents of coach_engine.js
    ///   - coachJSON: contents of coach.json
    ///   - today: the device's local day ("yyyy-MM-dd")
    /// Blocking; runs on the engine's serial queue. Prefer `runAsync` from the main actor.
    static func run(engineSource: String, coachJSON: String, today: String) throws -> CoachModel {
        let json = try CoachEngineHost.shared.sync { host in
            try host.callModel(source: engineSource, coachJSON: coachJSON, today: today)
        }
        let decode = Perf.begin("Decode CoachModel")
        defer { Perf.end("Decode CoachModel", decode) }
        return try JSONDecoder().decode(CoachModel.self, from: Data(json.utf8))
    }

    /// Same as `run`, off the caller's thread (the main actor stays free while the engine works).
    static func runAsync(engineSource: String, coachJSON: String, today: String) async throws -> CoachModel {
        try await CoachEngineHost.shared.perform {
            try CoachEngineRunner.run(engineSource: engineSource, coachJSON: coachJSON, today: today)
        }
    }
}

/// One JSContext per engine source, evaluated once and reused for every call (model, season week, workout files).
/// Evaluating the ~280 KB engine is the expensive part of a run; before this, every run built a fresh context.
/// JSContext is not thread-safe: all work happens on one serial queue, never on the main thread unless a caller
/// blocks on `sync` from there.
final class CoachEngineHost: @unchecked Sendable {
    static let shared = CoachEngineHost()

    private let queue = DispatchQueue(label: "coach-engine", qos: .userInitiated)
    private let queueKey = DispatchSpecificKey<Bool>()

    /// A loaded engine. `jsError` is filled by the context's exception handler and cleared before each call.
    final class Loaded {
        let source: String
        let context: JSContext
        let engine: JSValue
        let api: Int
        var jsError: String?

        init(source: String, context: JSContext, engine: JSValue, api: Int) {
            self.source = source
            self.context = context
            self.engine = engine
            self.api = api
        }

        func function(_ name: String) -> JSValue? {
            guard let fn = engine.objectForKeyedSubscript(name), !fn.isUndefined else { return nil }
            return fn
        }
    }

    /// Most recently used first. Two slots: the downloaded engine and the bundled fallback.
    private var loaded: [Loaded] = []
    private static let capacity = 2

    private init() {
        queue.setSpecific(key: queueKey, value: true)
    }

    /// Runs `work` on the engine queue and waits (re-entrant: already on the queue runs inline).
    func sync<T>(_ work: (CoachEngineHost) throws -> T) rethrows -> T {
        if DispatchQueue.getSpecific(key: queueKey) == true { return try work(self) }
        return try queue.sync { try work(self) }
    }

    /// Runs `work` on the engine queue without blocking the caller.
    func perform<T>(_ work: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { cont in
            queue.async { cont.resume(with: Result { try work() }) }
        }
    }

    /// Non-throwing variant of `perform`.
    func performValue<T>(_ work: @escaping () -> T) async -> T {
        await withCheckedContinuation { cont in
            queue.async { cont.resume(returning: work()) }
        }
    }

    /// The loaded engine for `source`: cached, or evaluated now. A source that fails to evaluate is not cached,
    /// so the next call tries again (same as before the cache).
    func engine(for source: String) throws -> Loaded {
        if let i = loaded.firstIndex(where: { $0.source == source }) {
            let hit = loaded.remove(at: i)
            loaded.insert(hit, at: 0)
            return hit
        }
        let sp = Perf.begin("Evaluate engine")
        defer { Perf.end("Evaluate engine", sp) }
        guard let context = JSContext() else { throw CoachEngineRunner.EngineError.noEngine }
        var evalError: String?
        context.exceptionHandler = { _, exception in evalError = exception?.toString() ?? "unknown" }
        context.evaluateScript(source)
        if let evalError { throw CoachEngineRunner.EngineError.scriptError(evalError) }
        guard let engine = context.objectForKeyedSubscript("CoachEngine"), !engine.isUndefined else {
            throw CoachEngineRunner.EngineError.noEngine
        }
        let compat = engine.objectForKeyedSubscript("apiCompat")
        let api = (compat?.isNumber == true) ? Int(compat!.toInt32()) : 1
        let entry = Loaded(source: source, context: context, engine: engine, api: api)
        context.exceptionHandler = { [weak entry] _, exception in entry?.jsError = exception?.toString() ?? "unknown" }
        loaded.insert(entry, at: 0)
        if loaded.count > Self.capacity { loaded.removeLast(loaded.count - Self.capacity) }
        return entry
    }

    /// Language of the engine texts (B26): "de" when the app runs in German, else "en". The same value goes to every engine
    /// call as `{"lang": …}`; an engine without German support ignores it.
    static var language: String {
        (Bundle.main.preferredLocalizations.first ?? Locale.current.language.languageCode?.identifier ?? "en").hasPrefix("de") ? "de" : "en"
    }
    static var optionsJSON: String { "{\"lang\":\"\(language)\"}" }

    /// `CoachEngine.modelJSON(json, today, options)` as text. Same checks and errors as the former one-shot runner.
    func callModel(source: String, coachJSON: String, today: String) throws -> String {
        let e = try engine(for: source)
        guard let fn = e.function("modelJSON") else { throw CoachEngineRunner.EngineError.noEngine }
        guard CoachEngineRunner.supportedAPICompat.contains(e.api) else { throw CoachEngineRunner.EngineError.incompatible(e.api) }
        let sp = Perf.begin("Engine modelJSON")
        defer { Perf.end("Engine modelJSON", sp) }
        e.jsError = nil
        let result = fn.call(withArguments: [coachJSON, today, Self.optionsJSON])
        if let err = e.jsError { throw CoachEngineRunner.EngineError.scriptError(err) }
        guard let json = result?.toString(), json != "undefined" else { throw CoachEngineRunner.EngineError.noResult }
        return json
    }

    /// Calls `CoachEngine.<name>(args…)` and returns its text result; nil when the engine lacks the function,
    /// throws, or returns null/undefined.
    func callText(source: String, function name: String, arguments: [Any]) -> String? {
        guard let e = try? engine(for: source), let fn = e.function(name) else { return nil }
        e.jsError = nil
        guard let out = fn.call(withArguments: arguments), e.jsError == nil,
              let text = out.toString(), text != "undefined", text != "null" else { return nil }
        return text
    }
}

/// Debug-only timing for Instruments (Points of Interest / os_signpost, subsystem = bundle id, category "perf").
/// Release builds compile these to nothing.
enum Perf {
    #if DEBUG
    static let signposter = OSSignposter(subsystem: Bundle.main.bundleIdentifier ?? "HealthDashboard", category: "perf")
    static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "HealthDashboard", category: "perf")

    struct Token { let state: OSSignpostIntervalState; let start: UInt64 }

    static func begin(_ name: StaticString) -> Token {
        Token(state: signposter.beginInterval(name, id: signposter.makeSignpostID()), start: DispatchTime.now().uptimeNanoseconds)
    }

    static func end(_ name: StaticString, _ token: Token) {
        signposter.endInterval(name, token.state)
        let ms = Double(DispatchTime.now().uptimeNanoseconds - token.start) / 1_000_000
        log.debug("\(name.description, privacy: .public): \(ms, format: .fixed(precision: 1)) ms")
    }

    /// Sheet presentation: from the tap (state change) to the sheet's first appearance.
    private static var sheet: (name: String, token: Token)?

    static func sheetRequested(_ name: String) {
        sheet = (name, begin("Present sheet"))
    }

    static func sheetAppeared() {
        guard let s = sheet else { return }
        sheet = nil
        end("Present sheet", s.token)
        log.debug("sheet \(s.name, privacy: .public) appeared")
    }
    #else
    struct Token {}
    @inline(__always) static func begin(_ name: StaticString) -> Token { Token() }
    @inline(__always) static func end(_ name: StaticString, _ token: Token) {}
    @inline(__always) static func sheetRequested(_ name: String) {}
    @inline(__always) static func sheetAppeared() {}
    #endif
}
