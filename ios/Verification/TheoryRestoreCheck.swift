import Foundation

/// Reads an existing labelled synthetic API session. No generation or defaults.
@main
struct TheoryRestoreCheck {
    static func main() async throws {
        guard CommandLine.arguments.count == 2,
              CommandLine.arguments[1].hasPrefix("grounding-") else {
            throw APIError.message("Pass the parent-created grounding-* synthetic session ID.")
        }
        let sessionID = CommandLine.arguments[1]
        let endpoint = try APIClient.endpoint("http://localhost:8000")
        let initialClient = APIClient(baseURL: endpoint)
        let health = try await initialClient.health()
        guard let initial = try await initialClient.history(sessionID: sessionID),
              let answer = initial.messages.last, let evidence = answer.toolEvidence, !evidence.isEmpty else {
            throw APIError.message("The synthetic session needs an accepted answer with evidence.")
        }
        // A new client/read models native reopening without writing private state.
        let reopened = try await APIClient(baseURL: endpoint).history(sessionID: sessionID)
        precondition(reopened?.messages.count == initial.messages.count)
        precondition(reopened?.messages.last?.content == answer.content)
        precondition(reopened?.messages.last?.toolEvidence == evidence)
        precondition(reopened?.messages.last?.sources?.map(\.id) == answer.sources?.map(\.id))
        let record: [String: Any] = [
            "date": "2026-10-08", "session_id": sessionID,
            "runtime": health.codeFingerprint ?? "unknown", "run_label": health.runLabel ?? "unknown",
            "message_count": initial.messages.count, "reply": answer.content,
            "evidence_ids": evidence.map(\.id), "evidence_display": evidence.map(\.display),
            "evidence_statuses": evidence.map { $0.status.rawValue },
            "stored_values_identical": true, "sources_identical": true,
            "verification": "Actual native Codable/APIClient with two independent API reads on macOS; visible Simulator reopening is a separate check.",
        ]
        let artifact = try JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys])
        print(String(decoding: artifact, as: UTF8.self))
    }
}
