import Foundation
import CoreTransferable
import JavaScriptCore

/// Planned session as workout files (B06): FIT (Garmin, Wahoo, Hammerhead, ...), Zwift .zwo and .mrc (ERG, % of FTP).
/// All of it is written by coach_engine.js (CoachEngine.workoutExportJSON), the same code the web dashboard runs, so
/// there is one plan-to-steps mapping and one FIT encoder. Nothing is computed in Swift except JSON in and files out.
struct WorkoutFile: Transferable {
    let fileName: String
    let data: Data

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .data) { file in
            // the share sheet takes the file name (and so the extension) from the URL
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(file.fileName)
            try file.data.write(to: url, options: .atomic)
            return SentTransferredFile(url)
        }
    }
}

struct WorkoutFiles {
    let name: String
    let targets: String          // "power" | "hr": what the FIT file's targets are
    let fit: WorkoutFile
    let zwo: WorkoutFile
    let mrc: WorkoutFile
}

/// Athlete values the engine needs to turn fractions of FTP / threshold HR into watts / bpm.
struct WorkoutContext {
    let ftp: Int
    let mode: String?
    let lthr: Int?
}

enum WorkoutExporter {
    /// The engine is evaluated once and shared with the coach model and season week (CoachEngineHost);
    /// every call runs on the engine's serial queue (JSContext is not thread-safe).
    ///
    /// nil for rest days. `reduced` cuts the main set by a third (amber readiness). `sources`: engine sources to try in
    /// order (the downloaded engine, then the bundled one: an older download may not have the workout code yet).
    static func make(for session: CoachSession, date: String, reduced: Bool,
                     context: WorkoutContext, sources: [String]) -> WorkoutFiles? {
        guard let (sj, oj) = inputs(session, date: date, reduced: reduced, context: context) else { return nil }
        for source in sources {
            guard let text = CoachEngineHost.shared.sync({ host in
                      host.callText(source: source, function: "workoutExportJSON", arguments: [sj, oj])
                  }),
                  let obj = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any],
                  let base = obj["fileBase"] as? String, let name = obj["name"] as? String,
                  let b64 = obj["fitBase64"] as? String, let fit = Data(base64Encoded: b64) else { continue }
            let zwo = obj["zwo"] as? String ?? "", mrc = obj["mrc"] as? String ?? ""      // runs: FIT only
            return WorkoutFiles(name: name, targets: obj["targets"] as? String ?? "power",
                                fit: WorkoutFile(fileName: base + ".fit", data: fit),
                                zwo: WorkoutFile(fileName: base + ".zwo", data: Data(zwo.utf8)),
                                mrc: WorkoutFile(fileName: base + ".mrc", data: Data(mrc.utf8)))
        }
        return nil
    }

    /// The session and the options as the JSON the engine's workout functions take; nil for rest days.
    static func inputs(_ session: CoachSession, date: String, reduced: Bool, context: WorkoutContext) -> (String, String)? {
        guard session.code != "REST", (session.minutes ?? 0) > 0 else { return nil }
        var sess: [String: Any] = [
            "code": session.code, "name": session.name, "desc": session.desc,
            "minutes": session.minutes ?? 0, "reduced": reduced, "test": session.test ?? false,
        ]
        if let sp = session.sport { sess["sport"] = sp }
        if let b = session.brick {
            var br: [String: Any] = ["run": b.run]
            if let lo = b.pace?.lo, let hi = b.pace?.hi { br["pace"] = ["lo": lo, "hi": hi] }
            sess["brick"] = br
        }
        if let st = session.struct {
            var s: [String: Any] = ["wu": st.wu, "reps": st.reps, "on": st.on, "off": st.off, "cd": st.cd, "p": st.p]
            if let lo = st.lo { s["lo"] = lo }
            if let hi = st.hi { s["hi"] = hi }
            if let v = st.onS { s["onS"] = v }
            if let v = st.offS { s["offS"] = v }
            if let u = st.sub {
                var d: [String: Any] = ["n": u.n, "aS": u.aS, "aP": u.aP, "bS": u.bS, "bP": u.bP]
                if let k = u.kind { d["kind"] = k }
                s["sub"] = d
            }
            if let v = st.tp { s["tp"] = v }       // runs: threshold pace (s/km) and heart rate
            if let v = st.lthr { s["lthr"] = v }
            if st.hill == true { s["hill"] = true }
            if let v = st.m { s["m"] = v }
            if let c = st.cad { s["cad"] = c }     // B78: cadence target in the FIT and .zwo files
            if let f = st.fmt { s["fmt"] = f }     // session formats (variety): the blocks of a mixed session
            if let bl = st.blocks {
                s["blocks"] = bl.map { b -> [String: Any] in
                    var d: [String: Any] = ["reps": b.reps, "onS": b.onS, "offS": b.offS, "p": b.p]
                    if let lo = b.lo { d["lo"] = lo }
                    if let hi = b.hi { d["hi"] = hi }
                    if let u = b.sub {
                        var x: [String: Any] = ["n": u.n, "aS": u.aS, "aP": u.aP, "bS": u.bS, "bP": u.bP]
                        if let k = u.kind { x["kind"] = k }
                        d["sub"] = x
                    }
                    return d
                }
                s["gapS"] = st.gapS ?? 0
            }
            sess["struct"] = s
        }
        if let l = session.late {          // B76: late efforts of a long ride
            sess["late"] = ["reps": l.reps, "on": l.on, "off": l.off, "p": l.p, "lo": l.lo, "hi": l.hi, "kind": l.kind ?? "sst"]
        }
        var opts: [String: Any] = ["ftp": context.ftp, "mode": context.mode ?? "power", "date": date, "reduced": reduced]
        if let l = context.lthr { opts["lthr"] = l }
        guard let sj = json(sess), let oj = json(opts) else { return nil }
        return (sj, oj)
    }

    /// Timed blocks of the planned session for the profile chart (session detail): the engine's
    /// CoachEngine.workoutProfileJSON, the same steps the exported files carry. nil for rest days and sessions without structure.
    static func profile(for session: CoachSession, date: String, reduced: Bool,
                        context: WorkoutContext, sources: [String]) -> WorkoutProfile? {
        guard let (sj, oj) = inputs(session, date: date, reduced: reduced, context: context) else { return nil }
        for source in sources {
            guard let text = CoachEngineHost.shared.sync({ host in
                      host.callText(source: source, function: "workoutProfileJSON", arguments: [sj, oj])
                  }),
                  let p = try? JSONDecoder().decode(WorkoutProfile.self, from: Data(text.utf8)) else { continue }
            return p
        }
        return nil
    }

    private static func json(_ obj: [String: Any]) -> String? {
        guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
        return String(data: d, encoding: .utf8)
    }
}
