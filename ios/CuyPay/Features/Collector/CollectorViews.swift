import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

// MARK: - Selector de Tipo de Registro (1. Recaudador · 2. Empresa · 3. Persona)

struct AccountTypeSelectionView: View {
    let onSelectCollector: () -> Void
    let onSelectBusiness: () -> Void
    let onSelectPerson: () -> Void

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("¿Cómo vas a usar Neo?")
                            .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                            .foregroundStyle(Theme.ink)
                        Text("Elige el tipo de cuenta para activar los permisos y herramientas correctas.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    .padding(.top, 8)

                    accountCard(
                        icon: "qrcode.viewfinder",
                        tint: Theme.spruce,
                        badge: "Brasil · Perú",
                        title: "1. Recaudador",
                        subtitle: "Cobra en tu país (PIX / Yape / Plin) vinculado a una empresa con conversión automática a COP.",
                        action: onSelectCollector
                    )

                    accountCard(
                        icon: "building.2.fill",
                        tint: Theme.blueSolid,
                        badge: "Empresas",
                        title: "2. Empresa",
                        subtitle: "Gestiona tus recaudadores, recibe cobros en COP, consulta reportes y realiza dispersiones.",
                        action: onSelectBusiness
                    )

                    accountCard(
                        icon: "person.fill",
                        tint: Theme.coral,
                        badge: "Cuenta personal",
                        title: "3. Persona",
                        subtitle: "Tu billetera personal Neo con Bre-B, tarjeta virtual, envíos y cobros.",
                        action: onSelectPerson
                    )
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 28)
            }
        }
        .navigationTitle("Tipo de cuenta")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func accountCard(
        icon: String,
        tint: Color,
        badge: String,
        title: String,
        subtitle: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 48, height: 48)
                    .background(tint, in: .rect(cornerRadius: 14))

                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text(title)
                            .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                            .foregroundStyle(Theme.ink)
                        Spacer()
                        Text(badge)
                            .font(Theme.font(11, weight: .semibold, relativeTo: .caption2))
                            .foregroundStyle(tint)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(tint.opacity(0.12), in: .capsule)
                    }

                    Text(subtitle)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.tertiary)
                    .padding(.top, 16)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoSurface(cornerRadius: Theme.cardRadius)
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Entrada Empresa (puente hacia portal empresas mientras se habilita Fase 3 nativa)

struct BusinessOnboardingInfoView: View {
    @Environment(\.openURL) private var openURL

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Image(systemName: "building.2.crop.circle.fill")
                        .font(.system(size: 52))
                        .foregroundStyle(Theme.blueSolid)
                        .padding(.top, 16)

                    Text("Neo Empresas")
                        .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                        .foregroundStyle(Theme.ink)

                    Text("Las cuentas de Empresa reciben automáticamente los cobros de sus recaudadores en COP, generan su código de empresa y controlan límites y aprobaciones.")
                        .font(.body)
                        .foregroundStyle(.secondary)

                    VStack(alignment: .leading, spacing: 10) {
                        Label("Registro y documentos de empresa", systemImage: "doc.text.fill")
                        Label("Código de empresa compartible y regenerable", systemImage: "number.square.fill")
                        Label("Aprobación y bloqueo de recaudadores", systemImage: "checkmark.shield.fill")
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.ink)
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .neoSurface(cornerRadius: 20)

                    PrimaryButton(title: "Abrir portal Neo Empresas", systemImage: "safari.fill") {
                        if let url = URL(string: "https://empresas.neolatam.com") {
                            openURL(url)
                        }
                    }
                }
                .padding(20)
            }
        }
        .navigationTitle("Cuenta Empresa")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Registro de Recaudador por pasos (1 País · 2 Correo + contraseña · 3 Verificar correo)

/// Registro corto en varias ventanas. La identidad (Persona/Empresa, documento, selfie, formularios)
/// se completa después, dentro de la app, con el botón «Verificar identidad» (Sumsub).
struct CollectorRegistrationView: View {
    @Environment(AppModel.self) private var app
    let onRegistered: (User) -> Void

    private enum Step: Int { case country = 0, credentials, verifyEmail }

    @State private var step: Step = .country
    @State private var country: String = "BR"

    @State private var email = ""
    @State private var password = ""

    @State private var otpChallenge: BusinessOtpChallengeResponse?
    @State private var otpCode = ""
    @State private var otpPhase: NeoOTPVerificationCard.VerificationPhase = .typing

    @State private var isSubmitting = false
    @State private var errorMessage: String?

    private var language: String { country == "BR" ? "pt" : "es" }
    private var isPt: Bool { language == "pt" }

    private var passwordValid: Bool {
        password.count >= 8
            && password.contains(where: { $0.isLetter })
            && password.contains(where: { $0.isNumber })
    }

    private var canSubmitCredentials: Bool {
        let e = email.trimmingCharacters(in: .whitespacesAndNewlines)
        return e.contains("@") && e.contains(".") && passwordValid
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    progressHeader

                    switch step {
                    case .country: countryStep
                    case .credentials: credentialsStep
                    case .verifyEmail: verifyStep
                    }

                    if let errorMessage, step != .verifyEmail {
                        ErrorBanner(message: errorMessage)
                    }
                }
                .padding(20)
                .animation(.snappy, value: step)
            }
        }
        .navigationTitle(isPt ? "Arrecadador" : "Recaudador")
        .navigationBarTitleDisplayMode(.inline)
    }

    // MARK: Cabecera de progreso

    private var progressHeader: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                ForEach(0..<3, id: \.self) { index in
                    Capsule()
                        .fill(index <= step.rawValue ? Theme.blueSolid : Theme.blueSolid.opacity(0.15))
                        .frame(height: 5)
                }
            }
            Text(isPt ? "Passo \(step.rawValue + 1) de 3" : "Paso \(step.rawValue + 1) de 3")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
        }
    }

    // MARK: Paso 1 · País

    private var countryStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("¿De qué país vas a recaudar?")
                    .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                    .foregroundStyle(Theme.ink)
                Text("Elegimos el método de cobro y el idioma según tu país.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            countryCard(code: "BR", flag: "🇧🇷", name: "Brasil", detail: "Cobros con PIX · Português")
            countryCard(code: "PE", flag: "🇵🇪", name: "Perú", detail: "Cobros con Yape / Plin · Español")

            PrimaryButton(title: "Continuar", systemImage: "arrow.right") {
                errorMessage = nil
                step = .credentials
            }
            .padding(.top, 6)
        }
    }

    private func countryCard(code: String, flag: String, name: String, detail: String) -> some View {
        let selected = country == code
        return Button {
            country = code
        } label: {
            HStack(spacing: 14) {
                Text(flag).font(.system(size: 34))
                VStack(alignment: .leading, spacing: 3) {
                    Text(name)
                        .font(Theme.font(18, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(selected ? Theme.blueSolid : Color.secondary.opacity(0.4))
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoSurface(cornerRadius: 20)
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .stroke(selected ? Theme.blueSolid : Color.clear, lineWidth: 2)
            )
        }
        .buttonStyle(.plain)
    }

    // MARK: Paso 2 · Correo + contraseña

    private var credentialsStep: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text(isPt ? "Crie sua conta" : "Crea tu cuenta")
                    .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                    .foregroundStyle(Theme.ink)
                Text(isPt
                     ? "Use seu e-mail e uma senha. Enviaremos um código para confirmar o e-mail."
                     : "Usa tu correo electrónico y una contraseña. Te enviaremos un código para confirmar el correo.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            TextField(isPt ? "E-mail" : "Correo electrónico", text: $email)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .textContentType(.emailAddress)
                .padding(14)
                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

            VStack(alignment: .leading, spacing: 6) {
                SecureField(isPt ? "Senha (mín. 8, letras e números)" : "Contraseña (mín. 8, letras y números)", text: $password)
                    .textContentType(.newPassword)
                    .padding(14)
                    .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
                if !password.isEmpty && !passwordValid {
                    Text(isPt ? "Mínimo 8 caracteres, com letras e números." : "Mínimo 8 caracteres, con letras y números.")
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }

            PrimaryButton(
                title: LocalizedStringKey(isPt ? "Criar conta e enviar código" : "Crear cuenta y enviar código"),
                systemImage: "envelope.badge.fill",
                isLoading: isSubmitting,
                isEnabled: canSubmitCredentials
            ) {
                Task { await sendCode() }
            }
            .padding(.top, 4)

            Button(isPt ? "Voltar" : "Volver") {
                errorMessage = nil
                step = .country
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
        }
    }

    // MARK: Paso 3 · Verificar correo

    private var verifyStep: some View {
        VStack(spacing: 18) {
            if let challenge = otpChallenge {
                NeoOTPVerificationCard(
                    title: isPt ? "Confirme seu e-mail" : "Confirma tu correo",
                    subtitle: isPt ? "Enviamos um código de 6 dígitos para" : "Enviamos un código de 6 dígitos a",
                    destination: challenge.maskedEmail,
                    code: $otpCode,
                    phase: otpPhase,
                    onCodeCompleted: { _ in
                        Task { await verify(challenge.otpId) }
                    },
                    onResend: {
                        Task { await sendCode() }
                    }
                )
                .padding(.top, 6)
            }

            Button(isPt ? "Alterar e-mail" : "Cambiar correo") {
                otpChallenge = nil
                otpCode = ""
                otpPhase = .typing
                errorMessage = nil
                step = .credentials
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
        }
    }

    // MARK: Acciones

    private func sendCode() async {
        isSubmitting = true
        errorMessage = nil
        otpPhase = .typing
        otpCode = ""
        defer { isSubmitting = false }
        do {
            let challenge = try await app.api.collectorSignup(
                CollectorSignupRequest(
                    email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                    password: password,
                    country: country,
                    language: language
                )
            )
            otpChallenge = challenge
            step = .verifyEmail
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func verify(_ otpId: String) async {
        guard otpPhase != .checking && otpPhase != .success else { return }
        errorMessage = nil
        otpPhase = .checking
        do {
            let response = try await app.api.collectorSignupVerify(
                CollectorSignupVerifyRequest(otpId: otpId, code: otpCode, deviceName: UIDevice.current.name)
            )
            otpPhase = .success
            try? await Task.sleep(for: .milliseconds(650))
            onRegistered(response.user)
        } catch {
            otpPhase = .error(error.userMessage)
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Inicio del Recaudador (KYC Foxbit + Código de Empresa + Solo cobros)

struct CollectorHomeView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL

    @State private var collector: CollectorMeResponse?
    @State private var isLoading = true
    @State private var errorMessage: String?

    @State private var companyCodeInput = ""
    @State private var lookedUpCompany: CompanyCodeLookupResponse?
    @State private var isLookingUp = false
    @State private var isLinking = false
    @State private var isSyncingKyc = false

    // Fase 2: Cobros PIX (QR 1h + contador + estado en tiempo real + historial)
    @State private var amountInput = ""
    @State private var isGeneratingPix = false
    @State private var activeCollection: CollectorCollectionItem?
    @State private var collections: [CollectorCollectionItem] = []
    @State private var summary: CollectorCollectionsSummary?
    @State private var copiedPix = false
    @State private var nowTick = Date()
    @State private var showQuestionnaireSheet = false
    @State private var isLaunchingSumsub = false
    @State private var showIdentitySheet = false
    @State private var hideTotals = false
    @State private var selectedTab = "home"
    @State private var showAccountSheet = false
    @State private var showCompanySheet = false
    @State private var showNotifications = false
    @State private var notifLastRead: Date = .distantPast
    @State private var notifSheetBaseline: Date = .distantPast

    private var isPt: Bool { (collector?.language ?? "es") == "pt" }

    // MARK: Notificaciones (campana)

    private var notificationItems: [NeoNotificationItem] {
        guard let c = collector else { return [] }
        var out: [NeoNotificationItem] = []
        let company = c.companyName ?? (isPt ? "a empresa" : "la empresa")
        switch c.linkStatus {
        case "approved":
            out.append(NeoNotificationItem(
                id: "link-approved",
                systemImage: "checkmark.seal.fill",
                tint: Theme.spruce,
                title: isPt ? "Você foi aprovado!" : "¡Fuiste aprobado!",
                detail: isPt ? "\(company) aprovou você. Já pode gerar cobranças." : "\(company) te aprobó. Ya puedes generar cobros.",
                date: c.approvedAt
            ))
        case "pending_approval":
            out.append(NeoNotificationItem(
                id: "link-pending",
                systemImage: "clock.fill",
                tint: .orange,
                title: isPt ? "Aguardando aprovação" : "Esperando aprobación",
                detail: isPt
                    ? "\(company) precisa aprovar sua solicitação. Avisaremos quando acontecer."
                    : "\(company) debe aprobar tu solicitud. Te avisaremos cuando lo haga.",
                date: c.linkedAt
            ))
        case "blocked":
            out.append(NeoNotificationItem(
                id: "link-blocked",
                systemImage: "hand.raised.fill",
                tint: .red,
                title: isPt ? "Acesso bloqueado" : "Acceso bloqueado",
                detail: c.blockReason ?? (isPt ? "A empresa bloqueou seu acesso." : "La empresa bloqueó tu acceso."),
                date: c.blockedAt
            ))
        default:
            break
        }
        if (c.sumsubStatus ?? .notStarted) == .rejected {
            out.append(NeoNotificationItem(
                id: "kyc-rejected",
                systemImage: "exclamationmark.shield.fill",
                tint: .red,
                title: isPt ? "Verificação rejeitada" : "Verificación rechazada",
                detail: isPt ? "Revise seus dados na aba Conta e tente novamente." : "Revisa tus datos en la pestaña Cuenta y vuelve a intentarlo.",
                date: nil,
                actionable: true,
                action: { showAccountSheet = true }
            ))
        }
        for col in collections.prefix(12) where col.status == "paid" {
            out.append(NeoNotificationItem(
                id: "paid-\(col.id)",
                systemImage: "arrow.down.left.circle.fill",
                tint: Theme.spruce,
                title: isPt ? "Cobrança recebida" : "Cobro acreditado",
                detail: isPt ? "Seu Pix de \(formatBrl(col.originalAmountMinor)) foi pago." : "Tu Pix de \(formatBrl(col.originalAmountMinor)) fue pagado.",
                date: col.paidAt ?? col.createdAt
            ))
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

    var body: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        headerBar

                        if let errorMessage, !showAccountSheet {
                            ErrorBanner(message: errorMessage)
                        }

                        if isLoading && collector == nil {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 40)
                        } else if let c = collector {
                            if selectedTab == "movements" {
                                collectorMovementsContent(c)
                            } else {
                                collectorHomeContent(c)
                            }
                        }
                    }
                    .padding(.horizontal, Theme.horizontalPadding)
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                }
                .scrollIndicators(.hidden)
                .refreshable { await loadCollector() }
                .safeAreaInset(edge: .bottom) {
                    NeoFloatingTabBar(items: tabItems, selectedID: selectedTab) { item in
                        switch item.id {
                        case "account": showAccountSheet = true
                        default: withAnimation(.snappy) { selectedTab = item.id }
                        }
                    }
                }
            }
            .navigationBarHidden(true)
            .task {
                notifLastRead = NeoNotificationStore.lastRead(for: app.user?.id ?? "")
                await loadCollector()
            }
            // Refresco silencioso periódico mientras la app está visible (estado de aprobación y cobros PIX).
            .task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(10))
                    if Task.isCancelled { break }
                    if app.user?.isCollector == true && !app.isPrivacyCoverVisible && !app.isLocked {
                        await loadCollector(silent: true)
                    }
                }
            }
            .onChange(of: app.liveRefreshTrigger) { _, _ in
                guard app.user?.isCollector == true else { return }
                Task {
                    if let activeId = activeCollection?.id, activeCollection?.status == "pending" {
                        if let updated = try? await app.api.collectorCollection(id: activeId) {
                            activeCollection = updated
                        }
                    }
                    await loadCollector(silent: true)
                }
            }
            .sheet(isPresented: $showNotifications) {
                NeoNotificationsSheet(
                    title: isPt ? "Notificações" : "Notificaciones",
                    emptyText: isPt ? "Aqui você verá a aprovação da empresa e seus pagamentos." : "Aquí verás la aprobación de la empresa y tus pagos.",
                    items: notificationItems,
                    lastRead: notifSheetBaseline
                ) { showNotifications = false }
            }
            .task(id: activeCollection?.id) {
                await pollActiveCollectionLoop()
            }
            .sheet(isPresented: $showCompanySheet) {
                companySheet
            }
            .sheet(isPresented: $showAccountSheet) {
                accountSheet
            }
        }
    }

    // MARK: Pestañas

    private var tabItems: [NeoTabItem] {
        [
            NeoTabItem(id: "home", systemImage: "house.fill", label: "Inicio"),
            NeoTabItem(id: "movements", systemImage: "list.bullet.rectangle.fill", label: "Movimientos"),
            NeoTabItem(id: "account", systemImage: "person.crop.circle.fill", label: "Cuenta"),
        ]
    }

    private var headerBar: some View {
        VStack(alignment: .trailing, spacing: 12) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    NeoLogo(size: 26)
                    Text(isPt ? "Modo Arrecadador" : "Modo Recaudador")
                        .font(Theme.font(12, weight: .semibold, relativeTo: .caption))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                NeoHeaderCircleButton(
                    systemImage: unreadNotifications > 0 ? "bell.badge.fill" : "bell",
                    showsBadge: unreadNotifications > 0,
                    accessibility: "Notificaciones"
                ) {
                    openNotifications()
                }
            }
            // En Movimientos no se muestra el cuadro de la empresa.
            if let c = collector, selectedTab != "movements" {
                companyTile(c)
            }
        }
    }

    /// Cuadrito «Empresa» bajo la campana (a la derecha): estado del vínculo; al tocar abre la ventana de empresa.
    private func companyTile(_ c: CollectorMeResponse) -> some View {
        let linked = c.linkStatus == "approved"
        let pending = c.linkStatus == "pending_approval"
        let blocked = c.linkStatus == "blocked"
        let color: Color = linked ? Theme.spruce : (blocked ? .red : (pending ? .orange : Theme.blueSolid))
        let icon = linked ? "checkmark" : (blocked ? "hand.raised.fill" : (pending ? "clock.fill" : "building.2.fill"))
        let name: String = c.linkStatus == "unlinked"
            ? (isPt ? "Vincular" : "Vincular")
            : (c.companyName ?? (isPt ? "Empresa" : "Empresa"))
        return Button {
            showCompanySheet = true
        } label: {
            VStack(spacing: 6) {
                Image(systemName: icon)
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(color, in: Circle())
                Text(isPt ? "Empresa" : "Empresa")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                Text(verbatim: name)
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                    .minimumScaleFactor(0.8)
            }
            .padding(8)
            .frame(width: 98, height: 98)
            .neoSurface(cornerRadius: 22)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(isPt ? "Empresa vinculada" : "Empresa vinculada"))
    }

    // MARK: Inicio

    @ViewBuilder
    private func collectorHomeContent(_ c: CollectorMeResponse) -> some View {
        if c.permissions.canCollect {
            collectorBalanceCard
            pixGeneratorCard(c)
        } else {
            activationCard(c)
        }
    }

    /// Una sola tarjeta con los pasos para activar los cobros (en vez de varias tarjetas juntas).
    private func activationCard(_ c: CollectorMeResponse) -> some View {
        let identityApproved = (c.sumsubStatus ?? .notStarted) == .approved || c.kycStatus == .approved
        let identityRejected = (c.sumsubStatus ?? .notStarted) == .rejected
        let started = c.identityStarted == true

        return VStack(alignment: .leading, spacing: 4) {
            Text(isPt ? "Ative seus recebimentos" : "Activa tus cobros")
                .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                .foregroundStyle(Theme.ink)
            Text(isPt
                 ? "Complete estes passos, um de cada vez."
                 : "Completa estos pasos, uno a la vez.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .padding(.bottom, 10)

            stepRow(
                number: 1,
                icon: "person.badge.shield.checkmark.fill",
                title: isPt ? "Verificação de identidade" : "Verificación de identidad",
                subtitle: identityApproved
                    ? (isPt ? "Identidade verificada" : "Identidad verificada")
                    : (started ? (isPt ? "Em análise ou incompleta" : "En revisión o incompleta") : (isPt ? "Pessoa ou empresa" : "Persona o empresa")),
                status: identityApproved ? .done : (identityRejected ? .failed : (started ? .pending : .todo))
            ) { showAccountSheet = true }

            Divider().padding(.leading, 56)

            stepRow(
                number: 2,
                icon: "qrcode",
                title: isPt ? "Cobranças PIX" : "Cobros PIX",
                subtitle: isPt ? "Disponível ao verificar a identidade e vincular a empresa" : "Disponible al verificar tu identidad y vincular la empresa",
                status: .todo
            ) {}
            .disabled(true)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    private enum StepState { case todo, pending, done, failed }

    private func stepRow(number: Int, icon: String, title: String, subtitle: String, status: StepState, action: @escaping () -> Void) -> some View {
        let color: Color = switch status {
        case .done: Theme.spruce
        case .failed: .red
        case .pending: .orange
        case .todo: Theme.blueSolid
        }
        return Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: status == .done ? "checkmark" : icon)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 42, height: 42)
                    .background(color, in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text(subtitle)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// Tarjeta de saldo estilo Neo: total recaudado + acciones circulares.
    private var collectorBalanceCard: some View {
        let total = formatBrl(summary?.totalPaidMinor ?? 0)
        return VStack(alignment: .leading, spacing: 18) {
            HStack {
                Text(isPt ? "Total arrecadado" : "Total recaudado")
                    .font(Theme.font(14, weight: .semibold, relativeTo: .subheadline))
                    .foregroundStyle(.secondary)
                Spacer()
                NeoDarkPill(text: "🇧🇷 BRL")
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 10) {
                    Text(verbatim: hideTotals ? "R$ ••••••" : total)
                        .font(Theme.font(40, weight: .extrabold, relativeTo: .largeTitle))
                        .tracking(-1.0)
                        .monospacedDigit()
                        .foregroundStyle(Theme.ink)
                        .minimumScaleFactor(0.55)
                        .lineLimit(1)
                    Button {
                        withAnimation(.snappy) { hideTotals.toggle() }
                    } label: {
                        Image(systemName: hideTotals ? "eye.slash" : "eye")
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }
                Text(verbatim: "\(isPt ? "Hoje" : "Hoy") · \(hideTotals ? "••••" : formatBrl(summary?.todayPaidMinor ?? 0)) · \(summary?.todayPaidCount ?? 0) \(isPt ? "pagos" : "pagados")")
                    .font(Theme.font(12.5, weight: .medium, relativeTo: .caption))
                    .foregroundStyle(.secondary)
            }

            HStack(spacing: 12) {
                NeoRoundAction(title: "Movimientos", systemImage: "list.bullet.rectangle") {
                    withAnimation(.snappy) { selectedTab = "movements" }
                }
                NeoRoundAction(title: "Verificación", systemImage: "person.badge.shield.checkmark") {
                    showAccountSheet = true
                }
                NeoRoundAction(title: "Empresa", systemImage: "building.2") {
                    showCompanySheet = true
                }
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    // MARK: Movimientos

    @ViewBuilder
    private func collectorMovementsContent(_ c: CollectorMeResponse) -> some View {
        if c.permissions.canCollect {
            collectorTotalsAndHistoryCard
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text(isPt ? "Histórico de cobranças" : "Historial de cobros")
                    .font(Theme.font(17, weight: .extrabold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Text(isPt
                     ? "Seus recebimentos PIX aparecerão aqui quando sua conta estiver ativa."
                     : "Tus cobros PIX aparecerán aquí cuando tu cuenta esté activa.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoSurface(cornerRadius: Theme.cardRadius)
        }
    }

    // MARK: Datos de verificación (dentro de la ventana «Cuenta»)

    private func verificationDataCard(_ c: CollectorMeResponse) -> some View {
        let isCompany = c.entityType == "company"
        let started = c.identityStarted == true
        let flag = c.country == "BR" ? "🇧🇷" : (c.country == "PE" ? "🇵🇪" : "🌎")
        let countryName = c.country == "BR" ? "Brasil" : (c.country == "PE" ? "Perú" : c.country)

        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: isCompany ? "building.2.fill" : "person.fill")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 46, height: 46)
                    .background(Theme.blueSolid, in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(started
                         ? (isCompany ? (isPt ? "Dados da empresa" : "Datos de la empresa") : (isPt ? "Dados da pessoa" : "Datos de la persona"))
                         : (isPt ? "Seus dados" : "Tus datos"))
                        .font(Theme.font(18, weight: .extrabold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text(started
                         ? (isCompany ? (isPt ? "Cadastro como empresa (KYB)" : "Registro como empresa (KYB)") : (isPt ? "Cadastro como pessoa (KYC)" : "Registro como persona (KYC)"))
                         : (isPt ? "Escolha pessoa ou empresa para começar" : "Elige persona o empresa para comenzar"))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }

            Divider()

            if isCompany && started {
                dataRow(isPt ? "Razão social" : "Razón social", c.companyLegalName)
                dataRow(isPt ? "Nome fantasia" : "Nombre comercial", c.companyTradeName)
                dataRow(c.country == "BR" ? "CNPJ" : "RUC", c.taxIdMasked)
                dataRow(isPt ? "Data de constituição" : "Fecha de constitución", c.birthDate)
                dataRow(isPt ? "Representante" : "Representante", "\(c.firstName) \(c.lastName)".trimmingCharacters(in: .whitespaces))
                dataRow(isPt ? "Sócios / beneficiários finais" : "Socios / beneficiarios finales", (c.beneficialOwnersCount ?? 0) > 0 ? "\(c.beneficialOwnersCount ?? 0)" : nil)
            } else {
                dataRow(isPt ? "Nome completo" : "Nombre completo", "\(c.firstName) \(c.lastName)".trimmingCharacters(in: .whitespaces))
                if started {
                    dataRow(c.country == "BR" ? "CPF" : (isPt ? "Documento" : "Documento"), c.taxIdMasked)
                    dataRow(isPt ? "Data de nascimento" : "Fecha de nacimiento", c.birthDate)
                }
            }
            dataRow(isPt ? "Endereço" : "Dirección", c.addressLine)
            dataRow(isPt ? "E-mail" : "Correo", c.email)
            dataRow(isPt ? "Telefone" : "Teléfono", c.phone)
            dataRow(isPt ? "País" : "País", "\(flag) \(countryName)")

            if c.questionnaireCompleted == true {
                Divider()
                dataRow(isPt ? "Atividade" : "Actividad", c.occupation)
                dataRow(isPt ? "Origem dos fundos" : "Origen de fondos", c.sourceOfFunds)
                dataRow(isCompany ? (isPt ? "Faturamento mensal" : "Facturación mensual") : (isPt ? "Renda mensal" : "Ingreso mensual"), c.monthlyIncomeRange)
                dataRow(isPt ? "Pessoa politicamente exposta" : "Persona expuesta políticamente", c.isPep.map { $0 ? (isPt ? "Sim" : "Sí") : "No" })
                dataRow(isPt ? "US Person" : "US Person", c.isUsPerson.map { $0 ? (isPt ? "Sim" : "Sí") : "No" })
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    @ViewBuilder
    private func dataRow(_ title: String, _ value: String?) -> some View {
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

    // MARK: Ventana «Empresa»

    private var companySheet: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if let c = collector {
                            companyLinkCard(c)
                        }
                    }
                    .padding(Theme.horizontalPadding)
                }
                .scrollIndicators(.hidden)
            }
            .navigationTitle(isPt ? "Empresa" : "Empresa")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { showCompanySheet = false }
                }
            }
        }
        .presentationDragIndicator(.visible)
    }

    // MARK: Ventana «Cuenta» (cambiar de cuenta / cerrar sesión)

    private var accountSheet: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(spacing: 16) {
                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }
                        if let c = collector {
                            VStack(spacing: 10) {
                                AvatarView(
                                    initials: String("\(c.firstName.prefix(1))\(c.lastName.prefix(1))").uppercased(),
                                    size: 76,
                                    seed: c.userId,
                                    solidBlue: true
                                )
                                Text(verbatim: "\(c.firstName) \(c.lastName)".trimmingCharacters(in: .whitespaces))
                                    .font(Theme.font(20, weight: .extrabold, relativeTo: .title3))
                                    .foregroundStyle(Theme.ink)
                                Text(verbatim: c.email)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                Text(isPt ? "Arrecadador" : "Recaudador")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(Theme.blueSolid)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 5)
                                    .background(Theme.blueSolid.opacity(0.10), in: .capsule)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(20)
                            .neoSurface(cornerRadius: Theme.cardRadius)

                            verificationDataCard(c)
                            kycCard(c)

                            VStack(alignment: .leading, spacing: 10) {
                                Text(isPt ? "Idioma" : "Idioma")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                Picker("", selection: Binding(
                                    get: { c.language },
                                    set: { newValue in Task { await switchLanguage(newValue) } }
                                )) {
                                    Text("Español").tag("es")
                                    Text("Português").tag("pt")
                                }
                                .pickerStyle(.segmented)
                            }
                            .padding(18)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .neoSurface(cornerRadius: Theme.cardRadius)
                        }

                        VStack(spacing: 0) {
                            accountAction(
                                icon: "person.2.fill",
                                title: isPt ? "Trocar de conta" : "Cambiar de cuenta",
                                tint: Theme.blueSolid
                            ) {
                                showAccountSheet = false
                                Task { await app.openAccountSwitcher() }
                            }
                            Divider().padding(.leading, 60)
                            accountAction(
                                icon: "rectangle.portrait.and.arrow.right",
                                title: isPt ? "Sair" : "Cerrar sesión",
                                tint: .red
                            ) {
                                showAccountSheet = false
                                Task { await app.logout() }
                            }
                        }
                        .padding(.horizontal, 18)
                        .neoSurface(cornerRadius: Theme.cardRadius)
                    }
                    .padding(Theme.horizontalPadding)
                }
                .scrollIndicators(.hidden)
            }
            .navigationTitle(isPt ? "Minha conta" : "Mi cuenta")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { showAccountSheet = false }
                }
            }
            // Las hojas de identidad/cuestionario cuelgan de esta ventana para poder abrirse encima.
            .sheet(isPresented: $showIdentitySheet) {
                IdentityTypeSheet(isPt: isPt, errorMessage: errorMessage) { entityType in
                    await startSumsubVerification(entityType: entityType, closeSheetFirst: true)
                }
                .presentationDetents([.large])
            }
            .sheet(isPresented: $showQuestionnaireSheet) {
                if let c = collector {
                    SourceOfFundsSheet(
                        isCompany: c.entityType == "company",
                        isPt: isPt,
                        needsTaxId: c.needsTaxId == true,
                        isBrazil: c.country == "BR"
                    ) { req in
                        let updated = try await app.api.submitCollectorQuestionnaire(req)
                        collector = updated
                    }
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private func accountAction(icon: String, title: String, tint: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 38, height: 38)
                    .background(tint, in: Circle())
                Text(title)
                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(tint == .red ? Color.red : Theme.ink)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.vertical, 14)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func kycCard(_ c: CollectorMeResponse) -> some View {
        let identityApproved = (c.sumsubStatus ?? .notStarted) == .approved || c.kycStatus == .approved
        let identityRejected = (c.sumsubStatus ?? .notStarted) == .rejected
        let started = c.identityStarted == true
        let isBr = c.country == "BR"
        let accent: Color = identityApproved ? Theme.spruce : (identityRejected ? .red : Theme.blueSolid)

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: identityApproved ? "checkmark.seal.fill" : "person.badge.shield.checkmark.fill")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 46, height: 46)
                    .background(accent, in: .rect(cornerRadius: 14))
                VStack(alignment: .leading, spacing: 3) {
                    Text(identityApproved
                         ? (isPt ? "Identidade verificada" : "Identidad verificada")
                         : (isPt ? "Verifique sua identidade" : "Verifica tu identidad"))
                        .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text(kycSubtitle(c, approved: identityApproved, rejected: identityRejected, started: started, isBr: isBr))
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                statusPill(
                    text: identityApproved
                        ? (isPt ? "Aprovado" : "Aprobado")
                        : identityRejected
                            ? (isPt ? "Rejeitado" : "Rechazado")
                            : started ? (isPt ? "Em análise" : "En revisión") : (isPt ? "Pendente" : "Pendiente"),
                    color: identityApproved ? Theme.spruce : (identityRejected ? .red : .orange)
                )
            }

            if !identityApproved {
                Button {
                    if started {
                        Task { await startSumsubVerification(entityType: c.entityType ?? "individual") }
                    } else {
                        showIdentitySheet = true
                    }
                } label: {
                    HStack(spacing: 8) {
                        if isLaunchingSumsub { ProgressView().tint(.white).controlSize(.small) }
                        Image(systemName: "person.badge.shield.checkmark.fill")
                        Text(started
                             ? (isPt ? "Continuar verificação" : "Continuar verificación")
                             : (isPt ? "Verificar identidade" : "Verificar identidad"))
                    }
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(Theme.blueSolid, in: .rect(cornerRadius: 14))
                }
                .disabled(isLaunchingSumsub)
            }

            if started {
                Button {
                    showQuestionnaireSheet = true
                } label: {
                    let done = c.questionnaireCompleted == true && c.needsTaxId != true
                    Label(
                        done
                            ? (isPt ? "Dados financeiros enviados ✓ (Editar)" : "Datos financieros enviados ✓ (Editar)")
                            : (isPt ? "Preencher origem de fundos e declarações" : "Completar origen de fondos y declaraciones"),
                        systemImage: done ? "checkmark.circle.fill" : "doc.text.fill"
                    )
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(done ? Theme.spruce : Theme.blueSolid)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 11)
                    .background((done ? Theme.spruce : Theme.blueSolid).opacity(0.10), in: .rect(cornerRadius: 12))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    private func kycSubtitle(_ c: CollectorMeResponse, approved: Bool, rejected: Bool, started: Bool, isBr: Bool) -> String {
        if approved {
            if c.needsTaxId == true {
                return isPt
                    ? "Falta informar seu CPF/CNPJ para ativar a conta de cobrança."
                    : "Falta tu CPF/CNPJ para activar la cuenta de cobro."
            }
            return isPt
                ? "Tudo certo. Agora vincule sua empresa com o código."
                : "Todo en orden. Ahora vincula tu empresa con el código."
        }
        if rejected {
            return isPt
                ? "Sua verificação não foi aprovada. Toque para tentar novamente."
                : "Tu verificación no fue aprobada. Toca para intentarlo de nuevo."
        }
        if started {
            return isPt
                ? "Se você já enviou tudo, estamos analisando. Caso contrário, continue de onde parou."
                : "Si ya enviaste todo, estamos revisando. Si no, continúa donde quedaste."
        }
        return isPt
            ? "Documento, selfie (prova de vida) e dados. Leva uns 3 minutos."
            : "Documento, selfie (prueba de vida) y datos. Toma unos 3 minutos."
    }

    private func startSumsubVerification(entityType: String, closeSheetFirst: Bool = false) async {
        isLaunchingSumsub = true
        errorMessage = nil
        defer { isLaunchingSumsub = false }
        do {
            let started = try await app.api.collectorStartIdentity(entityType: entityType)
            if closeSheetFirst {
                // Cerramos la hoja y esperamos a que termine la animación: presentar el SDK de
                // Sumsub mientras otra vista se está cerrando hace que iOS lo ignore en silencio.
                showIdentitySheet = false
                try? await Task.sleep(for: .seconds(0.9))
            }
            let apiRef = app.api
            _ = try await KYCService.runFaceCheck(
                token: started.token,
                refresh: {
                    let fresh = try await apiRef.collectorSumsubToken()
                    return fresh.token
                },
                simulate: app.environment.isMock
            )
            await loadCollector()
            if collector?.identityStarted == true {
                showQuestionnaireSheet = collector?.questionnaireCompleted != true
            }
        } catch {
            await loadCollector()
            errorMessage = error.userMessage
        }
    }

    private func companyLinkCard(_ c: CollectorMeResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(
                    isPt ? "Empresa vinculada" : "Empresa vinculada",
                    systemImage: "building.2.fill"
                )
                .font(.headline)
                .foregroundStyle(Theme.ink)
                Spacer()
                statusPill(text: linkStatusLabel(c.linkStatus), color: linkStatusColor(c.linkStatus))
            }

            if let companyName = c.companyName, c.linkStatus != "unlinked" {
                Text(companyName)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(Theme.ink)

                if c.linkStatus == "pending_approval" {
                    Text(
                        isPt
                            ? "A empresa precisa aprovar seu cadastro antes do primeiro PIX."
                            : "La empresa debe aprobar tu cuenta antes de generar tu primer PIX."
                    )
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                } else if c.linkStatus == "blocked" {
                    Text(c.blockReason ?? (isPt ? "Conta bloqueada pela empresa." : "Cuenta bloqueada por la empresa."))
                        .font(.footnote)
                        .foregroundStyle(.red)
                } else if c.linkStatus == "approved" {
                    Text(
                        isPt
                            ? "Os valores cobrados vão automaticamente para a empresa em COP."
                            : "Cada pago confirmado pasa automáticamente a la empresa en COP."
                    )
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
            } else {
                Text(
                    isPt
                        ? "Digite o CÓDIGO DA EMPRESA fornecido pelo administrador para confirmar o vínculo (1 empresa por arrecadador)."
                        : "Ingresa el CÓDIGO DE LA EMPRESA para confirmar tu vinculación (1 sola empresa por recaudador)."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)

                HStack(spacing: 10) {
                    TextField("NEO-XXXXXX", text: $companyCodeInput)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .padding(12)
                        .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))

                    Button {
                        Task { await lookupCompany() }
                    } label: {
                        if isLookingUp {
                            ProgressView().controlSize(.small)
                        } else {
                            Text(isPt ? "Validar" : "Validar")
                                .font(.subheadline.weight(.bold))
                        }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 12)
                    .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                    .disabled(companyCodeInput.trimmingCharacters(in: .whitespaces).count < 4 || isLookingUp)
                }

                if let found = lookedUpCompany {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(isPt ? "Empresa encontrada:" : "Empresa encontrada:")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text(found.legalName)
                            .font(.headline)
                            .foregroundStyle(Theme.ink)
                        if let city = found.city, !city.isEmpty {
                            Text(city).font(.caption).foregroundStyle(.secondary)
                        }
                        PrimaryButton(
                            title: LocalizedStringKey(isPt ? "Confirmar vínculo com esta empresa" : "Confirmar vinculación con esta empresa"),
                            systemImage: "link.badge.plus",
                            isLoading: isLinking
                        ) {
                            Task { await confirmLink(found.companyCode) }
                        }
                    }
                    .padding(12)
                    .background(Theme.spruce.opacity(0.08), in: .rect(cornerRadius: 14))
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    private func pixGeneratorCard(_ c: CollectorMeResponse) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Label(
                    isPt ? "Gerar PIX (Foxbit)" : "Generar PIX (Foxbit)",
                    systemImage: "qrcode"
                )
                .font(.headline)
                .foregroundStyle(Theme.ink)
                Spacer()
                if let active = activeCollection {
                    statusPill(text: collectionStatusLabel(active.status), color: collectionStatusColor(active.status))
                }
            }

            if let active = activeCollection {
                let remaining = max(0, Int(active.expiresAt.timeIntervalSince(nowTick)))
                VStack(spacing: 14) {
                    Text(formatBrl(active.originalAmountMinor))
                        .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                        .foregroundStyle(Theme.ink)
                        .monospacedDigit()

                    if active.status == "pending" && remaining > 0 {
                        if let payload = active.qrCode ?? active.copyPaste, let qrImage = renderQRCode(payload) {
                            Image(uiImage: qrImage)
                                .interpolation(.none)
                                .resizable()
                                .scaledToFit()
                                .frame(width: 210, height: 210)
                                .padding(12)
                                .background(Color.white, in: .rect(cornerRadius: 18))
                        }

                        HStack(spacing: 6) {
                            Image(systemName: "timer")
                                .foregroundStyle(.orange)
                            Text(
                                isPt
                                    ? "Vence em \(formatCountdown(remaining))"
                                    : "Vence en \(formatCountdown(remaining))"
                            )
                            .font(.subheadline.weight(.bold))
                            .monospacedDigit()
                            .foregroundStyle(.orange)
                        }

                        if let copyPaste = active.copyPaste {
                            VStack(spacing: 10) {
                                Text(copyPaste)
                                    .font(.caption.monospaced())
                                    .lineLimit(2)
                                    .foregroundStyle(.secondary)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(10)
                                    .background(Color.white.opacity(0.8), in: .rect(cornerRadius: 12))

                                HStack(spacing: 10) {
                                    Button {
                                        UIPasteboard.general.string = copyPaste
                                        copiedPix = true
                                    } label: {
                                        Label(
                                            copiedPix
                                                ? (isPt ? "Copiado!" : "¡Copiado!")
                                                : (isPt ? "Copiar código PIX" : "Copiar código PIX"),
                                            systemImage: copiedPix ? "checkmark" : "doc.on.doc"
                                        )
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.white)
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 11)
                                        .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                                    }

                                    ShareLink(item: copyPaste) {
                                        Label(isPt ? "Compartilhar" : "Compartir", systemImage: "square.and.arrow.up")
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(Theme.blueSolid)
                                            .padding(.horizontal, 14)
                                            .padding(.vertical, 11)
                                            .background(Theme.blueSolid.opacity(0.10), in: .rect(cornerRadius: 12))
                                    }
                                }
                            }
                        }
                    } else if active.status == "paid" {
                        VStack(spacing: 8) {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 44))
                                .foregroundStyle(Theme.spruce)
                            Text(
                                isPt
                                    ? "Pagamento confirmado e enviado automaticamente para \(active.companyName)!"
                                    : "¡Pago confirmado y enviado automáticamente a \(active.companyName)!"
                            )
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.spruce)
                            .multilineTextAlignment(.center)
                            if let payer = active.payerName, !payer.isEmpty {
                                Text(isPt ? "Pagador: \(payer)" : "Pagador: \(payer)")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Theme.ink)
                            }
                            if let e2e = active.endToEndId, !e2e.isEmpty {
                                Text("E2E: \(e2e)")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                        }
                        .padding(.vertical, 8)
                    } else {
                        Text(
                            active.rejectionReason
                                ?? (isPt ? "QR PIX expirado. Gere um novo código." : "El QR PIX venció. Genera uno nuevo.")
                        )
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.red)
                        .multilineTextAlignment(.center)
                    }

                    Button {
                        activeCollection = nil
                        copiedPix = false
                    } label: {
                        Label(
                            isPt ? "Gerar novo PIX" : "Generar nuevo PIX",
                            systemImage: "arrow.clockwise"
                        )
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.blueSolid)
                    }
                    .padding(.top, 4)
                }
                .frame(maxWidth: .infinity)
            } else {
                Text(
                    isPt
                        ? "Digite o valor em reais (BRL). O pagamento deve ser feito da sua conta pessoal (mesmo CPF) e vai automaticamente para \(c.companyName ?? "sua empresa")."
                        : "Ingresa el valor en reales (BRL). El pago debe salir de tu cuenta personal (mismo CPF) y pasa automáticamente a \(c.companyName ?? "tu empresa")."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)

                HStack(spacing: 10) {
                    Text("R$")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(Theme.ink)
                    TextField("100.00", text: $amountInput)
                        .keyboardType(.decimalPad)
                        .font(.title3.weight(.bold))
                        .monospacedDigit()
                }
                .padding(14)
                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                PrimaryButton(
                    title: LocalizedStringKey(isPt ? "Gerar QR PIX (1 hora)" : "Generar QR PIX (1 hora)"),
                    systemImage: "qrcode",
                    isLoading: isGeneratingPix,
                    isEnabled: parsedAmountMinor >= 100
                ) {
                    Task { await generatePix() }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    private var collectorTotalsAndHistoryCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(isPt ? "Histórico de cobranças" : "Historial de cobros")
                .font(Theme.font(17, weight: .extrabold, relativeTo: .headline))
                .foregroundStyle(Theme.ink)

            if collections.isEmpty {
                Text(isPt ? "Nenhuma cobrança gerada ainda." : "Aún no has generado cobros.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 6)
            } else {
                VStack(spacing: 10) {
                    ForEach(collections.prefix(15)) { item in
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(formatBrl(item.originalAmountMinor))
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(Theme.ink)
                                Text(item.createdAt.formatted(date: .abbreviated, time: .shortened))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            statusPill(
                                text: collectionStatusLabel(item.status),
                                color: collectionStatusColor(item.status)
                            )
                        }
                        .padding(10)
                        .background(Color(red: 245 / 255, green: 246 / 255, blue: 250 / 255), in: .rect(cornerRadius: 14))
                        .onTapGesture {
                            if item.status == "pending" {
                                activeCollection = item
                                copiedPix = false
                            }
                        }
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    private func collectionStatusCard(_ c: CollectorMeResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(
                isPt ? "Cobranças PIX" : "Cobros PIX",
                systemImage: "lock.fill"
            )
            .font(.headline)
            .foregroundStyle(Theme.ink)

            Text(
                isPt
                    ? "Conclua o KYC na Foxbit e aguarde a aprovação da empresa para gerar cobranças. Contas de arrecadador não podem transferir nem sacar."
                    : "Completa el KYC en Foxbit y espera la aprobación de la empresa para generar cobros. Las cuentas de recaudador no pueden transferir ni retirar."
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }

    private var parsedAmountMinor: Int64 {
        let normalized = amountInput.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let val = Double(normalized), val > 0 else { return 0 }
        return Int64((val * 100.0).rounded())
    }

    private func formatBrl(_ minor: Int64) -> String {
        String(format: "R$ %.2f", Double(minor) / 100.0)
    }

    private func formatCountdown(_ totalSeconds: Int) -> String {
        let m = totalSeconds / 60
        let s = totalSeconds % 60
        return String(format: "%02d:%02d", m, s)
    }

    private func renderQRCode(_ text: String) -> UIImage? {
        let context = CIContext()
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }

    private func collectionStatusLabel(_ status: String) -> String {
        switch status {
        case "paid": return isPt ? "Pago" : "Pagado"
        case "expired": return isPt ? "Expirado" : "Vencido"
        case "returned": return isPt ? "Devolvido" : "Devuelto"
        case "pending_settlement": return isPt ? "Em liquidação" : "En liquidación"
        default: return isPt ? "Pendente" : "Pendiente"
        }
    }

    private func collectionStatusColor(_ status: String) -> Color {
        switch status {
        case "paid": return Theme.spruce
        case "expired", "returned": return .red
        default: return .orange
        }
    }

    private func statusPill(text: String, color: Color) -> some View {
        Text(text)
            .font(.caption.weight(.bold))
            .foregroundStyle(color)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(color.opacity(0.12), in: .capsule)
    }

    private func kycStatusLabel(_ status: KYCStatus) -> String {
        switch status {
        case .approved: return isPt ? "Aprovado" : "Aprobado"
        case .rejected: return isPt ? "Rejeitado" : "Rechazado"
        default: return isPt ? "Pendente" : "Pendiente"
        }
    }

    private func linkStatusLabel(_ status: String) -> String {
        switch status {
        case "approved": return isPt ? "Aprovado" : "Aprobado"
        case "pending_approval": return isPt ? "Aguardando" : "Pendiente"
        case "blocked": return isPt ? "Bloqueado" : "Bloqueado"
        default: return isPt ? "Sem vínculo" : "Sin vincular"
        }
    }

    private func linkStatusColor(_ status: String) -> Color {
        switch status {
        case "approved": return Theme.spruce
        case "pending_approval": return .orange
        case "blocked": return .red
        default: return .secondary
        }
    }

    private func loadCollector(silent: Bool = false) async {
        if !silent { isLoading = true }
        defer { if !silent { isLoading = false } }
        do {
            let me = try await app.api.collectorMe()
            collector = me
            if me.permissions.canCollect {
                let res = try await app.api.collectorCollections()
                summary = res.summary
                collections = res.collections
                if let current = activeCollection, let refreshed = res.collections.first(where: { $0.id == current.id }) {
                    activeCollection = refreshed
                } else if activeCollection == nil, let pending = res.collections.first(where: { $0.status == "pending" }) {
                    activeCollection = pending
                }
            }
            errorMessage = nil
        } catch {
            // Una tarea cancelada por SwiftUI (pull-to-refresh, cambio de pantalla) no es un error real.
            if Self.isCancellation(error) { return }
            if !silent { errorMessage = error.userMessage }
        }
    }

    private static func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let api = error as? APIError, case .network(let raw) = api { return raw == NSURLErrorCancelled }
        return (error as? URLError)?.code == .cancelled
    }

    private func generatePix() async {
        let minor = parsedAmountMinor
        guard minor >= 100 else { return }
        isGeneratingPix = true
        errorMessage = nil
        copiedPix = false
        defer { isGeneratingPix = false }
        do {
            let item = try await app.api.createCollectorPix(amountBrlMinor: minor)
            activeCollection = item
            amountInput = ""
            let res = try await app.api.collectorCollections()
            summary = res.summary
            collections = res.collections
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func pollActiveCollectionLoop() async {
        guard let activeId = activeCollection?.id else { return }
        var ticks = 0
        while !Task.isCancelled {
            nowTick = Date()
            if ticks > 0 && ticks % 3 == 0 {
                if !app.isPrivacyCoverVisible && !app.isLocked {
                    if let current = activeCollection, current.id == activeId, current.status == "pending" {
                        if let updated = try? await app.api.collectorCollection(id: activeId) {
                            activeCollection = updated
                            if updated.status != "pending" {
                                if let res = try? await app.api.collectorCollections() {
                                    summary = res.summary
                                    collections = res.collections
                                }
                                break
                            }
                        }
                    } else {
                        break
                    }
                }
            }
            ticks += 1
            try? await Task.sleep(for: .seconds(1))
        }
    }

    private func syncKyc() async {
        isSyncingKyc = true
        defer { isSyncingKyc = false }
        do {
            collector = try await app.api.refreshCollectorKycLink()
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func lookupCompany() async {
        isLookingUp = true
        defer { isLookingUp = false }
        do {
            lookedUpCompany = try await app.api.lookupCompanyCode(companyCodeInput)
            errorMessage = nil
        } catch {
            lookedUpCompany = nil
            errorMessage = error.userMessage
        }
    }

    private func confirmLink(_ code: String) async {
        isLinking = true
        defer { isLinking = false }
        do {
            collector = try await app.api.linkCollectorToCompany(code)
            lookedUpCompany = nil
            companyCodeInput = ""
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func switchLanguage(_ lang: String) async {
        do {
            collector = try await app.api.updateCollectorLanguage(lang)
        } catch {
            errorMessage = error.userMessage
        }
    }
}


// MARK: - «Verificar identidad»: ¿Persona o Empresa? → Continuar → Sumsub

struct IdentityTypeSheet: View {
    @Environment(\.dismiss) private var dismiss
    let isPt: Bool
    var errorMessage: String? = nil
    let onContinue: (String) async -> Void

    @State private var selection: String = "individual"
    @State private var isLoading = false

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(isPt ? "Você é pessoa ou empresa?" : "¿Eres persona o empresa?")
                                .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                                .foregroundStyle(Theme.ink)
                            Text(isPt
                                 ? "Isso define quais documentos vamos pedir na verificação."
                                 : "Esto define qué documentos te pediremos en la verificación.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }

                        typeCard(
                            value: "individual",
                            icon: "person.fill",
                            title: isPt ? "Pessoa" : "Persona",
                            detail: isPt
                                ? "Documento com foto (RG, CNH ou passaporte), selfie com prova de vida e comprovante de endereço."
                                : "Documento con foto (cédula, CNH o pasaporte), selfie con prueba de vida y comprobante de domicilio."
                        )
                        typeCard(
                            value: "company",
                            icon: "building.2.fill",
                            title: isPt ? "Empresa" : "Empresa",
                            detail: isPt
                                ? "Cartão CNPJ, contrato social, composição societária, sócios/beneficiários finais (≥ 25%) e representantes."
                                : "Registro de la empresa (CNPJ/RUC), estatutos, composición societaria, socios/beneficiarios finales (≥ 25%) y representantes."
                        )

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        PrimaryButton(
                            title: LocalizedStringKey(isPt ? "Continuar" : "Continuar"),
                            systemImage: "arrow.right",
                            isLoading: isLoading,
                            isEnabled: !isLoading
                        ) {
                            guard !isLoading else { return }
                            isLoading = true
                            let chosen = selection
                            Task {
                                await onContinue(chosen)
                                isLoading = false
                            }
                        }
                        .padding(.top, 6)

                        Text(isPt
                             ? "A verificação é feita com a Sumsub, nossa parceira de identidade. Seus dados são protegidos conforme a LGPD."
                             : "La verificación la realiza Sumsub, nuestro aliado de identidad. Tus datos están protegidos.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .padding(20)
                }
            }
            .navigationTitle(isPt ? "Verificar identidade" : "Verificar identidad")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isPt ? "Fechar" : "Cerrar") { dismiss() }
                }
            }
        }
    }

    private func typeCard(value: String, icon: String, title: String, detail: String) -> some View {
        let selected = selection == value
        return Button {
            selection = value
        } label: {
            HStack(alignment: .top, spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(Theme.blueSolid, in: .rect(cornerRadius: 13))
                VStack(alignment: .leading, spacing: 4) {
                    Text(title)
                        .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                        .foregroundStyle(Theme.ink)
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(selected ? Theme.blueSolid : Color.secondary.opacity(0.4))
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoSurface(cornerRadius: 20)
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .stroke(selected ? Theme.blueSolid : Color.clear, lineWidth: 2)
            )
        }
        .buttonStyle(.plain)
    }
}
