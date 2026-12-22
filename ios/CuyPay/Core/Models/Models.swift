import Foundation

// Modelos del contrato `docs/API_CONTRACT.md` (v1). Todos los montos en unidades menores (`Int64`).
// Los enums de estado decodifican valores desconocidos como `.unknown` para no romper la app
// si el backend agrega estados nuevos.

// MARK: - Auth

struct User: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var firstName: String
    var lastName: String
    var email: String
    var phone: String
    var phoneVerified: Bool? = nil
    var emailVerified: Bool? = nil
    var country: String
    var accountType: String? = nil
    var kycStatus: KYCStatus
    var tier: UserTier
    var createdAt: Date
    /// Nombre verificado con el documento (Sumsub/Foxbit): no se puede editar en la app.
    var identityLocked: Bool? = nil
    /// Metadatos enmascarados del documento verificado en Sumsub (solo lectura).
    var documentType: String? = nil
    var documentNumberMasked: String? = nil

    var isCollector: Bool { accountType == "collector" }
    var isBusiness: Bool { accountType == "business" }

    var fullName: String { "\(firstName) \(lastName)" }

    /// Nombre con inicial en mayúscula por palabra (evita "bryan David" sin alterar apellidos compuestos).
    var displayFullName: String {
        let words = fullName.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(separator: " ", omittingEmptySubsequences: true)
        return words.map { word in
            let s = String(word)
            if s.count > 1 && (s == s.lowercased() || s == s.uppercased()) {
                return s.localizedCapitalized
            }
            guard let first = s.first else { return s }
            return String(first).uppercased() + s.dropFirst()
        }.joined(separator: " ")
    }

    /// Celular formateado para lectura bancaria (`+57 315 410 3792`).
    var formattedPhone: String {
        let digits = phone.filter(\.isASCIIDigit)
        if digits.count == 12, digits.hasPrefix("57") {
            let local = Array(digits.dropFirst(2))
            return "+57 \(String(local[0..<3])) \(String(local[3..<6])) \(String(local[6..<10]))"
        }
        return phone
    }

    var documentSummary: String? {
        guard let masked = documentNumberMasked, !masked.isEmpty else { return nil }
        let label: String
        switch documentType {
        case "cedula_ciudadania": label = "C.C."
        case "cedula_extranjeria": label = "C.E."
        case "pasaporte": label = "Pasaporte"
        default: label = "Documento"
        }
        return "\(label) \(masked)"
    }

    var initials: String {
        let first = firstName.first.map(String.init) ?? ""
        let last = lastName.first.map(String.init) ?? ""
        return (first + last).uppercased()
    }

    var hasPlaceholderEmail: Bool {
        let clean = email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return clean.isEmpty
            || clean == "usuario@neolatam.com"
            || clean == "usuario@cuypay.com"
            || clean.hasSuffix("@pendiente.neolatam.com")
            || clean.hasSuffix("@pendiente.cuypay.com")
    }

    var hasPlaceholderName: Bool {
        firstName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "usuario" &&
            lastName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "cuypay"
    }

    var hasPlaceholderContact: Bool {
        hasPlaceholderEmail || hasPlaceholderName
    }
}

enum KYCStatus: String, Codable, Hashable, Sendable {
    case notStarted = "not_started"
    case pending
    case approved
    case rejected
    case retry
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = KYCStatus(rawValue: raw) ?? .unknown
    }
}

enum UserTier: String, Codable, Hashable, Sendable {
    case basic
    case full
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = UserTier(rawValue: raw) ?? .unknown
    }
}

struct AuthSession: Codable, Hashable, Sendable {
    var accessToken: String
    var refreshToken: String
    var expiresIn: Int
    var deviceId: String
    var user: User
}

// MARK: - Nuevo dispositivo (códigos + rostro)

/// Reto que el backend devuelve cuando se ingresa desde un dispositivo no reconocido.
struct LoginStepUp: Codable, Hashable, Sendable {
    var ticketId: String
    var phoneMasked: String
    var emailMasked: String
    var requiresFace: Bool
    var requiresEmail: Bool? = nil
    var expiresAt: String?

    /// El backend omite el código de correo si la cuenta no tiene un correo real.
    var needsEmailCode: Bool { requiresEmail ?? !emailMasked.isEmpty }
}

/// Respuesta de `POST /auth/login/password`: sesión (dispositivo conocido) o reto de nuevo dispositivo.
enum LoginPasswordResult: Sendable {
    case session(AuthSession)
    case stepUp(LoginStepUp)
}

struct LoginPasswordEnvelope: Decodable, Sendable {
    var stepUp: LoginStepUp?
}

/// `POST /auth/password/forgot`: siempre responde con un reto (códigos + rostro si aplica).
struct ForgotPasswordRequest: Codable, Hashable, Sendable {
    var phone: String
    var newPassword: String
    var deviceName: String?
    var devicePublicKey: String?
}

struct StepUpVerifyRequest: Codable, Hashable, Sendable {
    var ticketId: String
    var phoneCode: String
    var emailCode: String?
}

struct StepUpTicketRequest: Codable, Hashable, Sendable {
    var ticketId: String
}

/// Token de Sumsub para la validación facial (prueba de vida + comparación con tu verificación).
struct FaceSession: Codable, Hashable, Sendable {
    var ticketId: String? = nil
    var actionId: String? = nil
    var token: String
    var levelName: String
}

enum StepUpVerifyResult: Sendable {
    case session(AuthSession)
    case face(FaceSession)
}

struct StepUpVerifyEnvelope: Decodable, Sendable {
    var face: FaceSession?
}

struct FaceStartRequest: Codable, Hashable, Sendable {
    var purpose: String
}

struct FaceActionRequest: Codable, Hashable, Sendable {
    var actionId: String
}

struct FaceProofResponse: Codable, Hashable, Sendable {
    var faceProof: String
    var expiresAt: Date
}

struct OTPRequestResponse: Codable, Hashable, Sendable {
    var otpId: String
    var expiresAt: Date
    var channel: String? = nil
}

struct OTPVerifyRequest: Codable, Hashable, Sendable {
    var otpId: String
    var phone: String
    var otpCode: String
}

struct OTPVerifyResponse: Codable, Hashable, Sendable {
    var verified: Bool
    var otpId: String
    var phone: String
}

struct RegisterRequest: Codable, Hashable, Sendable {
    var otpId: String
    var otpCode: String
    var phone: String
    var email: String
    var firstName: String
    var lastName: String
    var country: String = "CO"
    var deviceName: String
    var devicePublicKey: String
    var password: String? = nil
}

struct DeleteAccountRequest: Codable, Hashable, Sendable {
    var password: String? = nil
    var reason: String? = nil
}

struct DeleteAccountResponse: Codable, Hashable, Sendable {
    var deleted: Bool
    var closed: Bool? = nil
    var deletedAt: Date? = nil
    var retentionUntil: Date? = nil
}

struct UpdateProfileRequest: Codable, Hashable, Sendable {
    var firstName: String? = nil
    var lastName: String? = nil
    var email: String? = nil
    var phone: String? = nil
    var otpId: String? = nil
    var otpCode: String? = nil
}

enum ContactOTPChannel: String, Codable, Hashable, Sendable {
    case whatsapp
    case sms
    case email
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ContactOTPChannel(rawValue: raw) ?? .unknown
    }
}

struct ContactOTPRequest: Codable, Hashable, Sendable {
    var phone: String? = nil
    var email: String? = nil
    var channel: String? = nil
}

struct ContactOTPResponse: Codable, Hashable, Sendable {
    var otpId: String
    var channel: ContactOTPChannel
    var maskedDestination: String
    var expiresAt: Date
    var emailOtpAvailable: Bool? = nil
}

struct ConfirmContactUpdateRequest: Codable, Hashable, Sendable {
    var otpId: String
    var otpCode: String
    var firstName: String? = nil
    var lastName: String? = nil
    var email: String? = nil
    var phone: String? = nil
    var faceProof: String? = nil
}

struct LoginPasswordRequest: Codable, Hashable, Sendable {
    var phone: String
    var password: String
    var deviceName: String?
    var devicePublicKey: String?
}

struct AuthChallenge: Codable, Hashable, Sendable {
    var challengeId: String
    var nonce: String
    var expiresAt: Date
}

// MARK: - KYC

struct SumsubTokenResponse: Codable, Hashable, Sendable {
    var token: String
    var levelName: String
    var expiresAt: Date
}

struct KYCStatusResponse: Codable, Hashable, Sendable {
    var status: KYCStatus
    var tier: UserTier
    var reviewAnswer: String?
    var rejectLabels: [String]?
}

// MARK: - Wallets

struct Wallet: Codable, Hashable, Sendable, Identifiable {
    var currency: Currency
    var balanceMinor: Int64
    var availableMinor: Int64
    var heldMinor: Int64

    var id: Currency { currency }
    var balance: Money { Money(minorUnits: balanceMinor, currency: currency) }
    var available: Money { Money(minorUnits: availableMinor, currency: currency) }
    var held: Money { Money(minorUnits: heldMinor, currency: currency) }
}

struct ItemsResponse<Item: Codable & Sendable>: Codable, Sendable {
    var items: [Item]
}

// MARK: - Bre-B

struct BrebKey: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var type: String? = "alias"
    var alias: String
    var status: BrebKeyStatus
    var holderName: String
    var provider: String? = nil
    var qrPayload: String? = nil
    var createdAt: Date
}

enum BrebKeyStatus: String, Codable, Hashable, Sendable {
    case active
    case blocked
    case pending
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = BrebKeyStatus(rawValue: raw) ?? .unknown
    }
}

struct CreateBrebKeyRequest: Codable, Hashable, Sendable {
    var preferredAlias: String?
}

// MARK: - Llave Pix (recibir reales; se convierten automáticamente a COP)

struct PixKeyInfo: Codable, Hashable, Sendable {
    var status: PixKeyStatus
    var id: String?
    var key: String?
    var keyType: String?
    var holderName: String?
    var bankName: String?
    var requestedAt: Date?
    var assignedAt: Date?
    var rejectionReason: String?

    static let none = PixKeyInfo(status: .none)

    /// Nombre legible del tipo de llave Pix.
    var keyTypeLabel: String? {
        switch keyType {
        case "cpf": "CPF"
        case "cnpj": "CNPJ"
        case "email": String(localized: "Correo")
        case "phone": String(localized: "Teléfono")
        case "random": String(localized: "Llave aleatoria")
        default: nil
        }
    }
}

enum PixKeyStatus: String, Codable, Hashable, Sendable {
    case none
    case requested
    case active
    case rejected

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PixKeyStatus(rawValue: raw) ?? .none
    }
}

/// Cotización para recibir BRL por PIX dinámico (Ia2Pay) con acreditación automática en COP.
struct PixReceiveQuote: Codable, Hashable, Sendable {
    var amountBrlMinor: Int64
    var amountCopMinor: Int64
    var rate: Double
    var midRate: Double
    var spreadBps: Int
    var rateUpdatedAt: Date
    var ia2payBrlPerUsdt: Double?
    var providerReady: Bool

    var amountBrl: Money { Money(minorUnits: amountBrlMinor, currency: .brl) }
    var amountCop: Money { Money(minorUnits: amountCopMinor, currency: .cop) }
}

enum PixOrderStatus: String, Codable, Hashable, Sendable {
    case open
    case processing
    case completed
    case canceled
    case expired
    case failed
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PixOrderStatus(rawValue: raw) ?? .unknown
    }

    var isPending: Bool { self == .open || self == .processing }

    var label: String {
        switch self {
        case .open: String(localized: "Esperando pago")
        case .processing: String(localized: "Procesando")
        case .completed: String(localized: "Pagada")
        case .canceled: String(localized: "Cancelada")
        case .expired: String(localized: "Expirada")
        case .failed: String(localized: "Fallida")
        case .unknown: String(localized: "En curso")
        }
    }
}

/// Orden ReceivePix (QR dinámico BRL → conversión automática a COP).
struct PixOrderItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var providerOrderId: String
    var provider: String
    var amountBrlMinor: Int64
    var quotedCopMinor: Int64
    var cryptoAmountUsdt: Double?
    var pixCode: String
    var status: PixOrderStatus
    var transactionId: String?
    var createdAt: Date
    var updatedAt: Date
    var paidAt: Date?
    var payerName: String? = nil
    var payerDocument: String? = nil
    var payerBankIspb: String? = nil
    var endToEndId: String? = nil
    var transactionHash: String? = nil

    var amountBrl: Money { Money(minorUnits: amountBrlMinor, currency: .brl) }
    var quotedCop: Money { Money(minorUnits: quotedCopMinor, currency: .cop) }
}

struct CreatePixOrderRequest: Codable, Hashable, Sendable {
    var amountBrlMinor: Int64
    var idempotencyKey: String? = nil
}

// MARK: - Perú (Culqi: Yape, Plin y Tarjetas → COP)

struct PeruReceiveQuote: Codable, Hashable, Sendable {
    var amountPenMinor: Int64
    var amountCopMinor: Int64
    var ratePenToCop: Double
    var marketRatePenToCop: Double?
    var spreadBps: Int
    var minPenMinor: Int64
    var maxPenMinor: Int64
    var yapeMaxPenMinor: Int64
    var plinMaxPenMinor: Int64
    var provider: String
    var mode: String?

    var quotedCop: Money { Money(minorUnits: amountCopMinor, currency: .cop) }
}

struct PeruOrderItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var providerOrderId: String
    var orderNumber: String
    var amountPenMinor: Int64
    var quotedCopMinor: Int64
    var ratePenToCop: Double
    var paymentUrl: String
    var paymentCode: String?
    var paymentMethod: String?
    var payerLabel: String?
    var description: String
    var status: PixOrderStatus
    var transactionId: String?
    var expiresAt: Date
    var createdAt: Date
    var updatedAt: Date
    var paidAt: Date?

    var quotedCop: Money { Money(minorUnits: quotedCopMinor, currency: .cop) }

    var formattedPen: String {
        let value = Double(amountPenMinor) / 100.0
        return String(format: "S/ %.2f", value)
    }
}

struct CreatePeruOrderRequest: Codable, Hashable, Sendable {
    var amountPenMinor: Int64
    var description: String? = nil
    var idempotencyKey: String? = nil
}

// MARK: - Tarjetas (Cards & Apple Pay)

struct CardItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var cardType: String
    var status: CardItemStatus
    var label: String
    var lastFour: String
    var brand: String
    var currency: Currency
    var createdAt: Date
    var updatedAt: Date
    var holderName: String? = nil
    var balanceMinor: Int64? = nil
    var availableMinor: Int64? = nil
    /// "fixed" | "temporary". Ausente en backends antiguos ⇒ FIJA.
    var kind: String? = nil
    /// "personal" | "family" | "friend" | "online" | "other".
    var purpose: String? = nil
    /// Solo tarjetas temporales: momento en que se cancelan automáticamente.
    var expiresAt: Date? = nil
    var canceledReason: String? = nil

    var maskedPan: String {
        "•••• " + lastFour
    }

    var pocketBalance: Money {
        Money(minorUnits: availableMinor ?? balanceMinor ?? 0, currency: currency)
    }

    var cardKind: VirtualCardKind {
        VirtualCardKind(rawValue: kind ?? "") ?? .fixed
    }

    var cardPurpose: VirtualCardPurpose {
        VirtualCardPurpose(rawValue: purpose ?? "") ?? .personal
    }

    var isTemporary: Bool { cardKind == .temporary }

    /// Una temporal vencida ya no se puede usar aunque el backend aún no la haya marcado como cancelada.
    func isExpired(now: Date = Date()) -> Bool {
        guard isTemporary, let expiresAt else { return false }
        return expiresAt <= now
    }

    /// Tarjeta vigente: no cancelada ni temporal vencida.
    func isUsable(now: Date = Date()) -> Bool {
        status != .canceled && !isExpired(now: now)
    }

    /// "Vence en 23 h 12 min" para tarjetas temporales.
    func expiryCountdown(now: Date = Date()) -> String? {
        guard isTemporary, let expiresAt else { return nil }
        let remaining = Int(expiresAt.timeIntervalSince(now))
        guard remaining > 0 else { return String(localized: "Vencida") }
        let hours = remaining / 3600
        let minutes = (remaining % 3600) / 60
        if hours > 0 {
            return String(localized: "Vence en \(hours) h \(minutes) min")
        }
        return String(localized: "Vence en \(max(minutes, 1)) min")
    }
}

/// FIJA: dura hasta que el cliente la elimine. TEMPORAL: se cancela sola 24 h después de crearse.
enum VirtualCardKind: String, Codable, Hashable, Sendable, CaseIterable, Identifiable {
    case fixed
    case temporary

    var id: String { rawValue }
}

/// Para quién / para qué es la tarjeta virtual adicional.
enum VirtualCardPurpose: String, Codable, Hashable, Sendable, CaseIterable, Identifiable {
    case personal
    case family
    case friend
    case online
    case other

    var id: String { rawValue }

    var title: String {
        switch self {
        case .personal: String(localized: "Para mí")
        case .family: String(localized: "Familiar")
        case .friend: String(localized: "Amigo")
        case .online: String(localized: "Compras online")
        case .other: String(localized: "Otro")
        }
    }

    var systemImage: String {
        switch self {
        case .personal: "person.fill"
        case .family: "figure.2.and.child.holdinghands"
        case .friend: "person.2.fill"
        case .online: "cart.fill"
        case .other: "sparkles"
        }
    }

    var defaultLabel: String {
        switch self {
        case .personal: "Neo Virtual"
        case .family: "Familiar"
        case .friend: "Amigo"
        case .online: "Compras online"
        case .other: "Tarjeta adicional"
        }
    }
}

enum CardItemStatus: String, Codable, Hashable, Sendable {
    case active
    case frozen
    case canceled
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CardItemStatus(rawValue: raw) ?? .unknown
    }
}

struct IssueCardRequest: Codable, Hashable, Sendable {
    var label: String?
    var kind: String? = nil
    var purpose: String? = nil
}

struct UpdateCardStatusRequest: Codable, Hashable, Sendable {
    var state: String
    var preservePocket: Bool? = nil
}

struct UpdateCardLabelRequest: Codable, Hashable, Sendable {
    var label: String
}

struct CardPocketSummary: Codable, Hashable, Sendable {
    var currency: Currency
    var balanceMinor: Int64
    var availableMinor: Int64
    var mainAvailableMinor: Int64

    var available: Money { Money(minorUnits: availableMinor, currency: currency) }
    var mainAvailable: Money { Money(minorUnits: mainAvailableMinor, currency: currency) }
}

struct CardPocketTransferRequest: Codable, Hashable, Sendable {
    var amountMinor: Int64
    var idempotencyKey: String
}

struct CardPocketTransferResponse: Codable, Hashable, Sendable {
    var card: CardItem
    var pocketBalanceMinor: Int64
    var mainAvailableMinor: Int64
    var transaction: WalletTransaction
}

struct CardLookUrlResponse: Codable, Hashable, Sendable {
    var url: String
}

struct ApplePayTokenizeRequest: Codable, Hashable, Sendable {
    var certificates: [String]
    var nonce: String
    var nonceSignature: String
}

struct ApplePayTokenizeResponse: Codable, Hashable, Sendable {
    var activationData: String
    var encryptedPassData: String
    var ephemeralPublicKey: String
}

struct SecuritySettingsResponse: Codable, Hashable, Sendable {
    var idleTimeoutMinutes: Int
    var autoLockSeconds: Int
    var biometryRequired: Bool
    var hasPassword: Bool? = nil
    var allowedIdleOptions: [Int]
    /// Si es `true`, cambiar contraseña o celular/correo pide validación facial.
    var faceRequired: Bool? = nil
    /// Indica si el envío de códigos OTP por correo está activo.
    var emailOtpAvailable: Bool? = nil
}

struct ChangePasswordRequest: Codable, Hashable, Sendable {
    var currentPassword: String? = nil
    var newPassword: String
    var faceProof: String? = nil
}

struct ChangePasswordResponse: Codable, Hashable, Sendable {
    var updated: Bool
}

// MARK: - Beneficiarios

struct AliasResolution: Codable, Hashable, Sendable {
    var resolutionId: String
    var alias: String
    var holderName: String
    var holderNameFull: String
    var documentType: String
    var documentMasked: String
    var bankName: String
    var expiresAt: Date
    var isMerchant: Bool? = nil
    var merchantName: String? = nil
    var suggestedAmountMinor: Int64? = nil
    var suggestedReference: String? = nil

    var isMerchantAccount: Bool {
        isMerchant == true ||
            documentType.uppercased() == "NIT" ||
            (alias.count == 10 && alias.hasPrefix("00") && alias.allSatisfy(\.isASCIIDigit))
    }
}

struct Beneficiary: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var alias: String
    var holderName: String
    var nickname: String?
    var bankName: String
    var status: BeneficiaryStatus
    var aml: AMLCheck?
    var createdAt: Date

    /// Nombre para mostrar (apodo si existe).
    var displayName: String {
        if let nickname, !nickname.trimmingCharacters(in: .whitespaces).isEmpty { return nickname }
        return holderName
    }

    var initials: String {
        let parts = holderName.split(separator: " ")
        let letters = parts.prefix(2).compactMap(\.first).map(String.init)
        return letters.joined().uppercased()
    }
}

enum BeneficiaryStatus: String, Codable, Hashable, Sendable {
    case active
    case pendingReview = "pending_review"
    case rejected
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = BeneficiaryStatus(rawValue: raw) ?? .unknown
    }
}

struct AMLCheck: Codable, Hashable, Sendable {
    var provider: String
    var result: AMLResult
    var referenceId: String?
    var checkedAt: Date?
}

enum AMLResult: String, Codable, Hashable, Sendable {
    case clear
    case hit
    case review
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = AMLResult(rawValue: raw) ?? .unknown
    }
}

struct ResolveAliasRequest: Codable, Hashable, Sendable {
    var alias: String
    var qrPayload: String? = nil
}

struct CreateBeneficiaryRequest: Codable, Hashable, Sendable {
    var resolutionId: String
    var nickname: String?
}

// MARK: - Envíos

struct TransferPreviewRequest: Codable, Hashable, Sendable {
    var beneficiaryId: String? = nil
    var resolutionId: String? = nil
    var amountMinor: Int64
}

struct TransferPreview: Codable, Hashable, Sendable {
    var amountMinor: Int64
    var feeMinor: Int64
    var totalMinor: Int64
    var currency: Currency
    var limits: LimitsSnapshot

    var amount: Money { Money(minorUnits: amountMinor, currency: currency) }
    var fee: Money { Money(minorUnits: feeMinor, currency: currency) }
    var total: Money { Money(minorUnits: totalMinor, currency: currency) }
}

struct CreateTransferRequest: Codable, Hashable, Sendable {
    var beneficiaryId: String? = nil
    var resolutionId: String? = nil
    var amountMinor: Int64
    var description: String? = nil
    var idempotencyKey: String
}

// MARK: - FX

struct FxRate: Codable, Hashable, Sendable {
    var from: Currency
    var to: Currency
    /// No es dinero: es una razón. Usamos `Decimal` para no perder precisión al mostrarla.
    var rate: Decimal
    var inverseRate: Decimal
    var updatedAt: Date
    var history: [FxRatePoint]
}

struct FxRatePoint: Codable, Hashable, Sendable, Identifiable {
    var date: Date
    var rate: Decimal

    var id: Date { date }
}

struct QuoteRequest: Codable, Hashable, Sendable {
    var fromCurrency: Currency
    var toCurrency: Currency
    var amountMinor: Int64
}

struct Quote: Codable, Hashable, Sendable, Identifiable {
    var quoteId: String
    var fromCurrency: Currency
    var toCurrency: Currency
    var fromAmountMinor: Int64
    var feeMinor: Int64
    var toAmountMinor: Int64
    var rate: Decimal
    var expiresAt: Date

    var id: String { quoteId }
    var fromAmount: Money { Money(minorUnits: fromAmountMinor, currency: fromCurrency) }
    var fee: Money { Money(minorUnits: feeMinor, currency: fromCurrency) }
    var amountToConvert: Money { Money(minorUnits: fromAmountMinor - feeMinor, currency: fromCurrency) }
    var toAmount: Money { Money(minorUnits: toAmountMinor, currency: toCurrency) }
}

struct CreateConversionRequest: Codable, Hashable, Sendable {
    var quoteId: String
    var idempotencyKey: String
}

// MARK: - Transacciones

struct WalletTransaction: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var type: TransactionType
    var direction: TransactionDirection
    var currency: Currency
    var amountMinor: Int64
    var feeMinor: Int64
    var status: TransactionStatus
    var title: String
    var subtitle: String?
    var conversion: ConversionDetail?
    var createdAt: Date
    var description: String? = nil
    var failureReason: String? = nil
    var providerRef: String? = nil
    var payerName: String? = nil
    var payerDocument: String? = nil
    var payerBankIspb: String? = nil
    var endToEndId: String? = nil

    var amount: Money { Money(minorUnits: amountMinor, currency: currency) }
    var fee: Money { Money(minorUnits: feeMinor, currency: currency) }
    /// Monto con signo según la dirección (para listas).
    var signedAmount: Money {
        Money(minorUnits: direction == .out ? -amountMinor : amountMinor, currency: currency)
    }
}

enum TransactionType: String, Codable, Hashable, Sendable {
    case deposit
    case transfer
    case conversion
    case cardPocket = "card_pocket"
    case cardPurchase = "card_purchase"
    case savings
    case loan
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TransactionType(rawValue: raw) ?? .unknown
    }
}

enum TransactionDirection: String, Codable, Hashable, Sendable {
    case `in`
    case out
}

enum TransactionStatus: String, Codable, Hashable, Sendable {
    case pending
    case completed
    case failed
    case reversed
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TransactionStatus(rawValue: raw) ?? .unknown
    }
}

struct ConversionDetail: Codable, Hashable, Sendable {
    var fromCurrency: Currency
    var fromAmountMinor: Int64
    var toCurrency: Currency
    var toAmountMinor: Int64
    var rate: Decimal

    var fromAmount: Money { Money(minorUnits: fromAmountMinor, currency: fromCurrency) }
    var toAmount: Money { Money(minorUnits: toAmountMinor, currency: toCurrency) }
}

struct TransactionPage: Codable, Hashable, Sendable {
    var items: [WalletTransaction]
    var nextCursor: String?
}

// MARK: - Dispositivos

struct Device: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var createdAt: Date
    var lastUsedAt: Date?
    var current: Bool
    var cooldownEndsAt: Date? = nil
}

// MARK: - Requests auxiliares

struct PhoneRequest: Codable, Hashable, Sendable { var phone: String }
struct DeviceIdRequest: Codable, Hashable, Sendable { var deviceId: String }
struct LoginRequest: Codable, Hashable, Sendable {
    var challengeId: String
    var deviceId: String
    var signature: String
}
struct RefreshRequest: Codable, Hashable, Sendable { var refreshToken: String }
struct RegisterPushTokenRequest: Codable, Hashable, Sendable {
    var token: String
    var environment: String
}
struct RegisterPushTokenResponse: Codable, Hashable, Sendable {
    var registered: Bool
}
struct EmptyResponse: Codable, Hashable, Sendable {}

// MARK: - Bloque de Ahorro (Savings Vault)

struct SavingsRateTier: Codable, Hashable, Sendable, Identifiable {
    var id: Int { termDays }
    var termDays: Int
    var ratePercent: Double
    var enabled: Bool
}

struct SavingsConfig: Codable, Hashable, Sendable {
    var rates: [SavingsRateTier]
    var minAmountMinor: String
    var maxAmountMinor: String
    var contractTerms: String
    var updatedAt: Date

    var minAmount: Money {
        Money(minorUnits: Int64(minAmountMinor) ?? 10_000_00, currency: .cop)
    }
    var maxAmount: Money {
        Money(minorUnits: Int64(maxAmountMinor) ?? 100_000_000_00, currency: .cop)
    }
}

enum SavingsBlockStatus: String, Codable, Hashable, Sendable {
    case active
    case maturingSoon = "maturing_soon"
    case completed
    case cancelled
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        if raw == "canceled" || raw == "cancelled" {
            self = .cancelled
        } else {
            self = SavingsBlockStatus(rawValue: raw) ?? .unknown
        }
    }

    var title: String {
        switch self {
        case .active: return "Activo"
        case .maturingSoon: return "Por vencer (<72h)"
        case .completed: return "Reintegrado"
        case .cancelled: return "Cancelado"
        case .unknown: return "Desconocido"
        }
    }
}

struct SavingsBlock: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var termDays: Int
    var principalMinor: String
    var lockedRate: Double
    var expectedYieldMinor: String
    var totalPayoutMinor: String
    var currency: Currency
    var status: SavingsBlockStatus
    var escrowStatus: String? = nil
    var startedAt: Date
    var maturesAt: Date
    var completedAt: Date?

    var principal: Money {
        Money(minorUnits: Int64(principalMinor) ?? 0, currency: currency)
    }
    var expectedYield: Money {
        Money(minorUnits: Int64(expectedYieldMinor) ?? 0, currency: currency)
    }
    var totalPayout: Money {
        Money(minorUnits: Int64(totalPayoutMinor) ?? 0, currency: currency)
    }

    var isEscrowReserved: Bool {
        escrowStatus == "funded_locked" || escrowStatus == "settled"
    }

    var daysRemaining: Int {
        let diff = Calendar.current.dateComponents([.day], from: Date(), to: maturesAt)
        return max(0, diff.day ?? 0)
    }

    var progress: Double {
        let total = maturesAt.timeIntervalSince(startedAt)
        guard total > 0 else { return 1.0 }
        let elapsed = Date().timeIntervalSince(startedAt)
        return min(1.0, max(0.0, elapsed / total))
    }
}

struct SavingsSummary: Codable, Hashable, Sendable {
    var totalPrincipalMinor: String
    var totalExpectedYieldMinor: String? = nil
    var totalYieldEarnedMinor: String
    var activeCount: Int

    var totalPrincipal: Money {
        Money(minorUnits: Int64(totalPrincipalMinor) ?? 0, currency: .cop)
    }
    var totalExpectedYield: Money {
        Money(minorUnits: Int64(totalExpectedYieldMinor ?? "0") ?? 0, currency: .cop)
    }
    var totalYieldEarned: Money {
        Money(minorUnits: Int64(totalYieldEarnedMinor) ?? 0, currency: .cop)
    }
}

struct UserSavingsResponse: Codable, Hashable, Sendable {
    var blocks: [SavingsBlock]
    var summary: SavingsSummary
}

struct CreateSavingsBlockRequest: Codable, Hashable, Sendable {
    var termDays: Int
    var amountMinor: String
}

struct SavingsCertificate: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var holderName: String
    var holderEmail: String
    var holderPhone: String
    var termDays: Int
    var principalMinor: String
    var lockedRate: Double
    var expectedYieldMinor: String
    var totalPayoutMinor: String
    var currency: Currency
    var status: SavingsBlockStatus
    var escrowStatus: String? = nil
    var startedAt: Date
    var maturesAt: Date
    var completedAt: Date?
    var contractAcceptedAt: Date
    var contractTerms: String

    var principal: Money { Money(minorUnits: Int64(principalMinor) ?? 0, currency: currency) }
    var expectedYield: Money { Money(minorUnits: Int64(expectedYieldMinor) ?? 0, currency: currency) }
    var totalPayout: Money { Money(minorUnits: Int64(totalPayoutMinor) ?? 0, currency: currency) }
}

// MARK: - Créditos y Pagarés Electrónicos

struct LoanRateTier: Codable, Hashable, Sendable, Identifiable {
    var id: Int { termDays }
    var termDays: Int
    var rateEaPercent: Double
    var enabled: Bool
}

struct LoanConfig: Codable, Hashable, Sendable {
    var enabled: Bool
    var rates: [LoanRateTier]
    var usuryCeilingEaPercent: Double
    var moratoryRateEaPercent: Double
    var minAmountMinor: String
    var maxAmountMinor: String
    var creditorLegalName: String
    var creditorNit: String
    var creditorDomicile: String
    var updatedAt: Date

    var minAmount: Money {
        Money(minorUnits: Int64(minAmountMinor) ?? 100_000_00, currency: .cop)
    }
    var maxAmount: Money {
        Money(minorUnits: Int64(maxAmountMinor) ?? 10_000_000_00, currency: .cop)
    }
}

enum LoanStatus: String, Codable, Hashable, Sendable {
    case pendingReview = "pending_review"
    case approvedActive = "approved_active"
    case paid
    case overdue
    case rejected
    case cancelled
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        if raw == "canceled" || raw == "cancelled" {
            self = .cancelled
        } else {
            self = LoanStatus(rawValue: raw) ?? .unknown
        }
    }

    var title: String {
        switch self {
        case .pendingReview: return "En estudio"
        case .approvedActive: return "Activo"
        case .paid: return "Pagado · Paz y Salvo"
        case .overdue: return "En mora"
        case .rejected: return "No aprobado"
        case .cancelled: return "Cancelado"
        case .unknown: return "En proceso"
        }
    }
}

enum PromissoryNoteStatus: String, Codable, Hashable, Sendable {
    case signedCustody = "signed_custody"
    case activeEnforceable = "active_enforceable"
    case cancelledPaid = "cancelled_paid"
    case voidedRejected = "voided_rejected"
    case unknown

    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PromissoryNoteStatus(rawValue: raw) ?? .unknown
    }

    var title: String {
        switch self {
        case .signedCustody: return "Firmado en custodia"
        case .activeEnforceable: return "Vigente con mérito ejecutivo"
        case .cancelledPaid: return "Cancelado · Paz y Salvo"
        case .voidedRejected: return "Anulado sin desembolso"
        case .unknown: return "Registrado"
        }
    }
}

struct LoanDebtorInfo: Codable, Hashable, Sendable {
    var fullName: String
    var documentType: String
    var documentNumber: String
    var email: String
    var phone: String
    var city: String
}

struct LoanCreditorInfo: Codable, Hashable, Sendable {
    var legalName: String
    var nit: String
    var domicile: String
}

struct LoanPreviewRequest: Codable, Hashable, Sendable {
    var principalMinor: String
    var termDays: Int
    var purpose: String? = nil
    var documentType: String? = nil
    var documentNumber: String? = nil
    var city: String? = nil
}

struct LoanPreviewResponse: Codable, Hashable, Sendable {
    var principalMinor: String
    var interestMinor: String
    var totalDueMinor: String
    var termDays: Int
    var interestRateEa: Double
    var nominalMonthlyPercent: Double
    var moratoryRateEa: Double
    var usuryCeilingEaPercent: Double
    var currency: Currency
    var estimatedDueAt: Date
    var debtor: LoanDebtorInfo
    var creditor: LoanCreditorInfo
    var documentMarkdown: String
    var documentSha256: String

    var principal: Money { Money(minorUnits: Int64(principalMinor) ?? 0, currency: currency) }
    var interest: Money { Money(minorUnits: Int64(interestMinor) ?? 0, currency: currency) }
    var totalDue: Money { Money(minorUnits: Int64(totalDueMinor) ?? 0, currency: currency) }
}

struct LoanApplyRequest: Codable, Hashable, Sendable {
    var principalMinor: String
    var termDays: Int
    var purpose: String? = nil
    var documentType: String? = nil
    var documentNumber: String? = nil
    var city: String? = nil
    var documentSha256: String
    var acceptedPagare: Bool
    var acceptedInstructionLetter: Bool
    var acceptedCreditBureauAuth: Bool
}

struct LoanItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var userId: String
    var promissoryNoteId: String
    var promissoryNoteNumber: String
    var principalMinor: String
    var termDays: Int
    var interestRateEa: Double
    var nominalMonthlyPercent: Double
    var moratoryRateEa: Double
    var interestMinor: String
    var totalDueMinor: String
    var paidMinor: String
    var principalPaidMinor: String
    var interestPaidMinor: String
    var remainingMinor: String
    var currency: Currency
    var status: LoanStatus
    var purpose: String?
    var debtorFullName: String
    var debtorDocumentType: String
    var debtorDocumentNumber: String
    var debtorEmail: String
    var debtorPhone: String
    var debtorCity: String
    var requestedAt: Date
    var approvedAt: Date?
    var approvedBy: String?
    var disbursedAt: Date?
    var dueAt: Date?
    var paidAt: Date?
    var rejectedAt: Date?
    var rejectedReason: String?
    var daysRemaining: Int?

    var principal: Money { Money(minorUnits: Int64(principalMinor) ?? 0, currency: currency) }
    var interest: Money { Money(minorUnits: Int64(interestMinor) ?? 0, currency: currency) }
    var totalDue: Money { Money(minorUnits: Int64(totalDueMinor) ?? 0, currency: currency) }
    var paid: Money { Money(minorUnits: Int64(paidMinor) ?? 0, currency: currency) }
    var remaining: Money { Money(minorUnits: Int64(remainingMinor) ?? 0, currency: currency) }

    var paymentProgress: Double {
        let total = Double(Int64(totalDueMinor) ?? 0)
        guard total > 0 else { return 0 }
        let paidVal = Double(Int64(paidMinor) ?? 0)
        return min(1.0, max(0.0, paidVal / total))
    }
}

struct UserLoansSummary: Codable, Hashable, Sendable {
    var activeRemainingMinor: String
    var activeCount: Int
    var pendingCount: Int

    var activeRemaining: Money {
        Money(minorUnits: Int64(activeRemainingMinor) ?? 0, currency: .cop)
    }
}

struct UserLoansResponse: Codable, Hashable, Sendable {
    var loans: [LoanItem]
    var summary: UserLoansSummary
}

struct ElectronicSignatureEvidence: Codable, Hashable, Sendable {
    var method: String
    var deviceId: String
    var deviceName: String
    var devicePublicKey: String
    var ecdsaSignatureBase64: String
    var canonicalSha256: String
    var nonce: String
    var timestampSec: Int64
    var signedAt: Date
    var signerIp: String
    var signerUserAgent: String
    var acceptedPagare: Bool
    var acceptedInstructionLetter: Bool
    var acceptedCreditBureauAuth: Bool
}

struct PromissoryNoteDetail: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var number: String
    var loanId: String
    var userId: String
    var status: PromissoryNoteStatus
    var integrityVerified: Bool
    var principalMinor: String
    var interestMinor: String
    var totalDueMinor: String
    var paidMinor: String
    var remainingMinor: String
    var termDays: Int
    var interestRateEa: Double
    var nominalMonthlyPercent: Double
    var moratoryRateEa: Double
    var currency: Currency
    var creditorLegalName: String
    var creditorNit: String
    var creditorDomicile: String
    var debtorFullName: String
    var debtorDocumentType: String
    var debtorDocumentNumber: String
    var debtorEmail: String
    var debtorPhone: String
    var debtorCity: String
    var sumsubApplicantId: String?
    var documentMarkdown: String
    var documentSha256: String
    var signature: ElectronicSignatureEvidence
    var disbursedAt: Date?
    var dueAt: Date?
    var cancelledAt: Date?
    var createdAt: Date
    var printableHtml: String

    var principal: Money { Money(minorUnits: Int64(principalMinor) ?? 0, currency: currency) }
    var interest: Money { Money(minorUnits: Int64(interestMinor) ?? 0, currency: currency) }
    var totalDue: Money { Money(minorUnits: Int64(totalDueMinor) ?? 0, currency: currency) }
    var paid: Money { Money(minorUnits: Int64(paidMinor) ?? 0, currency: currency) }
    var remaining: Money { Money(minorUnits: Int64(remainingMinor) ?? 0, currency: currency) }
}

struct PayLoanRequest: Codable, Hashable, Sendable {
    var amountMinor: String
}

struct PayLoanResponse: Codable, Hashable, Sendable {
    var loan: LoanItem
    var paidAmountMinor: String
    var pazYSalvoIssued: Bool

    var paidAmount: Money { Money(minorUnits: Int64(paidAmountMinor) ?? 0, currency: loan.currency) }
}

// MARK: - Recaudadores (Fase 1 · Foxbit + Código de Empresa)

struct CollectorCountryConfig: Codable, Hashable, Sendable, Identifiable {
    var countryCode: String
    var nameEs: String
    var namePt: String
    var currency: String
    var enabled: Bool
    var collectionProvider: String
    var collectionMethod: String
    var swapPair: String
    var requiresSameTitularPayer: Bool

    var id: String { countryCode }
}

struct CollectorCountriesResponse: Codable, Hashable, Sendable {
    var countries: [CollectorCountryConfig]
    var foxbitEnvironment: String?
}

struct CollectorPermissions: Codable, Hashable, Sendable {
    var canCollect: Bool
    var canTransfer: Bool
    var canWithdraw: Bool
}

struct CollectorAddressInput: Encodable, Sendable {
    var zipCode: String
    var street: String
    var number: String
    var complement: String?
    var neighborhood: String
    var city: String
    var state: String
    var country: String
}

struct CollectorMeResponse: Codable, Hashable, Sendable {
    var userId: String
    var firstName: String
    var lastName: String
    var email: String
    var phone: String
    var accountType: String
    var entityType: String?
    var companyLegalName: String?
    var country: String
    var countryConfig: CollectorCountryConfig?
    var language: String
    var kycStatus: KYCStatus
    var sumsubStatus: KYCStatus?
    var questionnaireCompleted: Bool?
    var foxbitSubMemberSn: String?
    var foxbitKycLevel: String?
    var foxbitVerificationUrl: String?
    var foxbitSyncedAt: Date?
    var foxbitEnvironment: String?
    var companyId: String?
    var companyName: String?
    var linkStatus: String
    var blockReason: String?
    var limitPerCollectionMinor: Int64?
    var limitDailyMinor: Int64?
    /// Fechas del vínculo con la empresa (para las notificaciones dentro de la app).
    var linkedAt: Date?
    var approvedAt: Date?
    var blockedAt: Date?
    /// Registro por pasos: correo confirmado / identidad iniciada / falta CPF-CNPJ para Foxbit.
    var emailVerified: Bool?
    var identityStarted: Bool?
    var needsTaxId: Bool?
    /// Datos para la ventana «Verificación» (CPF/CNPJ enmascarado).
    var taxIdMasked: String?
    var birthDate: String?
    var companyTradeName: String?
    var addressLine: String?
    var occupation: String?
    var sourceOfFunds: String?
    var monthlyIncomeRange: String?
    var isPep: Bool?
    var isUsPerson: Bool?
    var beneficialOwnersCount: Int?
    var permissions: CollectorPermissions
    var providers: CollectorProvidersInfo? = nil
}

struct CollectorProvidersInfo: Codable, Hashable, Sendable {
    var brlCollectionProvider: String? = nil
}

struct RegisterCollectorRequest: Encodable, Sendable {
    var phone: String?
    var email: String
    var firstName: String
    var lastName: String
    var password: String
    var country: String
    var entityType: String?
    var language: String
    var taxIdNumber: String
    var birthDate: String
    var nationality: String?
    var companyLegalName: String?
    var companyTradeName: String?
    var address: CollectorAddressInput?
    var deviceName: String?
    var devicePublicKey: String?
}

struct SumsubCollectorTokenResponse: Codable, Hashable, Sendable {
    var token: String
    var levelName: String
    var applicantId: String?
}

struct BeneficialOwnerInput: Encodable, Sendable {
    var fullName: String
    var taxIdNumber: String
    var birthDate: String
    var ownershipPercent: Double
    var role: String
    var isPep: Bool
    var isUsPerson: Bool
}

struct SourceOfFundsRequest: Encodable, Sendable {
    var occupationOrActivity: String
    var monthlyIncomeOrRevenueRange: String
    var sourceOfFunds: String
    var operationsDescription: String?
    var isPep: Bool
    var isUsPerson: Bool
    var usPersonNumber: String?
    var sameTitularConfirmed: Bool
    var beneficialOwners: [BeneficialOwnerInput]?
    /// CPF/CNPJ y fecha (AAAA-MM-DD) cuando Sumsub no los entregó (necesarios para Foxbit).
    var taxIdNumber: String? = nil
    var birthDate: String? = nil
}

struct QuestionnaireSubmitResponse: Codable, Hashable, Sendable {
    var ok: Bool
    var submittedAt: Date
}

struct LoginCollectorRequest: Encodable, Sendable {
    var identifier: String
    var password: String
    var deviceName: String?
    var devicePublicKey: String?
}

struct RegisterCollectorResponse: Codable, Sendable {
    var accessToken: String
    var refreshToken: String
    var expiresIn: Int
    var deviceId: String
    var user: User
    var collector: CollectorMeResponse

    var authSession: AuthSession {
        AuthSession(
            accessToken: accessToken,
            refreshToken: refreshToken,
            expiresIn: expiresIn,
            deviceId: deviceId,
            user: user
        )
    }
}

/// Registro de Recaudador por pasos: país + correo + contraseña → OTP al correo.
struct CollectorSignupRequest: Encodable, Sendable {
    var email: String
    var password: String
    var country: String
    var language: String
}

struct CollectorSignupVerifyRequest: Encodable, Sendable {
    var otpId: String
    var code: String
    var deviceName: String?
    var devicePublicKey: String? = nil
}

/// «Verificar identidad»: Persona (`individual`) o Empresa (`company`) → token del SDK de Sumsub.
struct CollectorIdentityStartRequest: Encodable, Sendable {
    var entityType: String
}

struct CollectorIdentityStartResponse: Codable, Hashable, Sendable {
    var token: String
    var levelName: String
    var applicantId: String?
    var entityType: String
}

struct CompanyCodeLookupRequest: Encodable, Sendable {
    var companyCode: String
}

struct CompanyCodeLookupResponse: Codable, Hashable, Sendable {
    var companyId: String
    var legalName: String
    var city: String?
    var companyCode: String
}

struct CollectorLanguageRequest: Encodable, Sendable {
    var language: String
}

// MARK: - Cobros PIX de Recaudadores (Fase 2)

struct CreateCollectorPixRequest: Encodable, Sendable {
    var amountBrlMinor: Int64
    var idempotencyKey: String?
}

struct CollectorCollectionLeg: Codable, Hashable, Sendable {
    var leg: String
    var provider: String
    var providerReference: String?
    var status: String
    var failureReason: String?
    var updatedAt: Date
}

struct CollectorCollectionItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var collectorUserId: String
    var collectorName: String
    var companyId: String
    var companyName: String
    var country: String
    var originalCurrency: String
    var originalAmountMinor: Int64
    var appliedRate: Double
    var copAmountMinor: Int64
    var feeMinor: Int64
    var status: String
    var provider: String
    var providerRequestId: String
    var qrCode: String?
    var copyPaste: String?
    var expiresAt: Date
    var remainingSeconds: Int
    var paidAt: Date?
    var depositSn: String?
    var endToEndId: String?
    var payerName: String? = nil
    var payerDocument: String? = nil
    var payerBankIspb: String? = nil
    var transactionHash: String? = nil
    var sweepTransferId: String?
    var companyTransactionId: String?
    var rejectionReason: String?
    var failedLeg: String?
    var failureReason: String?
    var legs: [CollectorCollectionLeg]
    var createdAt: Date
    var updatedAt: Date
}

struct CollectorCollectionsSummary: Codable, Hashable, Sendable {
    var currency: String
    var todayPaidCount: Int
    var todayPaidMinor: Int64
    var totalPaidCount: Int
    var totalPaidMinor: Int64
}

struct CollectorCollectionsResponse: Codable, Hashable, Sendable {
    var summary: CollectorCollectionsSummary
    var collections: [CollectorCollectionItem]
}

// MARK: - Neo Empresas en iOS (Fase 3)

struct BusinessSignupRequest: Encodable, Sendable {
    var legalName: String
    var nit: String
    var representativeName: String
    var representativeDocType: String?
    var representativeDocNumber: String?
    var address: String?
    var city: String?
    var email: String
    var phone: String
    var password: String
}

struct BusinessLoginRequest: Encodable, Sendable {
    var email: String
    var password: String
}

struct BusinessOtpChallengeResponse: Codable, Hashable, Sendable {
    var otpId: String
    var maskedEmail: String
    var expiresAt: Date
}

struct BusinessVerifyCodeRequest: Encodable, Sendable {
    var otpId: String
    var code: String
    var deviceName: String? = nil
    var devicePublicKey: String? = nil
}

struct BusinessProfileDTO: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var legalName: String
    var nit: String
    var representativeName: String
    var representativeDocType: String?
    var representativeDocNumber: String?
    var address: String?
    var city: String?
    var email: String
    var phone: String
    var status: String
    var companyCode: String?
    var reviewNote: String?
    var questionnaireCompleted: Bool?
    var kybStarted: Bool?
}

struct BusinessBalanceDTO: Codable, Hashable, Sendable {
    var currency: String
    var availableMinor: String
    var heldMinor: String

    var availableInt64: Int64 { Int64(availableMinor) ?? 0 }
    var heldInt64: Int64 { Int64(heldMinor) ?? 0 }
}

struct BusinessTransferFeeRule: Codable, Hashable, Sendable {
    var mode: String
    var fixedMinor: Int64
    var percentBps: Int
    var minFeeMinor: Int64
    var maxFeeMinor: Int64?

    func fee(for amountMinor: Int64) -> Int64 {
        guard amountMinor > 0, mode != "none" else { return 0 }
        if mode == "fixed" {
            return max(0, fixedMinor)
        }
        if mode == "percent" {
            let bps = Int64(max(0, percentBps))
            let (hi, lo) = amountMinor.multipliedFullWidth(by: bps)
            let (sumLo, carry) = lo.addingReportingOverflow(5_000)
            let (sumHi, hiOverflow) = hi.addingReportingOverflow(carry ? 1 : 0)
            var calculated: Int64
            if !hiOverflow && sumHi >= 0 && sumHi < 5_000 {
                calculated = Int64(10_000).dividingFullWidth((high: sumHi, low: sumLo)).quotient
            } else {
                let fallback = (Double(amountMinor) * Double(bps) / 10_000.0).rounded()
                calculated = fallback >= Double(Int64.max) ? Int64.max : Int64(max(0, fallback))
            }
            let minFee = max(0, minFeeMinor)
            if calculated < minFee { calculated = minFee }
            if let maxFeeMinor {
                let maxFee = max(0, maxFeeMinor)
                if calculated > maxFee { calculated = maxFee }
            }
            return calculated
        }
        return 0
    }

    func maxSendable(from availableMinor: Int64) -> Int64 {
        guard availableMinor > 0 else { return 0 }
        if mode == "none" { return availableMinor }
        if mode == "fixed" {
            return max(0, availableMinor - max(0, fixedMinor))
        }
        if mode == "percent" {
            var lo: Int64 = 0
            var hi: Int64 = availableMinor
            while lo < hi {
                let diff = hi - lo
                let mid = lo + (diff >> 1) + (diff & 1)
                let f = fee(for: mid)
                let (total, overflow) = mid.addingReportingOverflow(f)
                if !overflow && total <= availableMinor {
                    lo = mid
                } else {
                    hi = mid - 1
                }
            }
            return lo
        }
        return availableMinor
    }
}

struct BusinessOverviewResponse: Codable, Hashable, Sendable {
    var business: BusinessProfileDTO
    var balance: BusinessBalanceDTO
    var recaudoBalance: BusinessBalanceDTO?
    /// Llave Bre-B principal de la empresa (nil si aún no la creó).
    var key: BusinessKeyDTO?
    var transferFeeRule: BusinessTransferFeeRule? = nil
}

struct BusinessKeyDTO: Codable, Hashable, Sendable {
    var id: String
    var status: String
    var key: String?
    var kind: String?
}

struct BusinessQrDTO: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var state: String
    var usageMode: String
    var amountMinor: String?
    var imageDataUrl: String?
    var expiresAt: String?
    var label: String?

    init(
        id: String,
        state: String = "active",
        usageMode: String = "multiple_use",
        amountMinor: String? = nil,
        imageDataUrl: String? = nil,
        expiresAt: String? = nil,
        label: String? = nil
    ) {
        self.id = id
        self.state = state
        self.usageMode = usageMode
        self.amountMinor = amountMinor
        self.imageDataUrl = imageDataUrl
        self.expiresAt = expiresAt
        self.label = label
    }

    private enum CodingKeys: String, CodingKey {
        case id, state, usageMode, amountMinor, imageDataUrl, expiresAt, label
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        state = try c.decodeIfPresent(String.self, forKey: .state) ?? "active"
        usageMode = try c.decodeIfPresent(String.self, forKey: .usageMode) ?? "multiple_use"
        amountMinor = try c.decodeIfPresent(String.self, forKey: .amountMinor)
        imageDataUrl = try c.decodeIfPresent(String.self, forKey: .imageDataUrl)
        expiresAt = try c.decodeIfPresent(String.self, forKey: .expiresAt)
        label = try c.decodeIfPresent(String.self, forKey: .label)
    }
}

struct BusinessQrsResponse: Codable, Hashable, Sendable {
    var items: [BusinessQrDTO]
}

struct BusinessPaymentItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var type: String?
    var direction: String?
    var payerName: String
    var subtitle: String?
    var amountMinor: String
    var currency: String
    var status: String
    var flagged: Bool?
    var providerRef: String?
    var createdAt: Date
    var payerDocument: String? = nil
    var payerBankIspb: String? = nil
    var endToEndId: String? = nil

    var amountInt64: Int64 { Int64(amountMinor) ?? 0 }
}

struct BusinessPaymentsResponse: Codable, Hashable, Sendable {
    var items: [BusinessPaymentItem]
}

struct CreateBusinessKeyRequest: Encodable, Sendable {
    /// "name", "document" o "number".
    var kind: String
    var value: String
}

struct BusinessBeneficiaryItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var holderName: String
    var documentType: String
    var documentNumber: String
    var destinationType: String
    var bankName: String
    var accountType: String
    var accountNumberOrKey: String
    var alias: String?
    var createdAt: String
}

struct BusinessBeneficiariesResponse: Codable, Hashable, Sendable {
    var items: [BusinessBeneficiaryItem]
}

struct CreateBusinessBeneficiaryRequest: Encodable, Sendable {
    var holderName: String
    var documentType: String
    var documentNumber: String
    var destinationType: String
    var bankName: String
    var accountType: String
    var accountNumberOrKey: String
    var alias: String?
}

struct BusinessCompanyCodeResponse: Codable, Hashable, Sendable {
    var companyCode: String
    var updatedAt: Date
}

struct BusinessCollectorsResponse: Codable, Hashable, Sendable {
    var collectors: [CollectorMeResponse]
}

struct BusinessCollectorLimitsRequest: Encodable, Sendable {
    var limitPerCollectionMinor: Int64?
    var limitDailyMinor: Int64?

    private enum CodingKeys: String, CodingKey {
        case limitPerCollectionMinor
        case limitDailyMinor
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let limitPerCollectionMinor {
            try c.encode(limitPerCollectionMinor, forKey: .limitPerCollectionMinor)
        } else {
            try c.encodeNil(forKey: .limitPerCollectionMinor)
        }
        if let limitDailyMinor {
            try c.encode(limitDailyMinor, forKey: .limitDailyMinor)
        } else {
            try c.encodeNil(forKey: .limitDailyMinor)
        }
    }
}

struct BusinessCollectorBlockRequest: Encodable, Sendable {
    var reason: String?
}

struct BusinessCollectionsResponse: Codable, Hashable, Sendable {
    var totalCopMinor: Int64
    var pendingSettlementCount: Int
    var collections: [CollectorCollectionItem]
}

// MARK: - Paridad Web Empresas en iOS (Fase 4: Dispersiones COP, Cuentas, Tarjetas, Dispositivos)

struct BusinessDispersionRequest: Encodable, Sendable {
    var destinationAccount: String
    var destinationHolderName: String
    var amountCopMinor: Int64
    var reference: String?
    var idempotencyKey: String?
    /// Canal de salida del dispersor: "breb" (llave) o "ach" (cuenta bancaria).
    var rail: String? = nil
    var destinationBank: String? = nil
    var destinationAccountType: String? = nil
    var destinationDocumentType: String? = nil
    var destinationDocumentNumber: String? = nil
}

struct BusinessDispersionItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var companyUserId: String
    var amountMinor: Int64
    var currency: String
    var destinationAccount: String
    var destinationHolderName: String
    var reference: String
    var provider: String
    var providerReference: String?
    var status: String
    var failureReason: String?
    var transactionId: String?
    var createdAt: Date
}

/// Resultado de resolver una llave Bre-B (`POST /business/transfers/resolve`).
struct BusinessBrebTarget: Codable, Hashable, Sendable {
    var key: String
    var holderName: String
    var bankName: String?
    var targetId: String?
    var documentType: String?
    var documentNumber: String?
}

struct BusinessBrebOtpChallenge: Codable, Hashable, Sendable {
    var otpId: String
    var maskedEmail: String?
}

struct BusinessBrebSendRequest: Encodable, Sendable {
    var targetKey: String
    var targetId: String?
    var holderName: String
    var amountMinor: Int64
    var description: String?
    var otpId: String
    var code: String
    var idempotencyKey: String
}

struct BusinessBrebSendResult: Codable, Hashable, Sendable {
    var id: String
    var status: String
}

struct BusinessDispersionsResponse: Codable, Hashable, Sendable {
    var dispersorProvider: String
    var dispersorConfigured: Bool
    var items: [BusinessDispersionItem]
}

struct BusinessAccountItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var label: String?
    var alias: String?
    var key: String?
    var status: String
    var balanceMinor: String?
    var usageMode: String?

    init(
        id: String,
        label: String? = nil,
        alias: String? = nil,
        key: String? = nil,
        status: String = "active",
        balanceMinor: String? = nil,
        usageMode: String? = nil
    ) {
        self.id = id
        self.label = label
        self.alias = alias
        self.key = key
        self.status = status
        self.balanceMinor = balanceMinor
        self.usageMode = usageMode
    }

    private enum CodingKeys: String, CodingKey {
        case id, label, alias, key, status, state, balanceMinor, usageMode
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label)
        alias = try c.decodeIfPresent(String.self, forKey: .alias)
        key = try c.decodeIfPresent(String.self, forKey: .key)
        status = try c.decodeIfPresent(String.self, forKey: .state)
            ?? c.decodeIfPresent(String.self, forKey: .status)
            ?? "active"
        balanceMinor = try c.decodeIfPresent(String.self, forKey: .balanceMinor)
        usageMode = try c.decodeIfPresent(String.self, forKey: .usageMode)
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(label, forKey: .label)
        try c.encodeIfPresent(alias, forKey: .alias)
        try c.encodeIfPresent(key, forKey: .key)
        try c.encode(status, forKey: .status)
        try c.encodeIfPresent(balanceMinor, forKey: .balanceMinor)
        try c.encodeIfPresent(usageMode, forKey: .usageMode)
    }
}

struct BusinessAccountsResponse: Codable, Hashable, Sendable {
    var items: [BusinessAccountItem]
}

struct CreateBusinessAccountRequest: Encodable, Sendable {
    var label: String
    var usageMode: String
}

struct BusinessCardItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var label: String?
    var recipientName: String?
    var holderName: String?
    var lastFour: String?
    var status: String
    var balanceMinor: String?

    init(
        id: String,
        label: String? = nil,
        recipientName: String? = nil,
        holderName: String? = nil,
        lastFour: String? = nil,
        status: String = "active",
        balanceMinor: String? = nil
    ) {
        self.id = id
        self.label = label
        self.recipientName = recipientName
        self.holderName = holderName
        self.lastFour = lastFour
        self.status = status
        self.balanceMinor = balanceMinor
    }

    private enum CodingKeys: String, CodingKey {
        case id, label, recipientName, holderName, lastFour, status, balanceMinor, allocatedMinor
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label)
        recipientName = try c.decodeIfPresent(String.self, forKey: .recipientName)
        holderName = try c.decodeIfPresent(String.self, forKey: .holderName)
        lastFour = try c.decodeIfPresent(String.self, forKey: .lastFour)
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "active"
        balanceMinor = try c.decodeIfPresent(String.self, forKey: .balanceMinor)
            ?? c.decodeIfPresent(String.self, forKey: .allocatedMinor)
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(label, forKey: .label)
        try c.encodeIfPresent(recipientName, forKey: .recipientName)
        try c.encodeIfPresent(holderName, forKey: .holderName)
        try c.encodeIfPresent(lastFour, forKey: .lastFour)
        try c.encode(status, forKey: .status)
        try c.encodeIfPresent(balanceMinor, forKey: .balanceMinor)
    }
}

struct BusinessCardsResponse: Codable, Hashable, Sendable {
    var items: [BusinessCardItem]
}

struct CreateBusinessCardRequest: Encodable, Sendable {
    var recipientName: String
    var label: String
    var amountMinor: String
}

struct FundBusinessCardRequest: Encodable, Sendable {
    var amountMinor: String
}

struct UpdateBusinessCardStateRequest: Encodable, Sendable {
    var state: String
}

struct BusinessDeviceItem: Codable, Hashable, Sendable, Identifiable {
    var id: String
    var serialNumber: String
    var label: String?
    var status: String
    var model: String?
}

struct BusinessDevicesResponse: Codable, Hashable, Sendable {
    var items: [BusinessDeviceItem]
}

struct RegisterBusinessDeviceRequest: Encodable, Sendable {
    var serialNumber: String
    var label: String
}
