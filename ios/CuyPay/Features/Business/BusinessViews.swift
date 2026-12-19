import SwiftUI
import UIKit

// MARK: - Registro e Inicio de Sesión de Empresa (iOS Nativo · Fase 3)

struct BusinessAuthView: View {
    @Environment(AppModel.self) private var app
    let onAuthenticated: (User) -> Void

    enum Mode: String, CaseIterable {
        case signup = "Registrar empresa"
        case login = "Iniciar sesión"
    }

    @State private var mode: Mode

    init(initialMode: Mode = .signup, initialEmail: String = "", onAuthenticated: @escaping (User) -> Void) {
        self.onAuthenticated = onAuthenticated
        _mode = State(initialValue: initialMode)
        _email = State(initialValue: initialEmail)
    }

    // Campos de registro (mismos campos que Neo Empresas web)
    @State private var legalName = ""
    @State private var nit = ""
    @State private var city = ""
    @State private var address = ""
    @State private var representativeName = ""
    @State private var representativeDocType = "CC"
    @State private var representativeDocNumber = ""
    @State private var email: String
    @State private var phone = "+57"
    @State private var password = ""

    // Paso OTP
    @State private var otpChallenge: BusinessOtpChallengeResponse?
    @State private var otpCode = ""
    @State private var otpPhase: NeoOTPVerificationCard.VerificationPhase = .typing
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    private var canSubmitSignup: Bool {
        legalName.trimmingCharacters(in: .whitespaces).count >= 3
            && nit.filter(\.isASCIIDigit).count >= 6
            && representativeName.trimmingCharacters(in: .whitespaces).split(separator: " ").count >= 2
            && email.contains("@")
            && phone.filter(\.isASCIIDigit).count >= 10
            && password.count >= 8
    }

    private var canSubmitLogin: Bool {
        email.contains("@") && !password.isEmpty
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let challenge = otpChallenge {
                        otpSection(challenge)
                    } else {
                        Picker("Modo", selection: $mode) {
                            ForEach(Mode.allCases, id: \.self) { m in
                                Text(m.rawValue).tag(m)
                            }
                        }
                        .pickerStyle(.segmented)

                        VStack(alignment: .leading, spacing: 6) {
                            Text(mode == .signup ? "Registra tu empresa (Colombia)" : "Ingreso Neo Empresas")
                                .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                                .foregroundStyle(Theme.ink)
                            Text(
                                mode == .signup
                                    ? "Solo empresas colombianas (NIT). Regístrate con tu correo electrónico y crea una contraseña; luego completarás la verificación KYB en Sumsub y origen de fondos."
                                    : "Ingresa con tu correo electrónico y contraseña de tu cuenta empresarial."
                            )
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                        }

                        if mode == .signup {
                            signupFields
                        } else {
                            loginFields
                        }

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        PrimaryButton(
                            title: LocalizedStringKey(mode == .signup ? "Continuar y verificar correo" : "Enviar código al correo"),
                            systemImage: "envelope.badge.shield.half.filled",
                            isLoading: isSubmitting,
                            isEnabled: mode == .signup ? canSubmitSignup : canSubmitLogin
                        ) {
                            Task { await submitCredentials() }
                        }
                    }
                }
                .padding(20)
            }
        }
        .navigationTitle("Neo Empresas")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var signupFields: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Text("🇨🇴")
                Text("Empresa Colombiana · Colombia (COP)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.blueSolid)
                Spacer()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.blueSolid.opacity(0.08), in: .rect(cornerRadius: 10))

            field("Razón social (Empresa Colombia)", text: $legalName)
            field("NIT colombiano (sin dígito de verificación)", text: $nit, keyboard: .numberPad, autocap: .never)
            field("Ciudad (Colombia)", text: $city)
            field("Dirección fiscal", text: $address)
            field("Nombre completo del representante legal", text: $representativeName)

            HStack(spacing: 10) {
                Picker("Tipo doc", selection: $representativeDocType) {
                    Text("CC").tag("CC")
                    Text("CE").tag("CE")
                    Text("PA").tag("PA")
                    Text("NIT").tag("NIT")
                }
                .pickerStyle(.menu)
                .padding(.horizontal, 10)
                .padding(.vertical, 10)
                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                field(
                    "Número de documento",
                    text: $representativeDocNumber,
                    keyboard: representativeDocType == "PA" ? .asciiCapable : .numberPad,
                    autocap: .never
                )
            }

            field("Correo electrónico corporativo", text: $email, keyboard: .emailAddress, autocap: .never)
            field("Celular de contacto (+57...)", text: $phone, keyboard: .phonePad, autocap: .never)

            SecureField("Crea una contraseña (mín. 8 caracteres)", text: $password)
                .padding(14)
                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
        }
    }

    private var loginFields: some View {
        VStack(spacing: 12) {
            field("Correo electrónico de la empresa", text: $email, keyboard: .emailAddress, autocap: .never)
            SecureField("Contraseña", text: $password)
                .padding(14)
                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
        }
    }

    private func otpSection(_ challenge: BusinessOtpChallengeResponse) -> some View {
        VStack(spacing: 18) {
            NeoOTPVerificationCard(
                title: "Ingresa el código de verificación",
                subtitle: "Enviamos un código de 6 dígitos a",
                destination: challenge.maskedEmail,
                code: $otpCode,
                phase: otpPhase,
                onCodeCompleted: { _ in
                    Task { await verifyOtp(challenge.otpId) }
                },
                onResend: {
                    Task { await submitCredentials() }
                }
            )
            .padding(.top, 10)

            if let errorMessage {
                ErrorBanner(message: errorMessage)
            }

            Button("Volver") {
                otpChallenge = nil
                otpCode = ""
                otpPhase = .typing
                errorMessage = nil
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
        }
    }

    private func field(
        _ placeholder: String,
        text: Binding<String>,
        keyboard: UIKeyboardType = .default,
        autocap: TextInputAutocapitalization = .words
    ) -> some View {
        TextField(placeholder, text: text)
            .keyboardType(keyboard)
            .textInputAutocapitalization(autocap)
            .autocorrectionDisabled()
            .padding(14)
            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
    }

    private func submitCredentials() async {
        isSubmitting = true
        errorMessage = nil
        otpPhase = .typing
        defer { isSubmitting = false }

        do {
            if mode == .signup {
                let req = BusinessSignupRequest(
                    legalName: legalName.trimmingCharacters(in: .whitespacesAndNewlines),
                    nit: nit.filter(\.isASCIIDigit),
                    representativeName: representativeName.trimmingCharacters(in: .whitespacesAndNewlines),
                    representativeDocType: representativeDocType,
                    representativeDocNumber: representativeDocNumber.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        ? nil
                        : representativeDocNumber.trimmingCharacters(in: .whitespacesAndNewlines),
                    address: address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : address.trimmingCharacters(in: .whitespacesAndNewlines),
                    city: city.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : city.trimmingCharacters(in: .whitespacesAndNewlines),
                    email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                    phone: phone.trimmingCharacters(in: .whitespacesAndNewlines),
                    password: password
                )
                otpChallenge = try await app.api.businessSignup(req)
            } else {
                otpChallenge = try await app.api.businessLogin(
                    email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                    password: password
                )
            }
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func verifyOtp(_ otpId: String) async {
        guard otpPhase != .checking && otpPhase != .success else { return }
        isSubmitting = true
        errorMessage = nil
        otpPhase = .checking
        defer { isSubmitting = false }

        do {
            let pubKey = await app.devicePublicKeyForSession()
            let deviceName = UIDevice.current.name
            let session: AuthSession
            if mode == .signup {
                session = try await app.api.businessSignupVerify(
                    otpId: otpId,
                    code: otpCode,
                    deviceName: deviceName,
                    devicePublicKey: pubKey
                )
            } else {
                session = try await app.api.businessLoginVerify(
                    otpId: otpId,
                    code: otpCode,
                    deviceName: deviceName,
                    devicePublicKey: pubKey
                )
            }
            otpPhase = .success
            try? await Task.sleep(for: .milliseconds(650))
            onAuthenticated(session.user)
        } catch {
            otpPhase = .error(error.userMessage)
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Home de Empresa en iOS (Fase 3 · Saldos COP, Código de Empresa, Recaudadores y Cobros)

struct BusinessHomeView: View {
    @Environment(AppModel.self) private var app

    @State private var selectedTab = "home"
    @State private var overview: BusinessOverviewResponse?
    @State private var companyCode: String = ""
    @State private var collectors: [CollectorMeResponse] = []
    @State private var collectionsResponse: BusinessCollectionsResponse?
    @State private var payments: [BusinessPaymentItem] = []

    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var sheetErrorMessage: String?
    @State private var copiedCode = false
    @State private var showRegenerateAlert = false

    // Filtros
    @State private var collectorStatusFilter = "all"
    @State private var countryFilter = "all"
    @State private var collectionStatusFilter = "all"

    // Sheets de gestión de recaudador
    @State private var editingCollector: CollectorMeResponse?
    @State private var isSavingCollector = false
    @State private var isApprovingMode = false
    @State private var limitPerCollectionInput = ""
    @State private var limitDailyInput = ""
    @State private var blockingCollector: CollectorMeResponse?
    @State private var isBlockingCollector = false
    @State private var blockReasonInput = ""

    // Verificación Empresa (Sumsub KYB + Cuestionario de Origen de Fondos)
    @State private var showBusinessQuestionnaire = false
    @State private var isLaunchingBusinessSumsub = false
    @State private var businessQuestionnaireDone = false
    @State private var showVerificationSheet = false
    @State private var selectedMovement: BusinessMovementItem?

    private enum BusinessMovementItem: Identifiable {
        case collection(CollectorCollectionItem)
        case payment(BusinessPaymentItem)

        var id: String {
            switch self {
            case .collection(let c): "col-\(c.id)"
            case .payment(let p): "pay-\(p.id)"
            }
        }

        var date: Date {
            switch self {
            case .collection(let c): c.paidAt ?? c.createdAt
            case .payment(let p): p.createdAt
            }
        }
    }

    /// Pagos/depósitos/envíos Bre-B deduplicando cualquier recaudo que ya esté en `collectionsResponse`.
    private var nonCollectionPayments: [BusinessPaymentItem] {
        let collections = collectionsResponse?.collections ?? []
        let collectionTxnIds = Set(collections.compactMap(\.companyTransactionId))
        let collectionIds = Set(collections.map(\.id))
        return payments.filter { p in
            if collectionTxnIds.contains(p.id) { return false }
            if let ref = p.providerRef, ref.contains("_col:") {
                if let colId = ref.components(separatedBy: "_col:").last, collectionIds.contains(colId) {
                    return false
                }
            }
            return true
        }
    }

    private var allMovements: [BusinessMovementItem] {
        let cols = (collectionsResponse?.collections ?? []).map { BusinessMovementItem.collection($0) }
        let pays = nonCollectionPayments.map { BusinessMovementItem.payment($0) }
        return (cols + pays).sorted { $0.date > $1.date }
    }

    /// Origen de fondos enviado (dato del servidor o recién enviado en esta sesión).
    private var questionnaireComplete: Bool {
        businessQuestionnaireDone || overview?.business.questionnaireCompleted == true
    }

    /// La barra naranja solo aparece mientras falte la aprobación o el origen de fondos.
    private var needsBusinessVerification: Bool {
        guard let b = overview?.business else { return false }
        return b.status != "approved" || !questionnaireComplete
    }

    // Bolsillo activo en la tarjeta de saldo: "white" = Cuenta Bre-B (Mono), "blue" = Recaudo LATAM (Dispersor)
    @State private var frontPocket: String = "blue"

    @State private var showReceiveSheet = false
    @State private var showNotifications = false
    @State private var notifLastRead: Date = .distantPast
    @State private var notifSheetBaseline: Date = .distantPast
    @State private var showSendWizard = false
    @State private var showLogoutConfirm = false

    private var tabItems: [NeoTabItem] {
        [
            NeoTabItem(id: "home", systemImage: "house.fill", label: "Inicio"),
            NeoTabItem(id: "beneficiaries", systemImage: "person.2.fill", label: "Beneficiarios"),
            NeoTabItem(id: "movements", systemImage: "arrow.left.arrow.right", label: "Movimientos"),
            NeoTabItem(id: "more", systemImage: "square.grid.2x2.fill", label: "Más")
        ]
    }

    var body: some View {
        ZStack {
            switch selectedTab {
            case "beneficiaries":
                NavigationStack {
                    BusinessBeneficiariesView()
                }
            case "movements":
                collectionsTab
            case "more":
                BusinessManagementHubView(collectorsView: AnyView(collectorsTab))
            default:
                homeTab
            }
        }
        .safeAreaInset(edge: .bottom) {
            NeoFloatingTabBar(items: tabItems, selectedID: selectedTab) { item in
                withAnimation(.snappy) { selectedTab = item.id }
            }
        }
        .tint(Theme.blueSolid)
        .task {
            notifLastRead = NeoNotificationStore.lastRead(for: app.user?.id ?? "")
            await loadAll()
        }
        // Refresco silencioso cada 10 s mientras la app está visible para ver abonos Bre-B y cobros sin deslizar.
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                if Task.isCancelled { break }
                if app.user?.isBusiness == true && !app.isPrivacyCoverVisible && !app.isLocked {
                    await loadAll(silent: true)
                }
            }
        }
        .onChange(of: app.liveRefreshTrigger) { _, _ in
            guard app.user?.isBusiness == true else { return }
            Task { await loadAll(silent: true) }
        }
        .sheet(isPresented: $showNotifications) {
            NeoNotificationsSheet(
                title: "Notificaciones",
                emptyText: "Aquí verás solicitudes de recaudadores, cobros, pagos Bre-B y avisos de tu empresa.",
                items: notificationItems,
                lastRead: notifSheetBaseline
            ) { showNotifications = false }
        }
        .neoConfirmDialog(
            isPresented: $showLogoutConfirm,
            icon: "rectangle.portrait.and.arrow.right",
            tint: Theme.negative,
            title: "¿Salir de tu cuenta?",
            message: "Volverás a la pantalla de cuentas guardadas. Podrás volver a entrar con Face ID cuando quieras.",
            confirmTitle: "Salir"
        ) {
            Task { await app.logout() }
        }
        .alert("¿Regenerar código de empresa?", isPresented: $showRegenerateAlert) {
            Button("Cancelar", role: .cancel) {}
            Button("Regenerar", role: .destructive) {
                Task { await regenerateCode() }
            }
        } message: {
            Text("El código anterior dejará de funcionar para nuevos recaudadores. Los recaudadores ya vinculados seguirán operando normal.")
        }
        .sheet(item: $editingCollector) { col in
            limitsSheet(col)
        }
        .sheet(item: $blockingCollector) { col in
            blockSheet(col)
        }
        .sheet(isPresented: $showBusinessQuestionnaire) {
            SourceOfFundsSheet(isCompany: true, isPt: false, isBrazil: false) { req in
                _ = try await app.api.submitBusinessQuestionnaire(req)
                businessQuestionnaireDone = true
                await loadAll()
            }
        }
        .sheet(isPresented: $showVerificationSheet) {
            NavigationStack {
                ZStack {
                    BrandBackground()
                    ScrollView {
                        VStack(spacing: 14) {
                            if let err = sheetErrorMessage {
                                ErrorBanner(message: err)
                            }
                            businessVerificationCard
                        }
                        .padding(20)
                    }
                }
                .navigationTitle("Verificación de empresa")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cerrar") {
                            sheetErrorMessage = nil
                            showVerificationSheet = false
                        }
                    }
                }
            }
            .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $showReceiveSheet) {
            receiveSheet
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showSendWizard) {
            BusinessSendWizardView(
                principalAvailableMinor: overview?.balance.availableInt64 ?? 0,
                dispersorAvailableMinor: overview?.recaudoBalance?.availableInt64 ?? 0,
                transferFeeRule: overview?.transferFeeRule,
                onFinished: { Task { await loadAll() } },
                onClose: { showSendWizard = false }
            )
            .presentationDetents([.large])
            .presentationDragIndicator(.hidden)
        }
        .sheet(item: $selectedMovement) { movement in
            let liveMovement = allMovements.first(where: { $0.id == movement.id }) ?? movement
            TransactionDetailSheet(
                transaction: walletTransaction(for: liveMovement),
                pocket: .cop,
                senderNameOverride: overview?.business.legalName ?? app.user?.fullName,
                skipStoreRefresh: true
            )
            .task(id: liveMovement.id) {
                if case .collection(let col) = liveMovement,
                   col.status.lowercased() == "paid",
                   (col.payerName == nil || col.payerDocument == nil || col.endToEndId == nil) {
                    await loadAll()
                }
            }
        }
    }

    // MARK: Notificaciones (campana)

    private var notificationItems: [NeoNotificationItem] {
        var out: [NeoNotificationItem] = []
        for col in collectors where col.linkStatus == "pending_approval" {
            let name = "\(col.firstName) \(col.lastName)".trimmingCharacters(in: .whitespaces)
            out.append(NeoNotificationItem(
                id: "link-\(col.userId)",
                systemImage: "person.badge.plus",
                tint: .orange,
                title: "Solicitud de recaudador",
                detail: "\(flag(col.country)) \(name) quiere vincularse a tu empresa. Toca para revisar su identidad y aprobarlo.",
                date: col.linkedAt,
                actionable: true,
                action: { openLimitsSheet(col, approving: true) }
            ))
        }
        if needsBusinessVerification {
            let st = overview?.business.status ?? "pending"
            let reviewNote = overview?.business.reviewNote?.trimmingCharacters(in: .whitespacesAndNewlines)
            let detailText: String = {
                if let reviewNote, !reviewNote.isEmpty {
                    return reviewNote
                }
                switch st {
                case "rejected": return "Tu solicitud empresarial fue rechazada. Revisa los detalles en verificación."
                case "suspended": return "Tu cuenta empresarial está suspendida temporalmente."
                case "blocked": return "Tu cuenta empresarial se encuentra bloqueada."
                default: return "Falta terminar el KYB o el origen de fondos para activar tu cuenta."
                }
            }()
            out.append(NeoNotificationItem(
                id: "kyb",
                systemImage: "exclamationmark.shield.fill",
                tint: (st == "rejected" || st == "blocked") ? .red : .orange,
                title: st == "approved" ? "Completa el origen de fondos" : "Estado de verificación: \(businessStatusLabel(st))",
                detail: detailText,
                date: nil,
                actionable: true,
                action: {
                    sheetErrorMessage = nil
                    showVerificationSheet = true
                }
            ))
        }
        for col in (collectionsResponse?.collections ?? []).prefix(12) {
            if col.status == "paid" {
                out.append(NeoNotificationItem(
                    id: "paid-\(col.id)",
                    systemImage: "arrow.down.left.circle.fill",
                    tint: Theme.spruce,
                    title: "Cobro recibido",
                    detail: "\(col.collectorName) cobró y se acreditaron \(formatCop(col.copAmountMinor)).",
                    date: col.paidAt ?? col.createdAt
                ))
            } else if col.status == "pending_settlement" {
                out.append(NeoNotificationItem(
                    id: "pending-\(col.id)",
                    systemImage: "clock.badge.exclamationmark.fill",
                    tint: .orange,
                    title: "Cobro por liquidar",
                    detail: "\(col.collectorName): \(formatCop(col.copAmountMinor)) están pendientes de liquidación.",
                    date: col.createdAt
                ))
            }
        }
        for pay in nonCollectionPayments.prefix(12) {
            let isOutgoing = pay.direction == "out"
            let name = pay.payerName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (isOutgoing ? "Envío Bre-B" : "Pago Bre-B")
                : pay.payerName
            if pay.flagged == true {
                out.append(NeoNotificationItem(
                    id: "pay-flag-\(pay.id)",
                    systemImage: "exclamationmark.triangle.fill",
                    tint: .orange,
                    title: "Movimiento en revisión",
                    detail: "\(name): \(formatCop(pay.amountInt64)).",
                    date: pay.createdAt
                ))
            } else if isOutgoing {
                out.append(NeoNotificationItem(
                    id: "pay-out-\(pay.id)",
                    systemImage: pay.status == "failed" ? "xmark.circle.fill" : "arrow.up.right.circle.fill",
                    tint: pay.status == "failed" ? .red : Theme.blueSolid,
                    title: pay.status == "failed" ? "Envío fallido" : (pay.status == "pending" ? "Envío en proceso" : "Envío realizado"),
                    detail: "\(name): \(formatCop(pay.amountInt64)).",
                    date: pay.createdAt
                ))
            } else {
                out.append(NeoNotificationItem(
                    id: "pay-in-\(pay.id)",
                    systemImage: "arrow.down.left.circle.fill",
                    tint: Theme.spruce,
                    title: "Pago Bre-B recibido",
                    detail: "\(name): +\(formatCop(pay.amountInt64)).",
                    date: pay.createdAt
                ))
            }
        }
        return out.sorted { a, b in
            if a.actionable != b.actionable { return a.actionable }
            return (a.date ?? .distantPast) > (b.date ?? .distantPast)
        }
    }

    private var unreadNotifications: Int {
        NeoNotificationStore.unreadCount(notificationItems, lastRead: notifLastRead)
    }

    private func openNotifications() {
        notifSheetBaseline = notifLastRead
        notifLastRead = NeoNotificationStore.markRead(for: app.user?.id ?? "")
        showNotifications = true
    }

    // MARK: Enviar / Recibir

    /// «Enviar» abre el asistente paso a paso (cuenta → canal → destino → monto → confirmar).
    private func startSend() {
        showSendWizard = true
    }

    /// Ventana «Recibir»: llaves/QR de la Cuenta Bre-B y código de empresa para vincular recaudadores.
    private var receiveSheet: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        Text("¿Cómo quieres recibir?")
                            .font(Theme.font(24, weight: .extrabold, relativeTo: .title2))
                            .foregroundStyle(Theme.ink)

                        NavigationLink {
                            BusinessMainBrebReceiveView()
                        } label: {
                            receiveRow(
                                icon: "qrcode",
                                tint: Theme.blueSolid,
                                title: "Cuenta Bre-B",
                                subtitle: "Tu llave y QR principal para cobrar en Colombia."
                            )
                        }
                        .buttonStyle(.plain)

                        if companyCode.isEmpty {
                            receiveRow(
                                icon: "person.2.fill",
                                tint: Theme.spruce,
                                title: "Recaudo LATAM",
                                subtitle: "Cargando tu código de empresa…"
                            )
                        } else {
                            ShareLink(item: "Código de empresa Neo: \(companyCode)") {
                                receiveRow(
                                    icon: "person.2.fill",
                                    tint: Theme.spruce,
                                    title: "Recaudo LATAM",
                                    subtitle: "Comparte tu código \(companyCode) para que tus recaudadores se vinculen."
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle("Recibir")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { showReceiveSheet = false }
                }
            }
        }
    }

    private func receiveRow(icon: String, tint: Color, title: String, subtitle: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 48, height: 48)
                .background(tint.opacity(0.12), in: Circle())
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.bold))
                .foregroundStyle(.tertiary)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 22)
    }

    // MARK: Inicio (tarjeta de saldo única con Enviar / Recibir)

    private var homeTab: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        businessHeader

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        if isLoading && overview == nil {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 40)
                        } else {
                            if needsBusinessVerification {
                                verificationBanner
                            }
                            walletStack
                            sendReceiveButtons
                            recentCollectionsCard
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                }
                .scrollIndicators(.hidden)
                .refreshable { await loadAll() }
            }
            .navigationBarHidden(true)
        }
    }

    /// Tarjeta 1 (Blanca): Cuenta Bre-B (Mono) — llaves Bre-B, cuentas locales y tarjetas.
    private var monoPocketCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                HStack(spacing: 6) {
                    Image(systemName: "key.horizontal.fill")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.blueSolid)
                    Text("Cuenta Bre-B")
                        .font(Theme.font(15, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                }
                Spacer()
                Text("Operativa · Mono")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(Theme.blueSolid)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(Theme.blueSolid.opacity(0.09), in: .capsule)
            }

            Text(formatCop(overview?.balance.availableInt64 ?? 0))
                .font(Theme.font(30, weight: .extrabold, relativeTo: .largeTitle))
                .foregroundStyle(Theme.ink)
                .monospacedDigit()

            Text("Llaves Bre-B, cuentas locales y tarjetas corporativas.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(Color.white)
                .shadow(color: Color.black.opacity(0.06), radius: 14, y: 6)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .stroke(Color.black.opacity(0.06), lineWidth: 1)
        )
    }

    /// Tarjeta 2 (Azul): Recaudo LATAM — fondos convertidos de swaps de recaudadores (Dispersor COP).
    private var recaudoPocketCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                HStack(spacing: 6) {
                    Image(systemName: "globe.americas.fill")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(.white.opacity(0.95))
                    Text("Recaudo LATAM")
                        .font(Theme.font(15, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(.white)
                }
                Spacer()
                Text("Swaps · Dispersor")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(Color.white.opacity(0.18), in: .capsule)
            }

            Text(formatCop(overview?.recaudoBalance?.availableInt64 ?? 0))
                .font(Theme.font(30, weight: .extrabold, relativeTo: .largeTitle))
                .foregroundStyle(.white)
                .monospacedDigit()

            HStack(spacing: 14) {
                Label("\(collectors.filter { $0.linkStatus == "approved" }.count) recaudadores activos", systemImage: "person.2")
                if let pending = collectionsResponse?.pendingSettlementCount, pending > 0 {
                    Label("\(pending) pendientes", systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.yellow)
                }
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(.white.opacity(0.86))
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            LinearGradient(
                colors: [Theme.blueSolid, Color(red: 0.08, green: 0.19, blue: 0.52)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            ),
            in: RoundedRectangle(cornerRadius: 24, style: .continuous)
        )
        .shadow(color: Theme.blueSolid.opacity(0.28), radius: 16, y: 8)
    }

    /// Tarjetas superpuestas estilo Wallet (Blanca = Cuenta Bre-B, Azul = Recaudo LATAM) con animación 3D.
    private var walletStack: some View {
        ZStack(alignment: .top) {
            monoPocketCard
                .scaleEffect(frontPocket == "white" ? 1.0 : 0.96, anchor: .top)
                .rotation3DEffect(
                    .degrees(frontPocket == "white" ? 0 : -4),
                    axis: (x: 1, y: 0, z: 0),
                    perspective: 0.6
                )
                .offset(y: frontPocket == "white" ? 90 : 0)
                .zIndex(frontPocket == "white" ? 2 : 1)
                .onTapGesture {
                    if frontPocket != "white" {
                        withAnimation(.spring(response: 0.45, dampingFraction: 0.78)) {
                            frontPocket = "white"
                        }
                    }
                }

            recaudoPocketCard
                .scaleEffect(frontPocket == "blue" ? 1.0 : 0.96, anchor: .top)
                .rotation3DEffect(
                    .degrees(frontPocket == "blue" ? 0 : -4),
                    axis: (x: 1, y: 0, z: 0),
                    perspective: 0.6
                )
                .offset(y: frontPocket == "blue" ? 90 : 0)
                .zIndex(frontPocket == "blue" ? 2 : 1)
                .onTapGesture {
                    if frontPocket != "blue" {
                        withAnimation(.spring(response: 0.45, dampingFraction: 0.78)) {
                            frontPocket = "blue"
                        }
                    }
                }
        }
        .padding(.bottom, 90)
        .sensoryFeedback(.selection, trigger: frontPocket)
    }

    /// Enviar (azul) y Recibir (azul suave) en una sola fila, como el botón «Transferir» original.
    private var sendReceiveButtons: some View {
        HStack(spacing: 12) {
            Button { startSend() } label: {
                Label("Enviar", systemImage: "arrow.up.right.circle.fill")
                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 54)
                    .background(Theme.blueSolid, in: Capsule())
            }
            .buttonStyle(.plain)

            Button { showReceiveSheet = true } label: {
                Label("Recibir", systemImage: "arrow.down.left.circle.fill")
                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(Theme.blueSolid)
                    .frame(maxWidth: .infinity)
                    .frame(height: 54)
                    .background(Theme.blueSolid.opacity(0.12), in: Capsule())
            }
            .buttonStyle(.plain)
        }
    }

    /// Barra superior sobre las billeteras: avisa que falta completar la verificación o muestra estado/nota.
    private var verificationBanner: some View {
        let st = overview?.business.status ?? "pending"
        let isApproved = st == "approved"
        let isCritical = st == "rejected" || st == "blocked"
        let reviewNote = overview?.business.reviewNote?.trimmingCharacters(in: .whitespacesAndNewlines)

        let title: String = {
            if isApproved { return "Completa el origen de fondos" }
            switch st {
            case "rejected": return "Verificación rechazada"
            case "suspended": return "Cuenta suspendida"
            case "blocked": return "Cuenta bloqueada"
            default: return "Verifica tu empresa"
            }
        }()

        let detail: String = {
            if let reviewNote, !reviewNote.isEmpty {
                return reviewNote
            }
            if isApproved {
                return "Falta enviar el cuestionario de origen de fondos."
            }
            switch st {
            case "rejected": return "Tu solicitud no fue aprobada. Toca para ver los detalles."
            case "suspended": return "Tu cuenta empresarial está suspendida. Toca para ver más."
            case "blocked": return "Tu cuenta empresarial está bloqueada. Toca para ver más."
            default: return "Completa el KYB y el origen de fondos para activar tu cuenta."
            }
        }()

        return Button {
            sheetErrorMessage = nil
            showVerificationSheet = true
        } label: {
            HStack(spacing: 10) {
                Image(systemName: isCritical ? "xmark.octagon.fill" : "exclamationmark.shield.fill")
                    .font(.system(size: 18, weight: .bold))
                VStack(alignment: .leading, spacing: 1) {
                    Text(title)
                        .font(.subheadline.weight(.bold))
                    Text(detail)
                        .font(.caption)
                        .opacity(0.92)
                        .lineLimit(2)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                LinearGradient(
                    colors: isCritical
                        ? [Color.red, Color(red: 0.78, green: 0.12, blue: 0.22)]
                        : [Color.orange, Color(red: 0.95, green: 0.45, blue: 0.10)],
                    startPoint: .leading,
                    endPoint: .trailing
                ),
                in: .rect(cornerRadius: 14)
            )
            .shadow(color: (isCritical ? Color.red : Color.orange).opacity(0.28), radius: 8, y: 3)
        }
        .buttonStyle(.plain)
    }

    private var businessVerificationCard: some View {
        let st = overview?.business.status ?? "pending"
        let isApproved = st == "approved"
        let reviewNote = overview?.business.reviewNote?.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Verificación Empresa (KYB)", systemImage: "building.2.crop.circle.fill")
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                Spacer()
                pill(
                    text: isApproved ? "Aprobada" : businessStatusLabel(st),
                    color: businessStatusColor(st)
                )
            }

            if let reviewNote, !reviewNote.isEmpty {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "info.circle.fill")
                        .foregroundStyle(businessStatusColor(st))
                    Text("Nota de revisión: \(reviewNote)")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Theme.ink)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(businessStatusColor(st).opacity(0.10), in: .rect(cornerRadius: 12))
            }

            Text("Completa la verificación empresarial en Sumsub y el cuestionario de origen de fondos para activar tu cuenta colombiana.")
                .font(.footnote)
                .foregroundStyle(.secondary)

            VStack(spacing: 10) {
                if !isApproved && st != "blocked" {
                    Button {
                        Task { await startBusinessSumsubVerification() }
                    } label: {
                        HStack {
                            if isLaunchingBusinessSumsub { ProgressView().tint(.white).controlSize(.small) }
                            Label("Verificar Empresa en Sumsub (KYB)", systemImage: "checkmark.shield.fill")
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                    }
                    .disabled(isLaunchingBusinessSumsub)
                }

                Button {
                    // Cerrar primero showVerificationSheet antes de abrir showBusinessQuestionnaire
                    // para evitar conflicto de dos `.sheet` hermanos en BusinessHomeView.
                    sheetErrorMessage = nil
                    showVerificationSheet = false
                    Task {
                        try? await Task.sleep(for: .milliseconds(350))
                        showBusinessQuestionnaire = true
                    }
                } label: {
                    Label(
                        questionnaireComplete ? "Origen de Fondos enviado ✓ (Editar)" : "Completar Origen de Fondos",
                        systemImage: questionnaireComplete ? "checkmark.circle.fill" : "doc.text.fill"
                    )
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(questionnaireComplete ? Theme.spruce : Theme.blueSolid)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 11)
                    .background((questionnaireComplete ? Theme.spruce : Theme.blueSolid).opacity(0.10), in: .rect(cornerRadius: 12))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 22)
    }

    private func startBusinessSumsubVerification() async {
        isLaunchingBusinessSumsub = true
        sheetErrorMessage = nil
        errorMessage = nil
        defer { isLaunchingBusinessSumsub = false }
        do {
            let tok = try await app.api.businessSumsubToken()
            let apiRef = app.api
            _ = try await KYCService.runFaceCheck(
                token: tok.token,
                refresh: {
                    let fresh = try await apiRef.businessSumsubToken()
                    return fresh.token
                },
                simulate: app.environment.isMock
            )
            await loadAll()
        } catch {
            if Self.isSessionExpired(error) {
                showVerificationSheet = false
                app.handleSessionExpired()
                return
            }
            sheetErrorMessage = error.userMessage
            errorMessage = error.userMessage
        }
    }

    private var businessHeader: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                NeoLogo(size: 24)
                Text(overview?.business.legalName ?? "Neo Empresas")
                    .font(Theme.font(15, weight: .bold, relativeTo: .subheadline))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                companyCodeChip
            }
            Spacer(minLength: 8)
            HStack(spacing: 10) {
                if let st = overview?.business.status {
                    pill(
                        text: businessStatusLabel(st),
                        color: businessStatusColor(st)
                    )
                }
                NeoHeaderCircleButton(
                    systemImage: unreadNotifications > 0 ? "bell.badge.fill" : "bell",
                    showsBadge: unreadNotifications > 0,
                    accessibility: "Notificaciones"
                ) {
                    openNotifications()
                }
                NeoHeaderCircleButton(systemImage: "rectangle.portrait.and.arrow.right", accessibility: "Salir") {
                    showLogoutConfirm = true
                }
            }
        }
    }

    /// Código de empresa compacto bajo el nombre: una sola cápsula discreta (tocar copia, comparte o regenera).
    @ViewBuilder
    private var companyCodeChip: some View {
        if !companyCode.isEmpty {
            HStack(spacing: 0) {
                Button {
                    UIPasteboard.general.string = companyCode
                    copiedCode = true
                    Task {
                        try? await Task.sleep(for: .milliseconds(1600))
                        copiedCode = false
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: copiedCode ? "checkmark.circle.fill" : "number")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(copiedCode ? Theme.spruce : Theme.blueSolid)
                        Text(copiedCode ? "Copiado" : companyCode)
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Theme.ink)
                    }
                    .padding(.leading, 10)
                    .padding(.trailing, 8)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.plain)

                Rectangle()
                    .fill(Theme.inkDeepSolid.opacity(0.12))
                    .frame(width: 1, height: 14)

                ShareLink(item: "Código de empresa Neo: \(companyCode)") {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                }

                Rectangle()
                    .fill(Theme.inkDeepSolid.opacity(0.12))
                    .frame(width: 1, height: 14)

                Button {
                    showRegenerateAlert = true
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Regenerar código de empresa")
            }
            .background(Theme.inkDeepSolid.opacity(0.06), in: Capsule())
            .overlay(Capsule().strokeBorder(Theme.inkDeepSolid.opacity(0.08), lineWidth: 1))
            .sensoryFeedback(.success, trigger: copiedCode)
        }
    }

    private var recentCollectionsCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Últimos movimientos")
                    .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Spacer()
                Button("Ver todos") { withAnimation(.snappy) { selectedTab = "movements" } }
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Theme.blueSolid)
            }

            let items = allMovements
            if items.isEmpty {
                Text("Aún no tienes movimientos. Aparecerán aquí tus cobros, pagos Bre-B y envíos.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 8)
            } else {
                ForEach(Array(items.prefix(5).enumerated()), id: \.element.id) { idx, movement in
                    if idx > 0 { Divider() }
                    movementRow(movement, framed: false)
                }
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 24)
    }

    // MARK: Tab 2 — Gestión de Recaudadores

    private var filteredCollectors: [CollectorMeResponse] {
        if collectorStatusFilter == "all" { return collectors }
        return collectors.filter { $0.linkStatus == collectorStatusFilter }
    }

    private var collectorsTab: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }

                    Picker("Estado", selection: $collectorStatusFilter) {
                        Text("Todos").tag("all")
                        Text("Pendientes").tag("pending_approval")
                        Text("Aprobados").tag("approved")
                        Text("Bloqueados").tag("blocked")
                    }
                    .pickerStyle(.segmented)

                    if filteredCollectors.isEmpty {
                        Text("No hay recaudadores en esta categoría.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 32)
                    } else {
                        ForEach(filteredCollectors, id: \.userId) { col in
                            collectorCard(col)
                        }
                    }
                }
                .padding(20)
            }
            .refreshable { await loadAll() }
        }
        .navigationTitle("Recaudadores")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func collectorCard(_ col: CollectorMeResponse) -> some View {
        let kyc = effectiveCollectorKyc(col)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                CollectorSelfieAvatarView(
                    collectorId: col.userId,
                    firstName: col.firstName,
                    lastName: col.lastName,
                    size: 44
                )
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(flag(col.country)) \(col.firstName) \(col.lastName)")
                        .font(.headline)
                        .foregroundStyle(Theme.ink)
                    Text(col.email)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer()
                pill(text: linkLabel(col.linkStatus), color: linkColor(col.linkStatus))
            }

            HStack(spacing: 12) {
                Text("KYC Sumsub: \(collectorKycLabel(kyc))")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(collectorKycColor(kyc))
                if let perCol = col.limitPerCollectionMinor {
                    Text("Máx cobro: \(formatOriginal(perCol, col.countryConfig?.currency ?? "BRL"))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let daily = col.limitDailyMinor {
                    Text("Diario: \(formatOriginal(daily, col.countryConfig?.currency ?? "BRL"))")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            HStack(spacing: 10) {
                if col.linkStatus != "approved" {
                    Button {
                        openLimitsSheet(col, approving: true)
                    } label: {
                        Label("Aprobar", systemImage: "checkmark.circle.fill")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(Theme.spruce, in: .rect(cornerRadius: 10))
                    }
                }

                Button {
                    openLimitsSheet(col, approving: false)
                } label: {
                    Label("Límites", systemImage: "slider.horizontal.3")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.blueSolid)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Theme.blueSolid.opacity(0.10), in: .rect(cornerRadius: 10))
                }

                if col.linkStatus != "blocked" {
                    Button {
                        sheetErrorMessage = nil
                        blockReasonInput = ""
                        blockingCollector = col
                    } label: {
                        Label("Bloquear", systemImage: "hand.raised.fill")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.red)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(Color.red.opacity(0.10), in: .rect(cornerRadius: 10))
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 20)
    }

    // MARK: Tab 3 — Movimientos (cobros de recaudadores + pagos/envíos Bre-B)

    private var filteredMovements: [BusinessMovementItem] {
        allMovements.filter { item in
            switch item {
            case .collection(let col):
                let countryOk = countryFilter == "all" || col.country == countryFilter
                let statusOk = collectionStatusFilter == "all" || col.status == collectionStatusFilter
                return countryOk && statusOk
            case .payment(let pay):
                let countryOk = countryFilter == "all" || countryFilter == "CO"
                let statusOk: Bool = {
                    switch collectionStatusFilter {
                    case "all": return true
                    case "paid": return pay.status == "completed"
                    case "pending": return pay.status == "pending"
                    case "expired": return pay.status == "failed" || pay.status == "reversed"
                    default: return false
                    }
                }()
                return countryOk && statusOk
            }
        }
    }

    private func filterChip(_ title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(Theme.font(13, weight: .semibold, relativeTo: .footnote))
                .foregroundStyle(selected ? Color.white : Theme.ink)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(selected ? Theme.blueSolid : Theme.inkDeepSolid.opacity(0.07), in: Capsule())
        }
        .buttonStyle(.plain)
    }

    private var countryFilterLabel: String {
        switch countryFilter {
        case "CO": return "🇨🇴 Colombia"
        case "BR": return "🇧🇷 Brasil"
        case "PE": return "🇵🇪 Perú"
        case "CL": return "🇨🇱 Chile"
        case "MX": return "🇲🇽 México"
        default: return "Todos los países"
        }
    }

    private var collectionsTab: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Movimientos")
                                .font(Theme.font(30, weight: .extrabold, relativeTo: .largeTitle))
                                .foregroundStyle(Theme.ink)
                            Text("Cobros de recaudadores, pagos Bre-B y envíos en COP.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        HStack(alignment: .center) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Total acreditado (recaudo)")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                Text(formatCop(collectionsResponse?.totalCopMinor ?? 0))
                                    .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                                    .foregroundStyle(Theme.spruce)
                                    .monospacedDigit()
                                    .minimumScaleFactor(0.6)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Text("\(filteredMovements.count) movimientos")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(Theme.blueSolid)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(Theme.blueSolid.opacity(0.10), in: Capsule())
                        }
                        .padding(18)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .neoSurface(cornerRadius: 24)

                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                filterChip("Todos", selected: collectionStatusFilter == "all") { collectionStatusFilter = "all" }
                                filterChip("Pagados", selected: collectionStatusFilter == "paid") { collectionStatusFilter = "paid" }
                                filterChip("Por liquidar", selected: collectionStatusFilter == "pending_settlement") { collectionStatusFilter = "pending_settlement" }
                                filterChip("Pendientes", selected: collectionStatusFilter == "pending") { collectionStatusFilter = "pending" }
                                filterChip("Vencidos / Fallidos", selected: collectionStatusFilter == "expired") { collectionStatusFilter = "expired" }

                                Menu {
                                    Picker("País", selection: $countryFilter) {
                                        Text("Todos los países").tag("all")
                                        Text("🇨🇴 Colombia").tag("CO")
                                        Text("🇧🇷 Brasil").tag("BR")
                                        Text("🇵🇪 Perú").tag("PE")
                                        Text("🇨🇱 Chile").tag("CL")
                                        Text("🇲🇽 México").tag("MX")
                                    }
                                } label: {
                                    HStack(spacing: 6) {
                                        Text(countryFilterLabel)
                                        Image(systemName: "chevron.down")
                                            .font(.system(size: 10, weight: .bold))
                                    }
                                    .font(Theme.font(13, weight: .semibold, relativeTo: .footnote))
                                    .foregroundStyle(countryFilter == "all" ? Theme.ink : Color.white)
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 9)
                                    .background(countryFilter == "all" ? Theme.inkDeepSolid.opacity(0.07) : Theme.blueSolid, in: Capsule())
                                }
                            }
                        }

                        if filteredMovements.isEmpty {
                            VStack(spacing: 10) {
                                Image(systemName: "tray")
                                    .font(.system(size: 30, weight: .semibold))
                                    .foregroundStyle(.tertiary)
                                Text("No hay movimientos para los filtros seleccionados.")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 36)
                        } else {
                            ForEach(filteredMovements) { movement in
                                movementRow(movement, framed: true)
                            }
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                }
                .scrollIndicators(.hidden)
                .refreshable { await loadAll() }
            }
            .navigationBarHidden(true)
        }
    }

    @ViewBuilder
    private func movementRow(_ movement: BusinessMovementItem, framed: Bool) -> some View {
        switch movement {
        case .collection(let col):
            collectionRow(col, framed: framed)
        case .payment(let pay):
            paymentRow(pay, framed: framed)
        }
    }

    @ViewBuilder
    private func paymentRow(_ pay: BusinessPaymentItem, framed: Bool = true) -> some View {
        let isOutgoing = pay.direction == "out"
        let isFailed = pay.status == "failed" || pay.status == "reversed"
        let iconName = isOutgoing ? "arrow.up.right" : "arrow.down.left"
        let accent: Color = isFailed ? .red : (isOutgoing ? Theme.ink : Theme.spruce)
        let title = pay.payerName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? (isOutgoing ? "Envío Bre-B" : "Pago Bre-B")
            : pay.payerName

        let content = Button {
            selectedMovement = .payment(pay)
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: iconName)
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(accent)
                    .frame(width: 40, height: 40)
                    .background(accent.opacity(0.12), in: Circle())

                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            if let doc = pay.payerDocument?.trimmingCharacters(in: .whitespacesAndNewlines), !doc.isEmpty {
                                Text("Doc: \(doc)")
                                    .font(.caption2.weight(.semibold))
                                    .monospacedDigit()
                                    .foregroundStyle(Theme.ink.opacity(0.75))
                                    .lineLimit(1)
                            }
                            if let subtitle = pay.subtitle, !subtitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Text(subtitle)
                                    .font(.caption2.weight(.medium))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Text(pay.createdAt.formatted(date: .abbreviated, time: .shortened))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 6)
                        VStack(alignment: .trailing, spacing: 2) {
                            HStack(spacing: 4) {
                                Text("\(isOutgoing ? "-" : "+") \(formatCop(pay.amountInt64))")
                                    .font(.subheadline.weight(.heavy))
                                    .foregroundStyle(isFailed ? .red : (isOutgoing ? Theme.ink : Theme.spruce))
                                    .monospacedDigit()
                                Image(systemName: "chevron.right")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(.tertiary)
                            }
                            Text(paymentTypeLabel(pay.type, outgoing: isOutgoing))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                        }
                    }

                    HStack(spacing: 8) {
                        pill(text: paymentStatusLabel(pay.status), color: paymentStatusColor(pay.status))
                        if pay.flagged == true {
                            pill(text: "En revisión", color: .orange)
                        }
                        if let e2e = pay.endToEndId?.trimmingCharacters(in: .whitespacesAndNewlines), !e2e.isEmpty {
                            Text("ID: \(e2e)")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        } else if let ref = pay.providerRef, !ref.isEmpty {
                            Text("Ref: \(ref)")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)

        if framed {
            content
                .padding(14)
                .neoSurface(cornerRadius: 22)
        } else {
            content.padding(.vertical, 6)
        }
    }

    @ViewBuilder
    private func collectionRow(_ col: CollectorCollectionItem, framed: Bool = true) -> some View {
        let content = VStack(alignment: .leading, spacing: 8) {
            Button {
                selectedMovement = .collection(col)
            } label: {
                HStack(alignment: .top, spacing: 12) {
                    Image(systemName: "arrow.down.left")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(col.status == "paid" ? Theme.spruce : Theme.blueSolid)
                        .frame(width: 40, height: 40)
                        .background((col.status == "paid" ? Theme.spruce : Theme.blueSolid).opacity(0.12), in: Circle())

                    VStack(alignment: .leading, spacing: 5) {
                        HStack(alignment: .firstTextBaseline) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(flag(col.country)) \(col.collectorName)")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(Theme.ink)
                                    .lineLimit(1)
                                if let payer = col.payerName, !payer.isEmpty {
                                    let formattedDoc = col.payerDocument
                                        .map { CuyPayVoucherCard.formatDepositorDocument($0, isBrazil: col.country == "BR") }
                                    Text(formattedDoc.map { "Depositado por: \(payer) · Doc: \($0)" } ?? "Depositado por: \(payer)")
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                } else if let rawDoc = col.payerDocument, !rawDoc.isEmpty {
                                    Text("Doc: \(CuyPayVoucherCard.formatDepositorDocument(rawDoc, isBrazil: col.country == "BR"))")
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                Text(col.createdAt.formatted(date: .abbreviated, time: .shortened))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 6)
                            VStack(alignment: .trailing, spacing: 2) {
                                HStack(spacing: 4) {
                                    Text("+ \(formatCop(col.copAmountMinor))")
                                        .font(.subheadline.weight(.heavy))
                                        .foregroundStyle(col.status == "paid" ? Theme.spruce : Theme.ink)
                                        .monospacedDigit()
                                    Image(systemName: "chevron.right")
                                        .font(.caption2.weight(.bold))
                                        .foregroundStyle(.tertiary)
                                }
                                Text("\(formatOriginal(col.originalAmountMinor, col.originalCurrency)) · Tasa \(String(format: "%.2f", col.appliedRate))")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        HStack(spacing: 8) {
                            pill(text: statusLabel(col.status), color: statusColor(col.status))
                            if let ref = col.endToEndId ?? col.depositSn {
                                Text("ID: \(ref)")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            Spacer(minLength: 0)
                        }

                        if let reason = col.failureReason, !reason.isEmpty {
                            Text("Motivo: \(reason)")
                                .font(.caption2)
                                .foregroundStyle(.red)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if col.status == "pending_settlement" {
                HStack {
                    Spacer()
                    Button("Reintentar") {
                        Task { await retryCollection(col.id) }
                    }
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Color.orange, in: .capsule)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if framed {
            content
                .padding(14)
                .neoSurface(cornerRadius: 22)
        } else {
            content.padding(.vertical, 6)
        }
    }

    /// Convierte cualquier movimiento de Neo Empresas (recaudo LATAM o pago/envío Bre-B)
    /// en `WalletTransaction` para desplegar el comprobante oficial Neo con exportación PNG.
    private func walletTransaction(for movement: BusinessMovementItem) -> WalletTransaction {
        switch movement {
        case .collection(let col):
            let mappedStatus: TransactionStatus = switch col.status.lowercased() {
            case "paid", "completed", "settled": .completed
            case "failed", "canceled", "expired", "rejected": .failed
            case "reversed": .reversed
            default: .pending
            }
            let fromCurrency = Currency(rawValue: col.originalCurrency.uppercased())
            let conversion: ConversionDetail? = if let fromCurrency, col.originalAmountMinor > 0, col.appliedRate > 0 {
                ConversionDetail(
                    fromCurrency: fromCurrency,
                    fromAmountMinor: col.originalAmountMinor,
                    toCurrency: .cop,
                    toAmountMinor: col.copAmountMinor,
                    rate: Decimal(string: String(format: "%.6f", col.appliedRate)) ?? Decimal(col.appliedRate)
                )
            } else {
                nil
            }
            let originalFormatted = formatOriginal(col.originalAmountMinor, col.originalCurrency)
            let subtitle: String = {
                if col.originalCurrency.uppercased() == "BRL" {
                    return "PIX · \(originalFormatted)"
                }
                if col.originalCurrency.uppercased() == "PEN" {
                    return col.appliedRate > 0
                        ? "Perú · \(originalFormatted) · Tasa \(String(format: "%.2f", col.appliedRate))"
                        : "Perú · \(originalFormatted)"
                }
                return originalFormatted
            }()
            let providerRef: String = {
                let p = col.provider.lowercased()
                if p == "ia2pay" { return "ia2pay:\(col.providerRequestId)" }
                if p == "culqi" { return "culqi:\(col.providerRequestId)" }
                return "foxbit_col:\(col.id)"
            }()
            return WalletTransaction(
                id: col.companyTransactionId ?? col.id,
                type: .deposit,
                direction: .in,
                currency: .cop,
                amountMinor: col.copAmountMinor,
                feeMinor: col.feeMinor,
                status: mappedStatus,
                title: "Recaudo · \(col.collectorName)",
                subtitle: subtitle,
                conversion: conversion,
                createdAt: col.paidAt ?? col.createdAt,
                description: nil,
                failureReason: col.rejectionReason ?? col.failureReason,
                providerRef: providerRef,
                payerName: col.payerName,
                payerDocument: col.payerDocument,
                payerBankIspb: col.payerBankIspb,
                endToEndId: col.endToEndId ?? col.depositSn
            )

        case .payment(let pay):
            let isOutgoing = pay.direction == "out"
            let mappedType: TransactionType = {
                if isOutgoing { return .transfer }
                if pay.type == "conversion" { return .conversion }
                return .deposit
            }()
            let mappedStatus: TransactionStatus = switch pay.status.lowercased() {
            case "completed", "settled", "paid", "approved": .completed
            case "failed", "rejected", "canceled": .failed
            case "reversed": .reversed
            default: .pending
            }
            let cleanTitle = pay.payerName.trimmingCharacters(in: .whitespacesAndNewlines)
            let title = cleanTitle.isEmpty ? (isOutgoing ? "Envío Bre-B" : "Depósito Bre-B") : cleanTitle
            return WalletTransaction(
                id: pay.id,
                type: mappedType,
                direction: isOutgoing ? .out : .in,
                currency: Currency(rawValue: pay.currency.uppercased()) ?? .cop,
                amountMinor: pay.amountInt64,
                feeMinor: 0,
                status: mappedStatus,
                title: title,
                subtitle: pay.subtitle,
                conversion: nil,
                createdAt: pay.createdAt,
                description: nil,
                failureReason: nil,
                providerRef: pay.providerRef,
                payerName: isOutgoing ? nil : (cleanTitle.isEmpty ? nil : cleanTitle),
                payerDocument: pay.payerDocument,
                payerBankIspb: pay.payerBankIspb,
                endToEndId: pay.endToEndId ?? pay.providerRef
            )
        }
    }

    // MARK: Sheets (Límites / Aprobación y Bloqueo)

    private func openLimitsSheet(_ col: CollectorMeResponse, approving: Bool) {
        sheetErrorMessage = nil
        isApprovingMode = approving
        limitPerCollectionInput = col.limitPerCollectionMinor.map { String(format: "%.2f", Double($0) / 100.0) } ?? ""
        limitDailyInput = col.limitDailyMinor.map { String(format: "%.2f", Double($0) / 100.0) } ?? ""
        editingCollector = col
    }

    /// Ficha del recaudador: foto, datos de la persona/empresa y, al final, límites opcionales.
    private func limitsSheet(_ col: CollectorMeResponse) -> some View {
        let isCompany = col.entityType == "company"
        let fullName = "\(col.firstName) \(col.lastName)".trimmingCharacters(in: .whitespaces)
        let currency = col.countryConfig?.currency ?? "BRL"
        let kyc = effectiveCollectorKyc(col)
        let kycOk = kyc == .approved
        let countryName = col.country == "BR" ? "Brasil" : (col.country == "PE" ? "Perú" : col.country)

        return NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(spacing: 16) {
                        if let sheetErrorMessage {
                            ErrorBanner(message: sheetErrorMessage)
                        }

                        // Foto + identidad
                        VStack(spacing: 10) {
                            CollectorSelfieAvatarView(
                                collectorId: col.userId,
                                firstName: col.firstName,
                                lastName: col.lastName,
                                size: 112
                            )
                            .shadow(color: Theme.inkDeepSolid.opacity(0.15), radius: 14, y: 6)
                            Text(isCompany ? (col.companyLegalName ?? fullName) : fullName)
                                .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                                .foregroundStyle(Theme.ink)
                                .multilineTextAlignment(.center)
                            HStack(spacing: 8) {
                                pill(text: isCompany ? "Empresa" : "Persona", color: Theme.blueSolid)
                                pill(text: "\(flag(col.country)) \(countryName)", color: Theme.inkDeepSolid)
                                pill(
                                    text: kycOk ? "Identidad verificada" : "Identidad: \(collectorKycLabel(kyc))",
                                    color: collectorKycColor(kyc)
                                )
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(20)
                        .neoSurface(cornerRadius: Theme.cardRadius)

                        // Datos
                        VStack(alignment: .leading, spacing: 12) {
                            Text(isCompany ? "Datos de la empresa" : "Datos de la persona")
                                .font(Theme.font(16, weight: .extrabold, relativeTo: .headline))
                                .foregroundStyle(Theme.ink)
                            if isCompany {
                                reviewRow("Razón social", col.companyLegalName)
                                reviewRow("Nombre comercial", col.companyTradeName)
                                reviewRow(col.country == "BR" ? "CNPJ" : "RUC", col.taxIdMasked)
                                reviewRow("Fecha de constitución", col.birthDate)
                                reviewRow("Representante", fullName)
                                reviewRow("Socios / beneficiarios finales", (col.beneficialOwnersCount ?? 0) > 0 ? "\(col.beneficialOwnersCount ?? 0)" : nil)
                            } else {
                                reviewRow("Nombre completo", fullName)
                                reviewRow(col.country == "BR" ? "CPF" : "Documento", col.taxIdMasked)
                                reviewRow("Fecha de nacimiento", col.birthDate)
                            }
                            reviewRow("Dirección", col.addressLine)
                            reviewRow("Correo", col.email)
                            reviewRow("Teléfono", col.phone)
                            if col.questionnaireCompleted == true {
                                Divider()
                                reviewRow("Actividad", col.occupation)
                                reviewRow("Origen de fondos", col.sourceOfFunds)
                                reviewRow(isCompany ? "Facturación mensual" : "Ingreso mensual", col.monthlyIncomeRange)
                                reviewRow("Expuesta políticamente (PEP)", col.isPep.map { $0 ? "Sí" : "No" })
                                reviewRow("US Person", col.isUsPerson.map { $0 ? "Sí" : "No" })
                            }
                        }
                        .padding(18)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .neoSurface(cornerRadius: Theme.cardRadius)

                        if isApprovingMode && !kycOk {
                            Label(
                                kyc == .retry
                                    ? "Su verificación de identidad requiere corrección en Sumsub."
                                    : "Su verificación de identidad aún no está aprobada en Sumsub.",
                                systemImage: "exclamationmark.triangle.fill"
                            )
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.orange)
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.orange.opacity(0.10), in: .rect(cornerRadius: 16))
                        }

                        // Límites (opcionales)
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Límites de cobro (opcional)")
                                .font(Theme.font(16, weight: .extrabold, relativeTo: .headline))
                                .foregroundStyle(Theme.ink)
                            TextField("Límite por cobro (\(currency))", text: $limitPerCollectionInput)
                                .keyboardType(.decimalPad)
                                .padding(12)
                                .background(Color(red: 245 / 255, green: 246 / 255, blue: 250 / 255), in: .rect(cornerRadius: 12))
                            TextField("Límite diario (\(currency))", text: $limitDailyInput)
                                .keyboardType(.decimalPad)
                                .padding(12)
                                .background(Color(red: 245 / 255, green: 246 / 255, blue: 250 / 255), in: .rect(cornerRadius: 12))
                        }
                        .padding(18)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .neoSurface(cornerRadius: Theme.cardRadius)

                        PrimaryButton(
                            title: isApprovingMode ? "Aprobar recaudador" : "Guardar límites",
                            systemImage: isApprovingMode ? "checkmark.circle.fill" : "checkmark",
                            isLoading: isSavingCollector,
                            isEnabled: !isSavingCollector
                        ) {
                            Task {
                                guard !isSavingCollector else { return }
                                isSavingCollector = true
                                sheetErrorMessage = nil
                                let ok = await saveCollectorLimits(col)
                                isSavingCollector = false
                                if ok {
                                    editingCollector = nil
                                }
                            }
                        }

                        if isApprovingMode {
                            Button(role: .destructive) {
                                sheetErrorMessage = nil
                                editingCollector = nil
                                blockReasonInput = ""
                                // Espera a que termine de cerrarse esta ficha antes de abrir la de bloqueo.
                                Task {
                                    try? await Task.sleep(for: .milliseconds(600))
                                    blockingCollector = col
                                }
                            } label: {
                                Label("Rechazar / bloquear", systemImage: "hand.raised.fill")
                                    .font(.subheadline.weight(.bold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 12)
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.red)
                        }
                    }
                    .padding(Theme.horizontalPadding)
                }
                .scrollIndicators(.hidden)
            }
            .navigationTitle(isApprovingMode ? "Solicitud de recaudador" : "Recaudador")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") {
                        sheetErrorMessage = nil
                        editingCollector = nil
                    }
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private func reviewRow(_ title: String, _ value: String?) -> some View {
        if let value, !value.trimmingCharacters(in: .whitespaces).isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(title)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 12)
                Text(verbatim: value)
                    .font(Theme.font(15, weight: .semibold, relativeTo: .subheadline))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.trailing)
            }
        }
    }

    private func blockSheet(_ col: CollectorMeResponse) -> some View {
        NavigationStack {
            Form {
                if let sheetErrorMessage {
                    Section {
                        ErrorBanner(message: sheetErrorMessage)
                    }
                }
                Section("Bloquear a \(col.firstName) \(col.lastName)") {
                    TextField("Motivo del bloqueo (opcional)", text: $blockReasonInput)
                }
            }
            .navigationTitle("Bloquear recaudador")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancelar") {
                        sheetErrorMessage = nil
                        blockingCollector = nil
                    }
                    .disabled(isBlockingCollector)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Bloquear", role: .destructive) {
                        Task {
                            guard !isBlockingCollector else { return }
                            isBlockingCollector = true
                            sheetErrorMessage = nil
                            let ok = await confirmBlock(col)
                            isBlockingCollector = false
                            if ok {
                                blockingCollector = nil
                            }
                        }
                    }
                    .disabled(isBlockingCollector)
                }
            }
        }
    }

    // MARK: Acciones de API y Formateo

    private func loadAll(silent: Bool = false) async {
        if !silent { isLoading = true }
        defer { if !silent { isLoading = false } }

        // Carga en paralelo: overview es el endpoint principal y los secundarios van desacoplados con try?
        // para que un fallo en un endpoint secundario nunca bloquee toda la pantalla (Bug #21).
        let api = app.api
        async let ccOpt = try? api.businessCompanyCode()
        async let colsOpt = try? api.businessCollectors()
        async let histOpt = try? api.businessCollections()
        async let payOpt = try? api.businessPayments()

        do {
            let ov = try await api.businessOverview()
            let (cc, cols, hist, pay) = await (ccOpt, colsOpt, histOpt, payOpt)
            overview = ov
            if let cc {
                companyCode = cc.companyCode
            } else if let fallbackCode = ov.business.companyCode, !fallbackCode.isEmpty {
                companyCode = fallbackCode
            }
            if let cols { collectors = cols.collectors }
            if let hist { collectionsResponse = hist }
            if let pay { payments = pay.items }
            errorMessage = nil
        } catch {
            _ = await (ccOpt, colsOpt, histOpt, payOpt)
            // Una petición cancelada por SwiftUI (refresh, cambio de pestaña) no es un error real.
            if error.isCancelledRequest { return }
            if Self.isSessionExpired(error) {
                app.handleSessionExpired()
                return
            }
            if !silent { errorMessage = error.userMessage }
        }
    }

    private func regenerateCode() async {
        errorMessage = nil
        do {
            let res = try await app.api.regenerateBusinessCompanyCode()
            companyCode = res.companyCode
            copiedCode = false
        } catch {
            if Self.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func parseOptionalMinor(_ raw: String) -> Int64? {
        let clean = raw.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let v = Double(clean), v > 0 else { return nil }
        return Int64((v * 100.0).rounded())
    }

    private func saveCollectorLimits(_ col: CollectorMeResponse) async -> Bool {
        let perCol = parseOptionalMinor(limitPerCollectionInput)
        let daily = parseOptionalMinor(limitDailyInput)
        do {
            if isApprovingMode {
                _ = try await app.api.approveBusinessCollector(id: col.userId, limitPerCollectionMinor: perCol, limitDailyMinor: daily)
            } else {
                _ = try await app.api.updateBusinessCollectorLimits(id: col.userId, limitPerCollectionMinor: perCol, limitDailyMinor: daily)
            }
            sheetErrorMessage = nil
            await loadAll()
            return true
        } catch {
            if Self.isSessionExpired(error) {
                editingCollector = nil
                app.handleSessionExpired()
                return false
            }
            sheetErrorMessage = error.userMessage
            errorMessage = error.userMessage
            return false
        }
    }

    private func confirmBlock(_ col: CollectorMeResponse) async -> Bool {
        do {
            _ = try await app.api.blockBusinessCollector(id: col.userId, reason: blockReasonInput.isEmpty ? nil : blockReasonInput)
            sheetErrorMessage = nil
            await loadAll()
            return true
        } catch {
            if Self.isSessionExpired(error) {
                blockingCollector = nil
                app.handleSessionExpired()
                return false
            }
            sheetErrorMessage = error.userMessage
            errorMessage = error.userMessage
            return false
        }
    }

    private func retryCollection(_ id: String) async {
        errorMessage = nil
        do {
            _ = try await app.api.retryBusinessCollection(id: id)
            await loadAll()
        } catch {
            if Self.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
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

    private func pill(text: String, color: Color) -> some View {
        Text(text)
            .font(.caption2.weight(.bold))
            .foregroundStyle(color)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(color.opacity(0.12), in: .capsule)
    }

    private func flag(_ code: String) -> String {
        switch code {
        case "BR": return "🇧🇷"
        case "PE": return "🇵🇪"
        case "CL": return "🇨🇱"
        case "MX": return "🇲🇽"
        default: return "🇨🇴"
        }
    }

    private func formatCop(_ minor: Int64) -> String {
        let value = Double(minor) / 100.0
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "es_CO")
        f.maximumFractionDigits = value.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        let formatted = f.string(from: NSNumber(value: value)) ?? String(format: "%.0f", value)
        return "$ \(formatted) COP"
    }

    private func formatOriginal(_ minor: Int64, _ currency: String) -> String {
        let sym = currency == "BRL" ? "R$" : (currency == "PEN" ? "S/" : currency)
        return String(format: "%@ %.2f", sym, Double(minor) / 100.0)
    }

    private func businessStatusLabel(_ status: String) -> String {
        switch status {
        case "approved": return "Activa"
        case "rejected": return "Rechazada"
        case "suspended": return "Suspendida"
        case "blocked": return "Bloqueada"
        default: return "En revisión"
        }
    }

    private func businessStatusColor(_ status: String) -> Color {
        switch status {
        case "approved": return Theme.spruce
        case "rejected", "blocked": return .red
        default: return .orange
        }
    }

    private func effectiveCollectorKyc(_ col: CollectorMeResponse) -> KYCStatus {
        if col.kycStatus == .approved { return .approved }
        if let sumsub = col.sumsubStatus, sumsub != .notStarted { return sumsub }
        return col.kycStatus
    }

    private func collectorKycLabel(_ status: KYCStatus) -> String {
        switch status {
        case .approved: return "Verificado"
        case .rejected: return "Rechazado"
        case .retry: return "Requiere corrección"
        case .pending: return "En revisión"
        default: return "Pendiente"
        }
    }

    private func collectorKycColor(_ status: KYCStatus) -> Color {
        switch status {
        case .approved: return Theme.spruce
        case .rejected: return .red
        case .retry, .pending: return .orange
        default: return .secondary
        }
    }

    private func linkLabel(_ status: String) -> String {
        switch status {
        case "approved": return "Aprobado"
        case "pending_approval": return "Pendiente"
        case "blocked": return "Bloqueado"
        default: return "Sin vínculo"
        }
    }

    private func linkColor(_ status: String) -> Color {
        switch status {
        case "approved": return Theme.spruce
        case "pending_approval": return .orange
        case "blocked": return .red
        default: return .secondary
        }
    }

    private func statusLabel(_ status: String) -> String {
        switch status {
        case "paid": return "Acreditado"
        case "pending_settlement": return "Pend. liquidación"
        case "expired": return "Vencido"
        case "returned": return "Devuelto"
        case "canceled": return "Cancelado"
        default: return "Pendiente"
        }
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "paid": return Theme.spruce
        case "pending_settlement": return .orange
        case "expired", "returned": return .red
        default: return .secondary
        }
    }

    private func paymentTypeLabel(_ type: String?, outgoing: Bool) -> String {
        switch type {
        case "card_pocket": return "Tarjeta"
        case "deposit": return "Depósito Bre-B"
        case "transfer": return outgoing ? "Envío" : "Transferencia"
        default: return outgoing ? "Envío" : "Pago Bre-B"
        }
    }

    private func paymentStatusLabel(_ status: String) -> String {
        switch status {
        case "completed": return "Completado"
        case "pending": return "Pendiente"
        case "failed": return "Fallido"
        case "reversed": return "Reversado"
        default: return status.capitalized
        }
    }

    private func paymentStatusColor(_ status: String) -> Color {
        switch status {
        case "completed": return Theme.spruce
        case "pending": return .orange
        case "failed", "reversed": return .red
        default: return .secondary
        }
    }
}

extension CollectorMeResponse: Identifiable {
    var id: String { userId }
}

/// Avatar circular de recaudador: carga la foto de prueba de vida verificada en Sumsub
/// (`GET /v1/business/collectors/:id/photo`) con fallback automático a iniciales en azul Neo.
private struct CollectorSelfieAvatarView: View {
    @Environment(AppModel.self) private var app
    let collectorId: String
    let firstName: String
    let lastName: String
    var size: CGFloat = 44

    @State private var image: UIImage?

    private var initials: String {
        let a = firstName.trimmingCharacters(in: .whitespacesAndNewlines).first.map { String($0).uppercased() } ?? ""
        let b = lastName.trimmingCharacters(in: .whitespacesAndNewlines).first.map { String($0).uppercased() } ?? ""
        return (a + b).isEmpty ? "RC" : (a + b)
    }

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                LinearGradient(
                    colors: [Theme.blueSolid, Theme.inkDeepSolid],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                .overlay(
                    Text(initials)
                        .font(.system(size: max(12, size * 0.34), weight: .bold))
                        .foregroundStyle(.white)
                )
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay(Circle().stroke(Color.black.opacity(0.08), lineWidth: 1))
        .task(id: collectorId) {
            if let data = await app.api.businessCollectorPhotoData(id: collectorId),
               let ui = UIImage(data: data) {
                image = ui
            }
        }
    }
}



extension Error {
    /// `true` si el error es una tarea/petición cancelada (p. ej. `NSURLErrorCancelled` = -999).
    var isCancelledRequest: Bool {
        if self is CancellationError { return true }
        if let api = self as? APIError, case .network(let raw) = api { return raw == NSURLErrorCancelled }
        return (self as? URLError)?.code == .cancelled
    }
}
