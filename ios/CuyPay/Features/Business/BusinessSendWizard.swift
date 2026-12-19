import LocalAuthentication
import SwiftUI

// MARK: - Asistente «Enviar» de Neo Empresas
// Pasos independientes (uno por pantalla, con transición animada):
//   Cuenta → (Canal) → Destino → Monto → Confirmar → (Código) → Resultado
// · Cuenta principal (Bre-B / Mono): solo Bre-B, con código de verificación por correo.
// · Dispersor (Recaudo LATAM): Bre-B o ACH. NUNCA pasa por Mono.

struct BusinessSendWizardView: View {
    @Environment(AppModel.self) private var app

    let principalAvailableMinor: Int64
    let dispersorAvailableMinor: Int64
    var initialAccount: Account? = nil
    var transferFeeRule: BusinessTransferFeeRule? = nil
    let onFinished: () -> Void
    let onClose: () -> Void

    enum Account: String { case principal, dispersor }
    enum Channel: String { case breb, ach }
    enum Step: Int { case account, channel, destination, amount, confirm, otp, result }
    enum Outcome: Equatable {
        case success(String)
        case pending(String)
        case failure(String)
    }

    // Navegación
    @State private var step: Step = .account
    @State private var forward = true

    // Selección
    @State private var account: Account?
    @State private var channel: Channel?

    // Destino Bre-B
    @State private var keyInput = ""
    @State private var resolved: BusinessBrebTarget?
    @State private var isResolving = false
    @State private var resolveError: String?
    @State private var manualName = ""

    // Destino ACH
    @State private var achName = ""
    @State private var achDocType = "CC"
    @State private var achDocNumber = ""
    @State private var achBank = ""
    @State private var achAccountType = "savings"
    @State private var achAccountNumber = ""

    // Monto
    @State private var amountText = ""
    @State private var reference = ""
    @FocusState private var amountFocused: Bool

    // Ejecución
    @State private var beneficiaries: [BusinessBeneficiaryItem] = []
    @State private var isWorking = false
    @State private var errorMessage: String?
    @State private var idemKey: String?
    @State private var otpChallenge: BusinessBrebOtpChallenge?
    @State private var otpCode = ""
    @State private var otpPhase: NeoOTPVerificationCard.VerificationPhase = .typing
    @State private var outcome: Outcome?

    private static let popularBanks = [
        "Bancolombia", "Davivienda", "Banco de Bogotá", "BBVA", "Nequi", "Daviplata",
        "Banco de Occidente", "Scotiabank Colpatria", "Banco Popular", "AV Villas", "Banco Caja Social", "Itaú"
    ]

    // MARK: Derivados

    private var effectiveChannel: Channel? {
        account == .principal ? .breb : channel
    }

    private var path: [Step] {
        account == .dispersor
            ? [.account, .channel, .destination, .amount, .confirm, .result]
            : [.account, .destination, .amount, .confirm, .result]
    }

    private var currentPathStep: Step { step == .otp ? .confirm : step }

    private var progressIndex: Int {
        path.firstIndex(of: currentPathStep) ?? 0
    }

    private var availableMinor: Int64 {
        account == .dispersor ? dispersorAvailableMinor : principalAvailableMinor
    }

    private var accountName: String {
        account == .dispersor ? "Recaudo LATAM (Dispersor)" : "Cuenta principal Bre-B"
    }

    private var amountCop: Int64 {
        Int64(amountText.filter(\.isNumber)) ?? 0
    }

    private var amountMinor: Int64 {
        let (result, overflow) = amountCop.multipliedReportingOverflow(by: 100)
        return overflow ? Int64.max : result
    }

    private var feeMinor: Int64 {
        guard amountCop > 0, amountMinor < Int64.max else { return 0 }
        return max(0, transferFeeRule?.fee(for: amountMinor) ?? 0)
    }

    private var totalDebitMinor: Int64 {
        let (sum, overflow) = amountMinor.addingReportingOverflow(feeMinor)
        return overflow ? Int64.max : sum
    }

    private var minCop: Int64 { account == .dispersor ? 5_000 : 100 }

    private var amountError: String? {
        guard amountCop > 0 else { return nil }
        if amountCop < minCop { return "El monto mínimo es \(Self.cop(minCop * 100))." }
        if totalDebitMinor > availableMinor {
            if feeMinor > 0 && amountMinor <= availableMinor {
                return "Saldo insuficiente con la comisión (\(Self.cop(feeMinor))). Total a debitar: \(Self.cop(totalDebitMinor)) · Disponible: \(Self.cop(availableMinor))."
            }
            return "Saldo insuficiente. Disponible: \(Self.cop(availableMinor))."
        }
        return nil
    }

    private var canContinueAmount: Bool {
        amountCop >= minCop && totalDebitMinor <= availableMinor
    }

    private var holderNameValue: String {
        if effectiveChannel == .ach { return achName.trimmingCharacters(in: .whitespacesAndNewlines) }
        if let resolved { return resolved.holderName }
        return manualName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var destinationValue: String {
        if effectiveChannel == .ach { return achAccountNumber.trimmingCharacters(in: .whitespacesAndNewlines) }
        return resolved?.key ?? keyInput.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var destinationBankValue: String {
        if effectiveChannel == .ach { return achBank.trimmingCharacters(in: .whitespacesAndNewlines) }
        return resolved?.bankName ?? "Bre-B"
    }

    /// Huella del envío: cualquier cambio de monto o destino regenera la llave de idempotencia.
    private var transferFingerprint: String {
        "\(account?.rawValue ?? "")|\(effectiveChannel?.rawValue ?? "")|\(destinationValue)|\(holderNameValue)|\(achDocType)|\(achDocNumber)|\(achBank)|\(achAccountType)|\(amountText)|\(reference)"
    }

    private var canContinueDestination: Bool {
        if effectiveChannel == .ach {
            return achName.trimmingCharacters(in: .whitespaces).count >= 2
                && achDocNumber.trimmingCharacters(in: .whitespaces).count >= 4
                && achBank.trimmingCharacters(in: .whitespaces).count >= 2
                && achAccountNumber.trimmingCharacters(in: .whitespaces).count >= 4
        }
        if resolved != nil { return true }
        // Si no se pudo consultar la llave, el Dispersor admite escribir el titular a mano.
        return account == .dispersor
            && resolveError != nil
            && !isResolving
            && manualName.trimmingCharacters(in: .whitespaces).count >= 2
    }

    // MARK: Cuerpo

    var body: some View {
        ZStack {
            NeoCleanBackground()
            VStack(spacing: 0) {
                topBar
                ZStack {
                    stepContent
                        .id(step)
                        .transition(
                            .asymmetric(
                                insertion: .move(edge: forward ? .trailing : .leading).combined(with: .opacity),
                                removal: .move(edge: forward ? .leading : .trailing).combined(with: .opacity)
                            )
                        )
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
            }
        }
        .interactiveDismissDisabled(isWorking || step == .otp)
        .onChange(of: transferFingerprint) { _, _ in
            idemKey = UUID().uuidString
        }
        .task {
            if let initialAccount, account == nil {
                account = initialAccount
            }
            await loadBeneficiaries()
        }
    }

    @ViewBuilder
    private var stepContent: some View {
        switch step {
        case .account: accountStep
        case .channel: channelStep
        case .destination: destinationStep
        case .amount: amountStep
        case .confirm: confirmStep
        case .otp: otpStep
        case .result: resultStep
        }
    }

    // MARK: Barra superior

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                goBack()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Theme.ink)
                    .frame(width: 40, height: 40)
                    .background(.white, in: Circle())
                    .shadow(color: Theme.inkDeepSolid.opacity(0.08), radius: 8, y: 3)
            }
            .buttonStyle(.plain)
            .opacity(step == .account || step == .result ? 0 : 1)
            .disabled(step == .account || step == .result || isWorking)

            HStack(spacing: 5) {
                ForEach(0..<max(path.count - 1, 1), id: \.self) { i in
                    Capsule()
                        .fill(i <= progressIndex && step != .result || step == .result
                              ? Theme.blueSolid : Theme.inkDeepSolid.opacity(0.10))
                        .frame(height: 5)
                }
            }
            .animation(.spring(response: 0.45, dampingFraction: 0.8), value: progressIndex)
            .animation(.spring(response: 0.45, dampingFraction: 0.8), value: path.count)

            Button {
                onClose()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(Theme.ink)
                    .frame(width: 40, height: 40)
                    .background(.white, in: Circle())
                    .shadow(color: Theme.inkDeepSolid.opacity(0.08), radius: 8, y: 3)
            }
            .buttonStyle(.plain)
            .disabled(isWorking)
        }
        .padding(.horizontal, 20)
        .padding(.top, 14)
        .padding(.bottom, 6)
    }

    // MARK: Piezas comunes

    private func header(icon: String, title: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 24, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 58, height: 58)
                .background(
                    LinearGradient(
                        colors: [Color(red: 0.30, green: 0.38, blue: 1.0), Color(red: 0.11, green: 0.14, blue: 0.62)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    in: RoundedRectangle(cornerRadius: 19, style: .continuous)
                )
                .shadow(color: Theme.blueSolid.opacity(0.35), radius: 14, y: 7)
                .symbolEffect(.bounce, value: step)
            VStack(alignment: .leading, spacing: 6) {
                Text(title)
                    .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                    .foregroundStyle(Theme.ink)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func scaffold<Content: View, Footer: View>(
        @ViewBuilder content: () -> Content,
        @ViewBuilder footer: () -> Footer
    ) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                content()
            }
            .padding(.horizontal, 22)
            .padding(.top, 14)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
                if let errorMessage {
                    Text(errorMessage)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.negative)
                        .multilineTextAlignment(.center)
                        .transition(.opacity.combined(with: .scale(scale: 0.96)))
                }
                footer()
            }
            .padding(.horizontal, 22)
            .padding(.top, 10)
            .padding(.bottom, 12)
            .background(.ultraThinMaterial)
        }
    }

    private func selectableCard(
        icon: String,
        title: String,
        subtitle: String,
        trailing: String? = nil,
        selected: Bool,
        enabled: Bool = true,
        index: Int,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .bold))
                    .foregroundStyle(selected ? .white : Theme.blueSolid)
                    .frame(width: 50, height: 50)
                    .background(
                        selected ? Theme.blueSolid : Theme.blueSolid.opacity(0.10),
                        in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                    )
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text(subtitle)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                    if let trailing {
                        Text(trailing)
                            .font(Theme.font(15, weight: .extrabold, relativeTo: .subheadline))
                            .foregroundStyle(selected ? Theme.blueSolid : Theme.ink)
                            .padding(.top, 2)
                    }
                }
                Spacer(minLength: 6)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 24))
                    .foregroundStyle(selected ? Theme.blueSolid : Theme.inkDeepSolid.opacity(0.18))
                    .contentTransition(.symbolEffect(.replace))
            }
            .padding(16)
            .frame(maxWidth: .infinity)
            .background(.white, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(selected ? Theme.blueSolid : Color.clear, lineWidth: 2)
            )
            .shadow(color: Theme.inkDeepSolid.opacity(selected ? 0.12 : 0.06), radius: selected ? 16 : 10, y: 6)
            .scaleEffect(selected ? 1.0 : 0.985)
            .opacity(enabled ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .modifier(NeoStaggerIn(index: index))
        .animation(.spring(response: 0.35, dampingFraction: 0.75), value: selected)
    }

    private func inputField(
        icon: String,
        placeholder: String,
        text: Binding<String>,
        keyboard: UIKeyboardType = .default,
        capitalization: TextInputAutocapitalization = .never
    ) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.blueSolid)
                .frame(width: 22)
            TextField(placeholder, text: text)
                .keyboardType(keyboard)
                .textInputAutocapitalization(capitalization)
                .autocorrectionDisabled()
                .font(Theme.font(16, weight: .semibold, relativeTo: .body))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 16)
        .background(.white, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .shadow(color: Theme.inkDeepSolid.opacity(0.06), radius: 8, y: 3)
    }

    private func continueButton(_ title: LocalizedStringKey = "Continuar", enabled: Bool, action: @escaping () -> Void) -> some View {
        PrimaryButton(title: title, systemImage: "arrow.right", isEnabled: enabled, action: action)
    }

    // MARK: Paso 1 · Cuenta

    private var accountStep: some View {
        scaffold {
            header(
                icon: "paperplane.fill",
                title: "¿Desde qué cuenta envías?",
                subtitle: "Elige la cuenta de la que saldrá el dinero."
            )
            selectableCard(
                icon: "building.columns.fill",
                title: "Cuenta principal",
                subtitle: "Bre-B · solo por llave",
                trailing: Self.cop(principalAvailableMinor),
                selected: account == .principal,
                enabled: principalAvailableMinor > 0,
                index: 0
            ) { selectAccount(.principal) }
            selectableCard(
                icon: "arrow.triangle.branch",
                title: "Dispersor · Recaudo LATAM",
                subtitle: "Bre-B o ACH",
                trailing: Self.cop(dispersorAvailableMinor),
                selected: account == .dispersor,
                enabled: dispersorAvailableMinor > 0,
                index: 1
            ) { selectAccount(.dispersor) }
            if principalAvailableMinor <= 0 && dispersorAvailableMinor <= 0 {
                Text("No tienes saldo disponible para enviar todavía.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        } footer: {
            continueButton(enabled: account != nil) { next() }
        }
    }

    private func selectAccount(_ acc: Account) {
        guard account != acc else { return }
        account = acc
        if acc == .principal { channel = nil }
        resetDestination()
        errorMessage = nil
    }

    // MARK: Paso 2 · Canal (solo Dispersor)

    private var channelStep: some View {
        scaffold {
            header(
                icon: "arrow.left.arrow.right",
                title: "¿Por qué canal?",
                subtitle: "El Dispersor puede enviar por Bre-B o por ACH."
            )
            selectableCard(
                icon: "bolt.fill",
                title: "Bre-B",
                subtitle: "Con la llave del destinatario; verificamos el nombre por ti.",
                selected: channel == .breb,
                index: 0
            ) { selectChannel(.breb) }
            selectableCard(
                icon: "building.columns.fill",
                title: "ACH",
                subtitle: "A una cuenta bancaria: banco, tipo y número de cuenta.",
                selected: channel == .ach,
                index: 1
            ) { selectChannel(.ach) }
        } footer: {
            continueButton(enabled: channel != nil) { next() }
        }
    }

    private func selectChannel(_ ch: Channel) {
        guard channel != ch else { return }
        channel = ch
        resetDestination()
    }

    // MARK: Paso 3 · Destino

    @ViewBuilder
    private var destinationStep: some View {
        if effectiveChannel == .ach {
            achDestinationStep
        } else {
            brebDestinationStep
        }
    }

    private var brebDestinationStep: some View {
        scaffold {
            header(
                icon: "key.fill",
                title: "¿A quién le envías?",
                subtitle: "Escribe la llave Bre-B y completamos el nombre automáticamente."
            )
            inputField(icon: "key.horizontal.fill", placeholder: "Llave, celular, correo o documento", text: $keyInput)
                .modifier(NeoStaggerIn(index: 0))

            resolveResultView

            savedBeneficiariesSection(rail: .breb)
        } footer: {
            continueButton(enabled: canContinueDestination) { next() }
        }
        .task(id: keyInput) { await resolveKeyDebounced() }
    }

    @ViewBuilder
    private var resolveResultView: some View {
        if isResolving {
            HStack(spacing: 14) {
                Circle().fill(Theme.inkDeepSolid.opacity(0.08)).frame(width: 48, height: 48)
                VStack(alignment: .leading, spacing: 8) {
                    RoundedRectangle(cornerRadius: 6).fill(Theme.inkDeepSolid.opacity(0.08)).frame(width: 160, height: 14)
                    RoundedRectangle(cornerRadius: 6).fill(Theme.inkDeepSolid.opacity(0.06)).frame(width: 110, height: 11)
                }
                Spacer()
            }
            .padding(16)
            .background(.white, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .neoShimmer()
            .transition(.opacity)
        } else if let resolved {
            HStack(spacing: 14) {
                AvatarView(initials: Self.initials(resolved.holderName), size: 48, seed: resolved.holderName)
                VStack(alignment: .leading, spacing: 3) {
                    Text(resolved.holderName)
                        .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text("\(resolved.bankName ?? "Bre-B") · \(resolved.key)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    if let doc = resolved.documentNumber, !doc.isEmpty {
                        Text("\(resolved.documentType ?? "Doc") \(doc)")
                            .font(.caption2)
                            .foregroundStyle(.tertiary)
                    }
                }
                Spacer(minLength: 4)
                Label("Verificada", systemImage: "checkmark.seal.fill")
                    .labelStyle(.iconOnly)
                    .font(.system(size: 22))
                    .foregroundStyle(Theme.spruce)
            }
            .padding(16)
            .background(.white, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(Theme.spruce.opacity(0.45), lineWidth: 1.5)
            )
            .shadow(color: Theme.spruce.opacity(0.18), radius: 14, y: 6)
            .transition(.scale(scale: 0.94).combined(with: .opacity))
        } else if let resolveError {
            VStack(alignment: .leading, spacing: 10) {
                Label(resolveError, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.negative)
                if account == .dispersor {
                    Text("Puedes escribir el nombre del titular manualmente.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    inputField(icon: "person.fill", placeholder: "Nombre del titular", text: $manualName, capitalization: .words)
                }
            }
            .transition(.opacity)
        }
    }

    private var achDestinationStep: some View {
        scaffold {
            header(
                icon: "building.columns.fill",
                title: "Datos de la cuenta",
                subtitle: "Completa los datos del destinatario para la transferencia ACH."
            )
            savedBeneficiariesSection(rail: .ach)

            VStack(spacing: 12) {
                inputField(icon: "person.fill", placeholder: "Nombre o razón social", text: $achName, capitalization: .words)
                HStack(spacing: 10) {
                    Menu {
                        ForEach(["CC", "NIT", "CE", "PA"], id: \.self) { t in
                            Button(t) { achDocType = t }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text(achDocType).font(Theme.font(16, weight: .bold, relativeTo: .body))
                            Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.bold))
                        }
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 16)
                        .background(.white, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .shadow(color: Theme.inkDeepSolid.opacity(0.06), radius: 8, y: 3)
                    }
                    inputField(
                        icon: "number",
                        placeholder: "Número de documento",
                        text: $achDocNumber,
                        keyboard: achDocType == "PA" ? .asciiCapable : .numberPad
                    )
                }
                inputField(icon: "building.columns", placeholder: "Banco", text: $achBank, capitalization: .words)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Self.popularBanks, id: \.self) { b in
                            Button { achBank = b } label: {
                                Text(b)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(achBank == b ? .white : Theme.ink)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .background(achBank == b ? Theme.blueSolid : Theme.inkDeepSolid.opacity(0.06), in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                Picker("Tipo de cuenta", selection: $achAccountType) {
                    Text("Ahorros").tag("savings")
                    Text("Corriente").tag("checking")
                }
                .pickerStyle(.segmented)
                inputField(icon: "creditcard.fill", placeholder: "Número de cuenta", text: $achAccountNumber, keyboard: .numberPad)
            }
            .modifier(NeoStaggerIn(index: 0))
        } footer: {
            continueButton(enabled: canContinueDestination) { next() }
        }
    }

    @ViewBuilder
    private func savedBeneficiariesSection(rail: Channel) -> some View {
        let list = beneficiaries.filter { rail == .breb ? $0.destinationType == "breb" : $0.destinationType != "breb" }
        if !list.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text("Beneficiarios inscritos")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(.secondary)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(list.prefix(12)) { b in
                            Button { applyBeneficiary(b) } label: {
                                VStack(spacing: 6) {
                                    AvatarView(initials: Self.initials(b.holderName), size: 44, seed: b.holderName)
                                    Text((b.alias ?? b.holderName).components(separatedBy: " ").first ?? b.holderName)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(Theme.ink)
                                        .lineLimit(1)
                                }
                                .frame(width: 70)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .modifier(NeoStaggerIn(index: 2))
        }
    }

    private func applyBeneficiary(_ b: BusinessBeneficiaryItem) {
        if b.destinationType == "breb" {
            keyInput = b.accountNumberOrKey
        } else {
            achName = b.holderName
            achDocType = Self.normalizeDocumentType(b.documentType) ?? "CC"
            achDocNumber = b.documentNumber
            achBank = b.bankName
            achAccountType = b.accountType == "checking" ? "checking" : "savings"
            achAccountNumber = b.accountNumberOrKey
        }
    }

    // MARK: Paso 4 · Monto

    private var amountStep: some View {
        scaffold {
            header(
                icon: "dollarsign.circle.fill",
                title: "¿Cuánto envías?",
                subtitle: "Disponible en \(accountName): \(Self.cop(availableMinor))"
            )

            VStack(spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("$")
                        .font(Theme.font(34, weight: .extrabold, relativeTo: .largeTitle))
                        .foregroundStyle(Theme.blueSolid)
                    TextField("0", text: $amountText)
                        .keyboardType(.numberPad)
                        .focused($amountFocused)
                        .font(.system(size: 46, weight: .heavy, design: .rounded))
                        .foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.leading)
                        .minimumScaleFactor(0.5)
                        .onChange(of: amountText) { _, v in
                            let formatted = Self.formatDigits(v)
                            if formatted != v { amountText = formatted }
                        }
                    Text("COP")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 22)
                .frame(maxWidth: .infinity)
                .background(.white, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 26, style: .continuous)
                        .strokeBorder(amountError == nil ? Theme.blueSolid.opacity(amountFocused ? 0.5 : 0) : Theme.negative.opacity(0.6), lineWidth: 2)
                )
                .shadow(color: Theme.inkDeepSolid.opacity(0.07), radius: 14, y: 6)

                if let amountError {
                    Text(amountError)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.negative)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 6)
                        .transition(.opacity)
                }

                if amountCop > 0 {
                    VStack(spacing: 8) {
                        HStack {
                            Text("Comisión estimada")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Text(feeMinor == 0 ? "$ 0 COP" : Self.cop(feeMinor))
                                .font(.footnote.weight(.bold))
                                .foregroundStyle(feeMinor == 0 ? Theme.spruce : Theme.ink)
                                .monospacedDigit()
                        }
                        Divider()
                        HStack {
                            Text("Total a debitar")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(Theme.ink)
                            Spacer()
                            Text(Self.cop(totalDebitMinor))
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(totalDebitMinor > availableMinor ? Theme.negative : Theme.blueSolid)
                                .monospacedDigit()
                        }
                    }
                    .padding(14)
                    .background(.white, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .shadow(color: Theme.inkDeepSolid.opacity(0.05), radius: 8, y: 3)
                    .transition(.opacity)
                }
            }
            .modifier(NeoStaggerIn(index: 0))

            Button {
                let maxMinor = transferFeeRule?.maxSendable(from: availableMinor) ?? availableMinor
                var maxCop = max(0, maxMinor / 100)
                if let rule = transferFeeRule {
                    while maxCop > 0 && (maxCop * 100 + rule.fee(for: maxCop * 100)) > availableMinor {
                        maxCop -= 1
                    }
                }
                amountText = maxCop > 0 ? Self.formatDigits(String(maxCop)) : ""
            } label: {
                Label("Usar todo el saldo", systemImage: "arrow.up.to.line")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Theme.blueSolid)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(Theme.blueSolid.opacity(0.10), in: Capsule())
            }
            .buttonStyle(.plain)

            inputField(icon: "text.alignleft", placeholder: "Concepto (opcional)", text: $reference, capitalization: .sentences)
                .modifier(NeoStaggerIn(index: 1))
        } footer: {
            continueButton(enabled: canContinueAmount) { next() }
        }
        .animation(.easeInOut(duration: 0.2), value: amountError)
        .task {
            try? await Task.sleep(for: .milliseconds(450))
            amountFocused = true
        }
    }

    // MARK: Paso 5 · Confirmar

    private var confirmStep: some View {
        scaffold {
            header(
                icon: "checkmark.shield.fill",
                title: "Confirma tu envío",
                subtitle: account == .principal
                    ? "Revisa los datos. Te pediremos un código que enviaremos a tu correo."
                    : "Revisa los datos antes de enviar."
            )

            VStack(spacing: 0) {
                VStack(spacing: 4) {
                    Text(Self.cop(amountMinor))
                        .font(.system(size: 34, weight: .heavy, design: .rounded))
                        .foregroundStyle(Theme.ink)
                        .contentTransition(.numericText())
                    Text("Monto a enviar")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 22)
                .frame(maxWidth: .infinity)
                Divider()
                VStack(spacing: 14) {
                    summaryRow("Desde", accountName)
                    summaryRow("Canal", effectiveChannel == .ach ? "ACH" : "Bre-B")
                    summaryRow("Para", holderNameValue)
                    summaryRow(effectiveChannel == .ach ? "Cuenta" : "Llave", destinationValue)
                    summaryRow("Banco", destinationBankValue)
                    if !reference.trimmingCharacters(in: .whitespaces).isEmpty {
                        summaryRow("Concepto", reference.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                    Divider()
                    summaryRow("Comisión", feeMinor == 0 ? "$ 0 COP" : Self.cop(feeMinor))
                    summaryRow("Total a debitar", Self.cop(totalDebitMinor), emphasized: true)
                }
                .padding(20)
            }
            .background(.white, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
            .shadow(color: Theme.inkDeepSolid.opacity(0.08), radius: 16, y: 8)
            .modifier(NeoStaggerIn(index: 0))
        } footer: {
            PrimaryButton(
                title: "Confirmar y enviar",
                systemImage: "paperplane.fill",
                isLoading: isWorking,
                isEnabled: !isWorking
            ) {
                Task { await confirmTapped() }
            }
        }
    }

    private func summaryRow(_ label: String, _ value: String, emphasized: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(label)
                .font(emphasized ? .subheadline.weight(.bold) : .subheadline)
                .foregroundStyle(emphasized ? Theme.ink : .secondary)
            Spacer(minLength: 16)
            Text(value)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(emphasized ? Theme.blueSolid : Theme.ink)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
        }
    }

    // MARK: Paso 6 · Código (solo Cuenta principal)

    private var otpStep: some View {
        ScrollView {
            VStack(spacing: 18) {
                NeoOTPVerificationCard(
                    title: "Autoriza el envío",
                    subtitle: "Enviamos un código de 6 dígitos a",
                    destination: otpChallenge?.maskedEmail ?? "tu correo",
                    code: $otpCode,
                    phase: otpPhase,
                    onCodeCompleted: { code in otpCompleted(code) },
                    onResend: { Task { await startOtp() } }
                )
                Text(
                    feeMinor > 0
                        ? "Enviando \(Self.cop(amountMinor)) (Total a debitar: \(Self.cop(totalDebitMinor))) a \(holderNameValue)"
                        : "Enviando \(Self.cop(amountMinor)) a \(holderNameValue)"
                )
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            }
            .padding(.horizontal, 22)
            .padding(.top, 20)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    // MARK: Paso 7 · Resultado

    private var resultStep: some View {
        VStack(spacing: 22) {
            Spacer()
            NeoSendResultBadge(kind: resultKind)
            VStack(spacing: 8) {
                Text(resultTitle)
                    .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)
                Text(resultDetail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 12)
            }
            if !isFailure {
                VStack(spacing: 4) {
                    Text(Self.cop(amountMinor))
                        .font(.system(size: 32, weight: .heavy, design: .rounded))
                        .foregroundStyle(Theme.ink)
                    Text("a \(holderNameValue)")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 16)
                .padding(.horizontal, 28)
                .background(.white, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .shadow(color: Theme.inkDeepSolid.opacity(0.07), radius: 12, y: 5)
            }
            Spacer()
            VStack(spacing: 10) {
                if isFailure {
                    PrimaryButton(title: "Intentar de nuevo", systemImage: "arrow.clockwise") {
                        idemKey = UUID().uuidString
                        outcome = nil
                        errorMessage = nil
                        otpCode = ""
                        otpPhase = .typing
                        forward = false
                        change(to: .confirm)
                    }
                    Button("Cerrar") { onClose() }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                } else {
                    PrimaryButton(title: "Listo", systemImage: "checkmark") { onClose() }
                }
            }
            .padding(.horizontal, 22)
            .padding(.bottom, 16)
        }
        .padding(.horizontal, 22)
    }

    private var isFailure: Bool {
        if case .failure = outcome { return true }
        return false
    }

    private var resultKind: NeoSendResultBadge.Kind {
        switch outcome {
        case .success: .success
        case .pending: .pending
        default: .failure
        }
    }

    private var resultTitle: String {
        switch outcome {
        case .success: "¡Envío realizado!"
        case .pending: "Envío en proceso"
        default: "No se pudo enviar"
        }
    }

    private var resultDetail: String {
        switch outcome {
        case .success(let m), .pending(let m), .failure(let m): m
        case nil: ""
        }
    }

    // MARK: Navegación

    private func next() {
        errorMessage = nil
        guard let idx = path.firstIndex(of: currentPathStep), idx + 1 < path.count else { return }
        forward = true
        change(to: path[idx + 1])
    }

    private func goBack() {
        errorMessage = nil
        idemKey = UUID().uuidString
        if step == .otp {
            forward = false
            change(to: .confirm)
            return
        }
        guard let idx = path.firstIndex(of: step), idx > 0 else { return }
        forward = false
        amountFocused = false
        change(to: path[idx - 1])
    }

    /// Cambia de paso en el siguiente ciclo para que la transición use la dirección ya actualizada.
    private func change(to newStep: Step) {
        Task { @MainActor in
            withAnimation(.spring(response: 0.5, dampingFraction: 0.86)) { step = newStep }
        }
    }

    private func resetDestination() {
        keyInput = ""
        resolved = nil
        resolveError = nil
        manualName = ""
        achName = ""
        achDocNumber = ""
        achBank = ""
        achAccountNumber = ""
        idemKey = UUID().uuidString
    }

    // MARK: Acciones

    private func loadBeneficiaries() async {
        if let items = try? await app.api.businessBeneficiaries().items {
            beneficiaries = items
        }
    }

    private func resolveKeyDebounced() async {
        resolved = nil
        resolveError = nil
        isResolving = false
        let value = keyInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard value.count >= 3 else { return }
        try? await Task.sleep(for: .milliseconds(650))
        if Task.isCancelled { return }
        withAnimation { isResolving = true }
        let api = app.api
        do {
            let target: BusinessBrebTarget = try await withThrowingTaskGroup(of: BusinessBrebTarget.self) { group in
                group.addTask {
                    try await api.resolveBusinessBrebTarget(value: value)
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(20))
                    throw APIError.timeout("La verificación Bre-B tardó demasiado. Verifica la llave o intenta de nuevo.")
                }
                guard let first = try await group.next() else {
                    throw CancellationError()
                }
                group.cancelAll()
                return first
            }
            if Task.isCancelled { return }
            withAnimation(.spring(response: 0.4, dampingFraction: 0.8)) {
                resolved = target
                isResolving = false
            }
        } catch {
            if error.isCancelledRequest || Task.isCancelled { return }
            if Self.isSessionExpired(error) { onClose(); app.handleSessionExpired(); return }
            withAnimation {
                resolveError = error.userMessage
                isResolving = false
            }
        }
    }

    /// Autoriza con Face ID / código del dispositivo (fail-closed). Devuelve `nil` si pasó o el mensaje de error.
    private func authenticate() async -> String? {
        let reason = String(localized: "Autoriza este envío desde tu empresa")
        switch await BiometricAuthenticator.authenticateDeviceOwner(reason: reason) {
        case .passed: return nil
        case .failed: return "Autenticación cancelada."
        case .unavailable: return BiometricAuthenticator.passcodeRequiredMessage
        }
    }

    private func confirmTapped() async {
        guard !isWorking else { return }
        errorMessage = nil
        if let authFailure = await authenticate() {
            errorMessage = authFailure
            return
        }
        if account == .principal {
            await startOtp(navigate: true)
        } else {
            await sendDispersion()
        }
    }

    private func startOtp(navigate: Bool = false) async {
        isWorking = true
        defer { isWorking = false }
        do {
            otpChallenge = try await app.api.startBusinessBrebSendOtp()
            otpCode = ""
            otpPhase = .typing
            if navigate {
                forward = true
                change(to: .otp)
            }
        } catch {
            if Self.isSessionExpired(error) { onClose(); app.handleSessionExpired(); return }
            if navigate {
                errorMessage = error.userMessage
            } else {
                otpPhase = .error(error.userMessage)
            }
        }
    }

    private func otpCompleted(_ code: String) {
        guard let challenge = otpChallenge, let target = resolved else { return }
        otpPhase = .checking
        let key = ensureIdemKey()
        let request = BusinessBrebSendRequest(
            targetKey: target.key,
            targetId: target.targetId,
            holderName: target.holderName,
            amountMinor: amountMinor,
            description: referenceOrNil,
            otpId: challenge.otpId,
            code: code,
            idempotencyKey: key
        )
        Task {
            do {
                let res = try await app.api.sendBusinessBreb(request)
                otpPhase = .success
                try? await Task.sleep(for: .milliseconds(900))
                finish(res.status == "completed"
                       ? .success("Tu envío por Bre-B fue procesado correctamente.")
                       : .pending("Tu envío por Bre-B está siendo procesado. Lo verás en Movimientos."))
            } catch {
                if error.isCancelledRequest { otpPhase = .typing; return }
                if Self.isSessionExpired(error) { onClose(); app.handleSessionExpired(); return }
                if case .server(_, let errCode, _, _)? = error as? APIError, errCode == .otpInvalid {
                    otpPhase = .error(error.userMessage)
                    otpCode = ""
                } else {
                    // El código ya se consumió: el envío falló por otra causa (saldo, proveedor…).
                    finish(.failure(error.userMessage))
                }
            }
        }
    }

    private func sendDispersion() async {
        isWorking = true
        defer { isWorking = false }
        let key = ensureIdemKey()
        let isAch = effectiveChannel == .ach
        let rawDocType = isAch ? achDocType : resolved?.documentType
        let request = BusinessDispersionRequest(
            destinationAccount: destinationValue,
            destinationHolderName: holderNameValue,
            amountCopMinor: amountMinor,
            reference: referenceOrNil,
            idempotencyKey: key,
            rail: (effectiveChannel ?? .breb).rawValue,
            destinationBank: destinationBankValue,
            destinationAccountType: isAch ? achAccountType : nil,
            destinationDocumentType: Self.normalizeDocumentType(rawDocType),
            destinationDocumentNumber: isAch
                ? achDocNumber.trimmingCharacters(in: .whitespacesAndNewlines)
                : resolved?.documentNumber
        )
        do {
            let created = try await app.api.createBusinessDispersion(request)
            switch created.status {
            case "failed":
                finish(.failure(created.failureReason ?? "No se pudo completar la dispersión."))
            case "completed":
                finish(.success("Tu envío por \(isAch ? "ACH" : "Bre-B") fue procesado correctamente."))
            default:
                finish(.pending("Tu envío por \(isAch ? "ACH" : "Bre-B") está siendo procesado. Lo verás en Movimientos."))
            }
        } catch {
            if Self.isSessionExpired(error) { onClose(); app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func finish(_ result: Outcome) {
        outcome = result
        if case .failure = result { idemKey = UUID().uuidString } else { onFinished() }
        forward = true
        change(to: .result)
    }

    private func ensureIdemKey() -> String {
        if let idemKey { return idemKey }
        let k = UUID().uuidString
        idemKey = k
        return k
    }

    private var referenceOrNil: String? {
        let r = reference.trimmingCharacters(in: .whitespacesAndNewlines)
        return r.isEmpty ? nil : r
    }

    // MARK: Utilidades

    private static func normalizeDocumentType(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let clean = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .folding(options: .diacriticInsensitive, locale: .current)
            .uppercased()
            .replacingOccurrences(of: ".", with: "")
            .replacingOccurrences(of: "-", with: "_")
            .replacingOccurrences(of: " ", with: "_")
        switch clean {
        case "CC", "NATIONAL_ID", "CEDULA", "CEDULA_CIUDADANIA", "CEDULA_DE_CIUDADANIA", "CITIZEN_ID", "ID":
            return "CC"
        case "CE", "FOREIGN_ID", "CEDULA_EXTRANJERIA", "CEDULA_DE_EXTRANJERIA":
            return "CE"
        case "NIT", "TAX_ID", "RUT", "COMPANY_ID":
            return "NIT"
        case "PA", "PP", "PASSPORT", "PASAPORTE":
            return "PA"
        default:
            return nil
        }
    }

    private static func isSessionExpired(_ error: Error) -> Bool {
        guard let apiError = error as? APIError else { return false }
        switch apiError {
        case .notAuthenticated:
            return true
        case .server(let status, let code, _, _):
            return status == 401 || code == .unauthorized
        default:
            return false
        }
    }

    static func cop(_ minor: Int64) -> String {
        let value = Double(minor) / 100.0
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "es_CO")
        f.maximumFractionDigits = value.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        let formatted = f.string(from: NSNumber(value: value)) ?? String(format: "%.0f", value)
        return "$ \(formatted) COP"
    }

    /// Deja solo dígitos y agrupa miles con punto (es-CO).
    static func formatDigits(_ raw: String) -> String {
        let digits = String(raw.filter(\.isNumber).prefix(12))
        guard !digits.isEmpty, let n = Int64(digits) else { return "" }
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "es_CO")
        f.maximumFractionDigits = 0
        return f.string(from: NSNumber(value: n)) ?? digits
    }

    static func initials(_ name: String) -> String {
        let parts = name.split(separator: " ").prefix(2)
        let letters = parts.compactMap { $0.first }.map { String($0).uppercased() }.joined()
        return letters.isEmpty ? "?" : letters
    }
}

// MARK: - Animaciones auxiliares

/// Entrada escalonada (sube y aparece) para tarjetas y campos.
private struct NeoStaggerIn: ViewModifier {
    let index: Int
    @State private var shown = false

    func body(content: Content) -> some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown ? 0 : 22)
            .onAppear {
                withAnimation(.spring(response: 0.55, dampingFraction: 0.82).delay(0.07 * Double(index))) {
                    shown = true
                }
            }
    }
}

private extension View {
    /// Brillo que recorre la vista (esqueleto de carga).
    func neoShimmer() -> some View {
        modifier(NeoShimmer())
    }
}

private struct NeoShimmer: ViewModifier {
    @State private var phase: CGFloat = -1

    func body(content: Content) -> some View {
        content
            .overlay {
                GeometryReader { geo in
                    LinearGradient(
                        colors: [.clear, Color.white.opacity(0.75), .clear],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                    .frame(width: geo.size.width * 0.6)
                    .offset(x: phase * geo.size.width * 1.6)
                }
                .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                .allowsHitTesting(false)
            }
            .onAppear {
                withAnimation(.linear(duration: 1.2).repeatForever(autoreverses: false)) { phase = 1 }
            }
    }
}

/// Medallón animado del resultado (✓ verde, reloj naranja o ✕ roja).
struct NeoSendResultBadge: View {
    enum Kind { case success, pending, failure }
    let kind: Kind

    @State private var appeared = false
    @State private var ring = false

    private var color: Color {
        switch kind {
        case .success: Color(red: 0.20, green: 0.78, blue: 0.52)
        case .pending: .orange
        case .failure: Theme.negative
        }
    }

    private var symbol: String {
        switch kind {
        case .success: "checkmark"
        case .pending: "clock.fill"
        case .failure: "xmark"
        }
    }

    var body: some View {
        ZStack {
            Circle()
                .strokeBorder(color.opacity(0.35), lineWidth: 3)
                .frame(width: 120, height: 120)
                .scaleEffect(ring ? 1.9 : 1.0)
                .opacity(ring ? 0 : 0.9)
            Circle()
                .fill(color.opacity(0.14))
                .frame(width: 150, height: 150)
                .scaleEffect(appeared ? 1 : 0.4)
            Circle()
                .fill(LinearGradient(colors: [color, color.opacity(0.78)], startPoint: .topLeading, endPoint: .bottomTrailing))
                .frame(width: 104, height: 104)
                .shadow(color: color.opacity(0.45), radius: 18, y: 8)
                .scaleEffect(appeared ? 1 : 0.2)
            Image(systemName: symbol)
                .font(.system(size: 44, weight: .heavy))
                .foregroundStyle(.white)
                .scaleEffect(appeared ? 1 : 0.1)
                .rotationEffect(.degrees(appeared ? 0 : -40))
        }
        .frame(width: 190, height: 190)
        .onAppear {
            withAnimation(.spring(response: 0.55, dampingFraction: 0.58).delay(0.1)) { appeared = true }
            withAnimation(.easeOut(duration: 1.0).delay(0.35)) { ring = true }
        }
        .sensoryFeedback(trigger: appeared) { _, _ in
            kind == .failure ? SensoryFeedback.error : SensoryFeedback.success
        }
    }
}

#Preview("Enviar") {
    BusinessSendWizardView(
        principalAvailableMinor: 125_000_000,
        dispersorAvailableMinor: 48_000_000,
        onFinished: {},
        onClose: {}
    )
    .environment(AppModel.preview())
}
