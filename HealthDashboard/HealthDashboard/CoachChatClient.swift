import Foundation

// MARK: - Coach chat (B75): networking
//
// Talks to the Worker endpoints `app/coach_chat` (POST, GET, DELETE) and `app/coach_chat/apply`, using the same base address
// and credentials (APIAccess: Bearer session, Debug legacy upload token) as feedback.php (see HealthSync.post). Contract: docs of the Worker side, `coach_chat_contract.md`.
// Nothing here changes the plan: proposals are applied only when the athlete taps "Apply".

enum CoachChatSettings {
    /// "Coach chat uses Claude (Anthropic)". Off for new users until they agree.
    static let key = "coachChatClaude"
    static var isOn: Bool { UserDefaults.standard.bool(forKey: key) }
}

/// Read state of the weekly review, kept on this device only.
enum CoachReviewRead {
    private static let key = "coachReviewReadId"
    static var lastRead: String? { UserDefaults.standard.string(forKey: key) }
    static func markRead(_ id: String) { UserDefaults.standard.set(id, forKey: key) }
}

enum CoachChatError: Error, Equatable {
    case off, limit, unavailable, offline, consentRequired

    /// A friendly line for the athlete.
    var friendly: String {
        switch self {
        case .off: return "Coach chat is switched off right now."
        case .limit: return "That is all the coach can answer for today."
        case .unavailable: return "The coach can't answer right now."
        case .offline: return "You seem to be offline."
        case .consentRequired: return "Please agree to sharing with Claude first."
        }
    }
}

/// Where the message was written: Coach tab (today) or Plan tab (a week).
struct CoachChatContext: Equatable {
    var tab: String            // "coach" | "plan"
    var week: String? = nil    // Monday, yyyy-MM-dd
    var date: String? = nil    // yyyy-MM-dd

    var json: [String: Any] {
        var d: [String: Any] = ["tab": tab]
        if let week { d["week"] = week }
        if let date { d["date"] = date }
        return d
    }
}

/// What opens the conversation sheet: the context, optional prefilled text, and whether to start dictation at once.
struct CoachChatRequest: Identifiable {
    let id = UUID()
    var context: CoachChatContext
    var prefill: String = ""
    var voice = false
}

struct ChatProposal: Decodable, Identifiable, Hashable {
    let id: String
    let label: String
    var detail: String? = nil
}

/// Weekly review (B21): history rows with `kind: "review"`.
struct ChatReview: Equatable {
    var headline: String
    var wentWell: [String] = []
    var watch: [String] = []
    var nextWeek: [String] = []
}

struct ChatMessage: Identifiable, Equatable {
    enum Role { case athlete, coach, note }
    var id: String
    var role: Role
    var text: String
    var proposals: [ChatProposal] = []
    var applied: Set<String> = []
    var dismissed: Set<String> = []
    var engineNote: String? = nil
    var review: ChatReview? = nil
}

struct ChatReply {
    let msgId: String
    let reply: String
    let proposals: [ChatProposal]
    let followup: String?
}

@MainActor
enum CoachChatClient {
    private static func make(_ method: String, _ path: String, query: String = "", body: [String: Any]?, timeout: TimeInterval) throws -> URLRequest {
        guard let base = DataStore.effectiveBaseURL else { throw CoachChatError.unavailable }
        guard let url = URL(string: base + path + (query.isEmpty ? "" : "?" + query)) else { throw CoachChatError.unavailable }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        APIAccess.authorize(&request)
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }

    /// Sends the request and returns the JSON object when `ok` is true; maps `{ok:false,error}` and network failures to `CoachChatError`.
    private static func call(_ request: URLRequest) async throws -> [String: Any] {
        let data: Data, response: URLResponse
        do { (data, response) = try await URLSession.shared.data(for: request) }
        catch { throw CoachChatError.offline }
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if (response as? HTTPURLResponse)?.statusCode == 428 { throw CoachChatError.consentRequired }   // B106: no recorded consent on the server
        if let obj, (obj["ok"] as? Bool) == true { return obj }
        switch obj?["error"] as? String {
        case "chat_off": throw CoachChatError.off
        case "limit": throw CoachChatError.limit
        default:
            _ = response
            throw CoachChatError.unavailable
        }
    }

    private static func proposals(_ any: Any?) -> [ChatProposal] {
        guard let list = any as? [[String: Any]] else { return [] }
        return list.compactMap { p in
            guard let id = p["id"] as? String, let label = p["label"] as? String else { return nil }
            return ChatProposal(id: id, label: label, detail: p["detail"] as? String)
        }
    }

    static func send(_ message: String, context: CoachChatContext, voice: Bool) async throws -> ChatReply {
        let body: [String: Any] = ["message": String(message.prefix(1000)), "context": context.json,
                                   "client_now": ISO8601DateFormatter().string(from: Date()), "voice": voice]
        let obj = try await call(try make("POST", "coach_chat", body: body, timeout: 45))
        guard let id = obj["msg_id"] as? String, let reply = obj["reply"] as? String else { throw CoachChatError.unavailable }
        let follow = (obj["followup"] as? String).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        return ChatReply(msgId: id, reply: reply, proposals: proposals(obj["proposals"]), followup: follow)
    }

    static func history(limit: Int = 30) async throws -> [ChatMessage] {
        let obj = try await call(try make("GET", "coach_chat", query: "limit=\(limit)", body: nil, timeout: 20))
        let list = (obj["messages"] as? [[String: Any]]) ?? []
        return list.compactMap { m in
            guard let id = m["msg_id"] as? String, let text = m["text"] as? String else { return nil }
            let role: ChatMessage.Role = (m["role"] as? String) == "athlete" ? .athlete : .coach
            var msg = ChatMessage(id: id, role: role, text: text, proposals: proposals(m["proposals"]),
                                  applied: Set((m["applied"] as? [String]) ?? []))
            if (m["kind"] as? String) == "review", let r = m["review"] as? [String: Any], let h = r["headline"] as? String {
                msg.review = ChatReview(headline: h, wentWell: (r["what_went_well"] as? [String]) ?? [],
                                        watch: (r["watch"] as? [String]) ?? [], nextWeek: (r["next_week"] as? [String]) ?? [])
            }
            return msg
        }
    }

    /// Id of the newest review in the history (nil when none, chat off or offline).
    static func latestReviewId() async -> String? {
        guard CoachChatSettings.isOn, let h = try? await history(limit: 30) else { return nil }
        return h.last(where: { $0.review != nil })?.id
    }

    /// Applies confirmed proposals on the server; returns the engine's adjustment note (nil when none).
    static func apply(msgId: String, proposalIds: [String]) async throws -> String? {
        let body: [String: Any] = ["msg_id": msgId, "proposal_ids": proposalIds]
        let obj = try await call(try make("POST", "coach_chat/apply", body: body, timeout: 30))
        return (obj["note"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    static func clearHistory() async throws {
        _ = try await call(try make("DELETE", "coach_chat", body: nil, timeout: 20))
    }
}
