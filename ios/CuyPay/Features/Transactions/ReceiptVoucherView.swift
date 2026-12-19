import LinkPresentation
import SwiftUI
import UIKit

// MARK: - Comprobante Oficial Neo (Pantalla + Exportación de Imagen @3x)

/// Tarjeta ejecutiva tipo ticket bancario para comprobantes de envío Bre-B, movimientos y conversiones.
/// Usa únicamente primitivas vectoriales de SwiftUI (sin `UIVisualEffectView`) para que `ImageRenderer`
/// genere un PNG `@3x` idéntico y nítido al compartir por WhatsApp, Mensajes, Correo o Guardar en Fotos.
struct CuyPayVoucherCard: View {
    let transaction: WalletTransaction
    var pocket: Currency? = nil
    var senderName: String? = nil
    /// En modo exportación ocultamos controles interactivos ("Copiar") y mostramos el sello completo.
    var isExporting: Bool = false
    var copiedReference: Bool = false
    var onCopyReference: (() -> Void)? = nil

    private var effectivePocket: Currency {
        pocket ?? transaction.currency
    }

    private var isIncoming: Bool {
        if transaction.type == .conversion, let conversion = transaction.conversion {
            return conversion.toCurrency == effectivePocket && transaction.currency != effectivePocket
        }
        return transaction.direction == .in
    }

    private var displayedAmount: Money {
        if transaction.type == .conversion, let conversion = transaction.conversion {
            return conversion.toAmount
        }
        return transaction.amount
    }

    private var isSavingsSettlement: Bool {
        if transaction.type == .savings { return true }
        if let ref = transaction.providerRef, ref.hasPrefix("sbk_") { return true }
        let lowerTitle = transaction.title.lowercased()
        return transaction.type == .deposit
            && transaction.direction == .in
            && (lowerTitle.contains("ahorro") || lowerTitle.contains("bolsillo de ahorro"))
    }

    private var isLoanDisbursement: Bool {
        if transaction.type == .loan { return true }
        if let ref = transaction.providerRef, ref.hasPrefix("loan_") { return true }
        let lowerTitle = transaction.title.lowercased()
        return transaction.type == .deposit
            && transaction.direction == .in
            && (lowerTitle.contains("crédito") || lowerTitle.contains("credito") || lowerTitle.contains("desembolso"))
    }

    private var isExternalDeposit: Bool {
        transaction.type == .deposit && isIncoming && !isSavingsSettlement && !isLoanDisbursement
    }

    private var isPixBrazilDeposit: Bool {
        guard isExternalDeposit else { return false }
        let sub = transaction.subtitle ?? ""
        return transaction.conversion?.fromCurrency == .brl
            || transaction.providerRef?.hasPrefix("pix_") == true
            || transaction.providerRef?.hasPrefix("pxo_") == true
            || transaction.providerRef?.hasPrefix("ia2") == true
            || transaction.providerRef?.hasPrefix("foxbit_col:") == true
            || transaction.title.localizedCaseInsensitiveContains("pix")
            || sub.localizedCaseInsensitiveContains("pix")
    }

    private struct ParsedDescriptionMeta {
        var payerName: String?
        var payerDocument: String?
        var payerBankIspb: String?
        var endToEndId: String?
        var cleanNote: String?
    }

    /// Extrae metadatos del pagador de descripciones legadas (`Pagador: ... · Doc: ... · E2E: ... · Tx: 0x...`)
    /// y oculta hashes internos (`Tx: 0x...`) para que no aparezcan como "Concepto".
    private var parsedDescriptionMeta: ParsedDescriptionMeta {
        guard let raw = transaction.description?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty
        else { return ParsedDescriptionMeta() }

        var meta = ParsedDescriptionMeta()
        var userNotes: [String] = []
        let segments = raw.components(separatedBy: " · ")

        for segment in segments {
            let trimmed = segment.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let lower = trimmed.lowercased()
            if lower.hasPrefix("pagador:") {
                let val = trimmed.dropFirst("pagador:".count).trimmingCharacters(in: .whitespacesAndNewlines)
                if !val.isEmpty { meta.payerName = val }
            } else if lower.hasPrefix("doc:") {
                let val = trimmed.dropFirst("doc:".count).trimmingCharacters(in: .whitespacesAndNewlines)
                if !val.isEmpty { meta.payerDocument = val }
            } else if lower.hasPrefix("ispb:") {
                let val = trimmed.dropFirst("ispb:".count).trimmingCharacters(in: .whitespacesAndNewlines)
                if !val.isEmpty { meta.payerBankIspb = val }
            } else if lower.hasPrefix("e2e:") {
                let val = trimmed.dropFirst("e2e:".count).trimmingCharacters(in: .whitespacesAndNewlines)
                if !val.isEmpty { meta.endToEndId = val }
            } else if lower.hasPrefix("tx:") || lower.hasPrefix("ref ia2pay:") || lower.hasPrefix("ref foxbit:") {
                // Hash blockchain o referencia interna del proveedor: no se muestra como concepto al cliente.
                continue
            } else if isExternalDeposit && lower.hasPrefix("cobro col_") {
                continue
            } else {
                userNotes.append(trimmed)
            }
        }

        let joined = userNotes.joined(separator: " · ").trimmingCharacters(in: .whitespacesAndNewlines)
        if !joined.isEmpty { meta.cleanNote = joined }
        return meta
    }

    private var depositorName: String? {
        guard isExternalDeposit else { return nil }
        if let direct = transaction.payerName?.trimmingCharacters(in: .whitespacesAndNewlines), !direct.isEmpty {
            return direct
        }
        if let fromDesc = parsedDescriptionMeta.payerName, !fromDesc.isEmpty {
            return fromDesc
        }
        let title = transaction.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if title.hasPrefix("PIX · ") {
            let suffix = String(title.dropFirst("PIX · ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
            if !suffix.isEmpty { return suffix }
        }
        let genericTitles: Set<String> = [
            "depósito bre-b",
            "deposito bre-b",
            "depósito pix (brasil)",
            "deposito pix (brasil)",
            "cobro perú (culqi)",
            "cobro peru (culqi)",
            "depósito recibido",
            "deposito recibido"
        ]
        if !title.isEmpty,
           !title.hasPrefix("Recaudo · "),
           !genericTitles.contains(title.lowercased()) {
            return title
        }
        return nil
    }

    private var collectorDisplayName: String? {
        guard isExternalDeposit, transaction.title.hasPrefix("Recaudo · ") else { return nil }
        let suffix = String(transaction.title.dropFirst("Recaudo · ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
        return suffix.isEmpty ? nil : suffix
    }

    private var depositorDocumentFormatted: String? {
        guard isExternalDeposit || transaction.type == .transfer else { return nil }
        let raw = transaction.payerDocument?.trimmingCharacters(in: .whitespacesAndNewlines)
            ?? parsedDescriptionMeta.payerDocument
        guard let doc = raw, !doc.isEmpty else { return nil }
        return Self.formatDepositorDocument(doc, isBrazil: isPixBrazilDeposit)
    }

    private var depositorPaymentId: String? {
        guard isExternalDeposit || transaction.type == .transfer else { return nil }
        if let direct = transaction.endToEndId?.trimmingCharacters(in: .whitespacesAndNewlines), !direct.isEmpty {
            return direct
        }
        if let fromDesc = parsedDescriptionMeta.endToEndId, !fromDesc.isEmpty {
            return fromDesc
        }
        return nil
    }

    private var cleanConceptNote: String? {
        guard let note = parsedDescriptionMeta.cleanNote,
              !note.isEmpty,
              note != transaction.subtitle
        else { return nil }
        return note
    }

    nonisolated static func formatDepositorDocument(_ raw: String, isBrazil: Bool) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isBrazil else { return trimmed }
        let onlyNumericOrSep = trimmed.allSatisfy { $0.isNumber || $0 == "." || $0 == "-" || $0 == "/" || $0.isWhitespace }
        guard onlyNumericOrSep else { return trimmed }
        let digits = trimmed.filter(\.isNumber)
        if digits.count == 11 {
            let p1 = digits.prefix(3)
            let p2 = digits.dropFirst(3).prefix(3)
            let p3 = digits.dropFirst(6).prefix(3)
            let p4 = digits.suffix(2)
            return "\(p1).\(p2).\(p3)-\(p4)"
        }
        if digits.count == 14 {
            let p1 = digits.prefix(2)
            let p2 = digits.dropFirst(2).prefix(3)
            let p3 = digits.dropFirst(5).prefix(3)
            let p4 = digits.dropFirst(8).prefix(4)
            let p5 = digits.suffix(2)
            return "\(p1).\(p2).\(p3)/\(p4)-\(p5)"
        }
        return trimmed
    }

    private var statusPalette: (color: Color, icon: String, headline: String, subheadline: String?) {
        let electricBlue = Theme.blueSolid
        let neoOrange = Theme.orangeSolid
        let crimson = Theme.negative

        switch transaction.status {
        case .completed:
            switch transaction.type {
            case .deposit:
                if isSavingsSettlement {
                    return (electricBlue, "lock.rotation", "Reintegro de ahorro exitoso", "Ahorro Neo · Capital e intereses")
                }
                if isLoanDisbursement {
                    return (electricBlue, "banknote.fill", "Crédito desembolsado", "Crédito Neo · Disponible en tu cuenta")
                }
                return (electricBlue, "arrow.down.left.circle.fill", "Depósito recibido", "Acreditado en tu cuenta Neo")
            case .transfer:
                return (
                    electricBlue,
                    "checkmark",
                    isIncoming ? "Transferencia recibida" : "¡Transferencia exitosa!",
                    "Liquidación inmediata Bre-B"
                )
            case .conversion:
                return (electricBlue, "arrow.left.arrow.right", "¡Conversión exitosa!", "Acreditado al instante")
            case .cardPocket:
                return (
                    electricBlue,
                    "creditcard.fill",
                    isIncoming ? "Retiro desde tarjeta" : "Recarga de tarjeta exitosa",
                    "Movimiento instantáneo sin costo"
                )
            case .cardPurchase:
                return (electricBlue, "bag.fill", "Compra aprobada", "Tarjeta Virtual Neo Visa")
            case .savings:
                return (
                    electricBlue,
                    "lock.rotation",
                    isIncoming ? "Reintegro de ahorro exitoso" : "Bolsillo de ahorro constituido",
                    "Rendimiento fijo garantizado"
                )
            case .loan:
                return (
                    electricBlue,
                    "banknote.fill",
                    isIncoming ? "Crédito desembolsado" : "Pago de crédito aplicado",
                    "Crédito Neo"
                )
            case .unknown:
                return (electricBlue, "checkmark", "Operación exitosa", nil)
            }

        case .pending, .unknown:
            if transaction.type == .transfer && !isIncoming {
                return (
                    neoOrange,
                    "paperplane.fill",
                    "Envío Bre-B emitido",
                    "Confirmando acreditación inmediata en red Bre-B"
                )
            }
            return (neoOrange, "clock.fill", "Operación en proceso", "Validando confirmación en la red")

        case .failed:
            return (crimson, "xmark", "Operación no completada", "No se realizó ningún cobro definitivo")

        case .reversed:
            return (crimson, "arrow.uturn.backward", "Operación reversada", "El saldo fue reintegrado a tu cuenta")
        }
    }

    private var counterpartyLabel: String {
        switch transaction.type {
        case .transfer:
            return isIncoming ? "Enviado por" : "Destinatario"
        case .deposit:
            if isSavingsSettlement { return "Bolsillo" }
            if isLoanDisbursement { return "Concepto" }
            return depositorName != nil ? "Depositado por" : "Origen"
        case .conversion:
            return "Conversión"
        case .cardPocket, .cardPurchase:
            return "Concepto"
        case .savings:
            return "Bolsillo"
        case .loan:
            return "Concepto"
        case .unknown:
            return "Detalle"
        }
    }

    private var networkTitle: String {
        switch transaction.type {
        case .cardPocket: return "Neo · Bolsillo Tarjeta"
        case .cardPurchase: return "Red Visa · Tarjeta Neo"
        case .conversion: return "Neo · Conversión FX"
        case .savings: return "Ahorro Neo"
        case .loan: return "Crédito Neo"
        case .transfer:
            return "Bre-B"
        case .deposit, .unknown:
            if isSavingsSettlement { return "Ahorro Neo" }
            if isLoanDisbursement { return "Crédito Neo" }
            if isPixBrazilDeposit {
                return "PIX · Brasil"
            }
            let sub = transaction.subtitle ?? ""
            if transaction.type == .deposit,
               (transaction.providerRef?.hasPrefix("culqi:") == true
                   || transaction.title.localizedCaseInsensitiveContains("culqi")
                   || transaction.title.localizedCaseInsensitiveContains("perú")
                   || sub.localizedCaseInsensitiveContains("culqi")
                   || sub.localizedCaseInsensitiveContains("yape")
                   || sub.localizedCaseInsensitiveContains("plin")
                   || sub.localizedCaseInsensitiveContains("perú")
                   || sub.localizedCaseInsensitiveContains("s/")) {
                return "Perú · Culqi"
            }
            return "Bre-B"
        }
    }

    private var cleanSenderName: String? {
        guard let raw = senderName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty,
              raw.lowercased() != "usuario cuypay",
              raw.lowercased() != "usuario neo"
        else { return nil }
        return raw.uppercased()
    }

    private var formattedDate: String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "es_CO")
        formatter.dateFormat = "d 'de' MMM yyyy · h:mm a"
        return formatter.string(from: transaction.createdAt)
    }

    var body: some View {
        VStack(spacing: 0) {
            // MARK: Zona superior (Marca + Estado + Monto)
            VStack(spacing: 16) {
                HStack(alignment: .center) {
                    NeoLogo(size: 16, color: .white)
                    Spacer()
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark.seal.fill")
                            .font(.system(size: 9.5, weight: .bold))
                        Text("COMPROBANTE")
                            .font(Theme.fixedFont(9.5, weight: .bold))
                            .tracking(1.0)
                    }
                    .foregroundStyle(.white.opacity(0.82))
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4.5)
                    .background(.white.opacity(0.10), in: Capsule())
                }

                // Medallón de estado refinado
                VStack(spacing: 10) {
                    ZStack {
                        Circle()
                            .fill(statusPalette.color.opacity(0.20))
                            .frame(width: 58, height: 58)
                        Circle()
                            .strokeBorder(statusPalette.color.opacity(0.55), lineWidth: 1.2)
                            .frame(width: 58, height: 58)
                        Circle()
                            .fill(statusPalette.color)
                            .frame(width: 38, height: 38)
                        Image(systemName: statusPalette.icon)
                            .font(.system(size: 17, weight: .bold))
                            .foregroundStyle(.white)
                    }

                    VStack(spacing: 3) {
                        Text(verbatim: statusPalette.headline)
                            .font(Theme.fixedFont(18, weight: .bold))
                            .foregroundStyle(.white)
                            .multilineTextAlignment(.center)

                        if let subheadline = statusPalette.subheadline {
                            Text(verbatim: subheadline)
                                .font(Theme.fixedFont(11.5, weight: .medium))
                                .foregroundStyle(.white.opacity(0.68))
                                .multilineTextAlignment(.center)
                        }
                    }
                }
                .padding(.top, 2)

                // Monto principal
                VStack(spacing: 5) {
                    Text(transaction.type == .conversion ? "MONTO RECIBIDO" : "VALOR DE LA OPERACIÓN")
                        .font(Theme.fixedFont(9.5, weight: .bold))
                        .tracking(1.2)
                        .foregroundStyle(.white.opacity(0.55))

                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(verbatim: displayedAmount.formatted())
                            .font(Theme.fixedFont(36, weight: .extrabold))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                            .lineLimit(1)
                            .minimumScaleFactor(0.65)

                        Text(verbatim: displayedAmount.currency.code)
                            .font(Theme.fixedFont(12, weight: .bold))
                            .foregroundStyle(Theme.orangeSolid)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Theme.orangeSolid.opacity(0.16), in: Capsule())
                    }

                    if let conv = transaction.conversion {
                        Text(verbatim: "Convertido desde \(conv.fromAmount.formatted())")
                            .font(Theme.fixedFont(11.5, weight: .medium))
                            .foregroundStyle(.white.opacity(0.68))
                    }
                }
                .padding(.bottom, 2)
            }
            .padding(.horizontal, 22)
            .padding(.top, 22)
            .padding(.bottom, 18)

            // MARK: Divisor perforado tipo ticket bancario
            ticketPerforationDivider

            // MARK: Zona inferior (Campos estructurados)
            VStack(spacing: 13) {
                voucherRow(
                    label: counterpartyLabel,
                    primary: depositorName ?? transaction.title,
                    secondary: transaction.subtitle
                )

                if let doc = depositorDocumentFormatted {
                    subtleLine
                    voucherRow(
                        label: isPixBrazilDeposit ? "CPF / CNPJ" : "Documento",
                        primary: doc,
                        secondary: nil,
                        monospaced: true
                    )
                } else if isPixBrazilDeposit && transaction.status == .completed && !isExporting {
                    subtleLine
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text("CPF / CNPJ")
                            .font(Theme.fixedFont(12.5, weight: .medium))
                            .foregroundStyle(.white.opacity(0.62))
                        Spacer(minLength: 8)
                        Text("Pendiente del proveedor PIX")
                            .font(Theme.fixedFont(12.5, weight: .medium))
                            .foregroundStyle(.white.opacity(0.45))
                            .multilineTextAlignment(.trailing)
                    }
                }

                if let paymentId = depositorPaymentId {
                    subtleLine
                    VoucherCopyableCodeRow(
                        label: "ID del pago",
                        code: paymentId,
                        isExporting: isExporting
                    )
                }

                if let collectorName = collectorDisplayName, depositorName != nil {
                    subtleLine
                    voucherRow(
                        label: "Recaudador",
                        primary: collectorName,
                        secondary: nil
                    )
                }

                if let note = cleanConceptNote {
                    subtleLine
                    voucherRow(
                        label: "Concepto",
                        primary: note,
                        secondary: nil
                    )
                }

                if (transaction.status == .failed || transaction.status == .reversed),
                   let reason = transaction.failureReason?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !reason.isEmpty {
                    subtleLine
                    voucherRow(
                        label: "Motivo",
                        primary: reason,
                        secondary: nil
                    )
                }

                if let sender = cleanSenderName, !isIncoming && transaction.type == .transfer {
                    subtleLine
                    voucherRow(
                        label: "Enviado desde",
                        primary: sender,
                        secondary: "Cuenta Neo COP"
                    )
                }

                if let conv = transaction.conversion {
                    subtleLine
                    voucherRow(
                        label: "Tasa aplicada",
                        primary: RateFormatter.headline(conversion: conv),
                        secondary: nil
                    )
                }

                subtleLine

                voucherRow(
                    label: "Red de pago",
                    primary: networkTitle,
                    secondary: nil
                )

                subtleLine

                HStack(alignment: .center) {
                    Text(isIncoming ? "Costo de operación" : "Costo de envío")
                        .font(Theme.fixedFont(12.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.62))
                    Spacer()
                    if transaction.feeMinor == 0 {
                        Text("$ 0 · Sin costo")
                            .font(Theme.fixedFont(13, weight: .bold))
                            .foregroundStyle(Theme.blueSoft)
                    } else {
                        Text(verbatim: transaction.fee.formatted())
                            .font(Theme.fixedFont(13, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(.white)
                    }
                }

                subtleLine

                voucherRow(
                    label: "Fecha y hora",
                    primary: formattedDate,
                    secondary: nil
                )

                subtleLine

                // Referencia bancaria
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Referencia")
                            .font(Theme.fixedFont(11.5, weight: .medium))
                            .foregroundStyle(.white.opacity(0.60))
                        Spacer()
                        if !isExporting, let onCopyReference {
                            Button(action: onCopyReference) {
                                HStack(spacing: 4) {
                                    Image(systemName: copiedReference ? "checkmark" : "doc.on.doc")
                                        .font(.system(size: 10, weight: .bold))
                                    Text(copiedReference ? "Copiada" : "Copiar")
                                        .font(Theme.fixedFont(11, weight: .semibold))
                                }
                                .foregroundStyle(copiedReference ? Theme.orangeSolid : Theme.blueSoft)
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Text(verbatim: transaction.id)
                        .font(Theme.fixedMono(12, weight: .semibold))
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(1)
                        .minimumScaleFactor(0.72)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 8)
                        .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                // Sello inferior de autenticidad
                HStack(spacing: 6) {
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(Theme.orangeSolid)
                    Text("Operación protegida y verificada por Neo")
                        .font(Theme.fixedFont(10.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.58))
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    Spacer(minLength: 4)
                    Text(verbatim: "neo")
                        .font(Theme.fixedFont(11, weight: .extrabold))
                        .foregroundStyle(.white.opacity(0.78))
                }
                .padding(.top, 4)
            }
            .padding(.horizontal, 22)
            .padding(.top, 16)
            .padding(.bottom, 20)
        }
        .background(voucherSurfaceBackground)
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [.white.opacity(0.24), Theme.blueSolid.opacity(0.32), Theme.orangeSolid.opacity(0.28)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
        )
        .shadow(color: Theme.inkDeepSolid.opacity(isExporting ? 0.42 : 0.28), radius: 18, y: 8)
    }

    // MARK: Subcomponentes del ticket

    private var voucherSurfaceBackground: some View {
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 20 / 255, green: 30 / 255, blue: 82 / 255),
                    Theme.inkDeepSolid,
                    Color(red: 8 / 255, green: 13 / 255, blue: 42 / 255)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )

            RadialGradient(
                colors: [
                    Theme.blueSolid.opacity(0.38),
                    .clear
                ],
                center: .topLeading,
                startRadius: 10,
                endRadius: 240
            )

            RadialGradient(
                colors: [
                    Theme.orangeSolid.opacity(0.18),
                    .clear
                ],
                center: .bottomTrailing,
                startRadius: 10,
                endRadius: 200
            )
        }
    }

    private var ticketPerforationDivider: some View {
        let notchColor = Color(red: 8 / 255, green: 13 / 255, blue: 42 / 255)
        return ZStack {
            VoucherDashedLine()
                .stroke(.white.opacity(0.18), style: StrokeStyle(lineWidth: 1.1, dash: [5, 5]))
                .frame(height: 1.2)
                .padding(.horizontal, 18)

            HStack {
                Circle()
                    .fill(notchColor)
                    .frame(width: 20, height: 20)
                    .overlay(Circle().strokeBorder(.white.opacity(0.16), lineWidth: 1))
                    .offset(x: -10)
                Spacer()
                Circle()
                    .fill(notchColor)
                    .frame(width: 20, height: 20)
                    .overlay(Circle().strokeBorder(.white.opacity(0.16), lineWidth: 1))
                    .offset(x: 10)
            }
        }
        .frame(height: 20)
        .clipped()
    }

    private var subtleLine: some View {
        Rectangle()
            .fill(.white.opacity(0.08))
            .frame(height: 1)
    }

    private func voucherRow(
        label: String,
        primary: String,
        secondary: String?,
        monospaced: Bool = false
    ) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(verbatim: label)
                .font(Theme.fixedFont(12.5, weight: .medium))
                .foregroundStyle(.white.opacity(0.62))

            Spacer(minLength: 8)

            VStack(alignment: .trailing, spacing: 2) {
                Text(verbatim: primary)
                    .font(monospaced ? Theme.fixedMono(13, weight: .semibold) : Theme.fixedFont(13.5, weight: .semibold))
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.trailing)

                if let secondary, !secondary.isEmpty {
                    Text(verbatim: secondary)
                        .font(Theme.fixedFont(11.5, weight: .medium))
                        .foregroundStyle(.white.opacity(0.68))
                        .multilineTextAlignment(.trailing)
                }
            }
        }
    }
}

private struct VoucherDashedLine: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return p
    }
}

private struct VoucherCopyableCodeRow: View {
    let label: String
    let code: String
    let isExporting: Bool
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(verbatim: label)
                    .font(Theme.fixedFont(11.5, weight: .medium))
                    .foregroundStyle(.white.opacity(0.60))
                Spacer()
                if !isExporting {
                    Button {
                        UIPasteboard.general.string = code
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        withAnimation(.snappy) { copied = true }
                        Task { @MainActor in
                            try? await Task.sleep(for: .seconds(2))
                            withAnimation { copied = false }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                                .font(.system(size: 10, weight: .bold))
                            Text(copied ? "Copiado" : "Copiar")
                                .font(Theme.fixedFont(11, weight: .semibold))
                        }
                        .foregroundStyle(copied ? Theme.orangeSolid : Theme.blueSoft)
                    }
                    .buttonStyle(.plain)
                }
            }

            Text(verbatim: code)
                .font(Theme.fixedMono(11.5, weight: .semibold))
                .foregroundStyle(.white.opacity(0.92))
                .lineLimit(2)
                .minimumScaleFactor(0.74)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .background(.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
    }
}

// MARK: - Certificado Visual de Bolsillo de Ahorro para Compartir (@3x)

struct CuyPaySavingsCertificateExportCard: View {
    let block: SavingsBlock
    let holderName: String?

    private var formattedStart: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "es_CO")
        f.dateFormat = "d 'de' MMM yyyy · h:mm a"
        return f.string(from: block.startedAt)
    }

    private var formattedMaturity: String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "es_CO")
        f.dateFormat = "d 'de' MMM yyyy · h:mm a"
        return f.string(from: block.maturesAt)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                NeoLogo(size: 16, color: .white)
                Spacer()
                Text("CERTIFICADO DE AHORRO")
                    .font(Theme.fixedFont(9.5, weight: .bold))
                    .tracking(1.0)
                    .foregroundStyle(.white.opacity(0.84))
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4.5)
                    .background(.white.opacity(0.10), in: Capsule())
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("CAPITAL BLOQUEADO")
                    .font(Theme.fixedFont(10, weight: .bold))
                    .tracking(1.1)
                    .foregroundStyle(.white.opacity(0.58))
                Text(verbatim: block.principal.formatted())
                    .font(Theme.fixedFont(34, weight: .extrabold))
                    .monospacedDigit()
                    .foregroundStyle(.white)
                Text(verbatim: "Plazo \(block.termDays) días · \(String(format: "%.2f", block.lockedRate))% E.A. garantizado")
                    .font(Theme.fixedFont(12.5, weight: .semibold))
                    .foregroundStyle(Theme.orangeSolid)
            }

            Rectangle().fill(.white.opacity(0.10)).frame(height: 1)

            VStack(spacing: 10) {
                if let holderName, !holderName.isEmpty {
                    certRow("Titular", holderName.uppercased())
                }
                certRow("Interés proyectado", "+" + block.expectedYield.formatted())
                certRow("Total al vencimiento", block.totalPayout.formatted())
                certRow("Constitución", formattedStart)
                certRow("Reintegro automático", formattedMaturity)
                certRow("Estado", block.status.title)
                certRow("ID Certificado", block.id)
            }

            Rectangle().fill(.white.opacity(0.10)).frame(height: 1)

            HStack {
                Label("Respaldado por XATECH SERVICES S.A.S.", systemImage: "checkmark.seal.fill")
                    .font(Theme.fixedFont(10, weight: .medium))
                    .foregroundStyle(.white.opacity(0.60))
                Spacer()
                Text(verbatim: "neo")
                    .font(Theme.fixedFont(11, weight: .extrabold))
                    .foregroundStyle(.white.opacity(0.78))
            }
        }
        .padding(22)
        .background(
            ZStack {
                LinearGradient(
                    colors: [
                        Color(red: 20 / 255, green: 30 / 255, blue: 82 / 255),
                        Theme.inkDeepSolid
                    ],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                RadialGradient(
                    colors: [Theme.blueSolid.opacity(0.32), .clear],
                    center: .topTrailing,
                    startRadius: 10,
                    endRadius: 220
                )
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .strokeBorder(.white.opacity(0.20), lineWidth: 1)
        )
    }

    private func certRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(verbatim: label)
                .font(Theme.fixedFont(12, weight: .medium))
                .foregroundStyle(.white.opacity(0.62))
            Spacer()
            Text(verbatim: value)
                .font(Theme.fixedFont(12.5, weight: .semibold))
                .monospacedDigit()
                .foregroundStyle(.white)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
    }
}

// MARK: - Renderizador PNG @3x y Presentador Nativo de Comprobante (WhatsApp / Fotos / Correo)

@MainActor
enum VoucherSharePresenter {
    /// Renderiza el comprobante oficial sobre un lienzo opaco de marca a escala `@3x` (1170 px de ancho)
    /// y abre la hoja nativa de iOS con la imagen PNG lista para enviar como imagen en WhatsApp.
    static func shareTransactionVoucher(
        _ transaction: WalletTransaction,
        pocket: Currency? = nil,
        senderName: String? = nil
    ) {
        let poster = CuyPayVoucherCard(
            transaction: transaction,
            pocket: pocket,
            senderName: senderName,
            isExporting: true
        )
        .padding(22)
        .background(exportCanvasBackground)

        let title = "Comprobante Neo · \(transaction.amount.formatted())"
        renderAndPresent(view: poster, width: 390, title: title)
    }

    static func shareSavingsCertificate(block: SavingsBlock, holderName: String?) {
        let poster = CuyPaySavingsCertificateExportCard(block: block, holderName: holderName)
            .padding(22)
            .background(exportCanvasBackground)

        let title = "Certificado de Ahorro Neo · \(block.principal.formatted())"
        renderAndPresent(view: poster, width: 390, title: title)
    }

    private static var exportCanvasBackground: some View {
        LinearGradient(
            colors: [
                Theme.inkDeepSolid,
                Color(red: 20 / 255, green: 30 / 255, blue: 82 / 255),
                Color(red: 8 / 255, green: 13 / 255, blue: 42 / 255)
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    /// Genera el `UIImage` PNG `@3x` del comprobante para compartir o verificar en tests.
    static func renderVoucherImage(
        for transaction: WalletTransaction,
        pocket: Currency? = nil,
        senderName: String? = nil
    ) -> UIImage? {
        let poster = CuyPayVoucherCard(
            transaction: transaction,
            pocket: pocket,
            senderName: senderName,
            isExporting: true
        )
        .padding(22)
        .background(exportCanvasBackground)
        .frame(width: 390)
        .fixedSize(horizontal: false, vertical: true)
        .environment(\.colorScheme, .dark)

        let renderer = ImageRenderer(content: poster)
        renderer.scale = 3.0
        renderer.isOpaque = true
        guard let rawImage = renderer.uiImage else { return nil }
        if let png = rawImage.pngData(), let decoded = UIImage(data: png) {
            return decoded
        }
        return rawImage
    }

    private static func renderAndPresent<V: View>(view: V, width: CGFloat, title: String) {
        let framed = view
            .frame(width: width)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.colorScheme, .dark)

        let renderer = ImageRenderer(content: framed)
        renderer.scale = 3.0
        renderer.isOpaque = true

        guard let rawImage = renderer.uiImage else { return }
        let cleanImage: UIImage
        if let png = rawImage.pngData(), let decoded = UIImage(data: png) {
            cleanImage = decoded
        } else {
            cleanImage = rawImage
        }

        UIImpactFeedbackGenerator(style: .light).impactOccurred()

        let itemSource = VoucherActivityItemSource(image: cleanImage, title: title)
        let activityVC = UIActivityViewController(activityItems: [itemSource], applicationActivities: nil)

        guard let windowScene = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive })
            ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              let keyWindow = windowScene.windows.first(where: \.isKeyWindow) ?? windowScene.windows.first,
              var topController = keyWindow.rootViewController
        else { return }

        while let presented = topController.presentedViewController, !presented.isBeingDismissed {
            topController = presented
        }
        guard !topController.isBeingDismissed, !topController.isBeingPresented else { return }

        if let popover = activityVC.popoverPresentationController {
            popover.sourceView = topController.view
            popover.sourceRect = CGRect(
                x: topController.view.bounds.midX,
                y: topController.view.bounds.maxY - 80,
                width: 1,
                height: 1
            )
            popover.permittedArrowDirections = []
        }

        topController.present(activityVC, animated: true)
    }
}

private final class VoucherActivityItemSource: NSObject, UIActivityItemSource, @unchecked Sendable {
    private let image: UIImage
    private let title: String

    init(image: UIImage, title: String) {
        self.image = image
        self.title = title
        super.init()
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
        image
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        itemForActivityType activityType: UIActivity.ActivityType?
    ) -> Any? {
        image
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        dataTypeIdentifierForActivityType activityType: UIActivity.ActivityType?
    ) -> String {
        "public.png"
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        subjectForActivityType activityType: UIActivity.ActivityType?
    ) -> String {
        title
    }

    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.title = title
        metadata.imageProvider = NSItemProvider(object: image)
        metadata.iconProvider = NSItemProvider(object: image)
        return metadata
    }
}
