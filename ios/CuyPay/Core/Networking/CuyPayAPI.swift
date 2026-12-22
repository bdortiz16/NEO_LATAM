import Foundation

/// Contrato de la API de CuyPay. Lo implementan `APIClient` (backend real) y `MockAPIClient` (demo).
/// Las operaciones marcadas 🔐 firman la petición con la clave del dispositivo (Face ID por operación).
protocol CuyPayAPI: Sendable {
    // MARK: Sesión local
    /// `deviceId` guardado (si el dispositivo ya fue registrado).
    func storedDeviceId() async -> String?
    /// Borra tokens locales (mantiene el dispositivo para volver a entrar con Face ID).
    func clearLocalSession() async
    /// Olvida el dispositivo (re-enrolamiento).
    func forgetDevice() async

    // MARK: Auth y onboarding
    func requestOTP(phone: String) async throws -> OTPRequestResponse
    func verifyOTP(otpId: String, phone: String, otpCode: String) async throws -> OTPVerifyResponse
    func register(_ request: RegisterRequest) async throws -> AuthSession
    func challenge(deviceId: String) async throws -> AuthChallenge
    func login(challengeId: String, deviceId: String, signature: String) async throws -> AuthSession
    /// Dispositivo conocido → sesión. Dispositivo nuevo → reto (códigos al celular y correo + rostro).
    func loginWithPassword(phone: String, password: String, deviceName: String?, devicePublicKey: String?) async throws -> LoginPasswordResult
    func verifyLoginStepUp(ticketId: String, phoneCode: String, emailCode: String?) async throws -> StepUpVerifyResult
    /// Recuperar contraseña: inicia el mismo reto del nuevo dispositivo.
    func forgotPassword(_ request: ForgotPasswordRequest) async throws -> LoginStepUp
    func loginStepUpFaceToken(ticketId: String) async throws -> FaceSession
    func completeLoginStepUp(ticketId: String) async throws -> AuthSession
    func resendLoginStepUp(ticketId: String) async throws

    // MARK: Validación facial para acciones sensibles
    func startFaceCheck(purpose: String) async throws -> FaceSession
    func faceCheckToken(actionId: String) async throws -> FaceSession
    func completeFaceCheck(actionId: String) async throws -> FaceProofResponse
    func logout() async throws
    func deleteAccount(password: String?, reason: String?) async throws
    func me() async throws -> User
    func updateProfile(_ request: UpdateProfileRequest) async throws -> User
    func requestContactOTP(_ request: ContactOTPRequest) async throws -> ContactOTPResponse
    func confirmContactUpdate(_ request: ConfirmContactUpdateRequest) async throws -> User
    func registerPushToken(_ token: String, environment: String) async throws
    /// Borra del servidor el token push de ESTE dispositivo (se llama antes de cerrar la sesión local).
    func unregisterPushToken() async throws

    // MARK: KYC
    func sumsubToken() async throws -> SumsubTokenResponse
    func kycStatus() async throws -> KYCStatusResponse

    // MARK: Bolsillos
    func wallets() async throws -> [Wallet]
    func wallets(syncDeposits: Bool) async throws -> [Wallet]

    // MARK: Llave Bre-B propia (siempre genérica generada por el sistema)
    /// `nil` si el usuario aún no tiene llave (404 NOT_FOUND).
    func brebKey() async throws -> BrebKey?
    /// 🔐
    func createBrebKey(preferredAlias: String?) async throws -> BrebKey
    /// 🔐
    func changeBrebKey(preferredAlias: String?) async throws -> BrebKey
    /// 🔐
    func deleteBrebKey() async throws

    // MARK: Pix (Recibir reales BRL → COP automático vía Ia2Pay + llave asignada opcional)
    func pixKey() async throws -> PixKeyInfo
    func requestPixKey() async throws -> PixKeyInfo
    func pixQuote(amountBrlMinor: Int64) async throws -> PixReceiveQuote
    func createPixOrder(amountBrlMinor: Int64, idempotencyKey: String?) async throws -> PixOrderItem
    func pixOrders() async throws -> [PixOrderItem]
    func pixOrder(id: String) async throws -> PixOrderItem
    func cancelPixOrder(id: String) async throws -> PixOrderItem

    // MARK: Perú (Recibir soles PEN → COP vía Culqi: Yape, Plin y Tarjetas)
    func peruQuote(amountPenMinor: Int64) async throws -> PeruReceiveQuote
    func createPeruOrder(amountPenMinor: Int64, description: String?, idempotencyKey: String?) async throws -> PeruOrderItem
    func peruOrders() async throws -> [PeruOrderItem]
    func peruOrder(id: String) async throws -> PeruOrderItem
    func cancelPeruOrder(id: String) async throws -> PeruOrderItem

    // MARK: Tarjetas (Coinsenda Farming & Marketplace)
    func cards() async throws -> [CardItem]
    func card(id: String) async throws -> CardItem
    func cardPocket() async throws -> CardPocketSummary
    /// 🔐
    /// 🔐 Emite una tarjeta virtual FIJA o TEMPORAL (vence a las 24 h) para el titular o para familiares/amigos/compras online.
    func issueVirtualCard(label: String?, kind: VirtualCardKind, purpose: VirtualCardPurpose) async throws -> CardItem
    func cardLookUrl(id: String) async throws -> String
    /// 🔐
    func updateCardStatus(id: String, state: String, preservePocket: Bool?) async throws -> CardItem
    func updateCardLabel(id: String, label: String) async throws -> CardItem
    /// 🔐
    func fundCard(id: String, amountMinor: Int64, idempotencyKey: String) async throws -> CardPocketTransferResponse
    /// 🔐
    func withdrawCard(id: String, amountMinor: Int64, idempotencyKey: String) async throws -> CardPocketTransferResponse
    /// 🔐
    func tokenizeApplePay(id: String, certificates: [String], nonce: String, nonceSignature: String) async throws -> ApplePayTokenizeResponse

    // MARK: Seguridad y sesión
    func securitySettings() async throws -> SecuritySettingsResponse
    func changePassword(currentPassword: String?, newPassword: String, faceProof: String?) async throws

    // MARK: Beneficiarios
    func resolveAlias(_ alias: String, qrPayload: String?) async throws -> AliasResolution
    /// 🔐
    func createBeneficiary(resolutionId: String, nickname: String?) async throws -> Beneficiary
    func beneficiaries() async throws -> [Beneficiary]
    /// 🔐
    func deleteBeneficiary(id: String) async throws

    // MARK: Envíos
    func transferPreview(beneficiaryId: String?, resolutionId: String?, amountMinor: Int64) async throws -> TransferPreview
    /// 🔐
    func createTransfer(beneficiaryId: String?, resolutionId: String?, amountMinor: Int64, description: String?, idempotencyKey: String) async throws -> WalletTransaction

    // MARK: FX
    func fxRate(from: Currency, to: Currency) async throws -> FxRate
    func createQuote(from: Currency, to: Currency, amountMinor: Int64) async throws -> Quote
    /// 🔐
    func createConversion(quoteId: String, idempotencyKey: String) async throws -> WalletTransaction

    // MARK: Transacciones
    func transactions(currency: Currency?, limit: Int, cursor: String?) async throws -> TransactionPage

    // MARK: Límites
    func limits() async throws -> LimitsSnapshot

    // MARK: Dispositivos
    func devices() async throws -> [Device]
    /// 🔐
    func deleteDevice(id: String) async throws

    // MARK: Bolsillo de Ahorro (Savings Vault)
    func savingsConfig() async throws -> SavingsConfig
    func userSavings() async throws -> UserSavingsResponse
    func savingsCertificate(id: String) async throws -> SavingsCertificate
    /// 🔐
    func createSavingsBlock(termDays: Int, amountMinor: Int64) async throws -> SavingsBlock

    // MARK: Créditos y Pagarés Electrónicos
    func loansConfig() async throws -> LoanConfig
    func previewLoan(_ request: LoanPreviewRequest) async throws -> LoanPreviewResponse
    /// 🔐
    func applyLoan(_ request: LoanApplyRequest) async throws -> LoanItem
    func userLoans() async throws -> UserLoansResponse
    func loanPromissoryNote(id: String) async throws -> PromissoryNoteDetail
    /// 🔐
    func payLoan(id: String, amountMinor: Int64) async throws -> PayLoanResponse

    // MARK: Recaudadores (Fase 1 & 2 · Foxbit + Código de Empresa)
    func collectorCountries() async throws -> CollectorCountriesResponse
    func registerCollector(_ request: RegisterCollectorRequest) async throws -> RegisterCollectorResponse
    func loginCollector(_ request: LoginCollectorRequest) async throws -> RegisterCollectorResponse
    func collectorSignup(_ request: CollectorSignupRequest) async throws -> BusinessOtpChallengeResponse
    func collectorSignupVerify(_ request: CollectorSignupVerifyRequest) async throws -> RegisterCollectorResponse
    func collectorStartIdentity(entityType: String) async throws -> CollectorIdentityStartResponse
    func collectorMe() async throws -> CollectorMeResponse
    func collectorSumsubToken() async throws -> SumsubCollectorTokenResponse
    func submitCollectorQuestionnaire(_ request: SourceOfFundsRequest) async throws -> CollectorMeResponse
    func refreshCollectorKycLink() async throws -> CollectorMeResponse
    func lookupCompanyCode(_ code: String) async throws -> CompanyCodeLookupResponse
    func linkCollectorToCompany(_ code: String) async throws -> CollectorMeResponse
    func updateCollectorLanguage(_ language: String) async throws -> CollectorMeResponse
    func createCollectorPix(amountBrlMinor: Int64, idempotencyKey: String?) async throws -> CollectorCollectionItem
    func collectorCollections() async throws -> CollectorCollectionsResponse
    func collectorCollection(id: String) async throws -> CollectorCollectionItem
    func cancelCollectorCollection(id: String) async throws -> CollectorCollectionItem

    // MARK: Multi-cuenta en dispositivo
    func savedAccounts() async -> [SavedAccount]
    func activateSavedAccount(_ account: SavedAccount) async throws -> User
    func removeSavedAccount(id: String) async

    // MARK: Neo Empresas (Fase 3 & 4)
    func businessSignup(_ request: BusinessSignupRequest) async throws -> BusinessOtpChallengeResponse
    func businessSignupVerify(otpId: String, code: String, deviceName: String?, devicePublicKey: String?) async throws -> AuthSession
    func businessLogin(email: String, password: String) async throws -> BusinessOtpChallengeResponse
    func businessLoginVerify(otpId: String, code: String, deviceName: String?, devicePublicKey: String?) async throws -> AuthSession
    func businessOverview() async throws -> BusinessOverviewResponse
    func businessPayments() async throws -> BusinessPaymentsResponse
    func businessSumsubToken() async throws -> SumsubCollectorTokenResponse
    func submitBusinessQuestionnaire(_ request: SourceOfFundsRequest) async throws -> QuestionnaireSubmitResponse
    func businessCompanyCode() async throws -> BusinessCompanyCodeResponse
    func regenerateBusinessCompanyCode() async throws -> BusinessCompanyCodeResponse
    func businessCollectors() async throws -> BusinessCollectorsResponse
    func businessCollectorPhotoData(id: String) async -> Data?
    func approveBusinessCollector(id: String, limitPerCollectionMinor: Int64?, limitDailyMinor: Int64?) async throws -> CollectorMeResponse
    func blockBusinessCollector(id: String, reason: String?) async throws -> CollectorMeResponse
    func updateBusinessCollectorLimits(id: String, limitPerCollectionMinor: Int64?, limitDailyMinor: Int64?) async throws -> CollectorMeResponse
    func businessCollections(collectorId: String?, country: String?, status: String?) async throws -> BusinessCollectionsResponse
    func retryBusinessCollection(id: String) async throws -> CollectorCollectionItem
    func businessDispersions() async throws -> BusinessDispersionsResponse
    func createBusinessDispersion(_ request: BusinessDispersionRequest) async throws -> BusinessDispersionItem
    func resolveBusinessBrebTarget(value: String) async throws -> BusinessBrebTarget
    func businessQrs() async throws -> BusinessQrsResponse
    func createBusinessQr() async throws -> BusinessQrDTO
    func createBusinessKey(_ request: CreateBusinessKeyRequest) async throws -> BusinessKeyDTO
    func deleteBusinessKey() async throws
    func startBusinessBrebSendOtp() async throws -> BusinessBrebOtpChallenge
    func sendBusinessBreb(_ request: BusinessBrebSendRequest) async throws -> BusinessBrebSendResult
    func businessAccounts() async throws -> BusinessAccountsResponse
    func createBusinessAccount(label: String, usageMode: String) async throws -> BusinessAccountItem
    func businessAccountQr(id: String) async throws -> BusinessQrDTO
    func deleteBusinessAccount(id: String) async throws
    func businessCards() async throws -> BusinessCardsResponse
    func createBusinessCard(recipientName: String, label: String, amountMinor: Int64) async throws -> BusinessCardItem
    func fundBusinessCard(id: String, amountMinor: Int64) async throws -> BusinessCardItem
    func updateBusinessCardState(id: String, state: String) async throws -> BusinessCardItem
    func businessDevices() async throws -> BusinessDevicesResponse
    func registerBusinessDevice(serialNumber: String, label: String) async throws -> BusinessDeviceItem
    func testBusinessDeviceVoice(id: String) async throws
    func businessBeneficiaries() async throws -> BusinessBeneficiariesResponse
    func createBusinessBeneficiary(_ request: CreateBusinessBeneficiaryRequest) async throws -> BusinessBeneficiaryItem
    func deleteBusinessBeneficiary(id: String) async throws
}

extension CuyPayAPI {
    func savedAccounts() async -> [SavedAccount] { [] }
    func activateSavedAccount(_ account: SavedAccount) async throws -> User { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func removeSavedAccount(id: String) async {}

    func createCollectorPix(amountBrlMinor: Int64) async throws -> CollectorCollectionItem {
        try await createCollectorPix(amountBrlMinor: amountBrlMinor, idempotencyKey: nil)
    }

    func businessSignupVerify(otpId: String, code: String) async throws -> AuthSession {
        try await businessSignupVerify(otpId: otpId, code: code, deviceName: nil, devicePublicKey: nil)
    }

    func businessLoginVerify(otpId: String, code: String) async throws -> AuthSession {
        try await businessLoginVerify(otpId: otpId, code: code, deviceName: nil, devicePublicKey: nil)
    }

    func businessCollections() async throws -> BusinessCollectionsResponse {
        try await businessCollections(collectorId: nil, country: nil, status: nil)
    }

    func businessCollections(country: String?, status: String?) async throws -> BusinessCollectionsResponse {
        try await businessCollections(collectorId: nil, country: country, status: status)
    }

    func createBusinessAccount(label: String) async throws -> BusinessAccountItem {
        try await createBusinessAccount(label: label, usageMode: "multiple_use")
    }

    // Defaults para clientes mock/preview (APIClient sobrescribe todos estos métodos en vivo)
    func collectorCountries() async throws -> CollectorCountriesResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func registerCollector(_ request: RegisterCollectorRequest) async throws -> RegisterCollectorResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func loginCollector(_ request: LoginCollectorRequest) async throws -> RegisterCollectorResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorSignup(_ request: CollectorSignupRequest) async throws -> BusinessOtpChallengeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorSignupVerify(_ request: CollectorSignupVerifyRequest) async throws -> RegisterCollectorResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorStartIdentity(entityType: String) async throws -> CollectorIdentityStartResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorMe() async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorSumsubToken() async throws -> SumsubCollectorTokenResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func submitCollectorQuestionnaire(_ request: SourceOfFundsRequest) async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessSumsubToken() async throws -> SumsubCollectorTokenResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func submitBusinessQuestionnaire(_ request: SourceOfFundsRequest) async throws -> QuestionnaireSubmitResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func refreshCollectorKycLink() async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func lookupCompanyCode(_ code: String) async throws -> CompanyCodeLookupResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func linkCollectorToCompany(_ code: String) async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func updateCollectorLanguage(_ language: String) async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createCollectorPix(amountBrlMinor: Int64, idempotencyKey: String?) async throws -> CollectorCollectionItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorCollections() async throws -> CollectorCollectionsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func collectorCollection(id: String) async throws -> CollectorCollectionItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func cancelCollectorCollection(id: String) async throws -> CollectorCollectionItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessSignup(_ request: BusinessSignupRequest) async throws -> BusinessOtpChallengeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessSignupVerify(otpId: String, code: String, deviceName: String?, devicePublicKey: String?) async throws -> AuthSession { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessLogin(email: String, password: String) async throws -> BusinessOtpChallengeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessLoginVerify(otpId: String, code: String, deviceName: String?, devicePublicKey: String?) async throws -> AuthSession { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessOverview() async throws -> BusinessOverviewResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessPayments() async throws -> BusinessPaymentsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessCompanyCode() async throws -> BusinessCompanyCodeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func regenerateBusinessCompanyCode() async throws -> BusinessCompanyCodeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessCollectors() async throws -> BusinessCollectorsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessCollectorPhotoData(id: String) async -> Data? { nil }
    func approveBusinessCollector(id: String, limitPerCollectionMinor: Int64?, limitDailyMinor: Int64?) async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func blockBusinessCollector(id: String, reason: String?) async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func updateBusinessCollectorLimits(id: String, limitPerCollectionMinor: Int64?, limitDailyMinor: Int64?) async throws -> CollectorMeResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessCollections(collectorId: String?, country: String?, status: String?) async throws -> BusinessCollectionsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func retryBusinessCollection(id: String) async throws -> CollectorCollectionItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessDispersions() async throws -> BusinessDispersionsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createBusinessDispersion(_ request: BusinessDispersionRequest) async throws -> BusinessDispersionItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessQrs() async throws -> BusinessQrsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createBusinessQr() async throws -> BusinessQrDTO { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createBusinessKey(_ request: CreateBusinessKeyRequest) async throws -> BusinessKeyDTO { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func deleteBusinessKey() async throws { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func resolveBusinessBrebTarget(value: String) async throws -> BusinessBrebTarget { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func startBusinessBrebSendOtp() async throws -> BusinessBrebOtpChallenge { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func sendBusinessBreb(_ request: BusinessBrebSendRequest) async throws -> BusinessBrebSendResult { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessAccounts() async throws -> BusinessAccountsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createBusinessAccount(label: String, usageMode: String) async throws -> BusinessAccountItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessAccountQr(id: String) async throws -> BusinessQrDTO { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func deleteBusinessAccount(id: String) async throws { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessCards() async throws -> BusinessCardsResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createBusinessCard(recipientName: String, label: String, amountMinor: Int64) async throws -> BusinessCardItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func fundBusinessCard(id: String, amountMinor: Int64) async throws -> BusinessCardItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func updateBusinessCardState(id: String, state: String) async throws -> BusinessCardItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessDevices() async throws -> BusinessDevicesResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func registerBusinessDevice(serialNumber: String, label: String) async throws -> BusinessDeviceItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func testBusinessDeviceVoice(id: String) async throws { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func businessBeneficiaries() async throws -> BusinessBeneficiariesResponse { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func createBusinessBeneficiary(_ request: CreateBusinessBeneficiaryRequest) async throws -> BusinessBeneficiaryItem { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }
    func deleteBusinessBeneficiary(id: String) async throws { throw APIError.server(status: 501, code: .providerError, message: "No disponible en modo demo", limit: nil) }

    func issueVirtualCard(label: String?) async throws -> CardItem {
        try await issueVirtualCard(label: label, kind: .fixed, purpose: .personal)
    }

    func createBrebKey() async throws -> BrebKey {
        try await createBrebKey(preferredAlias: nil)
    }

    func changeBrebKey() async throws -> BrebKey {
        try await changeBrebKey(preferredAlias: nil)
    }

    func resolveAlias(_ alias: String) async throws -> AliasResolution {
        try await resolveAlias(alias, qrPayload: nil)
    }

    func transferPreview(beneficiaryId: String, amountMinor: Int64) async throws -> TransferPreview {
        try await transferPreview(beneficiaryId: Optional(beneficiaryId), resolutionId: nil, amountMinor: amountMinor)
    }

    func createTransfer(beneficiaryId: String, amountMinor: Int64, description: String?, idempotencyKey: String) async throws -> WalletTransaction {
        try await createTransfer(
            beneficiaryId: Optional(beneficiaryId),
            resolutionId: nil,
            amountMinor: amountMinor,
            description: description,
            idempotencyKey: idempotencyKey
        )
    }

    func updateCardStatus(id: String, state: String) async throws -> CardItem {
        try await updateCardStatus(id: id, state: state, preservePocket: nil)
    }

    func wallets(syncDeposits: Bool) async throws -> [Wallet] {
        _ = syncDeposits
        return try await wallets()
    }

    func registerPushToken(_ token: String, environment: String) async throws {
        _ = token
        _ = environment
    }

    func unregisterPushToken() async throws {}
}

/// Textos del diálogo de Face ID para cada operación firmada.
enum SignReason {
    static var login: String { String(localized: "Ingresa a Neo") }
    static var createBrebKey: String { String(localized: "Confirma la generación de tu llave Bre-B") }
    static var changeBrebKey: String { String(localized: "Confirma la generación de tu nueva llave Bre-B") }
    static var deleteBrebKey: String { String(localized: "Confirma la eliminación de tu llave Bre-B") }
    static var issueCard: String { String(localized: "Autoriza la emisión de tu tarjeta virtual") }
    static var updateCardStatus: String { String(localized: "Confirma el cambio de estado de tu tarjeta") }
    static var fundCard: String { String(localized: "Autoriza recargar el bolsillo de tu tarjeta") }
    static var withdrawCard: String { String(localized: "Autoriza mover saldo de tu tarjeta a tu cuenta principal") }
    static var tokenizeApplePay: String { String(localized: "Autoriza vincular tu tarjeta a Apple Pay") }
    static var createBeneficiary: String { String(localized: "Confirma la inscripción del beneficiario") }
    static var deleteBeneficiary: String { String(localized: "Confirma la eliminación del beneficiario") }
    static var transfer: String { String(localized: "Autoriza el envío") }
    static var conversion: String { String(localized: "Autoriza la conversión") }
    static var deleteDevice: String { String(localized: "Confirma la eliminación del dispositivo") }
    static var createSavingsBlock: String { String(localized: "Autoriza el bloqueo en tu Bolsillo de Ahorro") }
    static var applyLoan: String { String(localized: "Firma electrónicamente tu Pagaré y Carta de Instrucciones") }
    static var payLoan: String { String(localized: "Autoriza el pago de tu crédito CuyPay") }
}

