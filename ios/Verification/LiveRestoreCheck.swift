import Foundation

/// Two read-only APIClient reads of a parent-created synthetic live session.
/// Visible app reopening and browser source opening require separate UI proof.
@main
struct LiveRestoreCheck {
    static func main() async throws {
        guard CommandLine.arguments.count == 2,
              ["live-native-", "live-ui-"].contains(where: CommandLine.arguments[1].hasPrefix) else {
            throw APIError.message("Pass the parent-created live-native-* or live-ui-* synthetic session ID.")
        }
        let sessionID = CommandLine.arguments[1]
        let endpoint = try APIClient.endpoint("http://localhost:8000")
        let client = APIClient(baseURL: endpoint)
        let health = try await client.health()
        guard let initial = try await client.history(sessionID: sessionID),
              let answer = initial.messages.last, let sources = answer.sources, !sources.isEmpty else {
            throw APIError.message("The synthetic session needs an accepted answer with sources.")
        }
        let reopened = try await APIClient(baseURL: endpoint).history(sessionID: sessionID)
        precondition(reopened?.messages.count == initial.messages.count)
        precondition(reopened?.messages.last?.content == answer.content)
        precondition(reopened?.messages.last?.toolEvidence == answer.toolEvidence)
        precondition(reopened?.messages.last?.sources == sources)
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let sourceJSON = try JSONSerialization.jsonObject(with: encoder.encode(sources))
        let evidenceJSON = try JSONSerialization.jsonObject(with: encoder.encode(answer.toolEvidence ?? []))
        let record: [String: Any] = [
            "date": "2026-10-08", "session_id": sessionID,
            "runtime": health.codeFingerprint ?? "unknown", "run_label": health.runLabel ?? "unknown",
            "message_count": initial.messages.count, "reply": answer.content, "sources": sourceJSON,
            "tool_evidence": evidenceJSON, "stored_values_identical": true, "source_metadata_identical": true,
            "verification": "Actual native Codable/APIClient with two independent API reads on macOS; visible Simulator reopening and safe source browser opening are separate checks.",
        ]
        print(String(decoding: try JSONSerialization.data(withJSONObject: record, options: [.prettyPrinted, .sortedKeys]), as: UTF8.self))
    }
}
