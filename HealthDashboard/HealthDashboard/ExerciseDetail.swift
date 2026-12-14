import SwiftUI

// MARK: - Exercise detail (B99)
//
// One tap on an exercise of the strength, core or mobility checklist (ExtraSessionView) opens how to do it: an animated
// line figure, the dose and rest of the session, the steps, the common mistakes, the cue and the swaps for the athlete's
// equipment (tap a swap → its detail). Everything comes from the coach engine on demand (CoachEngine.exerciseJSON); this file
// only draws it. Reduce Motion shows the keyframes side by side instead of the animation.

/// CoachEngine.exerciseJSON (engine v41+). Older engines lack the function: the sheet then says it is not available.
struct ExerciseInfo: Decodable {
    let id: String
    let name: String
    let focus: String
    let equip: String
    let cue: String
    let steps: [String]
    let mistakes: [String]
    let alt: String
    var viewLabel: String? = nil
    let figure: ExerciseFigure
    let swaps: [CoachExerciseSub]
}

struct ExerciseFigure: Decodable {
    let view: String               // s side, f front, t top (no floor)
    let rep: Double                // ms for one rep, there and back
    let frames: [ExerciseFrame]    // keyframes
    let path: [[ExerciseFrame]]    // samples per keyframe segment
    let scene: [ExercisePrim]      // static equipment
    let box: [Double]              // x0, y0, x1, y1 (y up, floor at 0)
}

/// One pose: 17 joints as x, y pairs (head, neck, pelvis, sN, eN, hN, sF, eF, hF, pN, kN, aN, tN, pF, kF, aF, tF),
/// the spine curve and the moving equipment.
struct ExerciseFrame: Decodable {
    let j: [Double]
    let c: Double
    let g: [ExercisePrim]

    init(j: [Double], c: Double, g: [ExercisePrim]) { self.j = j; self.c = c; self.g = g }

    func lerp(_ b: ExerciseFrame, _ t: Double) -> ExerciseFrame {
        let jj = zip(j, b.j).map { $0 + ($1 - $0) * t }
        let gg = g.indices.map { i -> ExercisePrim in i < b.g.count && b.g[i].v.count == g[i].v.count ? g[i].lerp(b.g[i], t) : g[i] }
        return ExerciseFrame(j: jj, c: c + (b.c - c) * t, g: gg)
    }
}

/// A drawing primitive: ["l", x1, y1, x2, y2, style], ["c", x, y, r, fill, style], ["r", x, y, w, h, fill, style];
/// style e = equipment, b = band, s = strap (thicker), m = mat.
struct ExercisePrim: Decodable {
    let kind: String
    let v: [Double]
    let style: String

    init(kind: String, v: [Double], style: String) { self.kind = kind; self.v = v; self.style = style }

    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        kind = try c.decode(String.self)
        var nums: [Double] = []
        var st = "e"
        while !c.isAtEnd {
            if let d = try? c.decode(Double.self) { nums.append(d) }
            else if let s = try? c.decode(String.self) { st = s }
            else { break }
        }
        v = nums
        style = st
    }

    func lerp(_ b: ExercisePrim, _ t: Double) -> ExercisePrim {
        ExercisePrim(kind: kind, v: zip(v, b.v).map { $0 + ($1 - $0) * t }, style: style)
    }
}

extension ExerciseFigure {
    /// The pose at `ms`: there and back through the keyframe segments, each eased in and out with a short hold at both ends.
    func pose(at ms: Double) -> ExerciseFrame {
        let s = path.count
        guard s > 0, rep > 0 else { return frames.first ?? ExerciseFrame(j: [], c: 0, g: []) }
        let m = max(0, ms).truncatingRemainder(dividingBy: rep)
        let seg = rep / Double(2 * s)
        let k = min(2 * s - 1, Int(m / seg))
        let u = (m - Double(k) * seg) / seg
        var q = min(1, max(0, (u - 0.12) / 0.76))
        q = q < 0.5 ? 4 * q * q * q : 1 - pow(-2 * q + 2, 3) / 2
        let fwd = k < s
        let p = path[fwd ? k : 2 * s - 1 - k]
        guard p.count > 1 else { return p.first ?? frames[0] }
        let x = (fwd ? q : 1 - q) * Double(p.count - 1)
        let i = min(p.count - 2, Int(x))
        return p[i].lerp(p[i + 1], x - Double(i))
    }
}

/// Loads one exercise from the engine (downloaded engine first, then the bundled copy).
enum ExerciseLoader {
    static func options(subs: [String]?, profile: StrengthProfile?, gym: Bool) -> String {
        var o: [String: Any] = ["lang": CoachEngineHost.language, "gym": gym]
        if let subs { o["subs"] = subs }
        if let profile, let d = try? JSONEncoder().encode(profile), let p = try? JSONSerialization.jsonObject(with: d) { o["profile"] = p }
        guard let d = try? JSONSerialization.data(withJSONObject: o) else { return "{}" }
        return String(data: d, encoding: .utf8) ?? "{}"
    }

    static func load(id: String, options: String, sources: [String]) async -> ExerciseInfo? {
        await CoachEngineHost.shared.performValue {
            for source in sources {
                guard let text = CoachEngineHost.shared.callText(source: source, function: "exerciseJSON", arguments: [id, options]),
                      let info = try? JSONDecoder().decode(ExerciseInfo.self, from: Data(text.utf8)) else { continue }
                return info
            }
            return nil
        }
    }
}

// MARK: - Sheet

/// The sheet opened from a checklist row: a navigation stack so a swap opens its own detail.
struct ExerciseDetailSheet: View {
    let row: CoachExercise
    var place: String? = nil
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ExerciseDetailView(id: row.id, row: row, place: place)
                .navigationDestination(for: String.self) { id in ExerciseDetailView(id: id, row: nil, place: place) }
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
        .presentationDetents([.large])
    }
}

struct ExerciseDetailView: View {
    let id: String
    let row: CoachExercise?          // the session's line (dose, rest, load, swaps); nil for a swap
    var place: String? = nil
    @EnvironmentObject private var store: DataStore
    @State private var info: ExerciseInfo?
    @State private var failed = false

    var body: some View {
        ScrollView {
            if let x = info {
                content(x)
            } else if failed {
                Text("Exercise details are not available with this engine version.")
                    .font(.subheadline).foregroundStyle(.secondary).padding()
            } else {
                ProgressView().padding(40)
            }
        }
        .background(Tokens.Colors.bg)
        .navigationTitle(info?.name ?? row?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: id) {
            let opts = ExerciseLoader.options(subs: row?.subs?.map(\.id), profile: store.coach?.strength.flatMap { $0.set ? $0.stored : nil },
                                              gym: place == "gym")
            let r = await ExerciseLoader.load(id: id, options: opts, sources: store.workoutEngineSources)
            info = r
            failed = r == nil
        }
    }

    private var meta: String {
        var parts: [String] = []
        if row?.warm == true { parts.append(String(localized: "warm-up")) }
        if let d = row?.dose { parts.append(d) }
        if let r = row?.restText { parts.append(r) }
        if let e = info?.equip { parts.append(e) }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func content(_ x: ExerciseInfo) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text(x.name).font(.title2.weight(.semibold))
                if !meta.isEmpty {
                    Text(meta).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                }
            }
            VStack(alignment: .trailing, spacing: 4) {
                ExerciseFigureView(figure: x.figure, label: x.alt)
                    .frame(maxWidth: .infinity)
                    .frame(height: 240)
                    .background(Tokens.Colors.sunken, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                if let v = x.viewLabel {
                    Text(v).font(.caption).foregroundStyle(.secondary)
                }
            }
            if let l = row?.load, row?.warm != true {
                Text(l).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            section("How to do it") {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(x.steps.enumerated()), id: \.offset) { i, s in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text("\(i + 1).").font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                            Text(s).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            mistakes(x.mistakes)
            section("Cue") {
                Text(x.cue).font(.subheadline).fixedSize(horizontal: false, vertical: true)
            }
            if !x.swaps.isEmpty {
                section("Swaps for your equipment") {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(x.swaps, id: \.id) { s in
                            NavigationLink(value: s.id) {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(s.name).font(.subheadline.weight(.semibold)).foregroundStyle(Tokens.Colors.ink)
                                        Text(s.equip).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                                }
                                .padding(.vertical, 8)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            Divider()
                        }
                    }
                }
            }
        }
        .padding()
    }

    private func section<C: View>(_ title: LocalizedStringKey, @ViewBuilder _ body: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption.weight(.semibold)).textCase(.uppercase).foregroundStyle(.secondary)
                .accessibilityAddTraits(.isHeader)
            body()
        }
    }

    /// The highlighted box: amber accent, warning symbol, one line per mistake.
    private func mistakes(_ list: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("Common mistakes", systemImage: "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Tokens.Colors.easeText)
                .accessibilityAddTraits(.isHeader)
            ForEach(list, id: \.self) { m in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("•").foregroundStyle(Tokens.Colors.ease).accessibilityHidden(true)
                    Text(m).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Tokens.Colors.ease.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(alignment: .leading) {
            Rectangle().fill(Tokens.Colors.ease).frame(width: 3)
                .clipShape(RoundedRectangle(cornerRadius: 1.5))
        }
        .accessibilityElement(children: .contain)
    }
}

// MARK: - Figure

/// The animated line figure (TimelineView + Canvas), or the keyframes side by side with Reduce Motion.
struct ExerciseFigureView: View {
    let figure: ExerciseFigure
    let label: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()

    var body: some View {
        Group {
            if reduceMotion {
                HStack(spacing: 6) {
                    ForEach(Array(figure.frames.enumerated()), id: \.offset) { i, f in
                        VStack(spacing: 2) {
                            Canvas { ctx, size in ExerciseFigureView.draw(figure, f, in: ctx, size: size) }
                            Text(caption(i)).font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(6)
            } else {
                TimelineView(.animation) { tl in
                    Canvas { ctx, size in
                        ExerciseFigureView.draw(figure, figure.pose(at: tl.date.timeIntervalSince(start) * 1000), in: ctx, size: size)
                    }
                }
                .padding(6)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(label))
        .accessibilityAddTraits(.isImage)
    }

    private func caption(_ i: Int) -> LocalizedStringKey {
        if i == 0 { return "Start" }
        return i == figure.frames.count - 1 ? "End" : "Middle"
    }

    /// Draws one pose fitted into `size` (aspect kept). Units: figure ~96 tall; strokes scale with it.
    static func draw(_ fig: ExerciseFigure, _ f: ExerciseFrame, in ctx: GraphicsContext, size: CGSize) {
        guard fig.box.count == 4, f.j.count >= 34 else { return }
        let pad = 6.0
        let x0 = fig.box[0] - pad, y0 = fig.box[1] - pad, x1 = fig.box[2] + pad, y1 = fig.box[3] + pad
        let s = min(size.width / (x1 - x0), size.height / (y1 - y0))
        let ox = (size.width - (x1 - x0) * s) / 2, oy = (size.height - (y1 - y0) * s) / 2
        func pt(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: ox + (x - x0) * s, y: oy + (y1 - y) * s) }
        func jp(_ i: Int) -> CGPoint { pt(f.j[2 * i], f.j[2 * i + 1]) }
        let ink = Tokens.Colors.ink, acc = Tokens.Colors.accent
        let limb = StrokeStyle(lineWidth: 3.4 * s, lineCap: .round, lineJoin: .round)
        func poly(_ idx: [Int]) -> Path { var p = Path(); p.addLines(idx.map(jp)); return p }

        func prim(_ g: ExercisePrim) {
            let v = g.v
            let color = g.style == "m" ? Tokens.Colors.hairline : acc
            let st = StrokeStyle(lineWidth: (g.style == "b" ? 1.4 : g.style == "m" ? 0.8 : g.style == "s" ? 2.6 : 1.8) * s, lineCap: .round,
                                 dash: g.style == "b" ? [3 * s, 2 * s] : [])
            switch g.kind {
            case "l" where v.count >= 4:
                var p = Path(); p.move(to: pt(v[0], v[1])); p.addLine(to: pt(v[2], v[3]))
                ctx.stroke(p, with: .color(color), style: st)
            case "c" where v.count >= 3:
                let c = pt(v[0], v[1]), r = v[2] * s
                let p = Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r))
                if v.count > 3, v[3] > 0 { ctx.fill(p, with: .color(Tokens.Colors.accentWash)) }
                ctx.stroke(p, with: .color(color), style: st)
            case "r" where v.count >= 4:
                let a = pt(v[0], v[1] + v[3])
                let p = Path(roundedRect: CGRect(x: a.x, y: a.y, width: v[2] * s, height: v[3] * s), cornerRadius: s)
                if g.style == "m" { ctx.fill(p, with: .color(Tokens.Colors.card)) }
                else if v.count > 4, v[4] > 0 { ctx.fill(p, with: .color(Tokens.Colors.accentWash)) }
                ctx.stroke(p, with: .color(color), style: st)
            default: break
            }
        }

        // floor and static equipment
        if fig.view != "t" {
            var fl = Path(); fl.move(to: pt(x0, 0)); fl.addLine(to: pt(x1, 0))
            ctx.stroke(fl, with: .color(Tokens.Colors.tertiary), lineWidth: max(1, s))
        }
        fig.scene.forEach(prim)
        // far limbs (faded in side views), trunk as a curve, shoulders and hips (front view), near limbs, head
        let front = fig.view == "f"
        let far = front ? ink : ink.opacity(0.35)
        ctx.stroke(poly([6, 7, 8]), with: .color(far), style: limb)
        ctx.stroke(poly([13, 14, 15, 16]), with: .color(far), style: limb)
        let pel = (f.j[4], f.j[5]), nk = (f.j[2], f.j[3])
        let len = max(0.001, hypot(nk.0 - pel.0, nk.1 - pel.1)), ux = (nk.0 - pel.0) / len, uy = (nk.1 - pel.1) / len
        var trunk = Path()
        trunk.move(to: pt(pel.0, pel.1))
        trunk.addQuadCurve(to: pt(nk.0, nk.1), control: pt((pel.0 + nk.0) / 2 - uy * f.c * 1.6, (pel.1 + nk.1) / 2 + ux * f.c * 1.6))
        ctx.stroke(trunk, with: .color(ink), style: limb)
        if hypot(f.j[6] - f.j[12], f.j[7] - f.j[13]) > 1 {
            ctx.stroke(poly([3, 6]), with: .color(ink), style: limb)
            ctx.stroke(poly([9, 13]), with: .color(ink), style: limb)
        }
        ctx.stroke(poly([9, 10, 11, 12]), with: .color(ink), style: limb)
        ctx.stroke(poly([3, 4, 5]), with: .color(ink), style: limb)
        let h = jp(0), r = 6.5 * s
        let head = Path(ellipseIn: CGRect(x: h.x - r, y: h.y - r, width: 2 * r, height: 2 * r))
        ctx.fill(head, with: .color(Tokens.Colors.card))
        ctx.stroke(head, with: .color(ink), lineWidth: 2.6 * s)
        f.g.forEach(prim)
    }
}
