import Foundation
import Security
import OSLog

/// Endpoint and stable server identity form the Keychain boundary. Neither a
/// preview conversation ID nor a saved UserDefaults reference authenticates.
struct NativeCredential: Codable, Sendable {
    let endpoint: String
    let user: AuthUser
    let accessToken: String
    let expiresAt: String
}

protocol CredentialVault: Sendable {
    func load(endpoint: String, userID: String) async throws -> NativeCredential?
    func save(_ credential: NativeCredential) async throws
    func remove(endpoint: String, userID: String) async throws
}

actor KeychainCredentialVault: CredentialVault {
    private let namespace: String
    private let logger = Logger(subsystem: "de.roromusic.LyricLab", category: "CredentialVault")
    init(namespace: String = "personal") { self.namespace = namespace }

    // Actor isolation keeps synchronous Security calls off the UI actor.
    private func query(endpoint: String, userID: String) -> [String: Any] {
        var values: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "de.roromusic.LyricLab.auth.v1.\(namespace).\(endpoint)",
            kSecAttrAccount as String: userID,
            kSecAttrSynchronizable as String: false,
        ]
        #if targetEnvironment(macCatalyst) || os(macOS)
        values[kSecUseDataProtectionKeychain as String] = true
        #endif
        return values
    }

    func load(endpoint: String, userID: String) throws -> NativeCredential? {
        var values = query(endpoint: endpoint, userID: userID)
        values[kSecReturnData as String] = true
        values[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(values as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            logFailure("load", status: status)
            throw VaultError.unavailable
        }
        let credential = try JSONDecoder().decode(NativeCredential.self, from: data)
        guard credential.endpoint == endpoint, credential.user.id == userID,
              !credential.accessToken.isEmpty else { throw VaultError.unavailable }
        return credential
    }

    func save(_ credential: NativeCredential) throws {
        let values = query(endpoint: credential.endpoint, userID: credential.user.id)
        let protected: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(credential),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemUpdate(values as CFDictionary, protected as CFDictionary)
        if status == errSecItemNotFound {
            var addition = values
            protected.forEach { addition[$0.key] = $0.value }
            let added = SecItemAdd(addition as CFDictionary, nil)
            guard added == errSecSuccess else { logFailure("add", status: added); throw VaultError.unavailable }
        } else if status != errSecSuccess { logFailure("update", status: status); throw VaultError.unavailable }
    }

    func remove(endpoint: String, userID: String) throws {
        let status = SecItemDelete(query(endpoint: endpoint, userID: userID) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            logFailure("remove", status: status)
            throw VaultError.unavailable
        }
    }

    private func logFailure(_ operation: String, status: OSStatus) {
        // Numeric OS status and fixed operation name only. No credential, user,
        // endpoint, query dictionary or private namespace enters diagnostics.
        logger.error("Keychain \(operation, privacy: .public) failed: \(status, privacy: .public)")
    }
}

enum VaultError: LocalizedError {
    case unavailable
    var errorDescription: String? { "Secure credential storage is unavailable. Unlock the device and try again." }
}
