import Foundation

/// Cuenta guardada en este iPhone para cambio rápido con Face ID (Persona, Empresa o Recaudador).
struct SavedAccount: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var accountType: String
    var displayName: String
    var subtitle: String
    var initials: String
    var refreshToken: String
    var deviceId: String
    var savedAt: Date

    var roleLabel: String {
        switch accountType {
        case "business": return "Empresa"
        case "collector": return "Recaudador"
        default: return "Persona"
        }
    }
}

/// Custodia de credenciales de sesión (con soporte multi-cuenta en este dispositivo).
/// - `accessToken`: **solo en memoria** (JWT de 15 min).
/// - `refreshToken`: Keychain `WhenUnlockedThisDeviceOnly` (30 días, rotativo).
/// - `deviceId`: Keychain (identifica la clave del Secure Enclave registrada en el backend).
/// - `savedAccounts`: Keychain JSON con todas las cuentas activas en este iPhone.
actor TokenStore {
    private static let savedAccountsKey = "neo.savedAccounts.v1"
    private let keychain: KeychainStore
    private(set) var accessToken: String?
    private(set) var accessTokenExpiry: Date?

    init(keychain: KeychainStore = KeychainStore()) {
        self.keychain = keychain
    }

    var refreshToken: String? {
        try? keychain.string(for: KeychainAccount.refreshToken)
    }

    var deviceId: String? {
        try? keychain.string(for: KeychainAccount.deviceId)
    }

    /// ¿El access token vence en menos de `margin` segundos?
    func accessTokenNeedsRefresh(margin: TimeInterval = 60) -> Bool {
        guard accessToken != nil, let accessTokenExpiry else { return true }
        return accessTokenExpiry.timeIntervalSinceNow < margin
    }

    func store(_ session: AuthSession) throws {
        accessToken = session.accessToken
        accessTokenExpiry = Date().addingTimeInterval(TimeInterval(session.expiresIn))
        try keychain.set(session.refreshToken, for: KeychainAccount.refreshToken)
        let role = session.user.accountType ?? "person"
        if role == "person" {
            try keychain.set(session.deviceId, for: KeychainAccount.deviceId)
        }
        upsertSavedAccount(from: session)
    }

    func savedAccounts() -> [SavedAccount] {
        guard let raw = try? keychain.string(for: Self.savedAccountsKey),
              let data = raw.data(using: .utf8),
              let decoded = try? JSONDecoder().decode([SavedAccount].self, from: data)
        else { return [] }
        return decoded.sorted { $0.savedAt > $1.savedAt }
    }

    func activateSavedAccount(_ account: SavedAccount) throws {
        accessToken = nil
        accessTokenExpiry = nil
        try keychain.set(account.refreshToken, for: KeychainAccount.refreshToken)
        if account.accountType == "person" {
            try keychain.set(account.deviceId, for: KeychainAccount.deviceId)
        }
    }

    func removeSavedAccount(id: String) {
        var list = savedAccounts()
        list.removeAll { $0.id == id }
        persistSavedAccounts(list)
    }

    private func upsertSavedAccount(from session: AuthSession) {
        let u = session.user
        let role = u.accountType ?? "person"
        let display = u.displayFullName.isEmpty ? u.email : u.displayFullName
        let subtitle = role == "person" ? u.formattedPhone : u.email
        let item = SavedAccount(
            id: u.id,
            accountType: role,
            displayName: display,
            subtitle: subtitle,
            initials: u.initials,
            refreshToken: session.refreshToken,
            deviceId: session.deviceId,
            savedAt: Date()
        )
        var list = savedAccounts().filter { $0.id != u.id }
        list.insert(item, at: 0)
        persistSavedAccounts(list)
    }

    private func persistSavedAccounts(_ list: [SavedAccount]) {
        if let data = try? JSONEncoder().encode(list),
           let json = String(data: data, encoding: .utf8) {
            try? keychain.set(json, for: Self.savedAccountsKey)
        }
    }

    /// Cierra sesión activa: borra tokens activos pero conserva `deviceId` y las demás cuentas guardadas.
    func clearSession() {
        accessToken = nil
        accessTokenExpiry = nil
        try? keychain.delete(KeychainAccount.refreshToken)
    }

    /// Olvida este dispositivo por completo (re-enrolamiento).
    func clearAll() {
        clearSession()
        try? keychain.delete(KeychainAccount.deviceId)
        try? keychain.delete(Self.savedAccountsKey)
    }
}
