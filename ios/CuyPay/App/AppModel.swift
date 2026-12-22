@preconcurrency import BackgroundTasks
import Foundation
import LocalAuthentication
import Observation
import SwiftUI
import UIKit

private final class BackgroundTaskCompletionGate: @unchecked Sendable {
    private let lock = NSLock()
    private var finished = false
    private let task: BGTask

    init(_ task: BGTask) {
        self.task = task
    }

    func complete(success: Bool) {
        lock.lock()
        let shouldComplete = !finished
        finished = true
        lock.unlock()
        if shouldComplete {
            task.setTaskCompleted(success: success)
        }
    }
}

/// Estado global: sesión, ruta raíz, dependencias y bloqueo de la app.
@Observable
@MainActor
final class AppModel {
    enum Route: Equatable {
        case launching
        case onboarding
        case login
        case main
    }

    nonisolated static let bgRefreshIdentifier = "com.cuypay.app.refresh"
    private static weak var sharedForBackgroundRefresh: AppModel?
    private static var didRegisterBackgroundTask = false

    // MARK: Dependencias
    let environment: AppEnvironment
    let api: any CuyPayAPI
    let deviceKeys: any DeviceSigning
    let kyc: KYCService
    let store: WalletStore

    // MARK: Estado
    var route: Route = .launching
    var user: User?
    var isAuthenticating = false
    /// ID de la cuenta guardada que está iniciando sesión (muestra indicador en esa fila sin apagar el resto).
    var authenticatingAccountId: String?
    var loginError: String?
    /// Cuenta guardada cuya sesión venció y requiere confirmar contraseña para volver a activar Face ID.
    var reauthAccount: SavedAccount?
    /// Señal reactiva que se incrementa al volver a primer plano, desbloquear o recibir una notificación push:
    /// cualquier vista activa (Personas, Recibir PIX/Perú, Empresas, Recaudadores) refresca al instante.
    var liveRefreshTrigger: Int = 0
    private var lastRegisteredPushKey: String?
    private var lastPushRegisteredAt: Date?
    private var lastPushAttemptAt: Date?
    private var isUploadingPushToken = false

    /// Ocultar montos (ojo tachado): se persiste con `@AppStorage(AppModel.hideAmountsKey)` en las vistas.
    nonisolated static let hideAmountsKey = "hideAmounts"
    nonisolated static let autoLockKey = "autoLockInterval"
    private static let rememberedPhoneKey = "neo.rememberedPhone"
    private static let rememberedFirstNameKey = "neo.rememberedFirstName"
    private static let rememberedInitialsKey = "neo.rememberedInitials"
    private static let rememberedUserIdKey = "neo.rememberedUserId"

    var rememberedPhone: String? {
        user?.phone ?? UserDefaults.standard.string(forKey: Self.rememberedPhoneKey)
    }

    var rememberedFirstName: String? {
        if let u = user, !u.hasPlaceholderName {
            return u.displayFullName.split(separator: " ").first.map(String.init)
        }
        return UserDefaults.standard.string(forKey: Self.rememberedFirstNameKey)
    }

    var rememberedInitials: String? {
        user?.initials ?? UserDefaults.standard.string(forKey: Self.rememberedInitialsKey)
    }

    var rememberedUserId: String? {
        user?.id ?? UserDefaults.standard.string(forKey: Self.rememberedUserIdKey)
    }

    var rememberedMaskedPhone: String? {
        guard let phone = rememberedPhone else { return nil }
        let digits = phone.filter(\.isASCIIDigit)
        if digits.count == 12, digits.hasPrefix("57") {
            let local = Array(digits.dropFirst(2))
            return "+57 \(String(local[0..<3])) ••• \(String(local[6..<10]))"
        }
        if phone.count > 7 {
            return "\(phone.prefix(4)) ••• \(phone.suffix(4))"
        }
        return phone
    }

    var didExplicitLogout = false

    func rememberProfileHint(_ u: User) {
        guard u.accountType == nil || u.accountType == "person" else { return }
        let defaults = UserDefaults.standard
        defaults.set(u.phone, forKey: Self.rememberedPhoneKey)
        defaults.set(u.id, forKey: Self.rememberedUserIdKey)
        defaults.set(u.initials, forKey: Self.rememberedInitialsKey)
        if !u.hasPlaceholderName, let first = u.displayFullName.split(separator: " ").first {
            defaults.set(String(first), forKey: Self.rememberedFirstNameKey)
        }
    }

    private func clearProfileHint() {
        let defaults = UserDefaults.standard
        defaults.removeObject(forKey: Self.rememberedPhoneKey)
        defaults.removeObject(forKey: Self.rememberedFirstNameKey)
        defaults.removeObject(forKey: Self.rememberedInitialsKey)
        defaults.removeObject(forKey: Self.rememberedUserIdKey)
    }

    // MARK: Bloqueo de la app
    /// Cubre el contenido cuando la app no está activa (multitarea / capturas del sistema).
    var isPrivacyCoverVisible = false
    /// Requiere Face ID para continuar (tras > `lockAfter` en segundo plano).
    var isLocked = false
    /// Reproduce la animación del candado (arco que gira) antes de quitar el bloqueo.
    var isUnlocking = false
    /// `true` mientras el diálogo de Face ID está abierto: el sistema pone la escena en `inactive`/`active`
    /// y eso NO debe re‑disparar el desbloqueo ni tapar la pantalla con la cubierta de privacidad.
    private var isBiometricPrompt = false
    private var backgroundedAt: Date?
    var autoLockSeconds: TimeInterval {
        guard UserDefaults.standard.object(forKey: Self.autoLockKey) != nil else { return 60 }
        let val = UserDefaults.standard.double(forKey: Self.autoLockKey)
        return [0, 60, 300, 900].contains(Int(val)) ? val : 60
    }

    private var sessionGeneration: Int = 0

    init(environment: AppEnvironment, api: any CuyPayAPI, deviceKeys: any DeviceSigning) {
        self.environment = environment
        self.api = api
        self.deviceKeys = deviceKeys
        self.kyc = KYCService(api: api, simulate: environment.isMock)
        let store = WalletStore(api: api)
        self.store = store
        store.onSessionExpired = { [weak self] in
            self?.handleSessionExpired()
        }
    }

    /// Vuelve atómicamente a `.login` si venció la sesión (`401` / `.notAuthenticated`).
    /// Usado por `WalletStore` (Persona) y directamente por `BusinessHomeView` y `CollectorHomeView`.
    func handleSessionExpired() {
        guard route == .main, !isLoggingOut else { return }
        sessionGeneration &+= 1
        store.reset()
        store.isRemotePushRegistered = false
        lastRegisteredPushKey = nil
        lastPushRegisteredAt = nil
        lastPushAttemptAt = nil
        withAnimation(.smooth) {
            route = .login
            user = nil
            isLocked = false
            isPrivacyCoverVisible = false
        }
    }

    /// Composición de dependencias según el entorno.
    static func live() -> AppModel {
        let environment = AppEnvironment.current
        let keys = SecureEnclaveKeyManager()
        let api: any CuyPayAPI
        if environment.isMock {
            api = MockAPIClient(signer: keys, startsVerified: true)
        } else {
            api = APIClient(baseURL: environment.baseURL, tokens: TokenStore(), deviceSigner: keys)
        }
        let model = AppModel(environment: environment, api: api, deviceKeys: keys)
        sharedForBackgroundRefresh = model
        DepositNotificationManager.shared.onTokenReceived = { [weak model] token in
            guard let model, model.user != nil else { return }
            Task {
                // Solo sube el token recibido al backend; NUNCA vuelve a invocar registerForRemoteNotifications().
                await model.uploadPushTokenIfNeeded(token, force: false)
            }
        }
        DepositNotificationManager.shared.onPushReceived = { [weak model] in
            guard let model else { return }
            Task {
                await model.triggerLiveRefreshFromPush()
            }
        }
        return model
    }

    /// Modelo para previews de SwiftUI: mock sin latencia, sesión iniciada.
    static func preview(route: Route = .main, kycStatus: KYCStatus = .approved) -> AppModel {
        let environment = AppEnvironment(apiMode: .mock, baseURL: URL(string: "http://localhost:8080/v1")!, name: "Preview")
        let api = MockAPIClient(latency: .zero, signer: nil, startsVerified: kycStatus == .approved)
        let model = AppModel(environment: environment, api: api, deviceKeys: SoftwareSigningKey())
        let previewUser = MockFixtures(now: Date()).user.with(kycStatus: kycStatus, tier: kycStatus == .approved ? .full : .basic)
        model.user = previewUser
        model.store.configureSession(userId: previewUser.id)
        model.route = route
        return model
    }

    var isKYCApproved: Bool { user?.kycStatus == .approved }

    // MARK: - Background Refresh (depósitos en segundo plano)

    static func registerBackgroundRefreshIfNeeded() {
        guard ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] != "1" else { return }
        guard !didRegisterBackgroundTask else { return }
        didRegisterBackgroundTask = true
        installBackgroundTaskHandler()
    }

    nonisolated private static func installBackgroundTaskHandler() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: bgRefreshIdentifier, using: nil) { task in
            let gate = BackgroundTaskCompletionGate(task)
            let work = Task { @MainActor in
                Self.scheduleBackgroundRefresh()
                if let model = Self.sharedForBackgroundRefresh, let user = model.user, model.route == .main {
                    await DepositNotificationManager.shared.syncDeliveredNotificationIds()
                    let isPerson = (user.accountType == nil || user.accountType == "person")
                    if isPerson {
                        await model.store.refreshLiveState(allowHaptic: false)
                    } else {
                        model.liveRefreshTrigger &+= 1
                    }
                }
                gate.complete(success: !Task.isCancelled)
            }
            task.expirationHandler = {
                work.cancel()
                gate.complete(success: false)
            }
        }
    }

    nonisolated static func scheduleBackgroundRefresh() {
        guard ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] != "1" else { return }
        let request = BGAppRefreshTaskRequest(identifier: bgRefreshIdentifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 5 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    // MARK: - Arranque

    func bootstrap() async {
        guard route == .launching else { return }
        await refreshSavedAccounts()
        let deviceId = await api.storedDeviceId()
        if !savedAccounts.isEmpty || (deviceId != nil && deviceKeys.hasKey()) {
            route = .login
        } else {
            route = .onboarding
        }
    }

    // MARK: - Login con Face ID (desafío firmado)

    func loginWithFaceID() async {
        guard !isAuthenticating else { return }
        isAuthenticating = true
        loginError = nil
        defer {
            isBiometricPrompt = false
            isAuthenticating = false
        }

        do {
            guard let deviceId = await api.storedDeviceId() else {
                route = .onboarding
                return
            }
            let challenge = try await api.challenge(deviceId: deviceId)
            isBiometricPrompt = true
            let signature: String
            do {
                signature = try await deviceKeys.sign(Data(challenge.nonce.utf8), reason: SignReason.login)
            } catch {
                isBiometricPrompt = false
                withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
                throw error
            }
            isBiometricPrompt = false
            withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
            let session = try await api.login(challengeId: challenge.challengeId, deviceId: deviceId, signature: signature)
            didAuthenticate(session.user)
        } catch DeviceKeyError.biometryCancelled {
            loginError = APIError.biometricCancelled.userMessage
        } catch DeviceKeyError.biometryFailed {
            loginError = APIError.biometricFailed.userMessage
        } catch let error as DeviceKeyError {
            loginError = error == .keyNotFound
                ? String(localized: "No encontramos la llave de este dispositivo. Regístralo de nuevo.")
                : APIError.deviceKeyUnavailable.userMessage
        } catch {
            loginError = error.userMessage
        }
    }

    enum PasswordLoginOutcome {
        case success
        case stepUp(LoginStepUp)
        case failed
    }

    func loginWithPassword(phone: String, password: String) async -> PasswordLoginOutcome {
        guard !isAuthenticating else { return .failed }
        isAuthenticating = true
        loginError = nil
        defer { isAuthenticating = false }

        do {
            let trimmedPhone = phone.trimmingCharacters(in: .whitespacesAndNewlines)
            var digits = trimmedPhone.filter(\.isASCIIDigit)
            if digits.count == 12 && digits.hasPrefix("57") {
                digits = String(digits.dropFirst(2))
            }
            let formattedPhone = trimmedPhone.hasPrefix("+") ? trimmedPhone : (digits.count == 10 ? "+57\(digits)" : trimmedPhone)
            let pubKey: String?
            if deviceKeys.hasKey(), let existing = try? deviceKeys.publicKeyBase64() {
                pubKey = existing
            } else {
                pubKey = try? await deviceKeys.createKey()
            }
            let result = try await api.loginWithPassword(
                phone: formattedPhone,
                password: password,
                deviceName: UIDevice.current.name,
                devicePublicKey: pubKey
            )
            switch result {
            case .session(let session):
                didAuthenticate(session.user)
                return .success
            case .stepUp(let stepUp):
                return .stepUp(stepUp)
            }
        } catch {
            loginError = error.userMessage
            return .failed
        }
    }

    /// Recuperar contraseña: devuelve el reto (códigos + rostro) o `nil` con `loginError`.
    func startPasswordReset(phone: String, newPassword: String) async -> LoginStepUp? {
        loginError = nil
        let trimmedPhone = phone.trimmingCharacters(in: .whitespacesAndNewlines)
        var digits = trimmedPhone.filter(\.isASCIIDigit)
        if digits.count == 12 && digits.hasPrefix("57") { digits = String(digits.dropFirst(2)) }
        let formattedPhone = trimmedPhone.hasPrefix("+") ? trimmedPhone : (digits.count == 10 ? "+57\(digits)" : trimmedPhone)
        let pubKey: String?
        if deviceKeys.hasKey(), let existing = try? deviceKeys.publicKeyBase64() {
            pubKey = existing
        } else {
            pubKey = try? await deviceKeys.createKey()
        }
        do {
            return try await api.forgotPassword(ForgotPasswordRequest(
                phone: formattedPhone,
                newPassword: newPassword,
                deviceName: UIDevice.current.name,
                devicePublicKey: pubKey
            ))
        } catch {
            loginError = error.userMessage
            return nil
        }
    }

    /// Validación facial con Sumsub; `refresh` entrega un token nuevo si el SDK lo pide.
    func runFaceCheck(token: String, refresh: @escaping @Sendable () async throws -> String) async throws -> Bool {
        try await KYCService.runFaceCheck(token: token, refresh: refresh, simulate: environment.isMock)
    }

    /// Obtiene una prueba facial de un solo uso para una acción sensible (cambiar contraseña, celular o correo).
    /// Devuelve `nil` si el usuario cancela.
    func obtainFaceProof(purpose: String) async throws -> String? {
        let session = try await api.startFaceCheck(purpose: purpose)
        guard let actionId = session.actionId else { throw APIError.decoding("actionId") }
        let api = self.api
        let finished = try await runFaceCheck(token: session.token) {
            try await api.faceCheckToken(actionId: actionId).token
        }
        guard finished else { return nil }
        // Sumsub puede tardar unos segundos en dar el resultado.
        for attempt in 0..<15 {
            do {
                return try await api.completeFaceCheck(actionId: actionId).faceProof
            } catch APIError.server(_, .facePending, _, _) where attempt < 14 {
                try? await Task.sleep(for: .seconds(2))
            }
        }
        return nil
    }

    /// Sube un token APNs ya obtenido al backend, con exclusión mutua (single-flight) y enfriamiento.
    /// Nunca vuelve a invocar `registerForRemoteNotifications()`, cortando cualquier ciclo de retroalimentación con iOS.
    func uploadPushTokenIfNeeded(_ token: String, force: Bool = false) async {
        guard let userId = user?.id, !token.isEmpty else { return }
        let key = "\(userId):\(token)"
        let recentlyRegistered = lastRegisteredPushKey == key
            && lastPushRegisteredAt.map { Date().timeIntervalSince($0) <= 300 } == true
        if !force && recentlyRegistered {
            store.isRemotePushRegistered = true
            return
        }
        // Evita tormentas concurrentes o reintentos en bucle si hubo un fallo reciente de red.
        if isUploadingPushToken { return }
        if !force, let lastAttempt = lastPushAttemptAt, Date().timeIntervalSince(lastAttempt) < 30 {
            return
        }
        isUploadingPushToken = true
        lastPushAttemptAt = Date()
        defer { isUploadingPushToken = false }
        do {
            try await api.registerPushToken(token, environment: DepositNotificationManager.apnsEnvironment)
            guard user?.id == userId else { return }
            lastRegisteredPushKey = key
            lastPushRegisteredAt = Date()
            store.isRemotePushRegistered = true
        } catch {
            // Se volverá a intentar tras el enfriamiento al volver a primer plano o al llegar un token nuevo.
        }
    }

    /// Garantiza que el token APNs de este iPhone quede registrado para el usuario actual (reintenta si falló antes o tras > 5 min).
    func ensurePushTokenRegistered(force: Bool = false) async {
        guard user?.id != nil else { return }
        if DepositNotificationManager.shared.apnsTokenHex == nil {
            await DepositNotificationManager.shared.requestAuthorizationAndRegister()
        }
        guard let token = DepositNotificationManager.shared.apnsTokenHex, !token.isEmpty else { return }
        await uploadPushTokenIfNeeded(token, force: force)
    }

    static func handleRemotePushRefresh() async {
        await sharedForBackgroundRefresh?.triggerLiveRefreshFromPush()
    }

    /// Llamado al recibir una notificación push (primer plano, tap o wake silencioso `content-available`).
    func triggerLiveRefreshFromPush() async {
        guard let currentUser = user, route == .main else { return }
        liveRefreshTrigger &+= 1
        let isPerson = (currentUser.accountType == nil || currentUser.accountType == "person")
        if isPerson {
            await store.refreshLiveState(allowHaptic: false)
        }
        await refreshUser()
    }

    /// Se llama tras login o registro exitoso.
    func didAuthenticate(_ user: User) {
        sessionGeneration &+= 1
        self.user = user
        self.didExplicitLogout = false
        self.lastRegisteredPushKey = nil
        self.lastPushRegisteredAt = nil
        self.lastPushAttemptAt = nil
        store.isRemotePushRegistered = false
        rememberProfileHint(user)
        let isPerson = (user.accountType == nil || user.accountType == "person")
        if isPerson {
            store.configureSession(userId: user.id)
        } else {
            store.reset()
        }
        loginError = nil
        reauthAccount = nil
        isLocked = false
        backgroundedAt = nil
        liveRefreshTrigger &+= 1
        withAnimation(.smooth) { route = .main }
        // Registramos el token push en paralelo e inmediatamente (sin esperar a refreshAll).
        Task {
            await ensurePushTokenRegistered(force: true)
        }
        Task {
            await DepositNotificationManager.shared.syncDeliveredNotificationIds()
            await refreshSavedAccounts()
            if isPerson {
                await store.refreshAll()
            }
        }
    }

    /// Devuelve la clave pública P-256 del Secure Enclave de este iPhone (reutiliza la existente sin sobrescribirla,
    /// o crea una nueva si el dispositivo todavía no tenía). Permite re-ingresar con Face ID a Persona, Empresa y Recaudador
    /// aunque el refresh token venza o sea rotado.
    func devicePublicKeyForSession() async -> String? {
        if deviceKeys.hasKey(), let existing = try? deviceKeys.publicKeyBase64(), !existing.isEmpty {
            return existing
        }
        return try? await deviceKeys.createKey()
    }

    /// Atajo para demos en modo mock (sin registro).
    func enterDemo() {
        guard environment.isMock else { return }
        didAuthenticate(MockFixtures(now: Date()).user)
    }

    func refreshUser() async {
        guard route == .main, !isLoggingOut else { return }
        let gen = sessionGeneration
        if let fresh = try? await api.me() {
            guard route == .main, !isLoggingOut, sessionGeneration == gen else { return }
            user = fresh
            rememberProfileHint(fresh)
        }
    }

    /// Actualiza el estado KYC local con la respuesta de `/kyc/status`.
    func apply(kycStatus response: KYCStatusResponse) {
        user?.kycStatus = response.status
        user?.tier = response.tier
    }

    // MARK: - Multi-cuenta en este dispositivo (Face ID)

    var savedAccounts: [SavedAccount] = []

    func refreshSavedAccounts() async {
        savedAccounts = await api.savedAccounts()
    }

    private static func isSessionExpiredError(_ error: any Error) -> Bool {
        if let apiError = error as? APIError {
            switch apiError {
            case .notAuthenticated:
                return true
            case .server(let status, let code, _, _):
                return status == 401 || code == .unauthorized
            default:
                return false
            }
        }
        return false
    }

    /// Cambia a otra cuenta guardada en este iPhone verificando Face ID / Touch ID o código.
    func switchToSavedAccount(_ account: SavedAccount) async {
        guard !isAuthenticating else { return }
        isAuthenticating = true
        authenticatingAccountId = account.id
        loginError = nil
        reauthAccount = nil
        defer {
            isBiometricPrompt = false
            isAuthenticating = false
            authenticatingAccountId = nil
        }

        let reason = "Ingresa a \(account.displayName) (\(account.roleLabel))"
        isBiometricPrompt = true
        let authResult = await BiometricAuthenticator.authenticateDeviceOwner(reason: reason)
        isBiometricPrompt = false
        withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
        switch authResult {
        case .passed:
            break
        case .failed:
            loginError = "Autenticación con Face ID cancelada."
            return
        case .unavailable:
            loginError = BiometricAuthenticator.passcodeRequiredMessage
            return
        }

        do {
            let freshUser = try await Self.activateAccountWithTimeout(
                api: api,
                account: account,
                seconds: 16
            )
            store.reset()
            didAuthenticate(freshUser)
            await refreshSavedAccounts()
        } catch {
            if error.isCancelledRequest {
                return
            }
            // Si el problema fue de red o del servidor (no 401), mostramos el error real sin culpar a la sesión.
            if !Self.isSessionExpiredError(error) {
                loginError = error.userMessage
                return
            }

            // Si el refreshToken venció o fue rotado y el dispositivo tiene llave P-256 en el Secure Enclave,
            // renovamos la sesión automáticamente firmando un reto criptográfico con Face ID (Persona, Empresa o Recaudador).
            if deviceKeys.hasKey(), !account.deviceId.isEmpty {
                do {
                    let challenge = try await api.challenge(deviceId: account.deviceId)
                    isBiometricPrompt = true
                    let signature: String
                    do {
                        signature = try await deviceKeys.sign(Data(challenge.nonce.utf8), reason: SignReason.login)
                    } catch {
                        isBiometricPrompt = false
                        withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
                        throw error
                    }
                    isBiometricPrompt = false
                    withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
                    let session = try await api.login(challengeId: challenge.challengeId, deviceId: account.deviceId, signature: signature)
                    store.reset()
                    didAuthenticate(session.user)
                    await refreshSavedAccounts()
                    return
                } catch {
                    // Si el deviceId correspondía a una sesión web previa (sin clave P-256) o fue revocado, abrimos el re-ingreso directo.
                }
            }

            loginError = "Tu sesión de \(account.displayName) venció. Confirma tu contraseña una vez para reactivar el ingreso con Face ID."
            reauthAccount = account
        }
    }

    private static func activateAccountWithTimeout(
        api: any CuyPayAPI,
        account: SavedAccount,
        seconds: Int
    ) async throws -> User {
        try await withThrowingTaskGroup(of: User.self) { group in
            group.addTask {
                try await api.activateSavedAccount(account)
            }
            group.addTask {
                try await Task.sleep(for: .seconds(seconds))
                throw APIError.timeout("La conexión tardó demasiado. Inténtalo de nuevo.")
            }
            guard let first = try await group.next() else {
                throw CancellationError()
            }
            group.cancelAll()
            return first
        }
    }

    private var isLoggingOut = false

    /// Vuelve al selector de cuentas guardadas SIN revocar las sesiones guardadas en el dispositivo.
    /// Sí descarta la sesión ACTIVA local (access token en memoria + refresh token activo del Keychain);
    /// el refresh token de cada cuenta guardada permanece solo en el Keychain (`savedAccounts`).
    func openAccountSwitcher() async {
        guard !isLoggingOut else { return }
        isLoggingOut = true
        defer { isLoggingOut = false }
        sessionGeneration &+= 1
        if let user { rememberProfileHint(user) }
        didExplicitLogout = true
        lastRegisteredPushKey = nil
        lastPushRegisteredAt = nil
        lastPushAttemptAt = nil
        store.isRemotePushRegistered = false
        // Captura el access token y desregistra push en segundo plano sin bloquear la salida.
        try? await api.unregisterPushToken()
        await api.clearLocalSession()
        await refreshSavedAccounts()
        store.reset()
        withAnimation(.smooth) {
            route = .login
            user = nil
            loginError = nil
            isLocked = false
            isPrivacyCoverVisible = false
        }
    }

    func removeSavedAccount(_ account: SavedAccount) async {
        await api.removeSavedAccount(id: account.id)
        await refreshSavedAccounts()
    }

    // MARK: - Salir a pantalla de cuentas (conserva cuentas guardadas para entrar con Face ID)

    /// Cierra la sesión activa.
    ///
    /// - Siempre se descartan el access token en memoria y el refresh token activo del Keychain.
    /// - Persona (con llave en el Secure Enclave): además se revoca la sesión en el servidor
    ///   (`api.logout()` revoca la familia de refresh tokens). La cuenta guardada sigue disponible
    ///   para el selector porque `switchToSavedAccount` renueva la sesión firmando un reto con Face ID.
    /// - Empresa/Recaudador: no tienen llave de dispositivo; el re-ingreso con Face ID depende del
    ///   refresh token guardado en `savedAccounts` (Keychain, `WhenUnlockedThisDeviceOnly`). Es una
    ///   función deliberada de «cuentas guardadas», por lo que NO se revoca en servidor y solo se
    ///   limpia la sesión activa. «Olvidar dispositivo» sí revoca y borra todo.
    func logout() async {
        guard !isLoggingOut else { return }
        isLoggingOut = true
        defer { isLoggingOut = false }
        sessionGeneration &+= 1
        if let user { rememberProfileHint(user) }
        didExplicitLogout = true
        lastRegisteredPushKey = nil
        lastPushRegisteredAt = nil
        lastPushAttemptAt = nil
        store.isRemotePushRegistered = false
        // No se revoca en servidor: el re-ingreso con Face ID de «cuentas guardadas» depende del refresh guardado.
        // (La revocación real ocurre en «Olvidar dispositivo».)
        // Captura el access token y desregistra push en segundo plano sin bloquear la salida.
        try? await api.unregisterPushToken()
        await api.clearLocalSession()
        await refreshSavedAccounts()
        store.reset()
        withAnimation(.smooth) {
            route = .login
            user = nil
            loginError = nil
            isLocked = false
            isPrivacyCoverVisible = false
        }
    }

    /// Olvida este dispositivo: borra la clave del Secure Enclave y todos los tokens.
    func forgetDevice() async {
        guard !isLoggingOut else { return }
        isLoggingOut = true
        defer { isLoggingOut = false }
        sessionGeneration &+= 1
        lastRegisteredPushKey = nil
        lastPushRegisteredAt = nil
        lastPushAttemptAt = nil
        store.isRemotePushRegistered = false
        try? await api.unregisterPushToken()
        try? await api.logout()
        await api.forgetDevice()
        try? deviceKeys.deleteKey()
        clearProfileHint()
        savedAccounts = []
        store.reset()
        withAnimation(.smooth) {
            route = .onboarding
            user = nil
            loginError = nil
            isLocked = false
            isPrivacyCoverVisible = false
        }
    }

    /// Elimina permanentemente la cuenta en el servidor (Apple Guideline 5.1.1(v)) y borra sesiones,
    /// llaves del Secure Enclave y credenciales locales de este dispositivo.
    func deleteAccount(password: String?, reason: String?) async throws {
        try await api.deleteAccount(password: password, reason: reason)
        sessionGeneration &+= 1
        lastRegisteredPushKey = nil
        lastPushRegisteredAt = nil
        lastPushAttemptAt = nil
        store.isRemotePushRegistered = false
        await api.forgetDevice()
        try? deviceKeys.deleteKey()
        clearProfileHint()
        savedAccounts = []
        store.reset()
        withAnimation(.smooth) {
            route = .onboarding
            user = nil
            loginError = nil
            isLocked = false
            isPrivacyCoverVisible = false
        }
    }

    // MARK: - Ciclo de vida (privacidad + bloqueo + refresco automático)

    func handleScenePhase(_ phase: ScenePhase) {
        switch phase {
        case .active:
            if route == .main, let backgroundedAt, Date().timeIntervalSince(backgroundedAt) > autoLockSeconds {
                isLocked = true
            }
            backgroundedAt = nil
            withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
            if isLocked && !isBiometricPrompt && !isUnlocking {
                Task { await unlock() }
            } else if route == .main {
                liveRefreshTrigger &+= 1
                let isPerson = (user?.accountType == nil || user?.accountType == "person")
                Task {
                    await DepositNotificationManager.shared.syncDeliveredNotificationIds()
                    await ensurePushTokenRegistered()
                    if isPerson {
                        await store.refreshLiveState()
                    }
                    await refreshUser()
                }
            }
        case .inactive:
            if !isBiometricPrompt { isPrivacyCoverVisible = true }
        case .background:
            isPrivacyCoverVisible = true
            if backgroundedAt == nil { backgroundedAt = Date() }
            if user != nil {
                Self.scheduleBackgroundRefresh()
            }
        @unknown default:
            isPrivacyCoverVisible = true
        }
    }

    func unlock() async {
        guard !isUnlocking, !isBiometricPrompt else { return }
        isBiometricPrompt = true
        let ok = await BiometricAuthenticator.authenticate(reason: String(localized: "Desbloquea Neo"))
        isBiometricPrompt = false
        withAnimation(.easeOut(duration: 0.2)) { isPrivacyCoverVisible = false }
        if ok {
            isUnlocking = true
            // Deja correr la animación del candado antes de mostrar la app.
            try? await Task.sleep(for: .milliseconds(1250))
            withAnimation(.smooth(duration: 0.4)) { isLocked = false }
            isUnlocking = false
            liveRefreshTrigger &+= 1
            let isPerson = (user?.accountType == nil || user?.accountType == "person")
            Task {
                await DepositNotificationManager.shared.syncDeliveredNotificationIds()
                await ensurePushTokenRegistered()
                if isPerson {
                    await store.refreshAll()
                }
                await refreshUser()
            }
        }
    }
}
