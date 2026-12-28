import SwiftUI
import Charts
import UIKit

enum CoachRoute: Hashable {
    case week(String)       // monday "yyyy-MM-dd"
    case activity(Int)
    case metric(String)     // "hrv" | "rhr" | "sleep": Apple Health chart behind a readiness item
    case recentRides        // pushed list behind the "Recent rides" row
    case pastWeeks          // pushed list behind the "Past weeks" row
}

/// Main tab. The first screen answers three questions: how am I (readiness), what do I do today (headline and session),
/// how is the week going (ring and strip). Everything else is one tap away in a sheet or a pushed list.
///
/// Order: banners, then the modules of `model.layout` (B62; default: three gauges, scores, review line, today card, week strip,
/// insights (max 3), "more" list), footer. Without a layout (older engine) the same fixed order.
struct CoachView: View {
    @EnvironmentObject var store: DataStore
    // No @EnvironmentObject HealthSync here: its sync progress (isSyncing, lastResult…) redrew the whole tab.
    // The sheets still get it below (same instance as the app's environment object).
    @State private var showGlossary = false
    @State private var briefShown: BriefText.Shown?
    @ObservedObject private var router = NotificationRouter.shared
    @State private var showHealthConsent = false
    @State private var sheet: CoachSheet?
    @State private var chat: CoachChatRequest?
    @State private var yearSheet: YearCompareKind?     // the "Year to date" line under the week strip
    @ObservedObject private var fb = FeedbackStore.shared
    @AppStorage("focusAsked") private var focusAsked = false

    /// New account: no data on the server yet. Apple Health is the one source the app can connect by itself.
    private func connectHealth() {
        Task {
            await HealthSync.shared.connect(serverHealthUntil: nil)
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            await store.refresh()
        }
    }

    @ViewBuilder private var firstRunState: some View {
        if HealthSync.shared.connected {
            MessageStateView(
                symbol: "figure.run.circle",
                title: "Your first plan is on its way",
                message: "Your Apple Health data is being sent. Tap Refresh in a minute.",
                actionTitle: "Refresh",
                action: { Task { await store.refresh() } },
                illustration: .empty
            )
        } else {
            MessageStateView(
                symbol: "heart.text.square",
                title: "Connect Apple Health to start",
                message: "Pacivo builds your plan from your workouts, sleep and heart rate in Apple Health.",
                actionTitle: "Connect Apple Health",
                action: {
                    if Consent.isCurrent(.healthData) { connectHealth() } else { showHealthConsent = true }   // B106
                },
                illustration: .empty
            )
        }
    }

    var body: some View {
        Group {
            if let model = store.coach {
                content(model)
            } else if store.awaitingFirstData && !store.isLoading {
                firstRunState                                // new account, nothing built yet (B36)
            } else if store.isLoading || (store.coachError == nil && store.error == nil && !store.hasData) {
                LoadingStateView(text: "Building your plan…")
            } else {
                MessageStateView(
                    symbol: "figure.run.circle",
                    title: "No coaching data yet",
                    message: store.coachError ?? store.error ?? "Pull down to refresh after the next export.",
                    actionTitle: "Try again",
                    action: { Task { await store.refresh() } },
                    illustration: store.coachError == nil && store.error == nil ? .empty : .sync
                )
            }
        }
        .background(Palette.background)
        .healthConsentSheet(isPresented: $showHealthConsent) { connectHealth() }
        .navigationTitle("Coach")
        .toolbar {
            ToolbarItem(placement: .navigationBarLeading) {
                Button { showGlossary = true } label: { Image(systemName: "questionmark.circle") }
                    .accessibilityLabel("Explain the metrics")
            }
        }
        .sheet(isPresented: $showGlossary) {
            GlossarySheet(zones: store.coach?.zones)
        }
        .sheet(item: $briefShown) { MorningBriefSheet(brief: $0) }
        .onChange(of: router.openedBrief) { _, b in      // tap on the morning notification: show what it said
            if let b { briefShown = b; router.openedBrief = nil }
        }
        .onAppear {
            if let b = router.openedBrief { briefShown = b; router.openedBrief = nil }
        }
        .sheet(item: $sheet) { s in
            sheetContent(s)
                .environmentObject(store)
                .environmentObject(HealthSync.shared)
                .onAppear { Perf.sheetAppeared() }
        }
        .sheet(item: $yearSheet) { k in
            YearCompareSheet(kind: k, ytd: YearCompare.ytd(store.activities, sport: store.coach?.sportMode ?? "cycling"),
                             fitness: nil, power: nil)
                .environmentObject(store)
        }
        .onChange(of: sheet?.id) { _, id in
            if let id { Perf.sheetRequested(id) }
        }
        .navigationDestination(for: CoachRoute.self) { route in
            CoachRouteView(route: route)
        }
        .coachComposer(context: CoachChatContext(tab: "coach", date: Fmt.isoDay(Date())), request: $chat)
    }

    /// One inline question after today's finished session when it has no rating or feel yet. A run of 20 min or more is always
    /// asked for itself (B117), also when the day already has a feel; once answered it can be changed on the activity.
    @ViewBuilder
    private func feelPrompt(_ model: CoachModel) -> some View {
        if let day = model.todayPlan, let run = day.done.first(where: { $0.askFeel == true && fb.rating(for: $0.id) == nil }) {
            RPEPrompt(activity: run.id, date: day.date, isRun: true) {
                chat = CoachChatRequest(context: CoachChatContext(tab: "coach", date: day.date), prefill: "\(run.name) felt ")
            }
            .padding(.horizontal, 4)
        } else if let day = model.todayPlan, let done = day.done.first, done.askFeel != true,
           SessionFeelPrompt.isDue(date: day.date, activity: done.id, fb: fb) {
            SessionFeelPrompt(sessionName: done.name, date: day.date, activity: done.id) { text in
                chat = CoachChatRequest(context: CoachChatContext(tab: "coach", date: day.date), prefill: text)
            }
        }
    }

    // MARK: - Content

    private func content(_ model: CoachModel) -> some View {
        let glance = model.glance ?? CoachGlance.fallback(plan: model.plan, kpis: model.kpis)
        let hidden = Set(layout(model).filter { !$0.visible }.map(\.id))
        let insights = Array((model.insights ?? []).filter { !(hidden.contains("raceDay") && $0.key == "raceday") }.prefix(3))

        return ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PageEyebrow(Date().formatted(.dateTime.weekday(.wide).day().month(.wide)))
                if let ctx = model.nowCtx {
                    CoachNowLine(context: ctx, sources: store.workoutEngineSources)   // B110: status line for the time of day
                }
                if let brief = model.brief, model.today == Fmt.isoDay(Date()) {      // today's morning brief, readable after the notification
                    Button { briefShown = BriefText.Shown(title: brief.title, lines: brief.lines) } label: {
                        Label("Morning notification", systemImage: "sun.horizon")
                            .font(.subheadline.weight(.medium))
                    }
                    .buttonStyle(.borderless)
                    .accessibilityHint("Shows today's morning notification")
                }
                SyncStatusBanner()
                SourceHealthBanner()
                if store.syncIsStale {
                    StaleBanner(text: "Strava data last synced \(Fmt.relative(store.summary?.lastSyncDate)). The plan may miss recent rides.")
                }
                if let err = store.error {
                    StaleBanner(text: err, symbol: "wifi.exclamationmark")
                }

                if !fb.focusChosen && !focusAsked {
                    Card {
                        VStack(alignment: .leading, spacing: 8) {
                            FocusQuestionView { focusAsked = true }
                            Button("Not now") { focusAsked = true }.font(.footnote)
                        }
                    }
                }

                // B62: modules in the order and with the visibility of model.layout; an older engine keeps the fixed layout
                ForEach(layout(model).filter(\.visible)) { m in
                    module(m.id, model: model, glance: glance, insights: insights)
                }

                Text(footer(model))
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .refreshable { await store.refresh() }
        .environment(\.coachHiddenModules, hidden)
    }

    // MARK: - Module registry (B62): id → view. Unknown ids are skipped.

    private func layout(_ model: CoachModel) -> [CoachModule] { model.layout ?? CoachModule.fallback }

    /// Rows of the "More" list; the list sits where the first of them is in the layout.
    private static let moreIds: Set<String> = ["season", "loadChart", "ftp", "rides", "pastWeeks", "trends"]

    @ViewBuilder
    private func module(_ id: String, model: CoachModel, glance: CoachGlance, insights: [CoachInsight]) -> some View {
        switch id {
        case "rings":
            HeroGaugeRow(readiness: model.readiness, glance: glance, rings: model.rings,
                         onReadiness: { sheet = .readiness },
                         onWeek: { sheet = .week },
                         onForm: { sheet = .form },
                         onRing: { r in if let s = ringSheet(r) { sheet = s } })
        case "scores":
            if let scores = model.scores {
                ScoreChipRow(scores: scores) { sheet = .score($0) }
            }
        case "chatPrompt":
            ReviewLine { chat = CoachChatRequest(context: CoachChatContext(tab: "coach", date: Fmt.isoDay(Date()))) }
        case "today":
            TodayCard(model: model, day: model.todayPlan,
                      onSheet: { sheet = $0 },
                      onTellCoach: { sheet = .checkIn })
            feelPrompt(model)
        case "week":
            WeekDots(plan: model.plan, glance: glance, next: model.todayCard?.next, showSport: model.showsSportIcons,
                     onDay: { sheet = .day($0) },
                     onWeek: { sheet = .week })
            // Progress vs last year: one line, nothing without a full last year
            if let ytd = YearCompare.ytd(store.activities, sport: model.sportMode) {
                YearToDateLine(ytd: ytd) { yearSheet = .volume(.hours) }
            }
        case "insights":
            ForEach(insights) { insight in
                InsightCard(insight: insight, action: insightAction(insight, model))
            }
        default:
            let visible = Set(layout(model).filter { $0.visible && Self.moreIds.contains($0.id) }.map(\.id))
            if Self.moreIds.contains(id), id == layout(model).first(where: { $0.visible && Self.moreIds.contains($0.id) })?.id {
                CoachMoreList(model: model, visible: model.layout == nil ? nil : visible, onSheet: { sheet = $0 })
            }
        }
    }

    /// A ring's `sheet`: readiness | week | form | trends | score:<kind>
    private func ringSheet(_ r: CoachRing) -> CoachSheet? {
        guard let s = r.sheet else { return nil }
        if s.hasPrefix("score:"), let k = ScoreKind(rawValue: String(s.dropFirst(6))) { return .score(k) }
        return CoachSheet(route: s, today: Fmt.isoDay(Date()))
    }

    /// Tapping an insight opens the sheet its `route` names; an unknown route leaves the card without an action.
    private func insightAction(_ insight: CoachInsight, _ model: CoachModel) -> (() -> Void)? {
        guard let route = insight.route,
              let target = CoachSheet(route: route, today: model.todayPlan?.date ?? model.today) else { return nil }
        return { sheet = target }
    }

    /// "Updated 5 minutes ago · data until Fri 20 Nov". The data date is never in the future.
    private func footer(_ model: CoachModel) -> String {
        let day = min(model.generated, Fmt.isoDay(Date()))
        let until = Fmt.dayMonth(Fmt.localDate(day))
        return "Data until \(until) · updated \(Fmt.relative(store.summary?.exportedDate))"
    }

    // MARK: - Sheets

    @ViewBuilder
    private func sheetContent(_ s: CoachSheet) -> some View {
        if let model = store.coach {
            switch s {
            case .readiness: ReadinessSheet(model: model)
            case .form: FormSheet(model: model)
            case .week: WeekSheet(model: model)
            case .ftp: FTPSheet(model: model)
            case .season: SeasonSheet(model: model)
            case .race(let id): RaceDaySheet(model: model, raceID: id)
            case .score(let k): ScoreSheet(kind: k, score: model.scores.flatMap { k.score(in: $0) })
            case .checkIn: CheckInSheet(model: model)
            case .trends:
                if let t = model.trends { TrendsSheet(trends: t) }
            case .fuel(let date):
                if let d = model.plan.days.first(where: { $0.date == date }) { FuelSheet(day: d) }
            case .workouts(let date):
                if let d = model.plan.days.first(where: { $0.date == date }) { WorkoutsSheet(day: d, model: model) }
            case .day(let date):
                if let d = model.plan.days.first(where: { $0.date == date }) { DaySheet(day: d, model: model) }
            case .session(let date):
                if let d = model.plan.days.first(where: { $0.date == date }) { SessionDetailSheet(day: d, model: model) }
            }
        }
    }
}

func markdown(_ s: String) -> AttributedString {
    (try? AttributedString(markdown: s)) ?? AttributedString(s)
}

// MARK: - Day card

struct DayPlanCard: View {
    @EnvironmentObject var store: DataStore
    let day: CoachPlanDay
    let zones: CoachZones
    let workout: WorkoutContext

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(title).font(.headline)
                    Spacer()
                    if let c = day.commutes {
                        Label("\(c.n) commute\(c.n == 1 ? "" : "s")", systemImage: "bicycle")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                    if !day.isPast { DayTimeMenu(day: day) }
                }
                if let ev = day.event, !day.isPast {
                    Label("\(ev.priority) race: \(ev.name)", systemImage: "flag.checkered")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(EventRow.color(ev.priority))
                }
                if let ill = day.ill, !day.isPast {
                    Label(ill == "return" ? "Getting back after illness" : ill == "body" ? "Unwell: rest" : "Cold symptoms",
                          systemImage: "facemask")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Palette.level(ill == "body" ? "r" : "a"))
                }

                ForEach(day.done) { s in
                    NavigationLink(value: CoachRoute.activity(s.id)) {
                        HStack(spacing: 12) {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.title2)
                                .foregroundColor(Palette.level("g"))
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.typeText).font(.subheadline.weight(.semibold))
                                Text(s.name).font(.footnote).foregroundColor(.secondary).lineLimit(1)
                                Text(doneLine(s)).font(.caption).foregroundColor(.secondary).monospacedDigit()
                                if let c = s.compliance { ComplianceRow(compliance: c).padding(.top, 2) }
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary).accessibilityHidden(true)
                        }
                    }
                    .buttonStyle(.plain)
                    if let vs = s.vs { PlannedVsRows(vs: vs) }          // B112: done against planned
                }

                if let u = day.unplanned { UnplannedNote(note: u) }              // B116: training off the plan

                if let c = day.compliance { ComplianceRow(compliance: c) }   // planned key session nobody rode

                ForEach(day.strength ?? []) { s in
                    NavigationLink(value: CoachRoute.activity(s.id)) {
                        HStack(spacing: 12) {
                            Image(systemName: "checkmark.circle.fill").font(.title2).foregroundColor(Palette.form).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Core / strength").font(.subheadline.weight(.semibold))
                                Text("\(s.name) · \(s.dur)").font(.footnote).foregroundColor(.secondary).lineLimit(1)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary).accessibilityHidden(true)
                        }
                    }
                    .buttonStyle(.plain)
                }

                if let w = day.weather, !day.isPast { weatherLine(w) }

                if day.rest {
                    Label("Rest day", systemImage: "moon.zzz")
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(.secondary)
                }

                if let s = day.sess {
                    if !day.done.isEmpty { Divider() }
                    sessionView(s)
                } else if let p = day.planned, let line = day.plannedLine {
                    // B112: a done or past day keeps the session planned that morning, one tap away
                    if p.code == "REST" {
                        Text(line).font(.footnote).foregroundColor(.secondary)
                    } else {
                        DisclosureGroup {
                            sessionView(p)
                        } label: {
                            Text(line).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } else if let adj = day.adj {
                    note(adj)
                }

                if let x = day.extra {
                    Divider()
                    ExtraSessionView(extra: x)           // B18: core, strength or mobility checklist
                }
            }
        }
    }

    private func note(_ text: String) -> some View {
        Label(text, systemImage: "heart.text.square")
            .font(.footnote)
            .foregroundColor(Palette.level("a"))
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.levelFill("a"))
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var title: String {
        if day.isToday { return "Today · \(day.label)" }
        let today = Fmt.isoDay(Date())
        if let d = Fmt.localDate(today), let tomorrow = Calendar.current.date(byAdding: .day, value: 1, to: d),
           Fmt.isoDay(tomorrow) == day.date { return "Tomorrow · \(day.label)" }
        return day.label
    }

    private func doneLine(_ s: CoachDoneSession) -> String {
        var parts = [Fmt.spokenDuration(s.dur), Terms.t("TSS \(Int(s.tss))")]
        if let i = s.intensity { parts.append(Terms.t(String(format: "IF %.2f", i))) }
        return parts.joined(separator: " · ")
    }

    /// Forecast of the day (B16): one line; orange with the indoor version when the outdoor ride is unfit.
    private func weatherLine(_ w: CoachWeather) -> some View {
        let symbol = ["sun": "sun.max", "cloud": "cloud", "rain": "cloud.rain", "wind": "wind", "ice": "snowflake",
                      "heat": "thermometer.sun"][w.icon] ?? "cloud.sun"
        var text = w.line
        if w.alert != nil, let a = w.alt { text += " · indoors: \(a.text)" }
        let tint: Color = w.alert == nil ? Color.secondary : Palette.level("a")
        return Label(text, systemImage: symbol)
            .font(.footnote)
            .foregroundColor(tint)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func sessionView(_ s: CoachSession) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Pill(text: s.zone, color: Palette.sessionZone(s.zi), textColor: Palette.onSessionZone(s.zi))
                if store.coach?.showsSportIcons == true { SportGlyph(kind: s.sportKind).font(.subheadline).foregroundStyle(.secondary) }
                Text(s.name).font(.title3.weight(.semibold))
                if s.key {
                    Image(systemName: "star.fill").font(.caption).foregroundColor(Palette.accent)
                        .accessibilityLabel("Key session")
                }
            }
            if let dur = s.dur {
                HStack(spacing: 16) {
                    Label(Fmt.spokenDuration(dur), systemImage: "clock")
                    Label(Terms.t("~\(Int(s.tss)) TSS"), systemImage: "flame")
                }
                .font(.subheadline)
                .foregroundColor(.secondary)
            }
            Text(s.desc)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
            if s.brick != nil { BrickPartsView(session: s) }
            if s.sport == "run", s.pace != nil || s.hr != nil {
                HStack(spacing: 10) {
                    if let pace = s.pace { TargetBox(symbol: "speedometer", title: "Pace", value: pace) }
                    if let hr = s.hr { TargetBox(symbol: "heart.fill", title: "Heart rate", value: hr) }
                }
            } else if s.pw != nil || s.hr != nil {
                HStack(spacing: 10) {
                    if let pw = s.pw { TargetBox(symbol: "bolt.fill", title: "Power", value: pw) }
                    if let hr = s.hr { TargetBox(symbol: "heart.fill", title: "Heart rate", value: hr) }
                    if let cad = s.cadence { TargetBox(symbol: "arrow.triangle.2.circlepath", title: "Cadence", value: cad) }   // B78
                }
            }
            if !day.isPast, let p = ProfileCache.profile(session: s, date: day.date, context: workout, sources: store.workoutEngineSources) {
                SessionProfileView(profile: p)        // workout profile: blocks, the selected block's target, the steps
            }
            if let f = s.fuel { FuelDetail(fuel: f) }
            if let alt = s.alt {
                Label(alt, systemImage: "figure.run")
                    .font(.footnote)
                    .foregroundColor(.secondary)
            }
            if let r = s.row {                       // B93: indoor rowing alternative
                Label(r.text, systemImage: "figure.rower")
                    .font(.footnote)
                    .foregroundColor(.secondary)
            }
            if let adj = s.adj { note(adj) }
            if let ws = s.workouts, !ws.isEmpty { MatchingWorkoutsBox(workouts: ws) }
            if !day.isPast { WorkoutExportBox(session: s, date: day.date, context: workout) }
        }
    }
}

struct TargetBox: View {
    let symbol: String
    let title: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Label(title, systemImage: symbol)
                .font(.caption.weight(.semibold))
                .foregroundColor(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            Text(value)
                .font(.subheadline.weight(.semibold))
                .monospacedDigit()
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.tertiarySystemGroupedBackground))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

// MARK: - Readiness

/// Shows the on-open Strava / Apple Health sync while the cloud works on it.
struct SyncStatusBanner: View {
    @ObservedObject private var server = ServerSync.shared

    var body: some View {
        // Sync runs in the background: waiting / up to date / no new rides stay silent (owner, 21 Dec 2026);
        // only a failure is shown. Last sync, "Sync Strava now" and its status stay in Settings › Data sources; the 36 h stale banner stays.
        switch server.state {
        case .idle, .waiting, .updated, .noNewRides:
            EmptyView()
        case .failed(let message):
            HStack(alignment: .center, spacing: 10) {
                IllustrationView(kind: .sync, caption: "", size: 36)   // V7
                Text(message)
                    .font(.footnote)
                Spacer(minLength: 0)
                Button { server.dismiss() } label: { Image(systemName: "xmark").font(.footnote) }
                    .buttonStyle(.plain)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .accessibilityLabel("Dismiss")
            }
            .padding(10)
            .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }
}

/// The FTP in use, how far to trust it, and a new-best note (B09).
struct FtpInfoCard: View {
    let info: CoachFtpInfo

    private var level: String {
        switch info.confidence {
        case "high", "manual": return "g"
        case "medium": return "n"
        default: return "a"
        }
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Image(systemName: info.confidence == "low" ? "exclamationmark.circle" : "bolt.circle")
                        .font(.title3)
                        .foregroundColor(Palette.level(level))
                    VStack(alignment: .leading, spacing: 1) {
                        Text("FTP \(info.ftp) W").font(.headline)
                        if let label = info.label {
                            Text("Confidence: \(label)")
                                .font(.caption).foregroundColor(.secondary)
                        }
                    }
                }
                if let note = info.note {
                    Text(note).font(.footnote).foregroundColor(.secondary)
                }
                if let b = info.breakthrough {
                    Text(b).font(.footnote).foregroundColor(Palette.level("g"))
                }
                if info.testSuggested {
                    Text("A 20-minute FTP test is in this week's plan.").font(.footnote)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: - Status tiles

struct StatusTile: View {
    let kpi: CoachKPI

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 5) {
                Image(systemName: Status(level: kpi.level).symbol).font(.system(size: 9, weight: .bold))
                    .foregroundColor(Status(level: kpi.level).color).accessibilityHidden(true)
                Text(kpi.label.uppercased())
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(.secondary)
            }
            Text(kpi.value)
                .font(.title2.weight(.bold))
                .monospacedDigit()
                .contentTransition(.numericText())
            Text(kpi.sub)
                .font(.caption)
                .foregroundColor(kpi.level == "n" ? .secondary : Palette.levelText(kpi.level))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.cardBackground)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

struct MixTile: View {
    let kpi: CoachKPI

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 5) {
                Image(systemName: Status(level: kpi.level).symbol).font(.system(size: 9, weight: .bold))
                    .foregroundColor(Status(level: kpi.level).color).accessibilityHidden(true)
                Text("Intensity mix · last 6 weeks")
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(.secondary)
            }
            if let b = kpi.bands {
                ZoneBar(parts: b, colors: Palette.bands, height: 10)
                HStack {
                    legend("Easy", b[safe: 0], Palette.bands[0])
                    Spacer()
                    legend("Z3", b[safe: 1], Palette.bands[1])
                    Spacer()
                    legend("Z4+", b[safe: 2], Palette.bands[2])
                }
            }
            Text("Target about 80 % easy · 10 % Z3 · 10 % Z4+")
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.cardBackground)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func legend(_ name: String, _ v: Double?, _ c: Color) -> some View {
        HStack(spacing: 4) {
            Circle().fill(c).frame(width: 8, height: 8)
            Text("\(name) \(Int(((v ?? 0) * 100).rounded())) %")
                .font(.footnote.weight(.semibold))
                .monospacedDigit()
        }
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

// MARK: - Navigation targets (shared by the Coach tab and full-screen charts)

struct CoachRouteView: View {
    let route: CoachRoute
    @EnvironmentObject var store: DataStore

    var body: some View {
        switch route {
        case .week(let mon):
            if let model = store.coach, let week = model.weeks.first(where: { $0.mon == mon }) {
                WeekDetailView(week: week, activities: model.activityWeeks.first { $0.mon == mon }?.acts ?? [],
                               keyPlanned: week.partial ? model.glance?.week?.keyPlanned : nil)
            }
        case .activity(let id):
            if let act = store.coach?.activityWeeks.flatMap(\.acts).first(where: { $0.id == id }) {
                ActivityAssessmentView(activity: act)
            }
        case .metric(let kind):
            ReadinessMetricView(kind: kind)
        case .recentRides:
            if let model = store.coach { RecentRidesScreen(model: model) }
        case .pastWeeks:
            if let model = store.coach { PastWeeksScreen(model: model) }
        }
    }
}

// MARK: - Readiness item → its Apple Health chart

struct ReadinessMetricView: View {
    let kind: String
    @EnvironmentObject var store: DataStore
    @EnvironmentObject var health: HealthSync
    @State private var days = 90

    private var title: String {
        switch kind {
        case "rhr": return "Resting heart rate"
        case "sleep": return "Sleep"
        default: return "Heart rate variability"
        }
    }
    private var unit: String { kind == "rhr" ? "bpm" : kind == "sleep" ? "h" : "ms" }
    private var color: Color { kind == "rhr" ? Palette.fitness : kind == "sleep" ? Palette.training : Palette.form }

    private var points: [ChartPoint] {
        let cutoff = Calendar.current.date(byAdding: .day, value: -days, to: Date()) ?? .distantPast
        return mergedHealth(server: store.summary?.health ?? [], local: health.localDays).compactMap { m in
            guard let d = m.day, d >= cutoff else { return nil }
            let v: Double?
            switch kind {
            case "rhr": v = m.resting_hr
            case "sleep": v = m.sleep_hours
            default: v = m.hrv_ms
            }
            guard let v else { return nil }
            return ChartPoint(date: d, value: v)
        }
    }

    /// The readiness lines this chart explains (HRV has two: 7-day average and today).
    private var items: [CoachReadinessItem] {
        (store.coach?.readiness?.items ?? []).filter { readinessChartKind(key: $0.key, label: $0.label) == kind }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if !items.isEmpty {
                    Card {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Today's readiness").font(.caption).foregroundColor(.secondary)
                            ForEach(items) { item in
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Image(systemName: Status(level: item.level).symbol).font(.system(size: 10, weight: .bold))
                                        .foregroundColor(Status(level: item.level).color).accessibilityHidden(true)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(item.label): \(item.value)").font(.subheadline.weight(.semibold))
                                        Text(item.detail).font(.footnote).foregroundColor(.secondary)
                                    }
                                }
                            }
                        }
                    }
                }
                Picker("Range", selection: $days) {
                    Text("1M").tag(30)
                    Text("3M").tag(90)
                    Text("6M").tag(180)
                    Text("1Y").tag(365)
                }
                .pickerStyle(.segmented)
                ChartCard(title: title, subtitle: "From Apple Health, with the 7-day average") { expanded in
                    MetricChart(title: title, unit: unit, color: color, points: points, expanded: expanded)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Palette.background)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Weekly load chart (tap a week for the breakdown; full screen adds a detail panel)

struct WeeklyLoadChart: View {
    let weeks: [CoachChartWeek]
    var expanded = false

    @EnvironmentObject private var store: DataStore
    @State private var selected: String?

    private var sel: CoachChartWeek? { selected.flatMap { s in weeks.first { $0.label == s } } }
    private var selWeek: CoachWeek? {
        guard let mon = sel?.mon else { return nil }
        return store.coach?.weeks.first { $0.mon == mon }
    }

    var body: some View {
        if expanded {
            AdaptiveChartLayout {
                charts(height: nil)
            } side: {
                detail
            }
            .navigationDestination(for: CoachRoute.self) { CoachRouteView(route: $0) }
        } else {
            charts(height: 170)
        }
    }

    private func dimmed(_ w: CoachChartWeek) -> Bool { selected != nil && selected != w.label }

    /// B85: bike and run TSS per week (from the weeks' activities) in bike-and-run mode; nil = one training bar as before.
    private var split: [String: (bike: Double, run: Double)]? {
        guard let m = store.coach, m.sportMode == "both", !m.activityWeeks.isEmpty else { return nil }
        var out: [String: (bike: Double, run: Double)] = [:]
        for w in m.activityWeeks {
            var b = 0.0, r = 0.0
            for a in w.acts where a.kind == "training" { if (a.sport ?? "").hasSuffix("Run") { r += a.tss } else { b += a.tss } }
            out[w.mon] = (b, r)
        }
        return out
    }
    /// Training TSS of a week as (bike, run); what the activities do not account for (core sessions) stays in the bike bar
    private func parts(_ w: CoachChartWeek, _ s: [String: (bike: Double, run: Double)]) -> (bike: Double, run: Double) {
        let p = s[w.mon ?? ""] ?? (bike: w.train, run: 0)
        return (p.bike + max(0, w.train - p.bike - p.run), p.run)
    }
    private var bikeName: String { String(localized: "Bike") }
    private var runName: String { String(localized: "Run") }

    /// V8: card title that states the finding (fitness over the weeks shown).
    static func title(_ weeks: [CoachChartWeek]) -> String {
        ChartStyle.fitnessFinding(weeks.map(\.ctl)) ?? "Weekly load, fitness and form"
    }

    /// VoiceOver summary of the bar chart, e.g. "Weekly load chart: last 6 weeks, current week 140 TSS".
    private var loadSummary: String {
        guard let current = weeks.last else { return "Weekly load chart: no weeks yet" }
        let tss = Int(current.train + current.commute)
        let past = weeks.count - 1
        if let sp = split {                                  // B85: say the split too
            let p = parts(current, sp)
            return Terms.t("Weekly load chart by sport: current week \(Int(p.bike)) TSS bike, \(Int(p.run)) TSS run")
        }
        return Terms.t(past > 0 ? "Weekly load chart: last \(past) weeks, current week \(tss) TSS"
                        : "Weekly load chart: current week \(tss) TSS")
    }

    /// VoiceOver summary of the fitness and form lines.
    private var fitnessSummary: String {
        guard let current = weeks.last else { return "Fitness and form chart: no weeks yet" }
        return "Fitness and form chart: fitness \(Int(current.ctl)), form \(Fmt.signed(current.tsb, decimals: 0))"
    }

    private func charts(height: CGFloat?) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Chart {
                ForEach(weeks) { w in
                    if let sp = split {
                        let p = parts(w, sp)
                        BarMark(x: .value("Week", w.label), y: .value(Terms.t("TSS"), p.bike))
                            .foregroundStyle(by: .value("Load", bikeName))
                            .cornerRadius(ChartStyle.barRadius)
                            .opacity(dimmed(w) ? 0.35 : 1)
                        BarMark(x: .value("Week", w.label), y: .value("rTSS", p.run))
                            .foregroundStyle(by: .value("Load", runName))
                            .cornerRadius(ChartStyle.barRadius)
                            .opacity(dimmed(w) ? 0.35 : 1)
                    } else {
                        BarMark(x: .value("Week", w.label), y: .value(Terms.t("TSS"), w.train))
                            .foregroundStyle(by: .value("Load", "Training"))
                            .cornerRadius(ChartStyle.barRadius)
                            .opacity(dimmed(w) ? 0.35 : 1)
                    }
                    BarMark(x: .value("Week", w.label), y: .value(Terms.t("TSS"), w.commute))
                        .foregroundStyle(by: .value("Load", "Commute"))
                        .cornerRadius(ChartStyle.barRadius)
                        .opacity(dimmed(w) ? 0.35 : 1)
                }
                if let s = sel, !expanded {
                    RuleMark(x: .value("Week", s.label))
                        .foregroundStyle(ChartHighlight.rule)
                        .lineStyle(ChartHighlight.ruleStyle)
                        .annotation(position: .top, spacing: 4, overflowResolution: ChartHighlight.calloutOverflow) {
                            ChartCallout {
                                Text("Week of \(s.label)").fontWeight(.semibold)
                                if let sp = split {
                                    let p = parts(s, sp)
                                    CalloutRow(color: Palette.sport("Ride"), label: bikeName, value: Terms.t("\(Int(p.bike)) TSS"))
                                    CalloutRow(color: Palette.sport("Run"), label: runName, value: Terms.t("\(Int(p.run)) TSS"))
                                } else {
                                    CalloutRow(color: Palette.training, label: "Training", value: Terms.t("\(Int(s.train)) TSS"))
                                }
                                CalloutRow(color: Palette.commute, label: "Commute", value: Terms.t("\(Int(s.commute)) TSS"))
                                CalloutRow(color: nil, label: "Fitness · form", value: "\(Int(s.ctl)) · \(Fmt.signed(s.tsb, decimals: 0))")
                            }
                        }
                }
            }
            .chartForegroundStyleScale(split != nil
                ? [bikeName: Palette.sport("Ride"), runName: Palette.sport("Run"), "Commute": Palette.commute]
                : ["Training": Palette.training, "Commute": Palette.commute])
            .accessibilityLabel(loadSummary)
            .chartLegend(position: .top, alignment: .leading)
            .chartYAxisLabel(Terms.t("TSS"))
            .chartAxesStyle()
            .chartTapSelection($selected, scrub: expanded, snapTo: weeks.map(\.label))
            .frame(height: height)
            .frame(maxHeight: height == nil ? .infinity : nil)

            Chart {
                ForEach(weeks) { w in
                    LineMark(x: .value("Week", w.label), y: .value("Value", w.ctl))
                        .foregroundStyle(by: .value("Metric", "Fitness"))
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round))
                        .symbol(.circle)
                    LineMark(x: .value("Week", w.label), y: .value("Value", w.tsb))
                        .foregroundStyle(by: .value("Metric", Terms.t("Form")))
                        .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [4, 3]))
                        .symbol(.circle)
                }
                RuleMark(y: .value("Zero", 0)).foregroundStyle(ChartStyle.zero).lineStyle(ChartStyle.gridStroke)
                if let s = sel {
                    RuleMark(x: .value("Week", s.label)).foregroundStyle(ChartHighlight.rule).lineStyle(ChartHighlight.ruleStyle)
                }
            }
            .chartForegroundStyleScale(["Fitness": Palette.fitness, Terms.t("Form"): Palette.form])
            .accessibilityLabel(fitnessSummary)
            .chartLegend(position: .top, alignment: .leading)
            .chartAxesStyle()
            .chartTapSelection($selected, scrub: expanded, snapTo: weeks.map(\.label))
            .frame(height: height.map { $0 * 0.8 })
            .frame(maxHeight: height == nil ? .infinity : nil)
        }
    }

    @ViewBuilder
    private var detail: some View {
        if let s = sel, let w = selWeek {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Week of \(w.label)").font(.headline)
                    Spacer()
                    LevelBadge(level: w.gradeLevel, text: w.partial ? "In progress" : "Grade \(w.grade)")
                }
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    StatTile(title: "Training", value: Terms.t("\(Int(s.train)) TSS"), sub: "\(w.hTrain) · \(w.sessions) sessions")
                    StatTile(title: "Commute", value: Terms.t("\(Int(s.commute)) TSS"), sub: w.hCommute)
                    StatTile(title: "Fitness", value: String(format: "%.0f", s.ctl), sub: w.dCtl.map { Fmt.signed($0) })
                    StatTile(title: Terms.t("Form"), value: Fmt.signed(s.tsb, decimals: 0), sub: w.acwr.map { Terms.t(String(format: "ACWR %.2f", $0)) })
                    StatTile(title: "HRV", value: w.hrv.map { "\(Int($0)) ms" } ?? "—", sub: w.sleep.map { String(format: "sleep %.1f h", $0) })
                    StatTile(title: "Key · long", value: "\(w.keys) · \(w.longest ?? "—")", sub: "\(w.restDays) rest days")
                }
                Text(w.text).font(.footnote).foregroundColor(.secondary).fixedSize(horizontal: false, vertical: true)
                NavigationLink(value: CoachRoute.week(w.mon)) {
                    Label("Open week and sessions", systemImage: "chevron.right.circle")
                }
            }
        } else {
            Text("Tap or drag across the chart to inspect a week.")
                .font(.footnote)
                .foregroundColor(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 8)
        }
    }
}

// MARK: - Context menu for sessions and activities

extension View {
    /// Same menu plus extra entries (B83: Not me / Ignore for power / Include again) at the end.
    func activityContextMenu<Extra: View>(url: URL?, summary: String, @ViewBuilder extra: () -> Extra) -> some View {
        let more = extra()
        return contextMenu {
            if let url {
                Link(destination: url) { Label("Open in Strava", systemImage: "arrow.up.right.square") }
                ShareLink(item: url, message: Text(summary)) { Label("Share", systemImage: "square.and.arrow.up") }
            } else {
                ShareLink(item: summary) { Label("Share", systemImage: "square.and.arrow.up") }
            }
            Button {
                UIPasteboard.general.string = summary
            } label: { Label("Copy summary", systemImage: "doc.on.doc") }
            more
        }
    }

    func activityContextMenu(url: URL?, summary: String) -> some View {
        contextMenu {
            if let url {
                Link(destination: url) { Label("Open in Strava", systemImage: "arrow.up.right.square") }
                ShareLink(item: url, message: Text(summary)) { Label("Share", systemImage: "square.and.arrow.up") }
            } else {
                ShareLink(item: summary) { Label("Share", systemImage: "square.and.arrow.up") }
            }
            Button {
                UIPasteboard.general.string = summary
            } label: { Label("Copy summary", systemImage: "doc.on.doc") }
        }
    }
}

// MARK: - Rows

struct WeekRow: View {
    let week: CoachWeek

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Week of \(week.label)").font(.subheadline.weight(.semibold))
                    Spacer()
                    LevelBadge(level: week.gradeLevel, text: week.partial ? "In progress" : "Grade \(week.grade)")
                    Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary).accessibilityHidden(true)
                }
                HStack(spacing: 12) {
                    metric(Terms.t("TSS"), "\(Int(week.tss))")
                    metric("Time", week.hTrain)
                    metric("Sessions", "\(week.sessions)")
                    metric("Fitness", week.dCtl.map { Fmt.signed($0) } ?? "—")
                }
                if week.low != nil {
                    ZoneBar(parts: week.bands, colors: Palette.bands, height: 6)
                }
                if let chips = week.chips {
                    // what changed against the week before; nothing to flag means no line at all
                    if !chips.isEmpty {
                        FlowLayout(spacing: 6) {
                            ForEach(chips, id: \.self) { chip in
                                Text(chip)
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(Color(.tertiarySystemFill), in: RoundedRectangle.tag)
                            }
                        }
                    }
                } else {
                    Text(week.text)
                        .font(.footnote)
                        .foregroundColor(.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func metric(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.subheadline.weight(.semibold)).monospacedDigit()
            Text(title).font(.caption2).foregroundColor(.secondary)
        }
    }
}

/// Planned vs done (B07): badge plus the engine's one plain-language line.
struct ComplianceRow: View {
    let compliance: CoachCompliance
    /// Lists use the engine's short line (60 characters); the day and ride screens keep the full sentence.
    var short = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ComplianceBadge(compliance: compliance)
            Text(short ? compliance.shortLine : compliance.line)
                .font(.footnote)
                .foregroundColor(.primary.opacity(0.85))
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

struct AssessmentRow: View {
    let activity: CoachActivity

    var body: some View {
        Card {
            HStack(alignment: .top, spacing: 12) {
                ZStack {
                    Circle().fill(Palette.sport(activity.sport).opacity(0.18)).frame(width: 40, height: 40)
                    Image(systemName: sportSymbol(activity.sport))
                        .foregroundColor(Palette.sport(activity.sport))
                }
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(activity.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                        Spacer(minLength: 4)
                        Text(activity.dayLabel).font(.caption).foregroundColor(.secondary)
                    }
                    HStack(spacing: 6) {
                        Pill(text: activity.typeText, color: activity.key ? Palette.tintText : Color(.systemGray), filled: false)
                        Text(Terms.t("\(activity.dur) · TSS \(Int(activity.tss))"))
                            .font(.caption)
                            .foregroundColor(.secondary)
                            .monospacedDigit()
                    }
                    if let c = activity.compliance { ComplianceRow(compliance: c, short: true) }
                    if let h = activity.headline {
                        Label { Text(h.text).lineLimit(2) } icon: {
                            Image(systemName: Status(level: h.level).symbol).foregroundColor(Status(level: h.level).color)
                        }
                        .font(.footnote)
                        .foregroundColor(.primary.opacity(0.85))
                    }
                    if let z = activity.zones {
                        ZoneBar(parts: z, colors: activity.zoneKind == "power" ? ChartStyle.zones : Palette.bands, height: 5)
                            .padding(.top, 2)
                    }
                }
            }
        }
    }
}

// MARK: - Races and season phase (B08)

/// Phase banner (base → build → peak → taper → race) and the next races. Races are edited in Settings.
struct RaceSeasonCard: View {
    let phase: CoachPhase?
    let events: [CoachEvent]
    private static let steps = ["base", "build", "peak", "taper", "race"]

    private var step: String? {
        guard let k = phase?.key else { return nil }
        return k == "raceweek" ? "taper" : k == "recovery" ? nil : k
    }

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                if let p = phase {
                    HStack(alignment: .firstTextBaseline) {
                        Label(p.label, systemImage: "flag.checkered").font(.headline)
                        Spacer()
                        if let r = p.ramp { Text(Terms.t("+\(Int(r)) CTL / build week")).font(.caption).foregroundColor(.secondary) }
                    }
                    if p.key == "raceweek" || p.key == "race", let e = nextRace {
                        HStack(alignment: .center, spacing: Tokens.Spacing.m) {
                            Text(p.text).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            IllustrationView(kind: .race, caption: Self.countdown(e.daysTo))   // V7
                        }
                    } else {
                        Text(p.text).font(.subheadline)
                    }
                    if let cur = step {
                        HStack(spacing: 4) {
                            ForEach(Self.steps, id: \.self) { s in
                                Text(s.capitalized)
                                    .font(.caption2.weight(s == cur ? .bold : .regular))
                                    .padding(.horizontal, 6).padding(.vertical, 3)
                                    .frame(maxWidth: .infinity)
                                    .foregroundColor(s == cur ? Palette.onTint : .secondary)
                                    .background(s == cur ? Palette.tint : Color(.tertiarySystemFill), in: RoundedRectangle.chip)
                            }
                        }
                    }
                }
                ForEach(events.prefix(4)) { e in
                    HStack(spacing: 10) {
                        Text(e.priority)
                            .font(.caption.weight(.heavy))
                            .frame(width: 22, height: 22)
                            .foregroundColor(.white)
                            .background(EventRow.color(e.priority), in: Circle())
                        VStack(alignment: .leading, spacing: 1) {
                            Text(e.name).font(.subheadline.weight(.semibold))
                            Text(detail(e)).font(.caption).foregroundColor(.secondary)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    /// The race the race week counts down to: the next A race, else the next race.
    private var nextRace: CoachEvent? { events.first { $0.priority == "A" } ?? events.first }

    static func countdown(_ days: Int) -> String {
        days <= 0 ? "Race day" : days == 1 ? "Race tomorrow" : "Race in \(days) days"
    }

    private func detail(_ e: CoachEvent) -> String {
        let when = e.daysTo == 0 ? "today" : e.daysTo == 1 ? "tomorrow" : e.daysTo < 14 ? "in \(e.daysTo) days" : "in \(e.weeksTo ?? e.daysTo / 7) weeks"
        var parts = ["\(e.label) · \(when)", "\(e.sportLabel)\(FeedbackStore.raceDistanceLabel(sport: e.sport, key: e.raceDistance).map { " · " + String(localized: String.LocalizationValue($0)) } ?? "") · \(e.estimated == true ? "≈ " : "")\(e.dur)"]
        if e.mode == "easy", let a = e.conflictWith { parts.append("too close to \(a): ride easy or skip") }
        else if e.mode == "taper", let a = e.conflictWith { parts.append("inside the taper for \(a)") }
        return parts.joined(separator: " · ")
    }
}
