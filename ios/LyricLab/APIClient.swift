import Foundation

protocol LabAPI: Sendable {
    func health() async throws -> Health
    func login(username: String, password: String) async throws -> AuthResponse
    func identity() async throws -> AuthResponse
    func logout() async throws
    func conversations(limit: Int, offset: Int) async throws -> [OwnedConversation]
    func history(sessionID: String) async throws -> StoredSession?
    func stream(sessionID: String, role: String, message: String, clientTurnID: String?,
                onEvent: @escaping @Sendable (StreamEvent) async -> Void) async throws -> ChatResponse
    func stream(sessionID: String, role: String, message: String, clientTurnID: String?, audioAnalysisID: String?,
                onEvent: @escaping @Sendable (StreamEvent) async -> Void) async throws -> ChatResponse
    func analyzeAudio(filename: String, data: Data) async throws -> AudioAnalysis
    func audioAnalysis(id: String) async throws -> AudioAnalysis
}

extension LabAPI {
    func stream(sessionID: String, role: String, message: String, clientTurnID: String?, audioAnalysisID: String?,
                onEvent: @escaping @Sendable (StreamEvent) async -> Void) async throws -> ChatResponse {
        guard audioAnalysisID == nil else { throw APIError.message("This API does not support owned audio evidence.") }
        return try await stream(sessionID: sessionID, role: role, message: message, clientTurnID: clientTurnID, onEvent: onEvent)
    }
    func analyzeAudio(filename: String, data: Data) async throws -> AudioAnalysis { throw APIError.message("Audio upload is unavailable for this API.") }
    func audioAnalysis(id: String) async throws -> AudioAnalysis { throw APIError.message("Audio evidence is unavailable for this API.") }
}

struct APIClient: LabAPI, Sendable {
    let baseURL: URL
    var accessToken: String? = nil

    static func endpoint(_ value: String) throws -> URL {
        let input = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var components = URLComponents(string: input), let scheme = components.scheme?.lowercased(),
              ["http", "https"].contains(scheme), let host = components.host,
              !host.isEmpty, components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              !input.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else {
            throw APIError.message("Enter a valid API URL without credentials, a query or a fragment.")
        }
        guard scheme == "https" || ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host.lowercased()) else {
            throw APIError.message("Use HTTPS for a remote API. HTTP is limited to this Mac’s local preview.")
        }
        components.scheme = scheme
        components.host = host.lowercased()
        if (scheme == "https" && components.port == 443) || (scheme == "http" && components.port == 80) { components.port = nil }
        while components.path.hasSuffix("/") { components.path.removeLast() }
        guard let url = components.url else { throw APIError.message("Enter a valid API URL.") }
        return url
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(type, from: data)
    }

    func health() async throws -> Health { try await get("health", authenticated: false) }

    func login(username: String, password: String) async throws -> AuthResponse {
        var request = URLRequest(url: url("api/v1/auth/login"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["username": username, "password": password, "client": "native"])
        let (data, response) = try await data(for: request)
        if (response as? HTTPURLResponse)?.statusCode == 401 {
            throw APIError.message("The username or password is incorrect.")
        }
        try check(response, data: data)
        return try Self.decode(AuthResponse.self, from: data)
    }

    func identity() async throws -> AuthResponse { try await get("api/v1/auth/me") }

    func logout() async throws {
        var request = try authorizedRequest("api/v1/auth/logout")
        request.httpMethod = "POST"
        let (data, response) = try await data(for: request)
        try check(response, data: data)
    }

    func conversations(limit: Int = 20, offset: Int = 0) async throws -> [OwnedConversation] {
        var request = try authorizedRequest("api/v1/sessions")
        var components = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "limit", value: String(min(max(limit, 1), 100))),
                                 URLQueryItem(name: "offset", value: String(max(offset, 0)))]
        request.url = components.url
        let (data, response) = try await data(for: request)
        try check(response, data: data)
        return try Self.decode(ConversationListing.self, from: data).sessions
    }

    func history(sessionID: String) async throws -> StoredSession? {
        let (data, response) = try await data(for: authorizedRequest("api/v1/sessions/\(sessionID)"))
        if (response as? HTTPURLResponse)?.statusCode == 404 { return nil }
        try check(response, data: data)
        return try Self.decode(StoredSession.self, from: data)
    }

    func stream(sessionID: String, role: String, message: String, clientTurnID: String? = nil,
                onEvent: @escaping @Sendable (StreamEvent) async -> Void) async throws -> ChatResponse {
        try await stream(sessionID: sessionID, role: role, message: message, clientTurnID: clientTurnID, audioAnalysisID: nil, onEvent: onEvent)
    }

    func stream(sessionID: String, role: String, message: String, clientTurnID: String?, audioAnalysisID: String?,
                onEvent: @escaping @Sendable (StreamEvent) async -> Void) async throws -> ChatResponse {
        var request = try authorizedRequest("api/v1/chat/stream")
        request.httpMethod = "POST"
        request.timeoutInterval = 240
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")
        var payload: [String: Any] = ["session_id": sessionID, "role": role, "message": message, "web": true]
        if let clientTurnID { payload["client_turn_id"] = clientTurnID }
        if let audioAnalysisID { payload["audio_analysis_id"] = audioAnalysisID }
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let transport = Self.transport()
        defer { transport.finishTasksAndInvalidate() }
        return try await withTaskCancellationHandler {
            let (bytes, response) = try await transport.bytes(for: request)
            if (response as? HTTPURLResponse)?.statusCode == 401 { throw APIError.authentication("auth_expired") }
            if let http = response as? HTTPURLResponse, [404, 410].contains(http.statusCode), audioAnalysisID != nil {
                throw APIError.audioUnavailable("This audio reference is unavailable or expired. Upload the clip again.")
            }
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                throw APIError.message("The API could not start the reply. Check the server and try again.")
            }
            for try await line in bytes.lines {
                try Task.checkCancellation()
                if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
                let event = try Self.decode(StreamEvent.self, from: Data(line.utf8))
                if event.type == "error" {
                    if ["auth_expired", "auth_required"].contains(event.code ?? "") { throw APIError.authentication(event.code!) }
                    throw APIError.message(event.message ?? "The reply could not be completed; no turn was saved.")
                }
                await onEvent(event)
                if event.type == "done", let response = event.response { return response }
            }
            throw APIError.message("The reply was interrupted before completion. No partial turn was saved.")
        } onCancel: { transport.invalidateAndCancel() }
    }

    func analyzeAudio(filename: String, data: Data) async throws -> AudioAnalysis {
        try Self.validateAudio(filename: filename, size: data.count)
        var request = try authorizedRequest("api/v1/audio/analyze")
        request.httpMethod = "POST"
        let boundary = "LyricLab-" + UUID().uuidString
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let safeName = filename.replacingOccurrences(of: "\\", with: "_").replacingOccurrences(of: "\"", with: "_")
            .replacingOccurrences(of: "\r", with: "_").replacingOccurrences(of: "\n", with: "_")
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\nContent-Type: application/octet-stream\r\n\r\n".utf8)
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        let transport = Self.transport()
        defer { transport.finishTasksAndInvalidate() }
        return try await withTaskCancellationHandler {
            let (data, response) = try await transport.upload(for: request, from: body)
            try Task.checkCancellation()
            try check(response, data: data)
            let analysis = try Self.decode(AudioAnalysis.self, from: data)
            guard let id = analysis.analysisId, UUID(uuidString: id) != nil, analysis.measurements != nil else {
                throw APIError.message("The API returned an older analysis. Update the API and upload again.")
            }
            return analysis
        } onCancel: { transport.invalidateAndCancel() }
    }

    func audioAnalysis(id: String) async throws -> AudioAnalysis {
        guard UUID(uuidString: id) != nil else { throw APIError.message("This audio reference is invalid. Upload the clip again.") }
        return try await get("api/v1/audio/analyses/\(id)")
    }

    static func validateAudio(filename: String, size: Int) throws {
        guard size > 0, size <= 10 * 1024 * 1024 else { throw APIError.message("Choose a nonempty audio file of 10 MiB or less.") }
        guard ["wav", "flac", "ogg", "mp3"].contains(URL(fileURLWithPath: filename).pathExtension.lowercased()) else {
            throw APIError.message("Analysis supports WAV, FLAC, OGG and decoder-supported MP3. Convert M4A or video to WAV first.")
        }
    }

    private func url(_ path: String) -> URL { baseURL.appendingPathComponent(path) }
    private func authorizedRequest(_ path: String) throws -> URLRequest {
        guard let token = accessToken, !token.isEmpty else { throw APIError.authentication("auth_required") }
        var request = URLRequest(url: url(path))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return request
    }
    private func get<T: Decodable>(_ path: String, authenticated: Bool = true) async throws -> T {
        let request = try authenticated ? authorizedRequest(path) : URLRequest(url: url(path))
        let (data, response) = try await data(for: request)
        try check(response, data: data)
        return try Self.decode(T.self, from: data)
    }
    private func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let transport = Self.transport()
        defer { transport.finishTasksAndInvalidate() }
        return try await transport.data(for: request)
    }
    private static func transport() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 240
        configuration.timeoutIntervalForResource = 300
        return URLSession(configuration: configuration, delegate: NoRedirectDelegate(), delegateQueue: nil)
    }
    private func check(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw APIError.message("The API returned an invalid response.") }
        if http.statusCode == 401 { throw APIError.authentication("auth_expired") }
        guard (200..<300).contains(http.statusCode) else {
            // Server response messages are safe contract values, never logs or traces.
            struct Failure: Decodable { var detail: String?; var message: String? }
            let failure = try? Self.decode(Failure.self, from: data)
            throw APIError.message(failure?.message ?? failure?.detail ?? "The request could not be completed. Try again.")
        }
    }
}

/// Keep bearer requests at their configured origin, including during redirects.
private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

enum APIError: LocalizedError {
    case message(String)
    case authentication(String)
    case audioUnavailable(String)
    var isAuthenticationFailure: Bool { if case .authentication = self { return true }; return false }
    var isAudioReferenceFailure: Bool { if case .audioUnavailable = self { return true }; return false }
    var errorDescription: String? {
        switch self {
        case let .message(text): text
        case let .audioUnavailable(text): text
        case .authentication: "Your sign-in has expired. Sign in again to continue."
        }
    }
}
