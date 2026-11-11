import Foundation
import Combine

@MainActor
final class ChatStore: ObservableObject {
    @Published var messages: [ChatMessage] = []
    @Published var draft = ""
    @Published var role = MusicRole.general
    @Published var busy = false
    @Published var loading = false
    @Published var stage = ""
    @Published var error: String?
    @Published var health: Health?
    @Published var endpointText: String
    @Published var quality: ResponseQuality?
    @Published private(set) var pendingAudio: AudioAnalysis?
    @Published private(set) var account: AuthUser?
    @Published private(set) var conversations: [OwnedConversation] = []
    @Published private(set) var hasMoreConversations = false
    @Published private(set) var expiresAt: String?
    @Published var theme = "dark" {
        didSet { preferences.set(theme, forKey: "LyricLab.theme") }
    }
    @Published var suggestions = ChatStore.defaultSuggestions

    private static let defaultSuggestions = ["Help me develop a lyric idea", "Troubleshoot kick and bass", "Plan a 60-minute DJ set"]
    private var client: any LabAPI
    private var sessionID = UUID().uuidString
    private var generation: Task<Void, Never>?
    private var expiration: Task<Void, Never>?
    private var runID: UUID?
    private var assistantID: UUID?
    private var userID: UUID?
    private var pendingText = ""
    private var connectedEndpoint: String
    private let preferences: UserDefaults
    private let vault: any CredentialVault
    private let clientFactory: @Sendable (URL, String?) -> any LabAPI
    private let previewID: String?
    private var credential: NativeCredential?
    private var authOperation = UUID()

    init(preferences suppliedPreferences: UserDefaults? = nil, vault suppliedVault: (any CredentialVault)? = nil,
         clientFactory: @escaping @Sendable (URL, String?) -> any LabAPI = { APIClient(baseURL: $0, accessToken: $1) }) {
        let arguments = ProcessInfo.processInfo.arguments
        let index = arguments.firstIndex(of: "--preview-session")
        let candidate = index.flatMap { arguments.indices.contains($0 + 1) ? arguments[$0 + 1] : nil }
        previewID = candidate.flatMap { value -> String? in
            guard ["grounding-ui-", "grounding-native-", "live-ui-", "live-native-", "beta-ui-", "beta-native-"].contains(where: value.hasPrefix), value.count <= 100,
                  value.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_" )).contains($0) }) else { return nil }
            return value
        }
        if let suppliedPreferences { preferences = suppliedPreferences }
        else if let previewID {
            guard let isolated = UserDefaults(suiteName: "LyricLab.preview.\(previewID)") else { preconditionFailure("The synthetic preview requires isolated preferences.") }
            preferences = isolated
        } else { preferences = .standard }
        vault = suppliedVault ?? KeychainCredentialVault(namespace: previewID.map { "preview.\($0)" } ?? "personal")
        self.clientFactory = clientFactory
        theme = preferences.string(forKey: "LyricLab.theme") ?? "dark"
        let saved = preferences.string(forKey: "LyricLab.endpoint") ?? "http://localhost:8000"
        let endpoint = (try? APIClient.endpoint(saved)) ?? URL(string: "http://localhost:8000")!
        endpointText = endpoint.absoluteString
        connectedEndpoint = endpoint.absoluteString
        client = clientFactory(endpoint, nil)
        // Legacy endpoint-only session references remain untouched and inaccessible.
        // An authenticated identity is required before selecting any conversation.
    }

    var signedIn: Bool { account != nil }
    var statusText: String {
        switch stage {
        case "analyzing_audio": "Uploading and measuring audio…"
        case "preparing": "Preparing your request…"
        case "retrieving": "Finding and checking sources…"
        case "generating": "Developing the answer…"
        case "validating": "Checking your requirements…"
        case "correcting": "Refining the answer…"
        case "saving": "Saving the completed reply…"
        default: "Working…"
        }
    }
    private func identityKey(_ endpoint: String) -> String { "LyricLab.auth.identity.\(endpoint)" }
    private func sessionKey(_ user: AuthUser, endpoint: String) -> String { "LyricLab.account.session.\(endpoint).\(user.id)" }

    func connect() async {
        guard !busy, !loading else { return }
        loading = true
        let operation = UUID()
        authOperation = operation
        defer { if authOperation == operation { loading = false } }
        error = nil
        do {
            let endpoint = try APIClient.endpoint(endpointText)
            if connectedEndpoint != endpoint.absoluteString {
                clearPrivateState()
                health = nil
            }
            connectedEndpoint = endpoint.absoluteString
            endpointText = connectedEndpoint
            preferences.set(connectedEndpoint, forKey: "LyricLab.endpoint")
            let publicClient = clientFactory(endpoint, nil)
            health = try await publicClient.health()
            guard authOperation == operation else { return }
            let identity = preferences.string(forKey: identityKey(connectedEndpoint))
            var saved: NativeCredential?
            if let identity { saved = try await vault.load(endpoint: endpoint.absoluteString, userID: identity) }
            guard authOperation == operation else { return }
            guard let saved else {
                removeSessionReference(userID: identity, endpoint: connectedEndpoint)
                preferences.removeObject(forKey: identityKey(connectedEndpoint))
                clearPrivateState()
                client = publicClient
                return
            }
            let authenticated = clientFactory(endpoint, saved.accessToken)
            let verified = try await authenticated.identity()
            guard authOperation == operation else { return }
            guard verified.user.id == saved.user.id else { throw APIError.authentication("auth_required") }
            let updated = NativeCredential(endpoint: connectedEndpoint, user: verified.user, accessToken: saved.accessToken, expiresAt: verified.expiresAt)
            try await vault.save(updated)
            guard authOperation == operation else {
                try? await vault.remove(endpoint: updated.endpoint, userID: updated.user.id)
                return
            }
            activate(updated, client: authenticated)
            try await restoreConversation(operation: operation)
            try await refreshConversations(operation: operation)
        } catch {
            guard authOperation == operation else { return }
            if (error as? APIError)?.isAuthenticationFailure == true {
                await expireAuthentication()
            } else { self.error = error.localizedDescription }
        }
    }

    func signIn(username: String, password: String) async {
        guard !loading else { return }
        if signedIn { await signOut() }
        clearPrivateState()
        loading = true
        error = nil
        let operation = UUID()
        authOperation = operation
        var issuedClient: (any LabAPI)?
        defer { if authOperation == operation { loading = false } }
        do {
            let endpoint = try APIClient.endpoint(endpointText)
            connectedEndpoint = endpoint.absoluteString
            endpointText = connectedEndpoint
            preferences.set(connectedEndpoint, forKey: "LyricLab.endpoint")
            let publicClient = clientFactory(endpoint, nil)
            let login = try await publicClient.login(username: username.trimmingCharacters(in: .whitespacesAndNewlines), password: password)
            guard let token = login.accessToken, !token.isEmpty, login.tokenType == "bearer" else {
                throw APIError.message("The API did not provide a native sign-in credential.")
            }
            let authenticated = clientFactory(endpoint, token)
            issuedClient = authenticated
            guard authOperation == operation else { try? await authenticated.logout(); return }
            let verified = try await authenticated.identity()
            guard verified.user.id == login.user.id else { try? await authenticated.logout(); throw APIError.authentication("auth_required") }
            let saved = NativeCredential(endpoint: connectedEndpoint, user: verified.user, accessToken: token, expiresAt: verified.expiresAt)
            do { try await vault.save(saved) }
            catch { try? await authenticated.logout(); throw error }
            guard authOperation == operation else {
                try? await vault.remove(endpoint: saved.endpoint, userID: saved.user.id)
                try? await authenticated.logout()
                return
            }
            preferences.set(saved.user.id, forKey: identityKey(saved.endpoint))
            activate(saved, client: authenticated)
            issuedClient = nil
            try await restoreConversation(operation: operation)
            try await refreshConversations(operation: operation)
            health = try? await publicClient.health()
        } catch {
            if let issuedClient { try? await issuedClient.logout() }
            guard authOperation == operation else { return }
            if (error as? APIError)?.isAuthenticationFailure == true { await expireAuthentication() }
            else { self.error = error.localizedDescription }
        }
    }

    func signOut() async {
        let previous = credential
        let api = client
        authOperation = UUID()
        removeSessionReference()
        clearPrivateState()
        loading = false
        error = nil
        if let previous {
            preferences.removeObject(forKey: identityKey(previous.endpoint))
            do { try await vault.remove(endpoint: previous.endpoint, userID: previous.user.id) }
            catch { self.error = error.localizedDescription }
            do { try await api.logout() }
            catch {
                if (error as? APIError)?.isAuthenticationFailure != true {
                    self.error = "Signed out on this device. The API could not confirm revocation; the server credential will expire at its configured expiry."
                }
            }
        }
    }

    private func activate(_ saved: NativeCredential, client authenticated: any LabAPI) {
        credential = saved
        client = authenticated
        account = saved.user
        expiresAt = saved.expiresAt
        expiration?.cancel()
        if let date = Self.expiryDate(saved.expiresAt) {
            let interval = max(0, date.timeIntervalSinceNow)
            expiration = Task { [weak self] in
                do { try await Task.sleep(nanoseconds: UInt64(min(interval, 31_536_000) * 1_000_000_000)) }
                catch { return }
                guard let self, self.credential?.accessToken == saved.accessToken else { return }
                await self.expireAuthentication()
            }
        }
    }

    private static func expiryDate(_ value: String) -> Date? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = parser.date(from: value) { return date }
        parser.formatOptions = [.withInternetDateTime]
        return parser.date(from: value)
    }

    private func expireAuthentication() async {
        let previous = credential
        let endpoint = connectedEndpoint
        let storedID = previous?.user.id ?? preferences.string(forKey: identityKey(endpoint))
        authOperation = UUID()
        removeSessionReference(userID: storedID, endpoint: endpoint)
        clearPrivateState()
        loading = false
        preferences.removeObject(forKey: identityKey(endpoint))
        if let storedID { try? await vault.remove(endpoint: previous?.endpoint ?? endpoint, userID: storedID) }
        error = "Your sign-in has expired. Sign in again to continue."
    }

    private func removeSessionReference(userID: String? = nil, endpoint: String? = nil) {
        if let id = userID ?? account?.id {
            preferences.removeObject(forKey: "LyricLab.account.session.\(endpoint ?? connectedEndpoint).\(id)")
        }
    }
    private func clearPrivateState() {
        generation?.cancel()
        generation = nil
        expiration?.cancel()
        expiration = nil
        runID = nil
        assistantID = nil
        userID = nil
        pendingText = ""
        busy = false
        stage = ""
        messages = []
        draft = ""
        quality = nil
        pendingAudio = nil
        conversations = []
        hasMoreConversations = false
        suggestions = Self.defaultSuggestions
        role = .general
        account = nil
        expiresAt = nil
        credential = nil
        sessionID = UUID().uuidString
        client = clientFactory(URL(string: connectedEndpoint)!, nil)
    }

    private func restoreConversation(operation: UUID) async throws {
        guard let account else { return }
        let key = sessionKey(account, endpoint: connectedEndpoint)
        let candidate = preferences.string(forKey: key) ?? previewID
        if let candidate, let history = try await client.history(sessionID: candidate) {
            guard authOperation == operation else { return }
            sessionID = candidate
            apply(history)
        } else {
            guard authOperation == operation else { return }
            // Missing, foreign and unowned hints all become a fresh conversation.
            sessionID = UUID().uuidString
            messages = []
            quality = nil
        }
        preferences.set(sessionID, forKey: key)
    }
    private func apply(_ history: StoredSession) {
        pendingAudio = nil
        messages = history.messages.map { ChatMessage(role: $0.role, content: $0.content, sources: $0.sources ?? [], toolEvidence: $0.toolEvidence ?? [], audioEvidence: $0.audioEvidence ?? [], components: $0.components ?? []) }
        role = MusicRole(rawValue: history.profile.role) ?? .general
    }

    func refreshConversations(loadMore: Bool = false) async {
        guard signedIn, !loading else { return }
        loading = true
        let operation = authOperation
        defer { if authOperation == operation { loading = false } }
        do { try await refreshConversations(operation: operation, loadMore: loadMore) }
        catch {
            if (error as? APIError)?.isAuthenticationFailure == true { await expireAuthentication() }
            else if authOperation == operation { self.error = error.localizedDescription }
        }
    }
    private func refreshConversations(operation: UUID, loadMore: Bool = false) async throws {
        let records = try await client.conversations(limit: 20, offset: loadMore ? conversations.count : 0)
        guard authOperation == operation else { return }
        if loadMore { conversations.append(contentsOf: records.filter { record in !conversations.contains(where: { $0.id == record.id }) }) }
        else { conversations = records }
        hasMoreConversations = records.count == 20
    }

    func openConversation(_ id: String) async {
        guard signedIn, !loading else { return }
        stop()
        pendingAudio = nil
        draft = ""
        messages = []
        quality = nil
        error = nil
        loading = true
        let operation = authOperation
        defer { if authOperation == operation { loading = false } }
        do {
            guard let history = try await client.history(sessionID: id) else { throw APIError.message("This conversation is unavailable to this account.") }
            guard authOperation == operation, let account else { return }
            sessionID = id
            preferences.set(id, forKey: sessionKey(account, endpoint: connectedEndpoint))
            apply(history)
        } catch {
            if (error as? APIError)?.isAuthenticationFailure == true { await expireAuthentication() }
            else if authOperation == operation {
                resetConversation()
                self.error = error.localizedDescription
            }
        }
    }

    func send(_ preset: String? = nil) {
        var text = (preset ?? draft).trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty && pendingAudio != nil { text = "Explain the measured bass, treble and stereo evidence for this clip, with one reversible comparison." }
        guard signedIn, !busy, !loading, !text.isEmpty else { return }
        draft = ""
        error = nil
        quality = nil
        busy = true
        stage = "preparing"
        let token = UUID()
        runID = token
        pendingText = text
        let user = ChatMessage(role: "user", content: text)
        messages.append(user)
        userID = user.id
        let pending = UUID()
        assistantID = pending
        let api = client
        let session = sessionID
        let selectedRole = role.rawValue
        let audioAnalysisID = pendingAudio?.analysisId
        generation = Task { [weak self] in
            do {
                let response = try await api.stream(sessionID: session, role: selectedRole, message: text, clientTurnID: token.uuidString, audioAnalysisID: audioAnalysisID) { [weak self] event in
                    await self?.receive(event, runID: token, assistantID: pending)
                }
                guard let self, self.runID == token else { return }
                self.messages.removeAll { $0.id == pending }
                self.messages.append(ChatMessage(id: pending, role: "assistant", content: response.reply, sources: response.sources, toolEvidence: response.toolEvidence ?? [], audioEvidence: response.audioEvidence ?? [], components: response.components ?? []))
                self.pendingAudio = nil
                self.quality = response.quality
                self.suggestions = Array(response.suggestedActions.prefix(3))
                self.finish(token)
            } catch {
                guard let self, self.runID == token else { return }
                if (error as? APIError)?.isAuthenticationFailure == true {
                    await self.expireAuthentication()
                    return
                }
                if (error as? APIError)?.isAudioReferenceFailure == true { self.pendingAudio = nil }
                self.messages.removeAll { $0.id == pending || $0.id == user.id }
                if self.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { self.draft = text }
                if !Task.isCancelled { self.error = error.localizedDescription }
                self.finish(token)
            }
        }
    }

    private func receive(_ event: StreamEvent, runID token: UUID, assistantID pending: UUID) {
        guard runID == token, signedIn else { return }
        if event.type == "status" { stage = event.stage ?? "" }
        if event.type == "delta", let text = event.text {
            if let index = messages.firstIndex(where: { $0.id == pending }) { messages[index].content += text }
            else { messages.append(ChatMessage(id: pending, role: "assistant", content: text)) }
        }
    }

    func stop() {
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { draft = pendingText }
        pendingText = ""
        generation?.cancel()
        generation = nil
        messages.removeAll { $0.id == assistantID || $0.id == userID }
        runID = nil
        assistantID = nil
        userID = nil
        busy = false
        stage = ""
    }

    func newConversation() {
        guard signedIn, !busy, !loading else { return }
        resetConversation()
    }

    private func resetConversation() {
        guard let account else { return }
        sessionID = UUID().uuidString
        preferences.set(sessionID, forKey: sessionKey(account, endpoint: connectedEndpoint))
        messages = []
        draft = ""
        quality = nil
        pendingAudio = nil
        error = nil
    }

    func removeAudio() { guard !busy else { return }; pendingAudio = nil }

    func selectAudio(_ fileURL: URL) {
        guard signedIn, !busy, !loading else { return }
        pendingAudio = nil
        error = nil
        busy = true
        stage = "analyzing_audio"
        let token = UUID()
        runID = token
        let api = client
        let accessible = fileURL.startAccessingSecurityScopedResource()
        generation = Task { [weak self] in
            defer { if accessible { fileURL.stopAccessingSecurityScopedResource() } }
            do {
                try Task.checkCancellation()
                // Bound the read itself, including files that grow after size inspection.
                let handle = try FileHandle(forReadingFrom: fileURL)
                defer { try? handle.close() }
                let bytes = try handle.read(upToCount: 10 * 1024 * 1024 + 1) ?? Data()
                try APIClient.validateAudio(filename: fileURL.lastPathComponent, size: bytes.count)
                try Task.checkCancellation()
                let result = try await api.analyzeAudio(filename: fileURL.lastPathComponent, data: bytes)
                try Task.checkCancellation()
                guard let self, self.runID == token, self.signedIn else { return }
                self.pendingAudio = result
                self.finish(token)
            } catch {
                guard let self, self.runID == token else { return }
                if (error as? APIError)?.isAuthenticationFailure == true { await self.expireAuthentication(); return }
                self.pendingAudio = nil
                if !Task.isCancelled { self.error = error.localizedDescription }
                self.finish(token)
            }
        }
    }

    private func finish(_ token: UUID) {
        guard runID == token else { return }
        generation = nil
        runID = nil
        assistantID = nil
        userID = nil
        busy = false
        stage = ""
        pendingText = ""
    }
}
