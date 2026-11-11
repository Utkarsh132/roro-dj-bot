import Foundation

actor LiveEventRecorder {
    let start = Date()
    var events: [[String: String]] = []
    var text = ""
    func record(_ event: StreamEvent) {
        events.append(["type":event.type,"stage":event.stage ?? "","elapsed_seconds":String(Date().timeIntervalSince(start))])
        if let delta = event.text { text += delta }
    }
    func snapshot() -> ([[String: String]],String) { (events,text) }
    func generating() -> Bool { events.contains { $0["stage"] == "generating" } }
}

@main
struct LiveIntegrationCheck {
    static func main() async throws {
        let client = APIClient(baseURL:try APIClient.endpoint("http://localhost:8000"))
        let health = try await client.health()
        let session = "live-native-transport-20261008"
        guard (try await client.history(sessionID:session)) == nil else {
            throw APIError.message("Synthetic session already exists; preserve its evidence and choose a new label.")
        }
        let prompt = "Search official Ableton Live 12.4 Link Audio announcement. Summarize the publisher's announcement under 130 words, cite its underlying page and give its verified publication date or say unverified."
        let key = UUID().uuidString
        let recorder = LiveEventRecorder()
        let answer = try await client.stream(sessionID:session,role:"producer",message:prompt,clientTurnID:key) {
            await recorder.record($0)
        }
        let (events,text) = await recorder.snapshot()
        precondition(text == answer.reply)
        let replay = try await client.stream(sessionID:session,role:"producer",message:prompt,clientTurnID:key) { _ in }
        precondition(replay.reply == answer.reply && replay.sources == answer.sources)
        precondition(replay.performance?["idempotency_replay"] == 1)
        let first = try await client.history(sessionID:session)
        precondition(first?.messages.count == 2 && first?.messages.last?.sources == answer.sources)
        let theoryPrompt = "Spell Eb minor and calculate 6 bars of 3/4 at 108 quarter-note BPM. Explain one arrangement use under 130 words."
        let theory = try await client.stream(sessionID:session,role:"musician",message:theoryPrompt,clientTurnID:UUID().uuidString) { _ in }
        precondition(theory.toolEvidence?.count == 2)
        precondition(theory.reply.contains("Eb, Gb, Bb") && theory.reply.contains("10 seconds"))
        let reopened = try await APIClient(baseURL:client.baseURL).history(sessionID:session)
        precondition(reopened?.messages.count == 4)
        precondition(reopened?.messages[1].sources == answer.sources)
        precondition(reopened?.messages.last?.toolEvidence == theory.toolEvidence)
        let cancelledEvents = LiveEventRecorder()
        let cancelPrompt = "Draft exactly eight original lyric lines about a night train. Lyrics only."
        let task = Task { try await client.stream(sessionID:session,role:"singer",message:cancelPrompt,clientTurnID:UUID().uuidString) { await cancelledEvents.record($0) } }
        for _ in 0..<150 {
            if await cancelledEvents.generating() { break }
            try await Task.sleep(nanoseconds:20_000_000)
        }
        task.cancel()
        var cancelled = false
        do { _ = try await task.value } catch { cancelled = true }
        try await Task.sleep(nanoseconds:300_000_000)
        let afterStop = try await client.history(sessionID:session)
        precondition(cancelled && afterStop?.messages.count == 4)
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        func object<T:Encodable>(_ value:T) throws -> Any { try JSONSerialization.jsonObject(with:encoder.encode(value)) }
        let record:[String:Any] = ["label":"live-native-real-transport-20261008", "date":"2026-10-08", "session_id":session,
            "run_label":health.runLabel ?? "", "code_fingerprint":health.codeFingerprint ?? "", "request":prompt,"client_turn_id":key,
            "answer":try object(answer),"statuses":events,"stream_matches_response":text == answer.reply,
            "accepted_key_replay_identical":true,"theory_request":theoryPrompt,"theory_answer":try object(theory),
            "restored_sources_identical":true,"restored_evidence_identical":true,"cancel_request":cancelPrompt,
            "cancel_progress":await cancelledEvents.snapshot().0,"messages_before_stop":4,"messages_after_stop":afterStop?.messages.count ?? -1,
            "verification":"Real shared Swift APIClient on macOS with current provider/model, replay, restoration and cancellation. This is transport evidence, not visible iOS UI or physical-phone proof."]
        print(String(decoding:try JSONSerialization.data(withJSONObject:record,options:[.prettyPrinted,.sortedKeys]),as:UTF8.self))
    }
}
