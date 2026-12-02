import SwiftUI
import UserNotifications

struct GearView: View {
    @EnvironmentObject var store: DataStore
    @State private var showRetired = false

    private var gear: [GearItem] { store.summary?.gear ?? [] }

    private func items(bikes: Bool) -> [GearItem] {
        gear.filter { $0.isBike == bikes && (showRetired || !$0.isRetired) }
            .sorted { $0.distanceKm > $1.distanceKm }
    }

    var body: some View {
        Group {
            if gear.isEmpty {
                if store.isLoading { LoadingStateView() } else {
                    MessageStateView(symbol: "bicycle", title: "No gear",
                                     message: "Gear appears here once it has been synced from Strava.",
                                     actionTitle: "Refresh", action: { Task { await store.refresh() } })
                }
            } else {
                List {
                    section("Bikes", symbol: "bicycle", items: items(bikes: true), unit: "rides")
                    section("Shoes", symbol: "shoeprints.fill", items: items(bikes: false), unit: "runs")
                    if !showRetired {
                        Section {
                            Button("Show retired gear") { showRetired = true }
                        }
                    }
                }
                .listStyle(.insetGrouped)
                .refreshable { await store.refresh() }
            }
        }
        .navigationTitle("Gear")
        .task(id: store.summary?.exported_at) { await GearAlerts.schedule(gear) }
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                Toggle(isOn: $showRetired) {
                    Label("Retired", systemImage: showRetired ? "archivebox.fill" : "archivebox")
                }
                .toggleStyle(.button)
                .accessibilityLabel(showRetired ? "Hide retired gear" : "Show retired gear")
            }
        }
    }

    @ViewBuilder
    private func section(_ title: String, symbol: String, items: [GearItem], unit: String) -> some View {
        if !items.isEmpty {
            let maxKm = max(items.map(\.distanceKm).max() ?? 1, 1)
            Section {
                ForEach(items) { item in
                    if item.isBike {
                        NavigationLink {
                            GearServiceView(gearId: item.id)
                        } label: {
                            GearRowView(item: item, maxKm: maxKm, unit: unit)
                        }
                    } else {
                        GearRowView(item: item, maxKm: maxKm, unit: unit)
                    }
                }
            } header: {
                Label(title, systemImage: symbol)
            }
        }
    }
}

struct GearRowView: View {
    let item: GearItem
    let maxKm: Double
    let unit: String

    private var tint: Color { item.isBike ? Palette.sport("Ride") : Palette.sport("Run") }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(item.name ?? "Unnamed").font(.subheadline.weight(.semibold)).lineLimit(1)
                        if item.isPrimary {
                            Image(systemName: "star.fill").font(.caption2).foregroundColor(Palette.fatigue)
                                .accessibilityLabel("Primary")
                        }
                        if item.isRetired { Pill(text: "Retired", color: Color(.systemGray), filled: false) }
                        if item.services?.contains(where: { $0.current == true && $0.isDue }) == true {
                            Pill(text: "Service due", color: Color(.systemRed))
                        }
                    }
                    let details = [item.brandModel, item.frameTypeName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
                    if !details.isEmpty {
                        Text(details).font(.caption).foregroundColor(.secondary)
                    }
                    if let first = Fmt.localDate(item.first_used), let last = Fmt.localDate(item.last_used) {
                        Text("\(Fmt.shortDate(first)) – \(Fmt.shortDate(last))")
                            .font(.caption2)
                            .foregroundColor(.secondary)
                    }
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text("\(Fmt.number(item.distanceKm)) km")
                        .font(.subheadline.weight(.bold))
                        .monospacedDigit()
                    if let n = item.activity_count, n > 0 {
                        Text("\(n) \(unit)").font(.caption2).foregroundColor(.secondary)
                    }
                }
            }
            ZoneBar(parts: [item.distanceKm, max(maxKm - item.distanceKm, 0)], colors: [tint, Color(.systemGray5)], height: 4)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Service log (B49)

/// Writes go to gear_service.php on the Worker, with the same upload token as the other app writes.
enum GearServiceAPI {
    static func send(_ body: [String: Any]) async throws {
        let data = try JSONSerialization.data(withJSONObject: body)
        _ = try await HealthSync.shared.post("gear_service.php", body: data)
    }
}

/// Local notices for parts that became due. Scheduled when the data refreshes; each entry notifies once.
enum GearAlerts {
    private static let askedKey = "gearAlertsAsked"
    private static let notifiedKey = "gearDueNotified"

    /// Asked once, on the first use of the service log.
    static func askOnce() async {
        guard !UserDefaults.standard.bool(forKey: askedKey) else { return }
        UserDefaults.standard.set(true, forKey: askedKey)
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
    }

    static func schedule(_ gear: [GearItem]) async {
        let center = UNUserNotificationCenter.current()
        guard await center.notificationSettings().authorizationStatus == .authorized else { return }
        var notified = Set(UserDefaults.standard.stringArray(forKey: notifiedKey) ?? [])
        for bike in gear where bike.isBike {
            for s in bike.services ?? [] where s.current == true && s.isDue {
                let key = "gear-due-\(s.id)-\(s.done_at)"
                guard !notified.contains(key) else { continue }
                let content = UNMutableNotificationContent()
                content.title = "\(bike.name ?? "Bike"): \(s.partName) due"
                content.body = "\(Fmt.number(s.km_since ?? 0)) km since it was changed on \(s.done_at). Check or replace it."
                content.sound = .default
                let request = UNNotificationRequest(identifier: key, content: content,
                                                    trigger: UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false))
                if (try? await center.add(request)) != nil { notified.insert(key) }
            }
        }
        UserDefaults.standard.set(Array(notified), forKey: notifiedKey)
    }
}

/// One bike: quick logging, progress per part, history. Opened from the bike row in GearView.
struct GearServiceView: View {
    @EnvironmentObject var store: DataStore
    let gearId: String
    @State private var date = Date()
    @State private var message: String?
    @State private var busy = false
    @State private var showOther = false
    @State private var editing: GearService?

    private var bike: GearItem? { store.summary?.gear?.first { $0.id == gearId } }
    private var services: [GearService] { bike?.services ?? [] }
    private var current: [GearService] { services.filter { $0.current == true } }

    var body: some View {
        List {
            Section {
                DatePicker("Changed on", selection: $date, in: ...Date(), displayedComponents: .date)
                Button { Task { await log(["part": "chain"]) } } label: {
                    Label("Chain changed", systemImage: "link")
                }
                Button { Task { await log(["part": "brake_pads"]) } } label: {
                    Label("Brake pads changed", systemImage: "circle.grid.cross")
                }
                Button { showOther = true } label: {
                    Label("Other part…", systemImage: "wrench.and.screwdriver")
                }
            } header: {
                Text("Log a service")
            } footer: {
                if let message { Text(message) }
            }
            .disabled(busy)

            Section("Progress") {
                if current.isEmpty {
                    Text("Nothing logged yet.").foregroundStyle(.secondary)
                }
                ForEach(current) { s in
                    Button { editing = s } label: { ServiceProgressRow(service: s) }
                        .buttonStyle(.plain)
                }
            }

            Section("History") {
                if services.isEmpty {
                    Text("No entries.").foregroundStyle(.secondary)
                }
                ForEach(services) { s in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(s.partName).font(.subheadline)
                            Text(Fmt.shortDate(Fmt.localDate(s.done_at)))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text("\(Fmt.number(s.km_since ?? 0)) km")
                            .font(.caption).monospacedDigit().foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                    .onTapGesture { editing = s }
                }
                .onDelete { offsets in
                    let ids = offsets.map { services[$0].id }
                    Task { for id in ids { await perform(["op": "delete", "id": id], success: "Entry deleted.") } }
                }
            }
        }
        .navigationTitle(bike?.name ?? "Service")
        .sheet(isPresented: $showOther) {
            OtherPartSheet { fields in Task { await log(fields) } }
        }
        .sheet(item: $editing) { s in
            EditServiceSheet(service: s,
                             onSave: { body in Task { await perform(body, success: "Saved.") } },
                             onDelete: { Task { await perform(["op": "delete", "id": s.id], success: "Entry deleted.") } })
        }
        .task { await GearAlerts.askOnce() }
    }

    private func log(_ fields: [String: Any]) async {
        var body: [String: Any] = ["op": "add", "gear_id": gearId, "done_at": Fmt.isoDay(date)]
        body.merge(fields) { $1 }
        await perform(body, success: "Logged. Reminders update after the next refresh.")
    }

    /// Sends one change, then reloads the summary once the Worker has rebuilt it.
    private func perform(_ body: [String: Any], success: String) async {
        busy = true
        defer { busy = false }
        do {
            try await GearServiceAPI.send(body)
            message = success
            try? await Task.sleep(for: .seconds(2))
            await store.refresh()
        } catch {
            message = "Not saved: \(error.localizedDescription)"
        }
    }
}

/// Progress of one current part: km since the change against its interval.
struct ServiceProgressRow: View {
    let service: GearService

    private var tint: Color {
        service.isDue ? Color(.systemRed) : service.isSoon ? Color(.systemOrange) : Palette.sport("Ride")
    }

    private var kmText: String {
        let km = Fmt.number(service.km_since ?? 0)
        guard let interval = service.interval_km, interval > 0 else { return "\(km) km, no reminder" }
        return "\(km) / \(Fmt.number(interval)) km"
    }

    private var detail: String {
        let when = "Changed \(Fmt.shortDate(Fmt.localDate(service.done_at)))"
        guard let note = service.note, !note.isEmpty else { return when }
        return "\(when) · \(note)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(service.partName).font(.subheadline.weight(.semibold))
                if service.isDue { Pill(text: "Due", color: Color(.systemRed)) }
                else if service.isSoon { Pill(text: "Soon", color: Color(.systemOrange), filled: false) }
                Spacer()
                Text(kmText).font(.caption).monospacedDigit().foregroundStyle(.secondary)
            }
            if let interval = service.interval_km, interval > 0 {
                let done = min(service.km_since ?? 0, interval)
                ZoneBar(parts: [done, max(interval - done, 0)], colors: [tint, Color(.systemGray5)], height: 6)
            }
            Text(detail).font(.caption2).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// Edit one entry: date, interval (empty = no reminder), note; or delete it.
struct EditServiceSheet: View {
    let service: GearService
    let onSave: ([String: Any]) -> Void
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var date: Date
    @State private var intervalText: String
    @State private var note: String

    init(service: GearService, onSave: @escaping ([String: Any]) -> Void, onDelete: @escaping () -> Void) {
        self.service = service
        self.onSave = onSave
        self.onDelete = onDelete
        _date = State(initialValue: Fmt.localDate(service.done_at) ?? Date())
        _intervalText = State(initialValue: service.interval_km.map { String(Int($0)) } ?? "")
        _note = State(initialValue: service.note ?? "")
    }

    private var parsedInterval: Double? {
        Double(intervalText.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent("Part", value: service.partName)
                    DatePicker("Changed on", selection: $date, in: ...Date(), displayedComponents: .date)
                }
                Section {
                    TextField("km, empty for no reminder", text: $intervalText).keyboardType(.numberPad)
                    if let km = service.km_since {
                        LabeledContent("Ridden since", value: "\(Fmt.number(km)) km")
                    }
                } header: {
                    Text("Reminder")
                } footer: {
                    Text("Starting values: chain 2,500 km, brake pads 1,000 km, tyres 4,000 km, cassette 8,000 km.")
                }
                Section("Note") {
                    TextField("Optional", text: $note)
                }
                Section {
                    Button("Delete entry", role: .destructive) {
                        onDelete()
                        dismiss()
                    }
                }
            }
            .navigationTitle("Edit service")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let interval: Any = parsedInterval.map { $0 as Any } ?? NSNull()
                        onSave(["op": "update", "id": service.id, "done_at": Fmt.isoDay(date),
                                "interval_km": interval, "note": note])
                        dismiss()
                    }
                }
            }
        }
    }
}

/// "Other part…": tyres, cassette, chainring or a named custom part.
struct OtherPartSheet: View {
    let onLog: ([String: Any]) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var part = "tyres"
    @State private var label = ""
    @State private var intervalText = "4000"

    private static let partIds = ["tyres", "cassette", "chainring", "custom"]
    private static let startingKm: [String: Int] = ["tyres": 4000, "cassette": 8000]

    private var parsedInterval: Double? {
        Double(intervalText.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces))
    }
    private var canLog: Bool { part != "custom" || !label.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Part", selection: $part) {
                        ForEach(Self.partIds, id: \.self) { id in Text(GearService.partNames[id] ?? id).tag(id) }
                    }
                    .onChange(of: part) { _, new in
                        intervalText = Self.startingKm[new].map { String($0) } ?? ""
                    }
                    if part == "custom" {
                        TextField("Name, e.g. bottom bracket", text: $label)
                    }
                }
                Section {
                    TextField("km, empty for no reminder", text: $intervalText).keyboardType(.numberPad)
                } header: {
                    Text("Reminder")
                }
            }
            .navigationTitle("Other part")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Log") {
                        var fields: [String: Any] = ["part": part]
                        fields["interval_km"] = parsedInterval.map { $0 as Any } ?? NSNull()
                        if part == "custom" { fields["label"] = label.trimmingCharacters(in: .whitespaces) }
                        onLog(fields)
                        dismiss()
                    }
                    .disabled(!canLog)
                }
            }
        }
    }
}
