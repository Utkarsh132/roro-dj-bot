import Foundation

actor AuthEventRecorder {
    var visible = ""
    var stages: [String] = []
    func receive(_ event: StreamEvent) {
        if let text = event.text { visible += text }
        if let stage = event.stage { stages.append(stage) }
    }
    func result() -> (String, [String]) { (visible, stages) }
}

@main
struct AuthTransportCheck {
    static func main() async throws {
        let endpoint = try APIClient.endpoint(CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "http://127.0.0.1:8874")
        let anonymous = APIClient(baseURL: endpoint)
        _ = try await anonymous.health()
        do { _ = try await anonymous.history(sessionID: "owned"); preconditionFailure("Missing credential accepted") }
        catch let error as APIError { precondition(error.isAuthenticationFailure) }
        do { _ = try await anonymous.login(username: "fixture", password: "wrong"); preconditionFailure("Invalid sign-in accepted") }
        catch let error as APIError { precondition(!error.isAuthenticationFailure) }
        let login = try await anonymous.login(username: "fixture", password: "synthetic-password")
        let api = APIClient(baseURL: endpoint, accessToken: login.accessToken)
        let identity = try await api.identity()
        precondition(identity.user == login.user && identity.accessToken == nil)
        let listing = try await api.conversations()
        precondition(listing.map(\.id) == ["owned"])
        let history = try await api.history(sessionID: "owned")
        precondition(history?.messages.last?.content == "Accepted only")
        let foreign = try await api.history(sessionID: "foreign")
        precondition(foreign == nil)
        let recorder = AuthEventRecorder()
        let reply = try await api.stream(sessionID: "owned", role: "producer", message: "accepted", clientTurnID: UUID().uuidString) { await recorder.receive($0) }
        let (visible, stages) = await recorder.result()
        precondition(visible == reply.reply && stages == ["validating"])
        for code in ["http-expired", "auth_expired", "auth_required"] {
            do { _ = try await api.stream(sessionID: "owned", role: "general", message: code) { _ in }; preconditionFailure("Expiry accepted") }
            catch let error as APIError { precondition(error.isAuthenticationFailure) }
        }
        for mode in ["truncated", "redirect"] {
            do { _ = try await api.stream(sessionID: "owned", role: "general", message: mode) { _ in }; preconditionFailure("Incomplete or redirected answer accepted") }
            catch let error as APIError { precondition(!error.isAuthenticationFailure) }
        }
        let cancellationEvents = AuthEventRecorder()
        let cancelled = Task {
            try await api.stream(sessionID: "owned", role: "general", message: "cancel") { await cancellationEvents.receive($0) }
        }
        for _ in 0..<100 {
            let (_, progress) = await cancellationEvents.result()
            if progress.contains("generating") { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        cancelled.cancel()
        do { _ = try await cancelled.value; preconditionFailure("Cancelled request completed") } catch { }
        struct Stats: Decodable { var redirectHits: Int }
        let (statsData, _) = try await URLSession.shared.data(from: endpoint.appendingPathComponent("fixture-stats"))
        let stats = try APIClient.decode(Stats.self, from: statsData)
        precondition(stats.redirectHits == 0)
        try await api.logout()
        do { _ = try await api.identity(); preconditionFailure("Revoked credential accepted") }
        catch let error as APIError { precondition(error.isAuthenticationFailure) }
        print("PASS: actual URLSession native sign-in/me/logout, bearer headers, cookie-free private transport and owned response decoding.")
        print("PASS: HTTP 401 and typed NDJSON auth_expired/auth_required; truncated response rejection and transport cancellation.")
        print("PASS: authenticated redirects are not followed; foreign history remains unavailable.")
        print("Loopback synthetic HTTP fixture only; not backend ownership, Keychain, Simulator UI or physical-device proof.")
    }
}
