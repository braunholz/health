import SwiftUI

// MARK: - Strength profile (B92)

/// Where and how the athlete does strength work. Stored as one `strength` feedback entry (the whole profile, newest wins);
/// the Worker, the Mac inbox, the PHP receiver and the engine clean it with the same rules (coach_engine.js `_spClean`).
/// The number of sessions per week stays the `core` setting.
struct StrengthProfile: Codable, Equatable {
    var `where`: String = "home"          // home | gym | both
    var gym: Bool = false                 // gym (fitness studio) membership
    var gymDays: [Int] = []               // 1 = Monday; empty with a membership = any day
    var equip: [String] = []              // equipment at home, see StrengthOptions.equip
    var dbMax: Double? = nil              // heaviest dumbbell, kg
    var dbKind: String? = nil             // adjustable | fixed
    var kbKg: [Double] = []               // kettlebell weights, kg
    var minutes: Int? = nil               // 15 | 30 | 45 | 60, nil = automatic
    var focus: [String] = []              // core | strength | resilience | mobility | bone
    var exp: String = "some"              // none | some | experienced
    var skip: [String] = []               // exercise ids or areas (overhead, deep_knee, floor, jumping, kneeling, spine_load, wrist)
    var days: [Int] = []                  // preferred days, 1 = Monday

    enum CodingKeys: String, CodingKey { case `where`, gym, gymDays, equip, dbMax, dbKind, kbKg, minutes, focus, exp, skip, days }

    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        `where` = try c.decodeIfPresent(String.self, forKey: .`where`) ?? "home"
        gym = try c.decodeIfPresent(Bool.self, forKey: .gym) ?? false
        gymDays = try c.decodeIfPresent([Int].self, forKey: .gymDays) ?? []
        equip = try c.decodeIfPresent([String].self, forKey: .equip) ?? []
        dbMax = try c.decodeIfPresent(Double.self, forKey: .dbMax)
        dbKind = try c.decodeIfPresent(String.self, forKey: .dbKind)
        kbKg = try c.decodeIfPresent([Double].self, forKey: .kbKg) ?? []
        minutes = try c.decodeIfPresent(Int.self, forKey: .minutes)
        focus = try c.decodeIfPresent([String].self, forKey: .focus) ?? []
        exp = try c.decodeIfPresent(String.self, forKey: .exp) ?? "some"
        skip = try c.decodeIfPresent([String].self, forKey: .skip) ?? []
        days = try c.decodeIfPresent([Int].self, forKey: .days) ?? []
    }

    /// The same order and limits as the server, so the phone and the server agree on what is stored.
    var cleaned: StrengthProfile {
        var p = self
        p.gymDays = Array(Set(gymDays.filter { (1...7).contains($0) })).sorted()
        p.days = Array(Set(days.filter { (1...7).contains($0) })).sorted()
        p.equip = StrengthOptions.equip.filter { equip.contains($0) }
        p.focus = StrengthOptions.focus.filter { focus.contains($0) }
        p.kbKg = Array(Set(kbKg.filter { (2...48).contains($0) }.map { ($0 * 2).rounded() / 2 })).sorted().prefix(8).map { $0 }
        if let d = dbMax, !(1...80).contains(d) { p.dbMax = nil }
        if let m = minutes, !StrengthOptions.minutes.contains(m) { p.minutes = nil }
        return p
    }
}

enum StrengthOptions {
    static let places = ["home", "gym", "both"]
    static let equip = ["mat", "band", "miniband", "dumbbells", "kettlebell", "barbell", "bench", "pullup", "swissball", "trx", "box", "roller", "rower", "bodyweight"]
    static let focus = ["core", "strength", "resilience", "mobility", "bone"]
    static let exp = ["none", "some", "experienced"]
    static let minutes = [15, 30, 45, 60]
    static let areas = ["overhead", "deep_knee", "floor", "jumping", "kneeling", "spine_load", "wrist"]
    static let label: [String: LocalizedStringKey] = [
        "home": "Home", "gym": "Gym", "both": "Home and gym",
        "mat": "Mat", "band": "Resistance bands", "miniband": "Mini bands", "dumbbells": "Dumbbells", "kettlebell": "Kettlebells",
        "barbell": "Barbell and rack", "bench": "Bench", "pullup": "Pull-up bar", "swissball": "Swiss ball", "trx": "Suspension trainer (TRX)",
        "box": "Step or box", "roller": "Foam roller", "rower": "Rowing machine", "bodyweight": "Bodyweight only",
        "core": "Core and stability", "strength": "Strength for power", "resilience": "Injury resilience", "mobility": "Mobility", "bone": "Bone health",
        "none": "New to weights", "some": "Some experience", "experienced": "Experienced",
        "overhead": "Overhead", "deep_knee": "Deep knee bend", "floor": "Floor work", "jumping": "Jumping", "kneeling": "Kneeling",
        "spine_load": "Heavy load on the spine", "wrist": "Weight on the wrists",
    ]
    static func text(_ k: String) -> LocalizedStringKey { label[k] ?? LocalizedStringKey(k) }
}

// MARK: - Settings: strength and equipment (B92)

/// Sessions per week, where you train, gym days, equipment, length, focus, experience, what to skip and preferred days.
/// Every change writes the whole profile at once; "Use the defaults" clears it (bodyweight sessions, as before).
struct StrengthSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    private var p: StrengthProfile { fb.strengthProfile ?? StrengthProfile() }
    private func save(_ change: (inout StrengthProfile) -> Void) {
        var n = p
        change(&n)
        Task { await fb.setStrength(n, store: store) }
    }

    var body: some View {
        Section {
            Stepper(value: Binding(get: { fb.coreTarget }, set: { n in Task { await fb.setCoreTarget(n, store: store) } }), in: 0...4) {
                LabeledContent("Sessions per week", value: "\(fb.coreTarget)")
            }
            Picker("Where you train", selection: Binding(get: { p.`where` }, set: { v in save { $0.`where` = v } })) {
                ForEach(StrengthOptions.places, id: \.self) { Text(StrengthOptions.text($0)).tag($0) }
            }
            Toggle("Gym membership", isOn: Binding(get: { p.gym }, set: { v in save { $0.gym = v } }))
            if p.gym && p.`where` != "home" {
                WeekdayToggleRow(title: "Gym days", selected: p.gymDays) { d in save { $0.gymDays = d } }
            }
            NavigationLink {
                StrengthEquipmentView()
            } label: {
                LabeledContent("Equipment at home", value: p.equip.isEmpty ? String(localized: "Bodyweight only") : "\(p.equip.count)")
            }
            Picker("Session length", selection: Binding(get: { p.minutes ?? 0 }, set: { v in save { $0.minutes = v == 0 ? nil : v } })) {
                Text("Auto").tag(0)
                ForEach(StrengthOptions.minutes, id: \.self) { Text("\($0) min").tag($0) }
            }
            NavigationLink {
                StrengthChoiceList(title: "Focus", keys: StrengthOptions.focus, selected: p.focus) { v in save { $0.focus = v } }
            } label: {
                LabeledContent("Focus", value: p.focus.isEmpty ? String(localized: "Auto") : "\(p.focus.count)")
            }
            Picker("Experience with weights", selection: Binding(get: { p.exp }, set: { v in save { $0.exp = v } })) {
                ForEach(StrengthOptions.exp, id: \.self) { Text(StrengthOptions.text($0)).tag($0) }
            }
            NavigationLink {
                StrengthSkipView()
            } label: {
                LabeledContent("Skip", value: "\(p.skip.count)")
            }
            WeekdayToggleRow(title: "Preferred days", selected: p.days) { d in save { $0.days = d } }
            if fb.strengthProfile != nil {
                Button("Use the defaults", role: .destructive) { Task { await fb.setStrength(nil, store: store) } }
            }
        } header: {
            Text("Strength and equipment")
        } footer: {
            Text(store.coach?.strength?.summary ?? String(localized: "Without a profile the coach plans bodyweight core and strength sessions. With one, sessions fit your equipment, gym days and time."))
        }
    }
}

/// Seven small toggles, Monday first.
private struct WeekdayToggleRow: View {
    let title: LocalizedStringKey
    let selected: [Int]
    let onChange: ([Int]) -> Void
    private let names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
            HStack(spacing: 4) {
                ForEach(1...7, id: \.self) { d in
                    let on = selected.contains(d)
                    Button {
                        onChange(on ? selected.filter { $0 != d } : (selected + [d]).sorted())
                    } label: {
                        Text(LocalizedStringKey(names[d - 1])).font(.caption.weight(on ? .semibold : .regular))
                            .frame(maxWidth: .infinity, minHeight: 30)
                            .background(on ? Palette.form.opacity(0.25) : Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(LocalizedStringKey(names[d - 1])))
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
    }
}

/// A multi-select list of option keys (focus).
private struct StrengthChoiceList: View {
    let title: LocalizedStringKey
    let keys: [String]
    let selected: [String]
    let onChange: ([String]) -> Void

    var body: some View {
        List {
            ForEach(keys, id: \.self) { k in
                Toggle(StrengthOptions.text(k), isOn: Binding(
                    get: { selected.contains(k) },
                    set: { on in onChange(on ? selected + [k] : selected.filter { $0 != k }) }))
            }
        }
        .navigationTitle(title)
    }
}

/// Equipment at home, the heaviest dumbbell and the kettlebell weights. A gym day has everything.
private struct StrengthEquipmentView: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    @State private var kb = ""

    private var p: StrengthProfile { fb.strengthProfile ?? StrengthProfile() }
    private func save(_ change: (inout StrengthProfile) -> Void) {
        var n = p
        change(&n)
        Task { await fb.setStrength(n, store: store) }
    }

    var body: some View {
        Form {
            Section {
                ForEach(StrengthOptions.equip, id: \.self) { k in
                    Toggle(StrengthOptions.text(k), isOn: Binding(
                        get: { p.equip.contains(k) },
                        set: { on in save { $0.equip = on ? $0.equip + [k] : $0.equip.filter { $0 != k } } }))
                }
            } footer: {
                Text("A gym day counts as full equipment: machines, cables, barbells and a rower.")
            }
            if p.equip.contains("dumbbells") {
                Section("Dumbbells") {
                    Stepper(value: Binding(get: { p.dbMax ?? 10 }, set: { v in save { $0.dbMax = v } }), in: 1...80, step: 1) {
                        LabeledContent("Heaviest dumbbell (kg)", value: p.dbMax.map { String(format: "%g", $0) } ?? "–")
                    }
                    Picker("Type", selection: Binding(get: { p.dbKind ?? "" }, set: { v in save { $0.dbKind = v.isEmpty ? nil : v } })) {
                        Text("–").tag("")
                        Text("Adjustable").tag("adjustable")
                        Text("Fixed weights").tag("fixed")
                    }
                }
            }
            if p.equip.contains("kettlebell") {
                Section {
                    TextField("12, 16", text: $kb)
                        .keyboardType(.numbersAndPunctuation)
                        .onSubmit { save { $0.kbKg = kb.split(whereSeparator: { !"0123456789.".contains($0) }).compactMap { Double($0) } } }
                } header: {
                    Text("Kettlebells (kg)")
                }
            }
        }
        .navigationTitle("Equipment at home")
        .onAppear { kb = p.kbKg.map { String(format: "%g", $0) }.joined(separator: ", ") }
    }
}

/// Body areas and single exercises to leave out. The exercise names come from the engine (its library, in your language).
private struct StrengthSkipView: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    private var p: StrengthProfile { fb.strengthProfile ?? StrengthProfile() }
    private func toggle(_ k: String, _ on: Bool) {
        var n = p
        n.skip = on ? n.skip + [k] : n.skip.filter { $0 != k }
        Task { await fb.setStrength(n, store: store) }
    }

    var body: some View {
        Form {
            Section("Body areas") {
                ForEach(StrengthOptions.areas, id: \.self) { k in
                    Toggle(StrengthOptions.text(k), isOn: Binding(get: { p.skip.contains(k) }, set: { toggle(k, $0) }))
                }
            }
            if let list = store.coach?.strength?.options.exercises, !list.isEmpty {
                Section("Exercises to skip") {
                    ForEach(list, id: \.key) { o in
                        Toggle(o.label, isOn: Binding(get: { p.skip.contains(o.key) }, set: { toggle(o.key, $0) }))
                    }
                }
            }
        }
        .navigationTitle("Skip")
    }
}
