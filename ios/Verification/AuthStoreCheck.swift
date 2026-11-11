import Foundation

actor FixtureVault: CredentialVault {
    var credentials: [String: NativeCredential] = [:]
    func load(endpoint: String, userID: String) -> NativeCredential? { credentials[endpoint + "|" + userID] }
    func save(_ credential: NativeCredential) { credentials[credential.endpoint + "|" + credential.user.id] = credential }
    func remove(endpoint: String, userID: String) { credentials.removeValue(forKey: endpoint + "|" + userID) }
    func count() -> Int { credentials.count }
}

actor FixtureServer {
    let alice = AuthUser(id: "fixture-alice-id", username: "alice")
    let bob = AuthUser(id: "fixture-bob-id", username: "bob")
    var revoked: Set<String> = []
    var expired = false
    var streaming = false
    var owner: [String: String] = ["fixture-alice-session": "fixture-alice-id", "fixture-bob-session": "fixture-bob-id"]
    let fixtureHistory: StoredSession

    init() throws {
        fixtureHistory = try APIClient.decode(StoredSession.self, from: Data(#"{"profile":{"role":"producer","genres":[],"goals":[],"preferences":{}},"messages":[{"role":"assistant","content":"Accepted calculation with source [1]","sources":[{"title":"Fixture supporting page","url":"https://www.ableton.com/en/blog/live-12-4-is-out-now/","marker":"[1]","published_at":"2026-05-05","page_status":"fetched"}],"tool_evidence":[{"id":"duration-1","operation":"bar_duration","inputs":{"bars":6},"output":{"duration_seconds":10},"units":{"duration_seconds":"seconds"},"assumptions":["quarter-note BPM"],"supported_scope":"Fixed meter and tempo","tool_version":"fixture","status":"success","display":"10 seconds"}]}]}"#.utf8))
    }
    func response(_ user: AuthUser, token: Bool) -> AuthResponse {
        AuthResponse(user: user, expiresAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600)),
                     accessToken: token ? "fixture-token-" + user.id : nil, csrfToken: nil, tokenType: "bearer")
    }
    func login(_ username: String, _ password: String) throws -> AuthResponse {
        guard password == "fixture-password", ["alice", "bob"].contains(username.lowercased()) else { throw APIError.message("The username or password is incorrect.") }
        let user = username.lowercased() == "alice" ? alice : bob
        revoked.remove("fixture-token-" + user.id)
        return response(user, token: true)
    }
    func identity(_ token: String?) throws -> AuthResponse {
        guard let token, !expired, !revoked.contains(token) else { throw APIError.authentication("auth_expired") }
        guard token == "fixture-token-" + alice.id || token == "fixture-token-" + bob.id else { throw APIError.authentication("auth_required") }
        return response(token.hasSuffix(alice.id) ? alice : bob, token: false)
    }
    func logout(_ token: String?) { if let token { revoked.insert(token) } }
    func listing(_ token: String?, limit: Int, offset: Int) throws -> [OwnedConversation] {
        let user = try identity(token).user
        return owner.filter { $0.value == user.id }.keys.sorted().dropFirst(offset).prefix(limit).map {
            OwnedConversation(id: $0, role: "producer", createdAt: "2026-10-09T00:00:00Z", updatedAt: "2026-10-09T00:00:00Z", messageCount: 1)
        }
    }
    func history(_ token: String?, id: String) throws -> StoredSession? {
        let user = try identity(token).user
        return owner[id] == user.id ? fixtureHistory : nil
    }
    func setExpired(_ value: Bool) { expired = value }
    func setStreaming(_ value: Bool) { streaming = value }
    func isStreaming() -> Bool { streaming }
}

struct FixtureAPI: LabAPI {
    let server: FixtureServer
    let token: String?
    func health() async throws -> Health { Health(status: "ok", provider: "fixture", model: nil, runLabel: nil, codeFingerprint: nil) }
    func login(username: String, password: String) async throws -> AuthResponse { try await server.login(username, password) }
    func identity() async throws -> AuthResponse { try await server.identity(token) }
    func logout() async throws { await server.logout(token) }
    func conversations(limit: Int, offset: Int) async throws -> [OwnedConversation] { try await server.listing(token, limit: limit, offset: offset) }
    func history(sessionID: String) async throws -> StoredSession? { try await server.history(token, id: sessionID) }
    func stream(sessionID: String, role: String, message: String, clientTurnID: String?, onEvent: @escaping @Sendable (StreamEvent) async -> Void) async throws -> ChatResponse {
        _ = try await identity()
        await server.setStreaming(true)
        let status = try APIClient.decode(StreamEvent.self, from: Data(#"{"type":"status","stage":"generating"}"#.utf8))
        await onEvent(status)
        let provisional = try APIClient.decode(StreamEvent.self, from: Data(#"{"type":"delta","text":"Fixture provisional"}"#.utf8))
        await onEvent(provisional)
        do { try await Task.sleep(nanoseconds: 60_000_000_000) }
        catch { await server.setStreaming(false); throw error }
        await server.setStreaming(false)
        throw APIError.authentication("auth_expired")
    }
}

@main
struct AuthStoreCheck {
    @MainActor
    static func main() async throws {
        let endpoint = try APIClient.endpoint(" HTTPS://EXAMPLE.COM:443/ ").absoluteString
        precondition(endpoint == "https://example.com")
        for unsafe in ["http://192.168.1.4:8000", "https://user:secret@example.com", "https://example.com?token=secret"] {
            do { _ = try APIClient.endpoint(unsafe); preconditionFailure("Unsafe endpoint accepted") } catch is APIError { }
        }
        let auth = try APIClient.decode(AuthResponse.self, from: Data(#"{"user":{"id":"fixture-alice-id","username":"alice"},"expires_at":"2026-10-09T00:00:00Z","access_token":null,"csrf_token":null,"token_type":"bearer"}"#.utf8))
        precondition(auth.user.id == "fixture-alice-id" && auth.accessToken == nil)
        for code in ["auth_expired", "auth_required"] {
            let event = try APIClient.decode(StreamEvent.self, from: Data("{\"type\":\"error\",\"code\":\"\(code)\"}".utf8))
            precondition(event.code == code)
        }
        let suite = "LyricLab.auth.fixture." + UUID().uuidString
        let preferences = UserDefaults(suiteName: suite)!
        defer { preferences.removePersistentDomain(forName: suite) }
        preferences.set("http://localhost:8000", forKey: "LyricLab.endpoint")
        preferences.set("fixture-alice-session", forKey: "LyricLab.account.session.http://localhost:8000.fixture-alice-id")
        // An old endpoint-only reference must never be used to restore private data.
        preferences.set("legacy-unowned", forKey: "LyricLab.session.http://localhost:8000")
        let vault = FixtureVault()
        let server = try FixtureServer()
        let store = ChatStore(preferences: preferences, vault: vault, clientFactory: { _, token in FixtureAPI(server: server, token: token) })
        store.draft = "Unsigned request"
        store.send()
        precondition(store.messages.isEmpty && !store.busy)
        await store.signIn(username: "alice", password: "wrong")
        precondition(!store.signedIn && store.messages.isEmpty && store.error?.contains("incorrect") == true)
        let count0 = await vault.count(); precondition(count0 == 0)
        await store.signIn(username: "ALICE", password: "fixture-password")
        precondition(store.account?.id == "fixture-alice-id" && store.messages.count == 1)
        precondition(store.messages[0].sources[0].publishedAt == "2026-05-05")
        precondition(store.messages[0].toolEvidence[0].output["duration_seconds"] == .number(10))
        precondition(store.conversations.map(\.id) == ["fixture-alice-session"])
        precondition(!preferences.dictionaryRepresentation().values.contains { String(describing: $0).contains("fixture-token") })
        let reopened = ChatStore(preferences: preferences, vault: vault, clientFactory: { _, token in FixtureAPI(server: server, token: token) })
        await reopened.connect()
        precondition(reopened.account == store.account && reopened.messages[0].sources == store.messages[0].sources)
        precondition(reopened.messages[0].toolEvidence == store.messages[0].toolEvidence)
        store.draft = "Buffered synthetic request"
        store.send()
        for _ in 0..<50 { if store.stage == "generating" { break }; await Task.yield() }
        precondition(store.busy)
        store.draft = "New unsent draft"
        store.stop()
        precondition(store.messages.count == 1 && store.draft == "New unsent draft" && !store.busy)
        store.send()
        for _ in 0..<50 { if store.stage == "generating" { break }; await Task.yield() }
        await store.signOut()
        precondition(!store.signedIn && store.messages.isEmpty && store.draft.isEmpty && store.conversations.isEmpty)
        precondition(store.quality == nil && store.role == .general && !store.busy)
        let count1 = await vault.count(); precondition(count1 == 0)
        precondition(preferences.string(forKey: "LyricLab.auth.identity.http://localhost:8000") == nil)
        do { _ = try await server.identity("fixture-token-fixture-alice-id"); preconditionFailure("Logout failed to revoke") } catch is APIError { }
        await store.signIn(username: "bob", password: "fixture-password")
        precondition(store.account?.id == "fixture-bob-id" && store.messages.isEmpty)
        precondition(store.conversations.map(\.id) == ["fixture-bob-session"])
        await store.openConversation("fixture-alice-session")
        precondition(store.messages.isEmpty && store.error?.contains("unavailable") == true)
        await store.openConversation("fixture-bob-session")
        precondition(store.messages.count == 1)
        await server.setExpired(true)
        store.draft = "Request after server expiry"
        store.send()
        for _ in 0..<100 { if !store.signedIn { break }; await Task.yield() }
        precondition(!store.signedIn && store.messages.isEmpty && store.draft.isEmpty)
        await server.setExpired(false)
        await store.signIn(username: "bob", password: "fixture-password")
        await store.openConversation("fixture-bob-session")
        await server.setExpired(true)
        await store.connect()
        precondition(!store.signedIn && store.messages.isEmpty && store.draft.isEmpty && store.conversations.isEmpty)
        let count2 = await vault.count(); precondition(count2 == 0)
        // Credentials from one endpoint cannot load under another endpoint.
        await vault.save(NativeCredential(endpoint: "https://api.example.com", user: auth.user, accessToken: "fixture-only", expiresAt: auth.expiresAt))
        let foreignCredential = await vault.load(endpoint: "http://localhost:8000", userID: auth.user.id); precondition(foreignCredential == nil)
        print("PASS: endpoint validation/normalization and optional native authentication decoding.")
        print("PASS: missing/invalid/expired/revoked authentication; safe private-state clearing.")
        print("PASS: account-scoped listings/restoration and unchanged sources/calculation evidence.")
        print("PASS: Stop preserves accepted evidence and a newer unsent draft; logout cancels and clears private UI.")
        print("PASS: credential scope separates endpoint and identity; no token in UserDefaults.")
        print("Fixture uses actual ChatStore with synthetic API and credential vault; it is not Keychain or physical-device proof.")
    }
}
