import Foundation
import Observation

/// Envío Bre-B (persona o comercio): destinatario / QR → monto → resumen (preview) → Face ID → comprobante.
@Observable
@MainActor
final class SendFlowModel {
    enum Step: Hashable {
        case amount
        case review
        case receipt
    }

    private let api: any CuyPayAPI

    var path: [Step] = []
    private(set) var beneficiary: Beneficiary?
    private(set) var resolvedRecipient: AliasResolution?
    var input = AmountInput(currency: .cop, allowsFraction: false)
    var note = ""
    private(set) var preview: TransferPreview?
    private(set) var transaction: WalletTransaction?
    private(set) var isLoading = false
    private(set) var isResolvingRecipient = false
    var pickerErrorMessage: String?
    var errorMessage: String?

    private struct IdempotencyFingerprint: Equatable {
        var recipientKey: String
        var amountMinor: Int64
        var note: String
    }

    /// Una clave por intento de envío vinculada a `(destinatario, monto, nota)`:
    /// si la red falla o hay un 5xx ambiguo se conserva para no duplicar el envío;
    /// si cambia la nota/monto/destinatario o hay un rechazo definitivo (4xx / biometría), se regenera.
    private var idempotencyKey: String?
    private var idempotencyFingerprint: IdempotencyFingerprint?

    init(api: any CuyPayAPI, preselected: Beneficiary?) {
        self.api = api
        if let preselected, preselected.status == .active {
            beneficiary = preselected
            path = [.amount]
        }
    }

    private func resolveIdempotencyKey(recipientKey: String, amountMinor: Int64, note: String) -> String {
        let fingerprint = IdempotencyFingerprint(recipientKey: recipientKey, amountMinor: amountMinor, note: note)
        if let existingKey = idempotencyKey, idempotencyFingerprint == fingerprint {
            return existingKey
        }
        let freshKey = UUID().uuidString.lowercased()
        idempotencyKey = freshKey
        idempotencyFingerprint = fingerprint
        return freshKey
    }

    private func resetIdempotencyKey() {
        idempotencyKey = nil
        idempotencyFingerprint = nil
    }

    // MARK: - Destinatario activo (beneficiario guardado o comercio/cliente recién escaneado)

    var hasRecipient: Bool {
        beneficiary != nil || resolvedRecipient != nil
    }

    var recipientDisplayName: String {
        if let beneficiary {
            return beneficiary.displayName
        }
        if let resolved = resolvedRecipient {
            if resolved.isMerchantAccount {
                if let mName = resolved.merchantName, !mName.isEmpty { return mName }
                if !resolved.holderNameFull.isEmpty { return resolved.holderNameFull }
            }
            return resolved.holderName.isEmpty ? resolved.holderNameFull : resolved.holderName
        }
        return ""
    }

    var recipientHolderName: String {
        if let beneficiary {
            return beneficiary.holderName
        }
        if let resolved = resolvedRecipient {
            if resolved.isMerchantAccount, !resolved.holderNameFull.isEmpty {
                return resolved.holderNameFull
            }
            return resolved.holderName.isEmpty ? resolved.holderNameFull : resolved.holderName
        }
        return ""
    }

    var recipientAlias: String {
        beneficiary?.alias ?? resolvedRecipient?.alias ?? ""
    }

    var recipientBankName: String {
        beneficiary?.bankName ?? resolvedRecipient?.bankName ?? "Bre-B"
    }

    var recipientDocumentSummary: String? {
        guard let resolved = resolvedRecipient else { return nil }
        return "\(resolved.documentType) \(resolved.documentMasked)"
    }

    var recipientIsMerchant: Bool {
        if let resolved = resolvedRecipient {
            return resolved.isMerchantAccount
        }
        if let beneficiary {
            return beneficiary.alias.count == 10 && beneficiary.alias.hasPrefix("00") && beneficiary.alias.allSatisfy(\.isASCIIDigit)
        }
        return false
    }

    var recipientInitials: String {
        if let beneficiary {
            return beneficiary.initials
        }
        let source = recipientDisplayName
        let letters = source.split(separator: " ").prefix(2).compactMap(\.first).map(String.init)
        return letters.isEmpty ? "CP" : letters.joined().uppercased()
    }

    var recipientSeed: String {
        beneficiary?.id ?? resolvedRecipient?.alias ?? "cuypay"
    }

    func select(_ beneficiary: Beneficiary, suggestedAmountMinor: Int64? = nil, suggestedReference: String? = nil) {
        guard beneficiary.status == .active else { return }
        self.beneficiary = beneficiary
        self.resolvedRecipient = nil
        applyPaymentSuggestions(amountMinor: suggestedAmountMinor, reference: suggestedReference)
        resetIdempotencyKey()
        pickerErrorMessage = nil
        errorMessage = nil
        path = [.amount]
    }

    private var resolveTask: Task<Void, Never>?
    private var resolveGeneration: Int = 0

    func cancelResolution() {
        resolveGeneration &+= 1
        resolveTask?.cancel()
        resolveTask = nil
        isResolvingRecipient = false
    }

    /// Resuelve un código QR Bre-B / EMVCo o una llave escrita directamente y avanza directo a la pantalla de pago (`Monto`),
    /// tanto para clientes (P2P) como para comercios (P2B), sin pasar por la ventana manual de "Nuevo beneficiario".
    func resolveAndSelect(
        rawInput: String,
        parsedQR: ParsedBrebQR? = nil,
        existingBeneficiaries: [Beneficiary]
    ) async {
        guard !isResolvingRecipient else { return }

        let parsed: ParsedBrebQR
        if let parsedQR {
            parsed = parsedQR
        } else {
            switch BrebQRParser.parse(rawInput) {
            case .valid(let decoded):
                parsed = decoded
            case .unsupportedQR(let reason):
                pickerErrorMessage = reason
                return
            }
        }

        pickerErrorMessage = nil
        errorMessage = nil

        // 1. Si alguna de las llaves candidatas ya está activa en los beneficiarios del usuario, pasar directo.
        if let matched = Self.findMatchingActiveBeneficiary(candidates: parsed.candidateKeys, in: existingBeneficiaries) {
            select(matched, suggestedAmountMinor: parsed.amountMinor, suggestedReference: parsed.reference)
            return
        }

        // 2. Consultar en tiempo real en Bre-B (enviando también el payload QR completo para respaldos Tag 26 → Tag 50 → Tag 62)
        // con límite estricto de 15 s y soporte de cancelación instantánea para no quedar nunca colgado.
        resolveGeneration &+= 1
        let gen = resolveGeneration
        isResolvingRecipient = true
        let api = self.api
        let primaryKey = parsed.primaryKey
        let qrPayload = parsed.isEmvCo ? parsed.rawPayload : nil

        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.resolveGeneration == gen {
                    self.isResolvingRecipient = false
                    self.resolveTask = nil
                }
            }
            do {
                let resolution = try await Self.resolveWithTimeout(
                    api: api,
                    alias: primaryKey,
                    qrPayload: qrPayload,
                    seconds: 20
                )
                guard !Task.isCancelled, self.resolveGeneration == gen else { return }
                if let matched = Self.findMatchingActiveBeneficiary(candidates: [resolution.alias], in: existingBeneficiaries) {
                    self.select(
                        matched,
                        suggestedAmountMinor: resolution.suggestedAmountMinor ?? parsed.amountMinor,
                        suggestedReference: resolution.suggestedReference ?? parsed.reference
                    )
                    return
                }

                self.beneficiary = nil
                self.resolvedRecipient = resolution
                self.applyPaymentSuggestions(
                    amountMinor: resolution.suggestedAmountMinor ?? parsed.amountMinor,
                    reference: resolution.suggestedReference ?? parsed.reference
                )
                self.resetIdempotencyKey()
                self.path = [.amount]
            } catch is CancellationError {
                // Cancelado manualmente por el usuario o al cerrar la vista.
            } catch {
                guard !Task.isCancelled, !error.isCancelledRequest, self.resolveGeneration == gen else { return }
                self.pickerErrorMessage = error.userMessage
            }
        }
        resolveTask = task
        await task.value
    }

    private static func resolveWithTimeout(
        api: any CuyPayAPI,
        alias: String,
        qrPayload: String?,
        seconds: Int
    ) async throws -> AliasResolution {
        try await withThrowingTaskGroup(of: AliasResolution.self) { group in
            group.addTask {
                try await api.resolveAlias(alias, qrPayload: qrPayload)
            }
            group.addTask {
                try await Task.sleep(for: .seconds(seconds))
                throw APIError.timeout("La verificación Bre-B tardó demasiado. Verifica la llave o intenta de nuevo.")
            }
            guard let first = try await group.next() else {
                throw CancellationError()
            }
            group.cancelAll()
            return first
        }
    }

    private func applyPaymentSuggestions(amountMinor: Int64?, reference: String?) {
        if let amountMinor, amountMinor > 0 {
            input.set(minorUnits: amountMinor)
        } else {
            input.clear()
        }
        if let reference, !reference.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            note = String(reference.trimmingCharacters(in: .whitespacesAndNewlines).prefix(140))
        } else {
            note = ""
        }
    }

    private static func findMatchingActiveBeneficiary(candidates: [String], in list: [Beneficiary]) -> Beneficiary? {
        for candidate in candidates {
            let normCandidate = canonicalKey(candidate)
            if let found = list.first(where: { $0.status == .active && canonicalKey($0.alias) == normCandidate }) {
                return found
            }
        }
        return nil
    }

    private static func canonicalKey(_ key: String) -> String {
        let trimmed = key.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if trimmed.hasPrefix("+573") && trimmed.count == 13 {
            return String(trimmed.dropFirst(3))
        }
        return trimmed
    }

    func requestPreview() async {
        guard hasRecipient, input.minorUnits > 0, !isLoading else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        do {
            preview = try await api.transferPreview(
                beneficiaryId: beneficiary?.id,
                resolutionId: beneficiary == nil ? resolvedRecipient?.resolutionId : nil,
                amountMinor: input.minorUnits
            )
            resetIdempotencyKey()
            path.append(.review)
        } catch {
            errorMessage = error.userMessage
        }
    }

    /// Cupo diario de envíos que quedaría después de este envío.
    var remainingDailyAfter: Money? {
        guard let preview, let daily = preview.limits.item(.transferOut, .daily) else { return nil }
        return Money(minorUnits: max(0, daily.remainingMinor - preview.amountMinor), currency: preview.limits.currency)
    }

    var exceedsDailyLimit: Bool {
        guard let preview, let daily = preview.limits.item(.transferOut, .daily) else { return false }
        return preview.amountMinor > daily.remainingMinor
    }

    func send(store: WalletStore) async {
        guard hasRecipient, let preview, !isLoading else { return }
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        let trimmedNote = String(note.trimmingCharacters(in: .whitespacesAndNewlines).prefix(140))
        let recipientKey = beneficiary?.id ?? resolvedRecipient?.resolutionId ?? ""
        let key = resolveIdempotencyKey(
            recipientKey: recipientKey,
            amountMinor: preview.amountMinor,
            note: trimmedNote
        )
        do {
            let usedDirectResolution = (beneficiary == nil && resolvedRecipient != nil)
            transaction = try await api.createTransfer(
                beneficiaryId: beneficiary?.id,
                resolutionId: beneficiary == nil ? resolvedRecipient?.resolutionId : nil,
                amountMinor: preview.amountMinor,
                description: trimmedNote.isEmpty ? nil : trimmedNote,
                idempotencyKey: key
            )
            resetIdempotencyKey()
            path.append(.receipt)
            await store.refreshAfterMovement()
            if usedDirectResolution {
                await store.refreshBeneficiaries()
            }
        } catch let apiError as APIError {
            // Solo conservamos la clave de idempotencia ante errores ambiguos (red o 5xx).
            // Ante rechazos definitivos (4xx o biometría), regeneramos para evitar 409 o errores cacheados.
            switch apiError {
            case .network, .decoding, .timeout, .unknown:
                break
            case .server(let status, _, _, _) where status >= 500:
                break
            default:
                resetIdempotencyKey()
            }
            errorMessage = apiError.userMessage
        } catch {
            errorMessage = error.userMessage
        }
    }
}
