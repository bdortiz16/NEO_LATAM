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
            .neoSurface(cornerRadius: 22)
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

// MARK: - Registro de Recaudador (ES / PT · Foxbit sub-member)

struct CollectorRegistrationView: View {
    @Environment(AppModel.self) private var app
    let onRegistered: (User) -> Void

    @State private var language: String = "es"
    @State private var country: String = "BR"
    @State private var firstName = ""
    @State private var lastName = ""
    @State private var email = ""
    @State private var phone = "+55"
    @State private var taxIdNumber = ""
    @State private var birthDate = "1995-01-01"
    @State private var password = ""
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    private var isPt: Bool { language == "pt" }

    private var canSubmit: Bool {
        !firstName.trimmingCharacters(in: .whitespaces).isEmpty
            && !lastName.trimmingCharacters(in: .whitespaces).isEmpty
            && email.contains("@")
            && phone.hasPrefix("+")
            && phone.count >= 10
            && taxIdNumber.filter(\.isASCIIDigit).count >= (country == "BR" ? 11 : 6)
            && password.count >= 6
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    // Selector de idioma ES / PT
                    HStack {
                        Text(isPt ? "Idioma do aplicativo" : "Idioma de la app")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Picker("Idioma", selection: $language) {
                            Text("Español").tag("es")
                            Text("Português").tag("pt")
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 190)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(isPt ? "Cadastro de Arrecadador" : "Registro de Recaudador")
                            .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                            .foregroundStyle(Theme.ink)
                        Text(
                            isPt
                                ? "Crie sua conta de arrecadador, conclua a verificação KYC na Foxbit e vincule o código da sua empresa."
                                : "Crea tu cuenta de recaudador, completa tu KYC en Foxbit y vincula el código de tu empresa."
                        )
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    }

                    // País
                    VStack(alignment: .leading, spacing: 8) {
                        Text(isPt ? "País de operação" : "País de operación")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Picker("País", selection: $country) {
                            Text("🇧🇷 Brasil (PIX)").tag("BR")
                            Text("🇵🇪 Perú (Culqi)").tag("PE")
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: country) { _, newValue in
                            if newValue == "BR" {
                                language = "pt"
                                if phone == "+51" || phone.isEmpty { phone = "+55" }
                            } else if newValue == "PE" {
                                language = "es"
                                if phone == "+55" || phone.isEmpty { phone = "+51" }
                            }
                        }
                    }

                    VStack(spacing: 12) {
                        fieldRow(isPt ? "Nome" : "Nombre", text: $firstName)
                        fieldRow(isPt ? "Sobrenome" : "Apellido", text: $lastName)
                        fieldRow("Email", text: $email, keyboard: .emailAddress, autocap: .never)
                        fieldRow(isPt ? "Telefone (+55...)" : "Teléfono (+55 / +51...)", text: $phone, keyboard: .phonePad, autocap: .never)
                        fieldRow(
                            country == "BR" ? "CPF (11 dígitos)" : (isPt ? "Documento" : "Documento de identidad"),
                            text: $taxIdNumber,
                            keyboard: .numberPad,
                            autocap: .never
                        )
                        fieldRow(isPt ? "Data de nascimento (AAAA-MM-DD)" : "Fecha de nacimiento (AAAA-MM-DD)", text: $birthDate, autocap: .never)

                        SecureField(isPt ? "Senha (mín. 6 caracteres)" : "Contraseña (mín. 6 caracteres)", text: $password)
                            .padding(14)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
                    }

                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }

                    PrimaryButton(
                        title: LocalizedStringKey(isPt ? "Criar conta de arrecadador" : "Crear cuenta de recaudador"),
                        systemImage: "checkmark.shield.fill",
                        isLoading: isSubmitting,
                        isEnabled: canSubmit
                    ) {
                        Task { await submit() }
                    }
                }
                .padding(20)
            }
        }
        .navigationTitle(isPt ? "Arrecadador" : "Recaudador")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func fieldRow(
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

    private func submit() async {
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }

        do {
            let publicKey = try? await app.deviceKeys.createKey()
            let request = RegisterCollectorRequest(
                phone: phone.trimmingCharacters(in: .whitespacesAndNewlines),
                email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                firstName: firstName.trimmingCharacters(in: .whitespacesAndNewlines),
                lastName: lastName.trimmingCharacters(in: .whitespacesAndNewlines),
                password: password,
                country: country,
                language: language,
                taxIdNumber: taxIdNumber.filter(\.isASCIIDigit),
                birthDate: birthDate.trimmingCharacters(in: .whitespacesAndNewlines),
                deviceName: UIDevice.current.name,
                devicePublicKey: publicKey
            )
            let response = try await app.api.registerCollector(request)
            onRegistered(response.user)
        } catch {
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

    private var isPt: Bool { (collector?.language ?? "es") == "pt" }

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        headerBar

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        if isLoading && collector == nil {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 40)
                        } else if let c = collector {
                            kycCard(c)
                            companyLinkCard(c)
                            collectionStatusCard(c)
                        }
                    }
                    .padding(20)
                }
                .refreshable { await loadCollector() }
            }
            .navigationBarHidden(true)
            .task { await loadCollector() }
        }
    }

    private var headerBar: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                NeoLogo(size: 24)
                Text(isPt ? "Modo Arrecadador" : "Modo Recaudador")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if let c = collector {
                Button {
                    let next = c.language == "pt" ? "es" : "pt"
                    Task { await switchLanguage(next) }
                } label: {
                    Text(c.language.uppercased())
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.blueSolid)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Theme.blueSolid.opacity(0.10), in: .capsule)
                }
            }
            Button {
                Task { await app.logout() }
            } label: {
                Image(systemName: "rectangle.portrait.and.arrow.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(8)
                    .background(Color.white.opacity(0.8), in: .circle)
            }
        }
    }

    private func kycCard(_ c: CollectorMeResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(
                    isPt ? "1. Verificação KYC (Foxbit)" : "1. Verificación KYC (Foxbit)",
                    systemImage: c.kycStatus == .approved ? "checkmark.seal.fill" : "person.text.rectangle.fill"
                )
                .font(.headline)
                .foregroundStyle(Theme.ink)
                Spacer()
                statusPill(
                    text: kycStatusLabel(c.kycStatus),
                    color: c.kycStatus == .approved ? Theme.spruce : (c.kycStatus == .rejected ? .red : .orange)
                )
            }

            if c.kycStatus == .approved {
                Text(isPt ? "Sua identidade na Foxbit foi aprovada." : "Tu identidad en Foxbit está aprobada.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                Text(
                    isPt
                        ? "Sem KYC aprovado na Foxbit não é possível gerar cobranças PIX."
                        : "Sin KYC aprobado en Foxbit no podrás generar cobros PIX."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)

                HStack(spacing: 10) {
                    if let urlStr = c.foxbitVerificationUrl, let url = URL(string: urlStr) {
                        Button {
                            openURL(url)
                        } label: {
                            Label(isPt ? "Completar KYC" : "Completar KYC", systemImage: "arrow.up.right.square.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                        }
                    }

                    Button {
                        Task { await syncKyc() }
                    } label: {
                        HStack(spacing: 6) {
                            if isSyncingKyc { ProgressView().controlSize(.small) }
                            Text(isPt ? "Atualizar" : "Actualizar")
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.blueSolid)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(Theme.blueSolid.opacity(0.10), in: .rect(cornerRadius: 12))
                    }
                    .disabled(isSyncingKyc)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 22)
    }

    private func companyLinkCard(_ c: CollectorMeResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label(
                    isPt ? "2. Empresa vinculada" : "2. Empresa vinculada",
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
        .neoSurface(cornerRadius: 22)
    }

    private func collectionStatusCard(_ c: CollectorMeResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(
                isPt ? "Cobranças PIX" : "Cobros PIX",
                systemImage: c.permissions.canCollect ? "qrcode" : "lock.fill"
            )
            .font(.headline)
            .foregroundStyle(Theme.ink)

            if c.permissions.canCollect {
                Text(
                    isPt
                        ? "Sua conta está liberada! O gerador de PIX (QR de 1 hora + histórico de cobranças) será ativado na Fase 2."
                        : "¡Tu cuenta está habilitada! El generador de PIX (QR de 1 hora + historial de cobros) se activará en Fase 2."
                )
                .font(.footnote)
                .foregroundStyle(Theme.spruce)
            } else {
                Text(
                    isPt
                        ? "Conclua o KYC na Foxbit e aguarde a aprovação da empresa para gerar cobranças. Contas de arrecadador não podem transferir nem sacar."
                        : "Completa el KYC en Foxbit y espera la aprobación de la empresa para generar cobros. Las cuentas de recaudador no pueden transferir ni retirar."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 22)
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

    private func loadCollector() async {
        isLoading = true
        defer { isLoading = false }
        do {
            collector = try await app.api.collectorMe()
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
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
