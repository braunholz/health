import SwiftUI
import Speech
import AVFoundation

// MARK: - Coach chat (B75): composer bar, conversation sheet, dictation, quick feedback prompt, settings
//
// Golden Hour v2: the first screen only gets one slim "Message your coach" bar; the conversation is one tap away.
// The coach answers in plain text on the paper surface, the athlete's words sit in a subtle sunken bubble,
// proposals are compact cards that change nothing until "Apply".

// MARK: Composer bar

/// Slim, always-visible bar pinned above the tab bar. Tapping it opens the conversation; the mic starts dictation there.
struct CoachComposerBar: View {
    var onText: () -> Void
    var onMic: () -> Void

    var body: some View {
        if #available(iOS 26, *) {
            // Liquid Glass: two interactive glass pieces that merge inside one container; no paper strip behind them,
            // so content scrolls under the bar like under the tab bar.
            GlassEffectContainer(spacing: 8) {
                HStack(spacing: 8) {
                    textButton
                        .padding(.leading, 14)
                        .padding(.trailing, 8)
                        .glassEffect(.regular.interactive(), in: RoundedRectangle.chip)
                    micButton
                        .glassEffect(.regular.interactive(), in: RoundedRectangle.chip)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
        } else {
            HStack(spacing: 8) {
                textButton
                micButton
            }
            .padding(.leading, 14)
            .padding(.trailing, 4)
            .background(Palette.sunken, in: RoundedRectangle.chip)
            .overlay(RoundedRectangle.chip.strokeBorder(Palette.hairline, lineWidth: 0.5))
            .padding(.horizontal, 16)
            .padding(.vertical, 6)
            .background(Palette.background.opacity(0.94))
        }
    }

    private var textButton: some View {
        Button(action: onText) {
            HStack(spacing: 8) {
                Image(systemName: "bubble.left").foregroundStyle(Palette.tintText).accessibilityHidden(true)
                Text("Message your coach").foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
            .font(.subheadline)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Message your coach")
        .accessibilityHint("Opens the conversation")
    }

    private var micButton: some View {
        Button(action: onMic) {
            Image(systemName: "mic.fill")
                .font(.body.weight(.semibold))
                .foregroundStyle(Palette.tintText)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Dictate a message to your coach")
    }
}

private struct CoachComposerModifier: ViewModifier {
    let context: CoachChatContext
    @Binding var request: CoachChatRequest?
    @EnvironmentObject var store: DataStore

    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                CoachComposerBar(onText: { request = CoachChatRequest(context: context) },
                                 onMic: { request = CoachChatRequest(context: context, voice: true) })
            }
            .sheet(item: $request) { r in
                CoachChatView(request: r).environmentObject(store)
            }
    }
}

extension View {
    /// Pins the "Message your coach" bar above the tab bar and presents the conversation sheet for `request`.
    func coachComposer(context: CoachChatContext, request: Binding<CoachChatRequest?>) -> some View {
        modifier(CoachComposerModifier(context: context, request: request))
    }
}

// MARK: Quick feedback prompt (proactive)

/// One inline line after a finished session without feedback: three quick answers and "Tell coach…".
/// With an activity id the answer is the ride's RPE (Easy 1, Right 2, Hard 3); without one it is that day's `feel` (4, 3, 2).
struct SessionFeelPrompt: View {
    let sessionName: String
    let date: String
    var activity: Int? = nil
    var onTell: (String) -> Void
    @EnvironmentObject var store: DataStore

    private static let answers: [(String, Int, Int)] = [("Easy", 1, 4), ("Right", 2, 3), ("Hard", 3, 2)]

    /// True while a finished session still has neither a rating nor a feel for its day.
    @MainActor
    static func isDue(date: String, activity: Int?, fb: FeedbackStore) -> Bool {
        if let a = activity, fb.rating(for: a) != nil { return false }
        return fb.feel(on: date) == nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("How did \(sessionName) feel?")
                .font(.subheadline.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
            FlowLayout(spacing: 6) {
                ForEach(Self.answers, id: \.0) { a in
                    chip(a.0) {
                        Task {
                            if let id = activity { await FeedbackStore.shared.rate(activity: id, date: date, value: a.1, store: store) }
                            else { await FeedbackStore.shared.setFeel(a.2, date: date, store: store) }
                        }
                    }
                    .accessibilityLabel("\(a.0): the session felt \(a.0.lowercased())")
                }
                chip("Tell coach\u{2026}") { onTell("\(sessionName) felt ") }
                    .accessibilityLabel("Tell your coach how it felt")
            }
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
    }

    private func chip(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .frame(minHeight: 32)
                .foregroundStyle(Color.primary)
                .background(Palette.sunken, in: RoundedRectangle.chip)
        }
        .buttonStyle(.plain)
    }
}

// MARK: Dictation (on device only)

/// Live dictation with SFSpeechRecognizer. Recognition runs on the device (no audio is stored or sent);
/// when the device cannot do that for the language, dictation is not offered and the keyboard microphone remains.
@MainActor
final class SpeechDictation: ObservableObject {
    @Published private(set) var isRunning = false
    @Published var message: String?

    private var engine: AVAudioEngine?
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var onText: ((String) -> Void)?

    func start(onText: @escaping (String) -> Void) {
        message = nil
        self.onText = onText
        SFSpeechRecognizer.requestAuthorization { status in
            Task { @MainActor in
                guard status == .authorized else {
                    self.message = "Speech recognition is off for this app. You can allow it in Settings."
                    return
                }
                AVAudioApplication.requestRecordPermission { granted in
                    Task { @MainActor in
                        if granted { Task { await self.begin() } } else { self.message = "The microphone is off for this app. You can allow it in Settings." }
                    }
                }
            }
        }
    }

    private func begin() async {
        guard !isRunning, request == nil else { return }
        let german = Locale.current.language.languageCode?.identifier == "de"
        let locale = Locale(identifier: german ? "de-DE" : "en-US")
        guard let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable, rec.supportsOnDeviceRecognition else {
            message = "Dictation needs on-device speech recognition, which this device doesn't offer. Use the keyboard's microphone instead."
            return
        }
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        req.requiresOnDeviceRecognition = true
        recognizer = rec
        request = req
        // Activating the audio session can block for a moment: do it off the main thread.
        let active = await Task.detached(priority: .userInitiated) { () -> Bool in
            let session = AVAudioSession.sharedInstance()
            do {
                try session.setCategory(.record, mode: .default, options: .duckOthers)
                try session.setActive(true, options: .notifyOthersOnDeactivation)
                return true
            } catch { return false }
        }.value
        guard request === req else { return }   // stopped while the session was starting
        guard active else {
            message = "The microphone could not start."
            cleanup()
            return
        }
        // A fresh engine after the session is active, so the input node reports the real hardware format.
        // installTap raises an Objective-C exception (app crash) on an invalid format, so check it first.
        let eng = AVAudioEngine()
        let input = eng.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            message = "No microphone input is available right now. Use the keyboard's microphone instead."
            cleanup()
            return
        }
        do {
            input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.tapBlock(req))
            engine = eng
            eng.prepare()
            try eng.start()
        } catch {
            input.removeTap(onBus: 0)
            message = "The microphone could not start."
            cleanup()
            return
        }
        isRunning = true
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let done = (result?.isFinal ?? false) || error != nil
            Task { @MainActor in
                if let text, !text.isEmpty { self?.onText?(text) }
                if done { self?.stop() }
            }
        }
    }

    func stop() {
        guard isRunning || request != nil else { return }
        if let eng = engine {
            if eng.isRunning { eng.stop() }
            eng.inputNode.removeTap(onBus: 0)
        }
        request?.endAudio()
        task?.finish()
        cleanup()
    }

    private func cleanup() {
        task = nil; request = nil; recognizer = nil; engine = nil
        isRunning = false
        Task.detached(priority: .utility) {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// The tap runs on the audio thread, so it must not be main-actor isolated.
    nonisolated private static func tapBlock(_ req: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
        { buffer, _ in req.append(buffer) }
    }
}

// MARK: Conversation sheet

/// Compact card for the coach's Monday review: headline and up to three short lists.
struct ReviewCard: View {
    let review: ChatReview

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Your week in review").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            Text(review.headline).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            section("Went well", review.wentWell)
            section("Watch", review.watch)
            section("Next week", review.nextWeek)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.sunken, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func section(_ title: String, _ items: [String]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.footnote.weight(.semibold))
                ForEach(items, id: \.self) { Text("\u{2022} " + $0).font(.footnote).fixedSize(horizontal: false, vertical: true) }
            }
        }
    }
}

/// One line under the Coach hero while the newest review is unread; opens the chat (which marks it read).
struct ReviewLine: View {
    var onOpen: () -> Void
    @State private var latestId: String?
    @State private var unread = false
    @AppStorage(CoachChatSettings.key) private var useClaude = false

    var body: some View {
        Group {
            if unread && useClaude {
                Button {
                    if let latestId { CoachReviewRead.markRead(latestId) }
                    unread = false
                    onOpen()
                } label: {
                    HStack {
                        Label("Your week in review", systemImage: "text.bubble")
                        Spacer()
                        Image(systemName: "chevron.right").font(.footnote).foregroundStyle(.secondary)
                    }
                    .font(.subheadline.weight(.medium))
                }
                .buttonStyle(.plain)
                .accessibilityHint("Opens the chat")
            }
        }
        .task {
            if let id = await CoachChatClient.latestReviewId() { latestId = id; unread = id != CoachReviewRead.lastRead }
        }
    }
}

struct CoachChatView: View {
    let request: CoachChatRequest
    @EnvironmentObject var store: DataStore
    @Environment(\.dismiss) private var dismiss
    @AppStorage(CoachChatSettings.key) private var useClaude = false
    @State private var messages: [ChatMessage] = []
    @State private var input = ""
    @State private var usedVoice = false
    @State private var sending = false
    @State private var loaded = false
    @State private var followup: String?
    @State private var offerQuick = false
    @State private var applying: Set<String> = []
    @State private var showQuick = false
    @State private var showConsent = false
    @StateObject private var dictation = SpeechDictation()
    @FocusState private var focused: Bool

    private static let yesNoStarts: Set<String> = ["should", "do", "does", "did", "is", "are", "can", "could", "want", "would", "will",
                                                   "shall", "have", "has", "soll", "sollen", "willst", "m\u{00F6}chtest", "kann", "ist", "hast", "passt"]

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                thread
                Divider()
                inputBar
            }
            .background(Palette.background)
            .navigationTitle("Your coach")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if useClaude && !messages.isEmpty {
                        Menu {
                            Button("Clear conversation", role: .destructive) { clear() }
                        } label: { Image(systemName: "ellipsis.circle") }
                            .accessibilityLabel("More")
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dictation.stop(); dismiss() } }
            }
            .sheet(isPresented: $showQuick) {
                if let model = store.coach {
                    CheckInSheet(model: model).environmentObject(store).environmentObject(HealthSync.shared)
                }
            }
            .sheet(isPresented: $showConsent) {
                AIConsentSheet { agreed in
                    showConsent = false
                    if agreed { useClaude = true; send(input) } else { useClaude = false }
                }
            }
            .task {
                input = request.prefill
                focused = true
                if useClaude { await ConsentClient.refresh() }
                if request.voice { toggleMic() }
                if useClaude {
                    if let h = try? await CoachChatClient.history() {
                        messages = h
                        if let r = h.last(where: { $0.review != nil }) { CoachReviewRead.markRead(r.id) }
                    }
                }
                loaded = true
            }
            .onChange(of: input) { _, v in if v.count > 1000 { input = String(v.prefix(1000)) } }
            .onDisappear { dictation.stop() }
        }
    }

    // MARK: Thread

    private var thread: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if messages.isEmpty && loaded && !sending {
                        Text(useClaude ? "Tell your coach how you feel, what is coming up, or ask about the plan."
                                       : "Coach chat is off. What you write here is saved as a note for your coach. You can switch it on in Settings.")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    ForEach(messages) { row($0) }
                    if let f = followup { followupView(f) }
                    if sending { typing }
                    if offerQuick { quickLink }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages) { _, _ in withAnimation { proxy.scrollTo("end") } }
            .onChange(of: sending) { _, _ in withAnimation { proxy.scrollTo("end") } }
            .onChange(of: followup) { _, _ in withAnimation { proxy.scrollTo("end") } }
        }
    }

    @ViewBuilder
    private func row(_ m: ChatMessage) -> some View {
        switch m.role {
        case .athlete:
            HStack {
                Spacer(minLength: 48)
                Text(m.text)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(Palette.sunken, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("You: \(m.text)")
        case .coach:
            VStack(alignment: .leading, spacing: 10) {
                if let r = m.review {
                    ReviewCard(review: r)
                } else {
                    Text(m.text)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel("Coach: \(m.text)")
                }
                ForEach(m.proposals) { card($0, in: m) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.trailing, 24)
        case .note:
            Label(m.text, systemImage: "note.text")
                .font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func card(_ p: ChatProposal, in m: ChatMessage) -> some View {
        let isApplied = m.applied.contains(p.id)
        let isDismissed = m.dismissed.contains(p.id)
        return VStack(alignment: .leading, spacing: 8) {
            Text(p.label).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
            if let d = p.detail, !d.isEmpty {
                Text(d).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if isApplied {
                StatusLabel(status: .ready, text: "Applied")
                if let n = m.engineNote {
                    Text(n).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } else if isDismissed {
                Text("Not now").font(.footnote).foregroundStyle(.secondary)
            } else {
                HStack(spacing: 8) {
                    Button { apply(p, in: m) } label: {
                        Text("Apply").font(.footnote.weight(.semibold)).padding(.horizontal, 14).frame(minHeight: 32)
                    }
                    .buttonStyle(.borderedProminent).tint(Palette.tint)
                    .disabled(applying.contains(m.id + p.id))
                    .accessibilityLabel("Apply: \(p.label)")
                    Button { update(m.id) { $0.dismissed.insert(p.id) } } label: {
                        Text("Not now").font(.footnote.weight(.semibold)).padding(.horizontal, 14).frame(minHeight: 32)
                    }
                    .buttonStyle(.bordered).tint(.secondary)
                    .accessibilityLabel("Not now: \(p.label)")
                    if applying.contains(m.id + p.id) { ProgressView().controlSize(.small) }
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Palette.cardRadius, style: .continuous).strokeBorder(Palette.hairline, lineWidth: 0.5))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Proposal: \(p.label). \(p.detail ?? "")")
    }

    private func isYesNo(_ q: String) -> Bool {
        let t = q.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.hasSuffix("?"), let first = t.split(separator: " ").first else { return false }
        return Self.yesNoStarts.contains(first.lowercased())
    }

    private func followupView(_ q: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(q).fixedSize(horizontal: false, vertical: true)
            if isYesNo(q) {
                HStack(spacing: 6) {
                    ForEach(["Yes", "No"], id: \.self) { a in
                        Button { send(a) } label: {
                            Text(a).font(.footnote.weight(.semibold)).padding(.horizontal, 14).padding(.vertical, 7).frame(minHeight: 32)
                                .background(Palette.sunken, in: RoundedRectangle.chip)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Answer \(a)")
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.trailing, 24)
    }

    private var typing: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("Coach is writing\u{2026}").font(.footnote).foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Coach is writing a reply")
    }

    private var quickLink: some View {
        Button { showQuick = true } label: {
            Label("Use quick feedback", systemImage: "slider.horizontal.3").font(.subheadline.weight(.semibold))
        }
        .buttonStyle(.bordered).tint(Palette.tint)
        .accessibilityHint("Opens the feedback options: how you feel, time off, illness")
    }

    // MARK: Input

    private var canSend: Bool { !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !sending }

    private var inputBar: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let m = dictation.message {
                Text(m).font(.footnote).foregroundStyle(Palette.levelText("a")).fixedSize(horizontal: false, vertical: true)
            }
            if !useClaude {
                Text("Coach chat is off: this is saved as a note.").font(.caption).foregroundStyle(.secondary)
            }
            HStack(alignment: .bottom, spacing: 6) {
                TextField("Message your coach", text: $input, axis: .vertical)
                    .lineLimit(1...5)
                    .focused($focused)
                    .padding(.vertical, 10)
                    .padding(.leading, 14)
                Button { toggleMic() } label: {
                    Image(systemName: dictation.isRunning ? "stop.circle.fill" : "mic.fill")
                        .font(.title3)
                        .foregroundStyle(dictation.isRunning ? Palette.levelText("r") : Palette.tintText)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel(dictation.isRunning ? "Stop dictation" : "Dictate a message")
                Button { send(input) } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.title)
                        .foregroundStyle(canSend ? Palette.tint : Palette.track)
                        .frame(width: 44, height: 44)
                }
                .disabled(!canSend)
                .accessibilityLabel("Send")
            }
            .floatingGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: true) {
                $0.background(Palette.sunken, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Palette.background)
    }

    private func toggleMic() {
        if dictation.isRunning { dictation.stop(); return }
        let base = input
        dictation.start { text in
            usedVoice = true
            input = (base.isEmpty ? "" : base + " ") + text
        }
    }

    // MARK: Actions

    private func update(_ id: String, _ change: (inout ChatMessage) -> Void) {
        guard let i = messages.firstIndex(where: { $0.id == id }) else { return }
        change(&messages[i])
    }

    private func send(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending else { return }
        dictation.stop()
        if useClaude && !Consent.isCurrent(.aiCoach) { input = text; showConsent = true; return }   // B106: ask before the first message to Claude
        let voice = usedVoice
        input = ""; usedVoice = false; followup = nil; offerQuick = false
        messages.append(ChatMessage(id: "local-\(UUID().uuidString)", role: .athlete, text: text))
        guard useClaude else {
            Task {
                await FeedbackStore.shared.saveNote(text, date: request.context.date, store: store)
                messages.append(ChatMessage(id: "note-\(UUID().uuidString)", role: .note,
                                            text: "Saved as a note for your coach. Switch on Coach chat in Settings to get replies."))
            }
            return
        }
        sending = true
        Task {
            do {
                let r = try await CoachChatClient.send(text, context: request.context, voice: voice)
                messages.append(ChatMessage(id: r.msgId, role: .coach, text: r.reply, proposals: r.proposals))
                followup = r.followup
            } catch {
                let err = (error as? CoachChatError) ?? .unavailable
                if err == .consentRequired { showConsent = true }
                await FeedbackStore.shared.saveNote(text, date: request.context.date, store: store)
                messages.append(ChatMessage(id: "note-\(UUID().uuidString)", role: .note,
                                            text: "\(err.friendly) Your message is saved as a note for your coach."))
                offerQuick = true
            }
            sending = false
        }
    }

    private func apply(_ p: ChatProposal, in m: ChatMessage) {
        let key = m.id + p.id
        applying.insert(key)
        Task {
            do {
                let note = try await CoachChatClient.apply(msgId: m.id, proposalIds: [p.id])
                update(m.id) { $0.applied.insert(p.id); $0.engineNote = note }
                await store.refresh()
            } catch {
                let err = (error as? CoachChatError) ?? .unavailable
                messages.append(ChatMessage(id: "note-\(UUID().uuidString)", role: .note, text: "Could not apply that. \(err.friendly)"))
                offerQuick = true
            }
            applying.remove(key)
        }
    }

    private func clear() {
        Task {
            try? await CoachChatClient.clearHistory()
            messages = []; followup = nil; offerQuick = false
        }
    }
}

// MARK: Settings

struct CoachChatSettingsSection: View {
    @AppStorage(CoachChatSettings.key) private var useClaude = false
    /// Owned by the page that holds the Form: a .sheet attached inside a Form section, on a page pushed inside the Settings sheet,
    /// dismissed the whole Settings sheet instead of presenting (the toggle could not be switched on). See `coachChatConsentSheet`.
    @Binding var showConsent: Bool

    /// Switching on asks for consent first (B106); switching off records the withdrawal.
    private var toggle: Binding<Bool> {
        Binding(get: { useClaude }, set: { on in
            if on {
                if Consent.isCurrent(.aiCoach) { useClaude = true } else { showConsent = true }
            } else {
                useClaude = false
                Task { await ConsentClient.record(.aiCoach, granted: false) }
            }
        })
    }

    var body: some View {
        Section {
            Toggle("Coach chat uses Claude (Anthropic)", isOn: toggle)
            Button { showConsent = true } label: { Label("What is shared with Claude", systemImage: "info.circle") }
        } header: {
            Text("Coach chat")
        } footer: {
            Text("Your message and a short training summary are sent to Anthropic to write the reply. No GPS, no names." +
                 (useClaude ? "" : " Off: the message bar still works and saves your text as a note."))
        }
    }
}

extension View {
    /// The AI consent sheet for Settings › Coach, attached to the page (not to the Form section).
    func coachChatConsentSheet(isPresented: Binding<Bool>) -> some View {
        modifier(CoachChatConsentSheet(isPresented: isPresented))
    }
}

private struct CoachChatConsentSheet: ViewModifier {
    @AppStorage(CoachChatSettings.key) private var useClaude = false
    @Binding var isPresented: Bool
    func body(content: Content) -> some View {
        content.sheet(isPresented: $isPresented) {
            AIConsentSheet(info: Consent.isCurrent(.aiCoach) && useClaude) { agreed in
                isPresented = false
                if agreed { useClaude = true }
            }
        }
    }
}
