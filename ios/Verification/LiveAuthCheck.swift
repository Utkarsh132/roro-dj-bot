import Foundation

/// Feed a protected, ephemeral JSON file via stdin. Never put credentials in
/// command-line arguments or include credentials/token data in the artifact.
private struct Inputs: Decodable {
    var apiURL: String
    var username: String
    var password: String
    var secondUsername: String?
    var secondPassword: String?
}

actor LiveAuthEvents {
    var text = ""
    var stages: [String] = []
    func receive(_ event: StreamEvent) {
        if let stage = event.stage { stages.append(stage) }
        if let delta = event.text { text += delta }
    }
    func snapshot() -> (String, [String]) { (text, stages) }
}

@main
struct LiveAuthCheck {
    static func main() async throws {
        let input = try JSONDecoder().decode(Inputs.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let endpoint = try APIClient.endpoint(input.apiURL)
        let publicAPI = APIClient(baseURL: endpoint)
        let login = try await publicAPI.login(username: input.username, password: input.password)
        guard let token = login.accessToken else { throw APIError.message("Native credential missing.") }
        let api = APIClient(baseURL: endpoint, accessToken: token)
        do {
            var artifact = try await verify(input, endpoint: endpoint, api: api, expected: login.user)
            try await api.logout()
            do { _ = try await api.identity(); preconditionFailure("Revoked credential accepted") }
            catch let error as APIError { precondition(error.isAuthenticationFailure) }
            artifact["logout_revoked"] = true
            print(String(decoding: try JSONSerialization.data(withJSONObject: artifact, options: [.prettyPrinted, .sortedKeys]), as: UTF8.self))
        } catch { try? await api.logout(); throw error }
    }

    private static func verify(_ input: Inputs, endpoint: URL, api: APIClient, expected: AuthUser) async throws -> [String: Any] {
        let identity = try await api.identity()
        precondition(identity.user == expected)
        let health = try await APIClient(baseURL: endpoint).health()
        let session = "beta-native-transport-20261009-" + String(UUID().uuidString.prefix(8)).lowercased()
        let turn = UUID().uuidString
        let prompt = "Give the notes of Eb minor and the duration of 6 bars of 3/4 at 108 quarter-note BPM."
        let recorder = LiveAuthEvents()
        let started = Date()
        let response = try await api.stream(sessionID: session, role: "producer", message: prompt, clientTurnID: turn) { await recorder.receive($0) }
        let firstSeconds = Date().timeIntervalSince(started)
        let history = try await api.history(sessionID: session)
        let replay = try await api.stream(sessionID: session, role: "producer", message: prompt, clientTurnID: turn) { _ in }
        let after = try await api.history(sessionID: session)
        let listing = try await api.conversations()
        let (visible, stages) = await recorder.snapshot()
        precondition(visible == response.reply && replay.reply == response.reply)
        precondition(history?.messages.count == 2 && after?.messages.count == 2)
        precondition(after?.messages.last?.sources == response.sources)
        precondition(after?.messages.last?.toolEvidence == response.toolEvidence)
        precondition((response.toolEvidence?.count ?? 0) == 2)
        precondition(listing.contains { $0.id == session })
        var secondDenied: Bool? = nil
        if let username = input.secondUsername, let password = input.secondPassword {
            let secondLogin = try await APIClient(baseURL: endpoint).login(username: username, password: password)
            guard let otherToken = secondLogin.accessToken, secondLogin.user.id != expected.id else { throw APIError.message("The second fixture requires a distinct account.") }
            let second = APIClient(baseURL: endpoint, accessToken: otherToken)
            do {
                let foreign = try await second.history(sessionID: session)
                let otherListing = try await second.conversations()
                precondition(foreign == nil && !otherListing.contains { $0.id == session })
                do {
                    _ = try await second.stream(sessionID: session, role: "producer", message: prompt, clientTurnID: turn) { _ in }
                    preconditionFailure("Foreign accepted-turn replay allowed")
                } catch is APIError { }
                secondDenied = true
                try await second.logout()
            } catch { try? await second.logout(); throw error }
        }
        let artifact: [String: Any] = [
            "date": "2026-10-09", "verification": "Actual Swift APIClient on macOS; authenticated shared backend transport, not Simulator/physical-device UI or Keychain proof",
            "runtime": health.codeFingerprint ?? "unknown", "run_label": health.runLabel ?? "unknown", "model": health.model ?? "unknown",
            "session_id": session, "client_turn_id": turn, "request": prompt, "reply": response.reply,
            "same_server_identity": true, "stream_matches_accepted": visible == response.reply,
            "replay_matches_accepted": replay.reply == response.reply, "stored_message_count": after?.messages.count ?? -1,
            "full_source_metadata_matches": after?.messages.last?.sources == response.sources,
            "full_calculation_metadata_matches": after?.messages.last?.toolEvidence == response.toolEvidence,
            "owned_listing_contains_session": true, "second_account_denied": NSNull(),
            "status_stages": stages, "completion_seconds": firstSeconds,
        ]
        var safeArtifact = artifact
        if let secondDenied { safeArtifact["second_account_denied"] = secondDenied }
        return safeArtifact
    }
}
