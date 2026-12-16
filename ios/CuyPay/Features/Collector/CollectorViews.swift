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
    @State private var entityType: String = "individual" // "individual" (PF) | "company" (PJ)

    // Cuenta por correo (Gmail) + contraseña (como en web)
    @State private var email = ""
    @State private var password = ""
    @State private var phone = ""

    // Datos PF o Representante Legal (PJ)
    @State private var firstName = ""
    @State private var lastName = ""
    @State private var taxIdNumber = "" // CPF (11) o CNPJ (14)
    @State private var birthDate = "1995-01-01"

    // Datos exclusivos PJ (Empresa recaudadora)
    @State private var companyLegalName = ""
    @State private var companyTradeName = ""

    // Dirección residencial / sede (requisito Foxbit_Requisitos_KYC.pdf)
    @State private var zipCode = ""
    @State private var street = ""
    @State private var streetNumber = ""
    @State private var neighborhood = ""
    @State private var city = ""
    @State private var stateCode = ""

    @State private var isSubmitting = false
    @State private var errorMessage: String?

    private var isPt: Bool { language == "pt" }
    private var isCompany: Bool { entityType == "company" }

    private var requiredTaxDigits: Int {
        if country == "BR" { return isCompany ? 14 : 11 }
        return 6
    }

    private var canSubmit: Bool {
        let baseOk =
            !firstName.trimmingCharacters(in: .whitespaces).isEmpty
            && !lastName.trimmingCharacters(in: .whitespaces).isEmpty
            && email.contains("@")
            && taxIdNumber.filter(\.isASCIIDigit).count >= requiredTaxDigits
            && password.count >= 6
        if isCompany {
            return baseOk && companyLegalName.trimmingCharacters(in: .whitespaces).count >= 2
        }
        return baseOk
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    // Idioma ES / PT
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
                                ? "1) Escolha o país e se é Pessoa Física ou Empresa, 2) crie sua conta com e-mail e senha, 3) conclua a verificação Sumsub e o questionário de origem de fundos."
                                : "1) Elige el país del recaudo y si eres Persona o Empresa, 2) crea tu cuenta con correo electrónico y contraseña, 3) completa Sumsub y el cuestionario de origen de fondos."
                        )
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    }

                    // Paso 1: País del recaudo (antes de la verificación)
                    VStack(alignment: .leading, spacing: 8) {
                        Text(isPt ? "1. De qual país é a arrecadação?" : "1. ¿De qué país es el recaudo?")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.ink)
                        Picker("País", selection: $country) {
                            Text("🇧🇷 Brasil (PIX)").tag("BR")
                            Text("🇵🇪 Perú (Culqi)").tag("PE")
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: country) { _, newValue in
                            if newValue == "BR" { language = "pt" }
                            else if newValue == "PE" { language = "es" }
                        }
                    }

                    // Paso 2: Persona Natural (PF) o Empresa (PJ)
                    VStack(alignment: .leading, spacing: 8) {
                        Text(isPt ? "2. Tipo de arrecadador" : "2. Tipo de recaudador")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.ink)
                        Picker("Tipo", selection: $entityType) {
                            Text(isPt ? "Pessoa Física (PF)" : "Persona Natural (PF)").tag("individual")
                            Text(isPt ? "Empresa (PJ)" : "Empresa (PJ)").tag("company")
                        }
                        .pickerStyle(.segmented)
                    }

                    // Paso 3: Cuenta por correo electrónico + contraseña
                    VStack(alignment: .leading, spacing: 10) {
                        Text(isPt ? "3. Conta de acesso (e-mail)" : "3. Cuenta de acceso (correo electrónico)")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.ink)

                        fieldRow(isPt ? "E-mail" : "Correo electrónico", text: $email, keyboard: .emailAddress, autocap: .never)
                        SecureField(isPt ? "Criar senha (mín. 6 caracteres)" : "Crear contraseña (mín. 6 caracteres)", text: $password)
                            .padding(14)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
                        fieldRow(isPt ? "Telefone com DDD (opcional, ex. +5511...)" : "Teléfono con indicativo (opcional, ej. +55...)", text: $phone, keyboard: .phonePad, autocap: .never)
                    }

                    // Paso 4: Datos del titular (PF) o empresa (PJ)
                    VStack(alignment: .leading, spacing: 10) {
                        Text(
                            isCompany
                                ? (isPt ? "4. Dados da Empresa (PJ) e Representante" : "4. Datos de la Empresa (PJ) y Representante")
                                : (isPt ? "4. Dados Pessoais (PF)" : "4. Datos Personales (PF)")
                        )
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Theme.ink)

                        if isCompany {
                            fieldRow(isPt ? "Razão Social" : "Razón Social", text: $companyLegalName)
                            fieldRow(isPt ? "Nome Fantasia (opcional)" : "Nombre comercial (opcional)", text: $companyTradeName)
                        }

                        fieldRow(isCompany ? (isPt ? "Nome do representante legal" : "Nombre del representante") : (isPt ? "Nome" : "Nombre"), text: $firstName)
                        fieldRow(isCompany ? (isPt ? "Sobrenome do representante" : "Apellido del representante") : (isPt ? "Sobrenome" : "Apellido"), text: $lastName)
                        fieldRow(
                            country == "BR"
                                ? (isCompany ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)")
                                : (isPt ? "Documento / NIF" : "Documento / RUC"),
                            text: $taxIdNumber,
                            keyboard: .numberPad,
                            autocap: .never
                        )
                        fieldRow(
                            isCompany
                                ? (isPt ? "Data de constituição (AAAA-MM-DD)" : "Fecha de constitución (AAAA-MM-DD)")
                                : (isPt ? "Data de nascimento (AAAA-MM-DD)" : "Fecha de nacimiento (AAAA-MM-DD)"),
                            text: $birthDate,
                            autocap: .never
                        )
                    }

                    // Paso 5: Dirección completa (requisito Foxbit)
                    VStack(alignment: .leading, spacing: 10) {
                        Text(isPt ? "5. Endereço completo" : "5. Dirección completa")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.ink)
                        HStack(spacing: 10) {
                            fieldRow(isPt ? "CEP" : "Código postal", text: $zipCode, keyboard: .numberPad, autocap: .never)
                            fieldRow(isPt ? "Estado (ex. SP)" : "Estado / Depto", text: $stateCode, autocap: .characters)
                        }
                        fieldRow(isPt ? "Rua / Avenida" : "Calle / Avenida", text: $street)
                        HStack(spacing: 10) {
                            fieldRow(isPt ? "Número" : "Número", text: $streetNumber, autocap: .never)
                            fieldRow(isPt ? "Bairro" : "Barrio", text: $neighborhood)
                        }
                        fieldRow(isPt ? "Cidade" : "Ciudad", text: $city)
                    }

                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }

                    PrimaryButton(
                        title: LocalizedStringKey(isPt ? "Continuar para verificação Sumsub" : "Continuar a verificación Sumsub"),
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
            let cleanPhone = phone.trimmingCharacters(in: .whitespacesAndNewlines)
            let addr: CollectorAddressInput? =
                !zipCode.isEmpty && !street.isEmpty && !city.isEmpty
                    ? CollectorAddressInput(
                        zipCode: zipCode.filter(\.isASCIIDigit),
                        street: street.trimmingCharacters(in: .whitespacesAndNewlines),
                        number: streetNumber.isEmpty ? "S/N" : streetNumber.trimmingCharacters(in: .whitespacesAndNewlines),
                        complement: nil,
                        neighborhood: neighborhood.isEmpty ? "Centro" : neighborhood.trimmingCharacters(in: .whitespacesAndNewlines),
                        city: city.trimmingCharacters(in: .whitespacesAndNewlines),
                        state: stateCode.isEmpty ? "SP" : stateCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
                        country: country
                    )
                    : nil

            let request = RegisterCollectorRequest(
                phone: cleanPhone.hasPrefix("+") && cleanPhone.count >= 10 ? cleanPhone : nil,
                email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                firstName: firstName.trimmingCharacters(in: .whitespacesAndNewlines),
                lastName: lastName.trimmingCharacters(in: .whitespacesAndNewlines),
                password: password,
                country: country,
                entityType: entityType,
                language: language,
                taxIdNumber: taxIdNumber.filter(\.isASCIIDigit),
                birthDate: birthDate.trimmingCharacters(in: .whitespacesAndNewlines),
                nationality: country,
                companyLegalName: isCompany ? companyLegalName.trimmingCharacters(in: .whitespacesAndNewlines) : nil,
                companyTradeName: isCompany && !companyTradeName.isEmpty ? companyTradeName.trimmingCharacters(in: .whitespacesAndNewlines) : nil,
                address: addr,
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
                            if c.permissions.canCollect {
                                pixGeneratorCard(c)
                                collectorTotalsAndHistoryCard
                            }
                            kycCard(c)
                            companyLinkCard(c)
                            if !c.permissions.canCollect {
                                collectionStatusCard(c)
                            }
                        }
                    }
                    .padding(20)
                }
                .refreshable { await loadCollector() }
            }
            .navigationBarHidden(true)
            .task { await loadCollector() }
            .task(id: activeCollection?.id) {
                await pollActiveCollectionLoop()
            }
            .sheet(isPresented: $showQuestionnaireSheet) {
                if let c = collector {
                    SourceOfFundsSheet(
                        isCompany: c.entityType == "company",
                        isPt: isPt
                    ) { req in
                        let updated = try await app.api.submitCollectorQuestionnaire(req)
                        collector = updated
                    }
                }
            }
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
                Task { await app.openAccountSwitcher() }
            } label: {
                Image(systemName: "person.2.circle")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.blueSolid)
                    .padding(8)
                    .background(Theme.blueSolid.opacity(0.10), in: .circle)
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
                    isPt ? "1. Verificação Sumsub + Origem de Fundos" : "1. Verificación Sumsub + Origen de Fondos",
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

            if c.kycStatus == .approved && (c.questionnaireCompleted == true) {
                Text(
                    isPt
                        ? "Sua verificação e questionário foram aprovados e sincronizados com a Foxbit."
                        : "Tu verificación y cuestionario están aprobados y sincronizados por API con Foxbit."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)
            } else {
                Text(
                    isPt
                        ? "Conclua sua verificação de identidade no Sumsub e preencha o questionário de origem de fundos. Enviamos tudo automaticamente para a Foxbit via API."
                        : "Completa tu verificación en Sumsub y el cuestionario de origen de fondos. Neo envía tu información automáticamente por API a Foxbit."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)

                VStack(spacing: 10) {
                    Button {
                        Task { await startSumsubVerification() }
                    } label: {
                        HStack {
                            if isLaunchingSumsub { ProgressView().tint(.white).controlSize(.small) }
                            Label(
                                c.entityType == "company"
                                    ? (isPt ? "Verificar Empresa (Sumsub KYB)" : "Verificar Empresa (Sumsub KYB)")
                                    : (isPt ? "Verificar Identidade (Sumsub)" : "Verificar Identidad (Sumsub)"),
                                systemImage: "person.badge.shield.checkmark.fill"
                            )
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                    }
                    .disabled(isLaunchingSumsub)

                    Button {
                        showQuestionnaireSheet = true
                    } label: {
                        Label(
                            c.questionnaireCompleted == true
                                ? (isPt ? "Questionário enviado ✓ (Editar)" : "Cuestionario enviado ✓ (Editar)")
                                : (isPt ? "Preencher Origem de Fundos (Foxbit)" : "Completar Origen de Fondos (Foxbit)"),
                            systemImage: c.questionnaireCompleted == true ? "checkmark.circle.fill" : "doc.text.fill"
                        )
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(c.questionnaireCompleted == true ? Theme.spruce : Theme.blueSolid)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 11)
                        .background((c.questionnaireCompleted == true ? Theme.spruce : Theme.blueSolid).opacity(0.10), in: .rect(cornerRadius: 12))
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 22)
    }

    private func startSumsubVerification() async {
        isLaunchingSumsub = true
        errorMessage = nil
        defer { isLaunchingSumsub = false }
        do {
            let tok = try await app.api.collectorSumsubToken()
            let apiRef = app.api
            _ = try await KYCService.runFaceCheck(
                token: tok.token,
                refresh: {
                    let fresh = try await apiRef.collectorSumsubToken()
                    return fresh.token
                },
                simulate: app.environment.isMock
            )
            await loadCollector()
        } catch {
            errorMessage = error.userMessage
        }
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
        .neoSurface(cornerRadius: 22)
    }

    private var collectorTotalsAndHistoryCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(isPt ? "Resumo de cobranças" : "Resumen de cobros")
                .font(.headline)
                .foregroundStyle(Theme.ink)

            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(isPt ? "Hoje" : "Hoy")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(formatBrl(summary?.todayPaidMinor ?? 0))
                        .font(.headline.monospacedDigit())
                        .foregroundStyle(Theme.ink)
                    Text("\(summary?.todayPaidCount ?? 0) \(isPt ? "pagos" : "pagados")")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(Color.white.opacity(0.7), in: .rect(cornerRadius: 14))

                VStack(alignment: .leading, spacing: 4) {
                    Text(isPt ? "Total arrecadado" : "Total recaudado")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(formatBrl(summary?.totalPaidMinor ?? 0))
                        .font(.headline.monospacedDigit())
                        .foregroundStyle(Theme.spruce)
                    Text("\(summary?.totalPaidCount ?? 0) \(isPt ? "pagos" : "pagados")")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(12)
                .background(Theme.spruce.opacity(0.08), in: .rect(cornerRadius: 14))
            }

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
                        .background(Color.white.opacity(0.65), in: .rect(cornerRadius: 12))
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
        .neoSurface(cornerRadius: 22)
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
        .neoSurface(cornerRadius: 22)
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

    private func loadCollector() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let me = try await app.api.collectorMe()
            collector = me
            if me.permissions.canCollect {
                let res = try await app.api.collectorCollections()
                summary = res.summary
                collections = res.collections
                if activeCollection == nil, let pending = res.collections.first(where: { $0.status == "pending" }) {
                    activeCollection = pending
                }
            }
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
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
            if ticks > 0 && ticks % 4 == 0 {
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
