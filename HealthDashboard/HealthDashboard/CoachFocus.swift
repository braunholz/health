import SwiftUI

// MARK: - Focus (B62–B64)
//
// One Coach tab for every athlete. The engine decides the modules and their order (`model.layout`) and what the
// three rings measure (`model.rings`) from the focus preset and the athlete's overrides; this file has the settings
// for both, the "What brings you here?" question (B63) and the environment value that hides modules inside a card.

/// Module ids that are switched off (from `model.layout`), for views that show a module inside another one (fuel).
private struct CoachHiddenModulesKey: EnvironmentKey { static let defaultValue: Set<String> = [] }
extension EnvironmentValues {
    var coachHiddenModules: Set<String> {
        get { self[CoachHiddenModulesKey.self] }
        set { self[CoachHiddenModulesKey.self] = newValue }
    }
}

enum FocusCopy {
    /// Used when the published model has no focus options yet (older engine); the engine's own text wins otherwise.
    static let fallback: [CoachFocusOption] = [
        CoachFocusOption(id: "performance", label: "Performance", text: "Races, power and the full training picture.", modules: []),
        CoachFocusOption(id: "fitness", label: "Fitness", text: "Get fitter and keep the week on track, in plain words.", modules: []),
        CoachFocusOption(id: "health", label: "Health", text: "Sleep, stress and energy first; training stays light.", modules: []),
    ]
}

/// Settings → Focus and Customise Coach.
struct FocusSettingsSection: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    private var options: [CoachFocusOption] { store.coach?.focusOptions ?? FocusCopy.fallback }
    private var layout: [CoachModule]? { store.coach?.layout }

    var body: some View {
        Section {
            ForEach(options) { o in
                Button { Task { await fb.setFocus(o.id, store: store) } } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: fb.focusSetting == o.id ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(fb.focusSetting == o.id ? Palette.tint : Color.secondary)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(o.label).foregroundStyle(.primary)
                            Text(o.text).font(.footnote).foregroundStyle(.secondary)
                            if !o.modules.isEmpty {
                                Text(preview(o.modules)).font(.caption).foregroundStyle(.tertiary)
                            }
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(fb.focusSetting == o.id ? [.isButton, .isSelected] : .isButton)
            }
            if let layout {
                NavigationLink("Customise Coach") { CustomiseCoachView(layout: layout) }
            }
        } header: {
            Text("Focus")
        } footer: {
            Text("The focus picks what the Coach tab shows first and what the three rings measure. The plan stays the same. Fitness and Health also switch to plain words unless you chose the terms yourself.")
        }
    }

    private func preview(_ m: [String]) -> String {
        m.prefix(6).joined(separator: " · ") + (m.count > 6 ? " …" : "")
    }
}

/// Toggle single modules; each switch stores an override only where it differs from the preset.
struct CustomiseCoachView: View {
    let layout: [CoachModule]
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared

    private var current: [CoachModule] { store.coach?.layout ?? layout }

    var body: some View {
        Form {
            Section {
                ForEach(current) { m in
                    Toggle(m.label, isOn: Binding(
                        get: { fb.moduleOverrides[m.id] ?? m.visible },
                        set: { on in
                            var o = fb.moduleOverrides
                            if on == (m.preset ?? true) { o.removeValue(forKey: m.id) } else { o[m.id] = on }
                            Task { await fb.setModuleOverrides(o, store: store) }
                        }))
                }
            } footer: {
                Text("Hidden modules are only hidden: the plan and every number stay the same.")
            }
            if !fb.moduleOverrides.isEmpty {
                Section {
                    Button("Use the preset") { Task { await fb.setModuleOverrides([:], store: store) } }
                }
            }
        }
        .navigationTitle("Customise Coach")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// B63: "What brings you here?" — the three focus choices plus "Show me everything" (performance, every module on).
/// Embeddable: the account-mode onboarding shows it as one step; `onDone` moves on.
struct FocusQuestionView: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject private var fb = FeedbackStore.shared
    var onDone: () -> Void = {}

    private var options: [CoachFocusOption] { store.coach?.focusOptions ?? FocusCopy.fallback }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("What brings you here?").font(.title2.weight(.semibold))
            Text("This sets what the Coach tab shows first. You can change it any time in Settings.")
                .font(.subheadline).foregroundStyle(.secondary)
            sportQuestion
            ForEach(options) { o in
                choice(title: o.label, text: o.text) { await fb.setFocus(o.id, store: store) }
            }
            choice(title: "Show me everything", text: "Every module, with the usual training terms.") {
                await fb.setFocus("performance", store: store)
                if !fb.moduleOverrides.isEmpty { await fb.setModuleOverrides([:], store: store) }
            }
        }
    }

    /// B85: what do you train? Applies at once (no step forward); the focus choices below finish the card.
    private var sportQuestion: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("What do you train?").font(.headline)
            Picker("What do you train?", selection: Binding(
                get: { fb.sportSetting },
                set: { v in Task { await fb.setSport(v, store: store) } })) {
                ForEach(SportCopy.options(store.coach), id: \.self) { Text(SportCopy.label($0)).tag($0) }
            }
            .pickerStyle(.segmented)
            Text(SportCopy.text(fb.sportSetting)).font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func choice(title: String, text: String, action: @escaping () async -> Void) -> some View {
        Button { Task { await action(); onDone() } } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline).foregroundStyle(.primary)
                Text(text).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
