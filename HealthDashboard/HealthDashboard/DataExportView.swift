import SwiftUI

// MARK: - Data export (B50): Settings → "Export my data"
//
// POST `export` starts a job on the server, GET `export/<id>?status=1` is polled until it is done, then GET `export/<id>` downloads
// the ZIP (README, CSV / JSON files and the original uploads). Same base address and X-Upload-Token as the other app calls.
// The server allows 2 exports a day and keeps each ZIP for 7 days.

@MainActor
final class DataExportModel: ObservableObject {
    enum Phase: Equatable { case idle, working(String), ready(URL), failed(String) }
    @Published var phase: Phase = .idle

    private func request(_ method: String, _ path: String, query: String = "") throws -> URLRequest {
        guard let base = DataStore.effectiveBaseURL,
              let url = URL(string: base + path + (query.isEmpty ? "" : "?" + query)) else { throw URLError(.badURL) }
        var r = URLRequest(url: url, timeoutInterval: 60)
        r.httpMethod = method
        r.setValue(AppConfig.uploadToken, forHTTPHeaderField: "X-Upload-Token")
        return r
    }

    private func json(_ r: URLRequest) async throws -> (Int, [String: Any]) {
        let (data, resp) = try await URLSession.shared.data(for: r)
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        return ((resp as? HTTPURLResponse)?.statusCode ?? 0, obj)
    }

    func start() async {
        guard !isWorking else { return }
        phase = .working("Starting…")
        do {
            let (code, obj) = try await json(try request("POST", "export"))
            if code == 429 { phase = .failed("You can export twice a day. Try again tomorrow."); return }
            guard (obj["ok"] as? Bool) == true, let id = obj["id"] as? String else { phase = .failed("The export could not be started."); return }
            try await wait(id)
        } catch { phase = .failed("You seem to be offline, or the server did not answer.") }
    }

    private func wait(_ id: String) async throws {
        for _ in 0..<900 {                                           // about 30 minutes
            let (_, obj) = try await json(try request("GET", "export/\(id)", query: "status=1"))
            switch obj["status"] as? String {
            case "done":
                phase = .working("Downloading…")
                phase = try await download(id)
                return
            case "failed", "expired": phase = .failed("The export failed. Please try again."); return
            default:
                let p = obj["progress"] as? [String: Any]
                let done = p?["files_done"] as? Int ?? 0, total = p?["files_total"] as? Int ?? 0
                phase = .working(total > 0 ? "Packing your files (\(done) of \(total))…" : "Collecting your data…")
            }
            try await Task.sleep(nanoseconds: 2_000_000_000)
        }
        phase = .failed("The export is taking long. Check back in a while and try again.")
    }

    private func download(_ id: String) async throws -> Phase {
        let (tmp, resp) = try await URLSession.shared.download(for: try request("GET", "export/\(id)"))
        guard (resp as? HTTPURLResponse)?.statusCode == 200 else { return .failed("The download failed. Please try again.") }
        let day = ISO8601DateFormatter().string(from: Date()).prefix(10)
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent("pacivo-export-\(day).zip")
        try? FileManager.default.removeItem(at: dest)
        try FileManager.default.moveItem(at: tmp, to: dest)
        return .ready(dest)
    }

    var isWorking: Bool { if case .working = phase { return true } else { return false } }
}

struct DataExportSettingsSection: View {
    @StateObject private var model = DataExportModel()
    @EnvironmentObject private var store: DataStore

    var body: some View {
        Section {
            Button {
                Task { await model.start() }
            } label: {
                HStack {
                    Label("Export my data", systemImage: "square.and.arrow.up")
                    Spacer()
                    if model.isWorking { ProgressView() }
                }
            }
            .disabled(model.isWorking || store.baseURL.isEmpty)
            switch model.phase {
            case .working(let t): Text(t).font(.footnote).foregroundColor(.secondary)
            case .ready(let url):
                ShareLink(item: url, preview: SharePreview(url.lastPathComponent)) {
                    Label("Share or save the ZIP", systemImage: "doc.zipper")
                }
            case .failed(let t): Text(t).font(.footnote).foregroundColor(Palette.level("r"))
            case .idle: EmptyView()
            }
        } header: {
            Text("Your data")
        } footer: {
            FooterNote(short: "One ZIP with all your data. Export first if you plan to delete your account: deleting removes everything for good.",
                       more: "It holds your activities, health days, coach notes, settings and the original files you uploaded (CSV and JSON, no passwords or keys). It stays on the server for 7 days; two exports a day.")
        }
    }
}
