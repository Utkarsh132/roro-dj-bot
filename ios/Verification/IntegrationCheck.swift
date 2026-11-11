import Foundation

actor EventRecorder {
    var stages: [String] = []
    var visible = ""
    func record(_ event: StreamEvent) {
        if let stage = event.stage { stages.append(stage) }
        if let text = event.text { visible += text }
    }
    func snapshot() -> ([String], String) { (stages, visible) }
}

@main
struct IntegrationCheck {
    static func main() async throws {
        let valid = try APIClient.endpoint("http://localhost:8000")
        do {
            _ = try APIClient.endpoint("http://example.com:8000")
            fatalError("Remote plaintext HTTP must be rejected")
        } catch is APIError { }
        do {
            _ = try APIClient.endpoint("https://user:secret@example.com")
            fatalError("Credential URLs must be rejected")
        } catch is APIError { }
        let parsed = try APIClient.decode(StreamEvent.self, from: Data(#"{"type":"error","code":"response_constraint_failed","retry_count":1,"rule_ids":["words_per_title"],"message":"No turn saved"}"#.utf8))
        precondition(parsed.retryCount == 1 && parsed.ruleIds == ["words_per_title"])
        let client = APIClient(baseURL: valid)
        let health = try await client.health()
        let session = "ios-native-" + UUID().uuidString
        let recorder = EventRecorder()
        let prompt = "Explain the original Roland TR-808 sound generation using supplied knowledge. Cite the used source."
        let start = Date()
        let response = try await client.stream(sessionID: session, role: "musician", message: prompt) { event in
            await recorder.record(event)
        }
        let history = try await client.history(sessionID: session)
        let (stages, text) = await recorder.snapshot()
        precondition(text == response.reply)
        precondition(history?.messages.count == 2)
        precondition(history?.messages.last?.content == response.reply)
        precondition(history?.messages.last?.sources?.first?.url == response.sources.first?.url)
        precondition(!response.sources.isEmpty)
        let cancellationSession = "ios-cancel-" + UUID().uuidString
        let cancelledEvents = EventRecorder()
        let cancelledTask = Task {
            try await client.stream(sessionID: cancellationSession, role: "singer",
                message: "Draft exactly eight original lyric lines about a night train. Lyrics only.") { event in
                    await cancelledEvents.record(event)
                }
        }
        for _ in 0..<100 {
            let (progress, _) = await cancelledEvents.snapshot()
            if progress.contains("generating") { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        try await Task.sleep(nanoseconds: 100_000_000)
        cancelledTask.cancel()
        var cancellationObserved = false
        do { _ = try await cancelledTask.value }
        catch { cancellationObserved = true }
        try await Task.sleep(nanoseconds: 300_000_000)
        let cancelledHistory = try await client.history(sessionID: cancellationSession)
        precondition(cancellationObserved)
        precondition(cancelledHistory?.messages.isEmpty ?? true)
        let artifact: [String: Any] = ["date": "2026-10-07", "runtime": health.codeFingerprint ?? "unknown",
            "model": health.model ?? "unknown", "session_id": session, "message": prompt,
            "reply": response.reply, "sources": response.sources.map { ["title": $0.title, "url": $0.url ?? "", "marker": $0.marker ?? ""] },
            "status_stages": stages, "stream_matches_response": text == response.reply,
            "stored_messages": history?.messages.count ?? 0, "cancel_session_id": cancellationSession,
            "cancel_saved_messages": cancelledHistory?.messages.count ?? 0,
            "complete_seconds": Date().timeIntervalSince(start), "verification": "Real Swift APIClient on macOS, same transport used by native iOS client; not an iPhone UI test."]
        let data = try JSONSerialization.data(withJSONObject: artifact, options: [.prettyPrinted, .sortedKeys])
        print(String(decoding: data, as: UTF8.self))
    }
}
