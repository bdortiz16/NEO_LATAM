import Foundation

/// Cliente HTTP del backend de CuyPay.
///
/// - JSON camelCase, fechas ISO-8601.
/// - `Authorization: Bearer` con refresh automático (proactivo antes de vencer y reactivo ante 401),
///   con una sola renovación en vuelo a la vez (rotación de refresh token segura).
/// - Operaciones 🔐 firmadas con `RequestSigner` (Secure Enclave + Face ID).
/// - Errores mapeados a `APIError` con los códigos del contrato.
actor APIClient: CuyPayAPI {
    private let baseURL: URL
    private let session: URLSession
    private let tokens: TokenStore
    private let signer: RequestSigner
    private let decoder = JSONCoding.makeDecoder()
    private var refreshTask: Task<AuthSession, any Error>?
    private var sessionEpoch: Int = 0
    private var pendingUnregisterTask: Task<Void, Never>?

    init(baseURL: URL, tokens: TokenStore, deviceSigner: any DeviceSigning, session: URLSession? = nil) {
        self.baseURL = baseURL
        self.tokens = tokens
        self.signer = RequestSigner(signer: deviceSigner)
        if let session {
            self.session = session
        } else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 45
            configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            configuration.urlCache = nil
            configuration.httpCookieStorage = nil
            self.session = URLSession(configuration: configuration)
        }
    }

    // MARK: - Núcleo

    func send<R: Decodable & Sendable>(_ endpoint: Endpoint<R>) async throws -> R {
        try await send(endpoint, allowRefresh: true)
    }

    private func send<R: Decodable & Sendable>(
        _ endpoint: Endpoint<R>,
        allowRefresh: Bool,
        timeoutOverride: TimeInterval? = nil
    ) async throws -> R {
        if endpoint.requiresAuth, allowRefresh, await tokens.accessTokenNeedsRefresh() {
            try await refreshSession()
        }

        var request = try makeRequest(for: endpoint)
        if let timeoutOverride {
            request.timeoutInterval = timeoutOverride
        }

        if endpoint.requiresAuth {
            guard let accessToken = await tokens.accessToken else { throw APIError.notAuthenticated }
            request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        }

        if let reason = endpoint.signReason {
            guard let deviceId = await tokens.deviceId else { throw APIError.deviceKeyUnavailable }
            do {
                try await signer.sign(&request, deviceId: deviceId, reason: reason)
            } catch let error as DeviceKeyError {
                throw Self.map(error)
            } catch {
                throw APIError.deviceKeyUnavailable
            }
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError {
            if error.code == .cancelled {
                throw CancellationError()
            }
            throw APIError.network(urlErrorCode: error.code.rawValue)
        }

        guard let http = response as? HTTPURLResponse else {
            throw APIError.unknown("Respuesta no HTTP")
        }

        if (200..<300).contains(http.statusCode) {
            return try decode(R.self, from: data)
        }

        let apiError = Self.parseError(status: http.statusCode, data: data, decoder: decoder)

        // 401 de sesión → renovamos y reintentamos una sola vez.
        // (Si era 🔐, el reintento vuelve a firmar con nonce/timestamp nuevos = nuevo Face ID.)
        if http.statusCode == 401, allowRefresh, endpoint.requiresAuth,
           apiError.code == .unauthorized || apiError.code == .unknown {
            try await refreshSession()
            return try await send(endpoint, allowRefresh: false, timeoutOverride: timeoutOverride)
        }

        throw apiError
    }

    private func makeRequest<R>(for endpoint: Endpoint<R>) throws -> URLRequest {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw APIError.unknown("Base URL inválida")
        }
        let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        components.path = basePath + endpoint.path
        if !endpoint.query.isEmpty {
            components.queryItems = endpoint.query.map { URLQueryItem(name: $0.name, value: $0.value) }
        }
        guard let url = components.url else { throw APIError.unknown("URL inválida") }

        var request = URLRequest(url: url)
        request.httpMethod = endpoint.method.rawValue
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(Locale.preferredLanguages.first ?? "es-CO", forHTTPHeaderField: "Accept-Language")
        if let body = endpoint.body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func decode<R: Decodable>(_ type: R.Type, from data: Data) throws -> R {
        if let empty = EmptyResponse() as? R {
            return empty
        }
        do {
            return try decoder.decode(R.self, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    static func parseError(status: Int, data: Data, decoder: JSONDecoder) -> APIError {
        if let envelope = try? decoder.decode(APIErrorEnvelope.self, from: data) {
            return .server(status: status, code: envelope.error.code, message: envelope.error.message, limit: envelope.error.details)
        }
        let fallback = fallbackErrorCode(for: status)
        // Respaldo si un proxy o endpoint devuelve JSON plano `{ "message": "..." }` sin envoltorio `error`.
        if let rawObj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let rawMsg = (rawObj["message"] as? String) ?? (rawObj["error"] as? String),
           !rawMsg.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return .server(status: status, code: fallback, message: rawMsg, limit: nil)
        }
        return .server(status: status, code: fallback, message: nil, limit: nil)
    }

    private static func fallbackErrorCode(for status: Int) -> APIErrorCode {
        switch status {
        case 400: .validationError
        case 401: .unauthorized
        case 403: .forbidden
        case 404: .notFound
        case 408: .providerError
        case 409: .brebAliasTaken
        case 422: .validationError
        case 424: .providerError
        case 429: .rateLimited
        case 502, 503, 504, 520...524: .providerError
        default: .unknown
        }
    }

    private static func map(_ error: DeviceKeyError) -> APIError {
        switch error {
        case .biometryCancelled: .biometricCancelled
        case .biometryFailed: .biometricFailed
        default: .deviceKeyUnavailable
        }
    }

    // MARK: - Refresh (single-flight con aislamiento por sesión)

    private func cancelInFlightRefresh() {
        sessionEpoch &+= 1
        refreshTask?.cancel()
        refreshTask = nil
    }

    private func cancelInFlightRefreshIfMatching(epoch: Int) {
        guard sessionEpoch == epoch else { return }
        cancelInFlightRefresh()
    }

    @discardableResult
    private func refreshSession() async throws -> AuthSession {
        if let refreshTask {
            return try await refreshTask.value
        }
        let epoch = sessionEpoch
        let task = Task { try await self.performRefresh(epoch: epoch) }
        refreshTask = task
        defer {
            if self.sessionEpoch == epoch {
                self.refreshTask = nil
            }
        }
        return try await task.value
    }

    private func cancelPendingUnregisterPush() {
        pendingUnregisterTask?.cancel()
        pendingUnregisterTask = nil
    }

    private func storeSession(_ session: AuthSession, cancelRefresh: Bool = true) async throws {
        cancelPendingUnregisterPush()
        if cancelRefresh {
            cancelInFlightRefresh()
        }
        try await tokens.store(session)
    }

    private func performRefresh(epoch: Int) async throws -> AuthSession {
        guard self.sessionEpoch == epoch else { throw CancellationError() }
        guard let refreshToken = await tokens.refreshToken else {
            throw APIError.notAuthenticated
        }
        let endpoint: Endpoint<AuthSession> = try .post("/auth/refresh", body: RefreshRequest(refreshToken: refreshToken), auth: false)
        do {
            let renewed = try await send(endpoint, allowRefresh: false, timeoutOverride: 15)
            guard self.sessionEpoch == epoch else { throw CancellationError() }
            try await storeSession(renewed, cancelRefresh: false)
            return renewed
        } catch let error as APIError {
            guard self.sessionEpoch == epoch else { throw CancellationError() }
            if case .server(let status, _, _, _) = error, status == 401 || status == 403 {
                await tokens.clearSession()
                throw APIError.notAuthenticated
            }
            throw error
        }
    }

    // MARK: - Sesión local

    func storedDeviceId() async -> String? { await tokens.deviceId }
    func clearLocalSession() async {
        cancelInFlightRefresh()
        await tokens.clearSession()
    }
    func forgetDevice() async {
        cancelInFlightRefresh()
        await tokens.clearAll()
    }

    // MARK: - Auth

    func requestOTP(phone: String) async throws -> OTPRequestResponse {
        try await send(.post("/auth/otp/request", body: PhoneRequest(phone: phone), auth: false))
    }

    func verifyOTP(otpId: String, phone: String, otpCode: String) async throws -> OTPVerifyResponse {
        let body = OTPVerifyRequest(otpId: otpId, phone: phone, otpCode: otpCode)
        return try await send(.post("/auth/otp/verify", body: body, auth: false))
    }

    func register(_ request: RegisterRequest) async throws -> AuthSession {
        let session: AuthSession = try await send(.post("/auth/register", body: request, auth: false))
        try await storeSession(session)
        return session
    }

    func challenge(deviceId: String) async throws -> AuthChallenge {
        try await send(.post("/auth/challenge", body: DeviceIdRequest(deviceId: deviceId), auth: false))
    }

    func login(challengeId: String, deviceId: String, signature: String) async throws -> AuthSession {
        let body = LoginRequest(challengeId: challengeId, deviceId: deviceId, signature: signature)
        let session: AuthSession = try await send(.post("/auth/login", body: body, auth: false))
        try await storeSession(session)
        return session
    }

    func loginWithPassword(phone: String, password: String, deviceName: String?, devicePublicKey: String?) async throws -> LoginPasswordResult {
        let body = LoginPasswordRequest(phone: phone, password: password, deviceName: deviceName, devicePublicKey: devicePublicKey)
        let data: RawJSON = try await send(.post("/auth/login/password", body: body, auth: false))
        if let envelope = try? decoder.decode(LoginPasswordEnvelope.self, from: data.data), let stepUp = envelope.stepUp {
            return .stepUp(stepUp)
        }
        let session = try decodeSession(data.data)
        try await storeSession(session)
        return .session(session)
    }

    func verifyLoginStepUp(ticketId: String, phoneCode: String, emailCode: String?) async throws -> StepUpVerifyResult {
        let body = StepUpVerifyRequest(ticketId: ticketId, phoneCode: phoneCode, emailCode: emailCode)
        let data: RawJSON = try await send(.post("/auth/login/step-up/verify", body: body, auth: false))
        if let envelope = try? decoder.decode(StepUpVerifyEnvelope.self, from: data.data), let face = envelope.face {
            return .face(face)
        }
        let session = try decodeSession(data.data)
        try await storeSession(session)
        return .session(session)
    }

    func forgotPassword(_ request: ForgotPasswordRequest) async throws -> LoginStepUp {
        let envelope: LoginPasswordEnvelope = try await send(.post("/auth/password/forgot", body: request, auth: false))
        guard let stepUp = envelope.stepUp else { throw APIError.decoding("stepUp") }
        return stepUp
    }

    func loginStepUpFaceToken(ticketId: String) async throws -> FaceSession {
        try await send(.post("/auth/login/step-up/face-token", body: StepUpTicketRequest(ticketId: ticketId), auth: false))
    }

    func completeLoginStepUp(ticketId: String) async throws -> AuthSession {
        let session: AuthSession = try await send(.post("/auth/login/step-up/complete", body: StepUpTicketRequest(ticketId: ticketId), auth: false))
        try await storeSession(session)
        return session
    }

    func resendLoginStepUp(ticketId: String) async throws {
        let _: EmptyResponse = try await send(.post("/auth/login/step-up/resend", body: StepUpTicketRequest(ticketId: ticketId), auth: false))
    }

    func startFaceCheck(purpose: String) async throws -> FaceSession {
        try await send(.post("/me/face/start", body: FaceStartRequest(purpose: purpose)))
    }

    func faceCheckToken(actionId: String) async throws -> FaceSession {
        try await send(.post("/me/face/token", body: FaceActionRequest(actionId: actionId)))
    }

    func completeFaceCheck(actionId: String) async throws -> FaceProofResponse {
        try await send(.post("/me/face/complete", body: FaceActionRequest(actionId: actionId)))
    }

    private func decodeSession(_ data: Data) throws -> AuthSession {
        do {
            return try decoder.decode(AuthSession.self, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    func logout() async throws {
        cancelInFlightRefresh()
        do {
            let _: EmptyResponse = try await send(.post("/auth/logout"), allowRefresh: false, timeoutOverride: 5)
        } catch {
            await tokens.clearSession()
            throw error
        }
        await tokens.clearSession()
    }

    func deleteAccount(password: String?, reason: String?) async throws {
        let req = DeleteAccountRequest(password: password, reason: reason)
        let _: DeleteAccountResponse = try await send(.post("/me/delete", body: req))
        cancelInFlightRefresh()
        await tokens.clearAll()
    }

    func me() async throws -> User {
        try await send(.get("/me"))
    }

    func updateProfile(_ request: UpdateProfileRequest) async throws -> User {
        try await send(.put("/me", body: request))
    }

    func requestContactOTP(_ request: ContactOTPRequest) async throws -> ContactOTPResponse {
        try await send(.post("/me/contact/otp/request", body: request))
    }

    func confirmContactUpdate(_ request: ConfirmContactUpdateRequest) async throws -> User {
        try await send(.post("/me/contact/confirm", body: request))
    }

    func registerPushToken(_ token: String, environment: String) async throws {
        cancelPendingUnregisterPush()
        let body = RegisterPushTokenRequest(token: token, environment: environment)
        let _: RegisterPushTokenResponse = try await send(.post("/me/push-token", body: body))
    }

    func unregisterPushToken() async throws {
        guard let accessToken = await tokens.accessToken else { return }
        var mutableRequest = try makeRequest(for: Endpoint<EmptyResponse>.delete("/me/push-token"))
        mutableRequest.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        mutableRequest.timeoutInterval = 3
        let request = mutableRequest
        let session = self.session
        pendingUnregisterTask?.cancel()
        // Se envía en segundo plano con el token capturado antes de limpiar la sesión local:
        // así «Salir» es instantáneo y nunca se queda congelado si la red está lenta o sin conexión.
        pendingUnregisterTask = Task.detached(priority: .utility) {
            guard !Task.isCancelled else { return }
            _ = try? await session.data(for: request)
        }
    }

    // MARK: - KYC

    func sumsubToken() async throws -> SumsubTokenResponse {
        try await send(.post("/kyc/sumsub/token"))
    }

    func kycStatus() async throws -> KYCStatusResponse {
        try await send(.get("/kyc/status"))
    }

    // MARK: - Bolsillos

    func wallets() async throws -> [Wallet] {
        try await wallets(syncDeposits: false)
    }

    func wallets(syncDeposits: Bool) async throws -> [Wallet] {
        let query: [Endpoint<ItemsResponse<Wallet>>.QueryItem] = syncDeposits
            ? [.init(name: "sync", value: "1")]
            : []
        let response: ItemsResponse<Wallet> = try await send(.get("/wallets", query: query))
        return response.items
    }

    // MARK: - Bre-B

    func brebKey() async throws -> BrebKey? {
        do {
            let key: BrebKey = try await send(.get("/breb/key"))
            return key
        } catch let error as APIError {
            if case .server(404, _, _, _) = error { return nil }
            throw error
        }
    }

    func createBrebKey(preferredAlias: String?) async throws -> BrebKey {
        try await send(.post("/breb/key", body: CreateBrebKeyRequest(preferredAlias: preferredAlias), signReason: SignReason.createBrebKey))
    }

    func changeBrebKey(preferredAlias: String?) async throws -> BrebKey {
        try await send(.put("/breb/key", body: CreateBrebKeyRequest(preferredAlias: preferredAlias), signReason: SignReason.changeBrebKey))
    }

    func deleteBrebKey() async throws {
        do {
            let _: EmptyResponse = try await send(.delete("/breb/key", signReason: SignReason.deleteBrebKey))
        } catch let error as APIError {
            if case .server(404, _, _, _) = error { return }
            throw error
        }
    }


    // MARK: - Pix

    func pixKey() async throws -> PixKeyInfo {
        try await send(.get("/pix/key"))
    }

    func requestPixKey() async throws -> PixKeyInfo {
        try await send(.post("/pix/key/request", body: EmptyPixRequest()))
    }

    func pixQuote(amountBrlMinor: Int64) async throws -> PixReceiveQuote {
        try await send(.get("/pix/quote", query: [.init(name: "amountBrlMinor", value: String(amountBrlMinor))]))
    }

    func createPixOrder(amountBrlMinor: Int64, idempotencyKey: String?) async throws -> PixOrderItem {
        let body = CreatePixOrderRequest(amountBrlMinor: amountBrlMinor, idempotencyKey: idempotencyKey)
        return try await send(.post("/pix/orders", body: body))
    }

    func pixOrders() async throws -> [PixOrderItem] {
        let response: ItemsResponse<PixOrderItem> = try await send(.get("/pix/orders"))
        return response.items
    }

    func pixOrder(id: String) async throws -> PixOrderItem {
        try await send(.get("/pix/orders/\(id)"))
    }

    func cancelPixOrder(id: String) async throws -> PixOrderItem {
        try await send(.delete("/pix/orders/\(id)"))
    }

    // MARK: - Perú (Culqi: Yape, Plin y Tarjetas → COP)

    func peruQuote(amountPenMinor: Int64) async throws -> PeruReceiveQuote {
        try await send(.get("/peru/quote", query: [.init(name: "amountPenMinor", value: String(amountPenMinor))]))
    }

    func createPeruOrder(amountPenMinor: Int64, description: String?, idempotencyKey: String?) async throws -> PeruOrderItem {
        let body = CreatePeruOrderRequest(amountPenMinor: amountPenMinor, description: description, idempotencyKey: idempotencyKey)
        return try await send(.post("/peru/orders", body: body))
    }

    func peruOrders() async throws -> [PeruOrderItem] {
        let response: ItemsResponse<PeruOrderItem> = try await send(.get("/peru/orders"))
        return response.items
    }

    func peruOrder(id: String) async throws -> PeruOrderItem {
        try await send(.get("/peru/orders/\(id)"))
    }

    func cancelPeruOrder(id: String) async throws -> PeruOrderItem {
        try await send(.delete("/peru/orders/\(id)"))
    }

    // MARK: - Tarjetas (Cards & Apple Pay)

    func cards() async throws -> [CardItem] {
        let response: ItemsResponse<CardItem> = try await send(.get("/cards"))
        return response.items
    }

    func card(id: String) async throws -> CardItem {
        try await send(.get("/cards/\(id)"))
    }

    func cardPocket() async throws -> CardPocketSummary {
        try await send(.get("/cards/pocket"))
    }

    func issueVirtualCard(label: String?, kind: VirtualCardKind, purpose: VirtualCardPurpose) async throws -> CardItem {
        let body = IssueCardRequest(label: label, kind: kind.rawValue, purpose: purpose.rawValue)
        return try await send(.post("/cards/virtual", body: body, signReason: SignReason.issueCard))
    }

    func cardLookUrl(id: String) async throws -> String {
        let response: CardLookUrlResponse = try await send(.get("/cards/\(id)/look-url"))
        return response.url
    }

    func updateCardStatus(id: String, state: String, preservePocket: Bool?) async throws -> CardItem {
        let body = UpdateCardStatusRequest(state: state, preservePocket: preservePocket)
        return try await send(.put("/cards/\(id)/status", body: body, signReason: SignReason.updateCardStatus))
    }

    func updateCardLabel(id: String, label: String) async throws -> CardItem {
        try await send(.put("/cards/\(id)/label", body: UpdateCardLabelRequest(label: label)))
    }

    func fundCard(id: String, amountMinor: Int64, idempotencyKey: String) async throws -> CardPocketTransferResponse {
        let body = CardPocketTransferRequest(amountMinor: amountMinor, idempotencyKey: idempotencyKey)
        return try await send(.post("/cards/\(id)/fund", body: body, signReason: SignReason.fundCard))
    }

    func withdrawCard(id: String, amountMinor: Int64, idempotencyKey: String) async throws -> CardPocketTransferResponse {
        let body = CardPocketTransferRequest(amountMinor: amountMinor, idempotencyKey: idempotencyKey)
        return try await send(.post("/cards/\(id)/withdraw", body: body, signReason: SignReason.withdrawCard))
    }

    func tokenizeApplePay(id: String, certificates: [String], nonce: String, nonceSignature: String) async throws -> ApplePayTokenizeResponse {
        let body = ApplePayTokenizeRequest(certificates: certificates, nonce: nonce, nonceSignature: nonceSignature)
        return try await send(.post("/cards/\(id)/apple-pay/tokenize", body: body, signReason: SignReason.tokenizeApplePay))
    }

    // MARK: - Seguridad

    func securitySettings() async throws -> SecuritySettingsResponse {
        try await send(.get("/me/security"))
    }

    func changePassword(currentPassword: String?, newPassword: String, faceProof: String?) async throws {
        let body = ChangePasswordRequest(currentPassword: currentPassword, newPassword: newPassword, faceProof: faceProof)
        let _: ChangePasswordResponse = try await send(.post("/me/password", body: body))
    }

    // MARK: - Beneficiarios

    func resolveAlias(_ alias: String, qrPayload: String?) async throws -> AliasResolution {
        try await send(.post("/beneficiaries/resolve", body: ResolveAliasRequest(alias: alias, qrPayload: qrPayload)))
    }

    func createBeneficiary(resolutionId: String, nickname: String?) async throws -> Beneficiary {
        let body = CreateBeneficiaryRequest(resolutionId: resolutionId, nickname: nickname)
        return try await send(.post("/beneficiaries", body: body, signReason: SignReason.createBeneficiary))
    }

    func beneficiaries() async throws -> [Beneficiary] {
        let response: ItemsResponse<Beneficiary> = try await send(.get("/beneficiaries"))
        return response.items
    }

    func deleteBeneficiary(id: String) async throws {
        let _: EmptyResponse = try await send(.delete("/beneficiaries/\(id)", signReason: SignReason.deleteBeneficiary))
    }

    // MARK: - Envíos

    func transferPreview(beneficiaryId: String?, resolutionId: String?, amountMinor: Int64) async throws -> TransferPreview {
        let body = TransferPreviewRequest(beneficiaryId: beneficiaryId, resolutionId: resolutionId, amountMinor: amountMinor)
        return try await send(.post("/transfers/preview", body: body))
    }

    func createTransfer(
        beneficiaryId: String?,
        resolutionId: String?,
        amountMinor: Int64,
        description: String?,
        idempotencyKey: String
    ) async throws -> WalletTransaction {
        let body = CreateTransferRequest(
            beneficiaryId: beneficiaryId,
            resolutionId: resolutionId,
            amountMinor: amountMinor,
            description: description,
            idempotencyKey: idempotencyKey
        )
        return try await send(.post("/transfers", body: body, signReason: SignReason.transfer))
    }

    // MARK: - FX

    func fxRate(from: Currency, to: Currency) async throws -> FxRate {
        let endpoint: Endpoint<FxRate> = .get("/fx/rate", query: [
            .init(name: "from", value: from.code),
            .init(name: "to", value: to.code),
        ])
        return try await send(endpoint)
    }

    func createQuote(from: Currency, to: Currency, amountMinor: Int64) async throws -> Quote {
        try await send(.post("/fx/quotes", body: QuoteRequest(fromCurrency: from, toCurrency: to, amountMinor: amountMinor)))
    }

    func createConversion(quoteId: String, idempotencyKey: String) async throws -> WalletTransaction {
        try await send(.post("/fx/conversions", body: CreateConversionRequest(quoteId: quoteId, idempotencyKey: idempotencyKey), signReason: SignReason.conversion))
    }

    // MARK: - Transacciones

    func transactions(currency: Currency?, limit: Int, cursor: String?) async throws -> TransactionPage {
        var query: [Endpoint<TransactionPage>.QueryItem] = [.init(name: "limit", value: String(limit))]
        if let currency { query.append(.init(name: "currency", value: currency.code)) }
        if let cursor { query.append(.init(name: "cursor", value: cursor)) }
        return try await send(.get("/transactions", query: query))
    }

    // MARK: - Límites

    func limits() async throws -> LimitsSnapshot {
        try await send(.get("/limits"))
    }

    // MARK: - Dispositivos

    func devices() async throws -> [Device] {
        let response: ItemsResponse<Device> = try await send(.get("/devices"))
        return response.items
    }

    func deleteDevice(id: String) async throws {
        let _: EmptyResponse = try await send(.delete("/devices/\(id)", signReason: SignReason.deleteDevice))
    }

    // MARK: - Bolsillo de Ahorro

    func savingsConfig() async throws -> SavingsConfig {
        try await send(.get("/savings/config"))
    }

    func userSavings() async throws -> UserSavingsResponse {
        try await send(.get("/savings"))
    }

    func savingsCertificate(id: String) async throws -> SavingsCertificate {
        try await send(.get("/savings/\(id)/certificate"))
    }

    func createSavingsBlock(termDays: Int, amountMinor: Int64) async throws -> SavingsBlock {
        let body = CreateSavingsBlockRequest(termDays: termDays, amountMinor: String(amountMinor))
        return try await send(.post("/savings", body: body, signReason: SignReason.createSavingsBlock))
    }

    // MARK: - Créditos y Pagarés Electrónicos

    func loansConfig() async throws -> LoanConfig {
        try await send(.get("/loans/config", auth: false))
    }

    func previewLoan(_ request: LoanPreviewRequest) async throws -> LoanPreviewResponse {
        try await send(.post("/loans/preview", body: request))
    }

    func applyLoan(_ request: LoanApplyRequest) async throws -> LoanItem {
        try await send(.post("/loans/apply", body: request, signReason: SignReason.applyLoan))
    }

    func userLoans() async throws -> UserLoansResponse {
        try await send(.get("/loans"))
    }

    func loanPromissoryNote(id: String) async throws -> PromissoryNoteDetail {
        try await send(.get("/loans/\(id)/promissory-note"))
    }

    func payLoan(id: String, amountMinor: Int64) async throws -> PayLoanResponse {
        let body = PayLoanRequest(amountMinor: String(amountMinor))
        return try await send(.post("/loans/\(id)/pay", body: body, signReason: SignReason.payLoan))
    }

    // MARK: - Recaudadores (Fase 1 · Foxbit + Código de Empresa)

    func collectorCountries() async throws -> CollectorCountriesResponse {
        try await send(.get("/providers/countries", auth: false))
    }

    func registerCollector(_ request: RegisterCollectorRequest) async throws -> RegisterCollectorResponse {
        let response: RegisterCollectorResponse = try await send(try .post("/collectors/register", body: request, auth: false))
        try await storeSession(response.authSession)
        return response
    }

    func loginCollector(_ request: LoginCollectorRequest) async throws -> RegisterCollectorResponse {
        let response: RegisterCollectorResponse = try await send(try .post("/collectors/login", body: request, auth: false))
        try await storeSession(response.authSession)
        return response
    }

    func collectorSignup(_ request: CollectorSignupRequest) async throws -> BusinessOtpChallengeResponse {
        try await send(try .post("/collectors/signup", body: request, auth: false))
    }

    func collectorSignupVerify(_ request: CollectorSignupVerifyRequest) async throws -> RegisterCollectorResponse {
        let response: RegisterCollectorResponse = try await send(try .post("/collectors/signup/verify", body: request, auth: false))
        try await storeSession(response.authSession)
        return response
    }

    func collectorStartIdentity(entityType: String) async throws -> CollectorIdentityStartResponse {
        try await send(try .post("/collectors/identity/start", body: CollectorIdentityStartRequest(entityType: entityType)))
    }

    func savedAccounts() async -> [SavedAccount] {
        await tokens.savedAccounts()
    }

    func activateSavedAccount(_ account: SavedAccount) async throws -> User {
        cancelPendingUnregisterPush()
        cancelInFlightRefresh()
        try await tokens.activateSavedAccount(account)
        let epoch = sessionEpoch
        do {
            let session = try await withTaskCancellationHandler {
                try await refreshSession()
            } onCancel: {
                Task { await self.cancelInFlightRefreshIfMatching(epoch: epoch) }
            }
            return session.user
        } catch {
            // Si la activación falló o se canceló por timeout sin abrir otra sesión,
            // limpiamos el refresh token temporal activo (conservando savedAccounts intacto).
            if self.sessionEpoch == epoch || Task.isCancelled {
                if await tokens.refreshToken == account.refreshToken {
                    await tokens.clearSession()
                }
            }
            throw error
        }
    }

    func removeSavedAccount(id: String) async {
        await tokens.removeSavedAccount(id: id)
    }

    func collectorMe() async throws -> CollectorMeResponse {
        try await send(.get("/collectors/me"))
    }

    func collectorSumsubToken() async throws -> SumsubCollectorTokenResponse {
        try await send(.get("/collectors/kyc/sumsub-token"))
    }

    func submitCollectorQuestionnaire(_ request: SourceOfFundsRequest) async throws -> CollectorMeResponse {
        try await send(try .post("/collectors/questionnaire", body: request))
    }

    func businessSumsubToken() async throws -> SumsubCollectorTokenResponse {
        try await send(.get("/business/kyc/sumsub-token"))
    }

    func submitBusinessQuestionnaire(_ request: SourceOfFundsRequest) async throws -> QuestionnaireSubmitResponse {
        try await send(try .post("/business/questionnaire", body: request))
    }

    func refreshCollectorKycLink() async throws -> CollectorMeResponse {
        try await send(.post("/collectors/kyc/link"))
    }

    func lookupCompanyCode(_ code: String) async throws -> CompanyCodeLookupResponse {
        try await send(try .post("/collectors/company/lookup", body: CompanyCodeLookupRequest(companyCode: code)))
    }

    func linkCollectorToCompany(_ code: String) async throws -> CollectorMeResponse {
        try await send(try .post("/collectors/company/link", body: CompanyCodeLookupRequest(companyCode: code)))
    }

    func updateCollectorLanguage(_ language: String) async throws -> CollectorMeResponse {
        try await send(try .put("/collectors/language", body: CollectorLanguageRequest(language: language)))
    }

    func createCollectorPix(amountBrlMinor: Int64, idempotencyKey: String? = nil) async throws -> CollectorCollectionItem {
        let body = CreateCollectorPixRequest(amountBrlMinor: amountBrlMinor, idempotencyKey: idempotencyKey)
        return try await send(try .post("/collectors/collections/pix", body: body))
    }

    func collectorCollections() async throws -> CollectorCollectionsResponse {
        try await send(.get("/collectors/collections"))
    }

    func collectorCollection(id: String) async throws -> CollectorCollectionItem {
        try await send(.get("/collectors/collections/\(id)"))
    }

    func cancelCollectorCollection(id: String) async throws -> CollectorCollectionItem {
        try await send(.delete("/collectors/collections/\(id)"))
    }

    // MARK: - Neo Empresas en iOS (Fase 3)

    func businessSignup(_ request: BusinessSignupRequest) async throws -> BusinessOtpChallengeResponse {
        try await send(try .post("/business/signup", body: request, auth: false))
    }

    func businessSignupVerify(otpId: String, code: String, deviceName: String? = nil, devicePublicKey: String? = nil) async throws -> AuthSession {
        let body = BusinessVerifyCodeRequest(otpId: otpId, code: code, deviceName: deviceName, devicePublicKey: devicePublicKey)
        let session: AuthSession = try await send(try .post("/business/signup/verify", body: body, auth: false))
        try await storeSession(session)
        return session
    }

    func businessLogin(email: String, password: String) async throws -> BusinessOtpChallengeResponse {
        try await send(try .post("/business/login", body: BusinessLoginRequest(email: email, password: password), auth: false))
    }

    func businessLoginVerify(otpId: String, code: String, deviceName: String? = nil, devicePublicKey: String? = nil) async throws -> AuthSession {
        let body = BusinessVerifyCodeRequest(otpId: otpId, code: code, deviceName: deviceName, devicePublicKey: devicePublicKey)
        let session: AuthSession = try await send(try .post("/business/login/verify", body: body, auth: false))
        try await storeSession(session)
        return session
    }

    func businessOverview() async throws -> BusinessOverviewResponse {
        try await send(.get("/business/me"))
    }

    func businessPayments() async throws -> BusinessPaymentsResponse {
        try await send(.get("/business/payments"))
    }

    func businessCompanyCode() async throws -> BusinessCompanyCodeResponse {
        try await send(.get("/business/company-code"))
    }

    func regenerateBusinessCompanyCode() async throws -> BusinessCompanyCodeResponse {
        try await send(.post("/business/company-code/regenerate"))
    }

    func businessCollectors() async throws -> BusinessCollectorsResponse {
        try await send(.get("/business/collectors"))
    }

    private func fetchCollectorPhotoOnce(url: URL) async -> (Data?, Int?) {
        guard let accessToken = await tokens.accessToken else { return (nil, nil) }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { return (nil, nil) }
            if (200..<300).contains(http.statusCode), !data.isEmpty {
                return (data, http.statusCode)
            }
            return (nil, http.statusCode)
        } catch {
            return (nil, nil)
        }
    }

    func businessCollectorPhotoData(id: String) async -> Data? {
        if await tokens.accessTokenNeedsRefresh() {
            _ = try? await refreshSession()
        }
        let cleanId = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        let url = baseURL.appendingPathComponent("business/collectors/\(cleanId)/photo")
        let (data, status) = await fetchCollectorPhotoOnce(url: url)
        if let data { return data }
        if status == 401 {
            _ = try? await refreshSession()
            let (retriedData, _) = await fetchCollectorPhotoOnce(url: url)
            return retriedData
        }
        return nil
    }

    func approveBusinessCollector(id: String, limitPerCollectionMinor: Int64?, limitDailyMinor: Int64?) async throws -> CollectorMeResponse {
        let body = BusinessCollectorLimitsRequest(limitPerCollectionMinor: limitPerCollectionMinor, limitDailyMinor: limitDailyMinor)
        return try await send(try .post("/business/collectors/\(id)/approve", body: body))
    }

    func blockBusinessCollector(id: String, reason: String?) async throws -> CollectorMeResponse {
        try await send(try .post("/business/collectors/\(id)/block", body: BusinessCollectorBlockRequest(reason: reason)))
    }

    func updateBusinessCollectorLimits(id: String, limitPerCollectionMinor: Int64?, limitDailyMinor: Int64?) async throws -> CollectorMeResponse {
        let body = BusinessCollectorLimitsRequest(limitPerCollectionMinor: limitPerCollectionMinor, limitDailyMinor: limitDailyMinor)
        return try await send(try .put("/business/collectors/\(id)/limits", body: body))
    }

    func businessCollections(collectorId: String? = nil, country: String? = nil, status: String? = nil) async throws -> BusinessCollectionsResponse {
        var query: [Endpoint<BusinessCollectionsResponse>.QueryItem] = []
        if let collectorId, !collectorId.isEmpty { query.append(.init(name: "collectorId", value: collectorId)) }
        if let country, !country.isEmpty { query.append(.init(name: "country", value: country)) }
        if let status, !status.isEmpty { query.append(.init(name: "status", value: status)) }
        return try await send(.get("/business/collections", query: query))
    }

    func retryBusinessCollection(id: String) async throws -> CollectorCollectionItem {
        try await send(.post("/business/collections/\(id)/retry"))
    }

    // MARK: - Neo Empresas Fase 4 (Dispersiones COP, Cuentas, Tarjetas, Dispositivos)

    func businessDispersions() async throws -> BusinessDispersionsResponse {
        try await send(.get("/business/dispersions"))
    }

    func createBusinessDispersion(_ request: BusinessDispersionRequest) async throws -> BusinessDispersionItem {
        try await send(try .post("/business/dispersions", body: request))
    }

    func resolveBusinessBrebTarget(value: String) async throws -> BusinessBrebTarget {
        struct Body: Encodable { let value: String }
        return try await send(try .post("/business/transfers/resolve", body: Body(value: value)))
    }

    func businessQrs() async throws -> BusinessQrsResponse {
        try await send(.get("/business/qrs"))
    }

    func createBusinessQr() async throws -> BusinessQrDTO {
        struct Body: Encodable { let usageMode: String }
        return try await send(try .post("/business/qrs", body: Body(usageMode: "multiple_use")))
    }

    func createBusinessKey(_ request: CreateBusinessKeyRequest) async throws -> BusinessKeyDTO {
        try await send(try .post("/business/key", body: request))
    }

    func deleteBusinessKey() async throws {
        let _: RawJSON = try await send(.delete("/business/key"))
    }

    func startBusinessBrebSendOtp() async throws -> BusinessBrebOtpChallenge {
        try await send(.post("/business/transfers/otp"))
    }

    func sendBusinessBreb(_ request: BusinessBrebSendRequest) async throws -> BusinessBrebSendResult {
        try await send(try .post("/business/transfers/send", body: request))
    }

    func businessAccounts() async throws -> BusinessAccountsResponse {
        try await send(.get("/business/accounts"))
    }

    func createBusinessAccount(label: String, usageMode: String = "multiple_use") async throws -> BusinessAccountItem {
        try await send(try .post("/business/accounts", body: CreateBusinessAccountRequest(label: label, usageMode: usageMode)))
    }

    func businessAccountQr(id: String) async throws -> BusinessQrDTO {
        try await send(.get("/business/accounts/\(id)/qr"))
    }

    func deleteBusinessAccount(id: String) async throws {
        let _: RawJSON = try await send(.delete("/business/accounts/\(id)"))
    }

    func businessCards() async throws -> BusinessCardsResponse {
        try await send(.get("/business/cards"))
    }

    func createBusinessCard(recipientName: String, label: String, amountMinor: Int64) async throws -> BusinessCardItem {
        let body = CreateBusinessCardRequest(recipientName: recipientName, label: label, amountMinor: String(amountMinor))
        return try await send(try .post("/business/cards", body: body))
    }

    func fundBusinessCard(id: String, amountMinor: Int64) async throws -> BusinessCardItem {
        try await send(try .post("/business/cards/\(id)/fund", body: FundBusinessCardRequest(amountMinor: String(amountMinor))))
    }

    func updateBusinessCardState(id: String, state: String) async throws -> BusinessCardItem {
        try await send(try .post("/business/cards/\(id)/state", body: UpdateBusinessCardStateRequest(state: state)))
    }

    func businessDevices() async throws -> BusinessDevicesResponse {
        try await send(.get("/business/devices"))
    }

    func registerBusinessDevice(serialNumber: String, label: String) async throws -> BusinessDeviceItem {
        try await send(try .post("/business/devices", body: RegisterBusinessDeviceRequest(serialNumber: serialNumber, label: label)))
    }

    func testBusinessDeviceVoice(id: String) async throws {
        let _: RawJSON = try await send(.post("/business/devices/\(id)/test-voice"))
    }

    func businessBeneficiaries() async throws -> BusinessBeneficiariesResponse {
        try await send(.get("/business/beneficiaries"))
    }

    func createBusinessBeneficiary(_ request: CreateBusinessBeneficiaryRequest) async throws -> BusinessBeneficiaryItem {
        try await send(try .post("/business/beneficiaries", body: request))
    }

    func deleteBusinessBeneficiary(id: String) async throws {
        let _: RawJSON = try await send(.delete("/business/beneficiaries/\(id)"))
    }
}

private struct EmptyPixRequest: Encodable {}

/// Cuerpo JSON sin decodificar (para respuestas con dos formas posibles).
struct RawJSON: Decodable, Sendable {
    let data: Data
    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer().decode(AnyJSONValue.self)
        data = try JSONSerialization.data(withJSONObject: value.foundation, options: [.fragmentsAllowed])
    }
}

/// Valor JSON genérico (solo para reconstruir el cuerpo en `RawJSON`).
private enum AnyJSONValue: Decodable {
    case null, bool(Bool), number(Double), string(String), array([AnyJSONValue]), object([String: AnyJSONValue])

    init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([AnyJSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: AnyJSONValue].self)) }
    }

    var foundation: Any {
        switch self {
        case .null:
            return NSNull()
        case .bool(let b):
            return NSNumber(value: b)
        case .number(let n):
            if n.rounded() == n && abs(n) < 9e15 { return NSNumber(value: Int64(n)) }
            return NSNumber(value: n)
        case .string(let s):
            return s
        case .array(let a):
            return a.map { $0.foundation } as [Any]
        case .object(let o):
            return o.mapValues { $0.foundation } as [String: Any]
        }
    }
}
