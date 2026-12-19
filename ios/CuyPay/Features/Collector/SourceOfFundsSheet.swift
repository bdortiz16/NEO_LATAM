import SwiftUI

/// Cuestionario de Origen de Fondos y Cumplimiento (PLD).
/// Reutilizable para Recaudadores (PF / PJ, en Español o Portugués) y Empresas Colombianas.
struct SourceOfFundsSheet: View {
    @Environment(\.dismiss) private var dismiss

    let isCompany: Bool
    let isPt: Bool
    /// Sumsub no entregó el CPF/CNPJ: se pide aquí para poder crear la cuenta de cobro.
    var needsTaxId: Bool = false
    /// Muestra la declaración de misma titularidad PIX (requerida solo cuando opera con Foxbit en Brasil).
    var isBrazil: Bool = true
    /// Símbolo de moneda para los rangos sugeridos (`R$`, `S/`, `COP`).
    var currencySymbol: String? = nil
    let onSubmit: (SourceOfFundsRequest) async throws -> Void

    private enum Field: Hashable {
        case taxId
        case occupation
        case income
        case sourceOfFunds
        case operationsDescription
        case ownerFullName
        case ownerTaxId
        case ownerPercent
        case ownerRole
        case usPersonNumber
    }

    @FocusState private var focusedField: Field?

    @State private var occupationOrActivity: String
    @State private var monthlyIncomeOrRevenueRange: String
    @State private var sourceOfFunds: String
    @State private var operationsDescription: String
    @State private var isPep: Bool
    @State private var isUsPerson: Bool
    @State private var usPersonNumber = ""
    @State private var sameTitularConfirmed: Bool
    @State private var taxIdNumber = ""
    @State private var birthDateValue: Date
    @State private var addressLine: String

    // Beneficiario final (>= 25% capital) para Personas Jurídicas
    @State private var ownerFullName = ""
    @State private var ownerTaxId = ""
    @State private var ownerBirthDateValue: Date
    @State private var ownerPercent = "100"
    @State private var ownerRole: String

    @State private var isSubmitting = false
    @State private var errorMessage: String?

    init(
        isCompany: Bool,
        isPt: Bool,
        needsTaxId: Bool = false,
        isBrazil: Bool = true,
        currencySymbol: String? = nil,
        initialOccupation: String = "",
        initialSourceOfFunds: String = "",
        initialMonthlyIncomeRange: String = "",
        initialOperationsDescription: String = "",
        initialBirthDate: String = "",
        initialAddressLine: String = "",
        initialIsPep: Bool = false,
        initialIsUsPerson: Bool = false,
        onSubmit: @escaping (SourceOfFundsRequest) async throws -> Void
    ) {
        self.isCompany = isCompany
        self.isPt = isPt
        self.needsTaxId = needsTaxId
        self.isBrazil = isBrazil
        self.currencySymbol = currencySymbol
        self.onSubmit = onSubmit
        _occupationOrActivity = State(initialValue: initialOccupation)
        _sourceOfFunds = State(initialValue: initialSourceOfFunds)
        _monthlyIncomeOrRevenueRange = State(initialValue: initialMonthlyIncomeRange)
        _operationsDescription = State(initialValue: initialOperationsDescription)
        _birthDateValue = State(initialValue: Self.parseIsoDate(initialBirthDate) ?? Self.defaultDate(year: isCompany ? 2020 : 1995))
        _ownerBirthDateValue = State(initialValue: Self.defaultDate(year: 1990))
        _ownerRole = State(initialValue: isPt ? "Administrador / Sócio" : "Administrador / Socio")
        _addressLine = State(initialValue: initialAddressLine)
        _isPep = State(initialValue: initialIsPep)
        _isUsPerson = State(initialValue: initialIsUsPerson)
        _sameTitularConfirmed = State(initialValue: !isBrazil)
    }

    // MARK: - Helpers de fecha y opciones rápidas

    private static func defaultDate(year: Int) -> Date {
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.year = year
        comps.month = 1
        comps.day = 1
        return comps.date ?? Date()
    }

    private static func parseIsoDate(_ raw: String) -> Date? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else { return nil }
        let parts = s.split(separator: "-")
        guard parts.count == 3,
              let year = Int(parts[0]),
              let month = Int(parts[1]),
              let day = Int(parts[2]),
              (1900...2100).contains(year),
              (1...12).contains(month),
              (1...31).contains(day) else { return nil }
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.year = year
        comps.month = month
        comps.day = day
        return comps.isValidDate ? comps.date : nil
    }

    private static func formatIsoDate(_ date: Date) -> String {
        let cal = Calendar(identifier: .gregorian)
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        let y = comps.year ?? 1990
        let m = comps.month ?? 1
        let d = comps.day ?? 1
        return String(format: "%04d-%02d-%02d", y, m, d)
    }

    private var resolvedCurrency: String {
        if let currencySymbol, !currencySymbol.isEmpty { return currencySymbol }
        return (isBrazil || isPt) ? "R$" : "COP"
    }

    private var incomePresets: [String] {
        switch resolvedCurrency {
        case "R$":
            if isCompany {
                return isPt
                    ? ["Até R$ 20.000", "R$ 20.000 – R$ 80.000", "R$ 80.000 – R$ 250.000", "Mais de R$ 250.000"]
                    : ["Hasta R$ 20.000", "R$ 20.000 – R$ 80.000", "R$ 80.000 – R$ 250.000", "Más de R$ 250.000"]
            }
            return isPt
                ? ["Até R$ 5.000", "R$ 5.000 – R$ 15.000", "R$ 15.000 – R$ 30.000", "Mais de R$ 30.000"]
                : ["Hasta R$ 5.000", "R$ 5.000 – R$ 15.000", "R$ 15.000 – R$ 30.000", "Más de R$ 30.000"]
        case "S/":
            return isCompany
                ? ["Hasta S/ 20.000", "S/ 20.000 – S/ 80.000", "S/ 80.000 – S/ 250.000", "Más de S/ 250.000"]
                : ["Hasta S/ 3.000", "S/ 3.000 – S/ 10.000", "S/ 10.000 – S/ 25.000", "Más de S/ 25.000"]
        default:
            return isCompany
                ? ["Hasta $20M COP", "$20M – $80M COP", "$80M – $250M COP", "Más de $250M COP"]
                : ["Hasta $5M COP", "$5M – $15M COP", "$15M – $30M COP", "Más de $30M COP"]
        }
    }

    private var sourcePresets: [String] {
        if isPt {
            return isCompany
                ? ["Vendas / Comércio", "Prestação de serviços", "Comércio digital", "Investimentos / Capital"]
                : ["Salário / Honorários", "Comércio / Vendas", "Serviços digitais", "Poupança / Investimentos"]
        }
        return isCompany
            ? ["Ventas / Comercio", "Prestación de servicios", "Comercio digital", "Inversiones / Capital"]
            : ["Salario / Honorarios", "Comercio / Ventas", "Servicios digitales", "Ahorros / Inversiones"]
    }

    private var requiredTaxDigits: Int { isCompany ? 14 : 11 }
    private var cleanTaxDigits: String { taxIdNumber.filter(\.isASCIIDigit) }

    private var taxIdOk: Bool {
        guard needsTaxId else { return true }
        return cleanTaxDigits.count == requiredTaxDigits
    }

    private var missingHint: String? {
        if needsTaxId && !taxIdOk {
            return isPt
                ? "Informe um \(isCompany ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)") válido."
                : "Ingresa un \(isCompany ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)") válido."
        }
        if occupationOrActivity.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 {
            return isPt
                ? "Informe sua \(isCompany ? "atividade comercial" : "profissão ou atividade")."
                : "Indica tu \(isCompany ? "actividad comercial" : "profesión o actividad económica")."
        }
        if monthlyIncomeOrRevenueRange.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 {
            return isPt
                ? "Selecione ou digite sua \(isCompany ? "faturamento mensal" : "renda mensal")."
                : "Selecciona o escribe tu \(isCompany ? "facturación mensual" : "ingreso mensual")."
        }
        if sourceOfFunds.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 {
            return isPt
                ? "Selecione ou informe a origem principal dos recursos."
                : "Selecciona o indica el origen principal de los fondos."
        }
        if isCompany {
            let percentVal = Double(ownerPercent.replacingOccurrences(of: ",", with: ".")) ?? 0
            if ownerFullName.trimmingCharacters(in: .whitespacesAndNewlines).count < 3 {
                return isPt ? "Informe o nome completo do sócio/administrador." : "Ingresa el nombre completo del socio o administrador."
            }
            if ownerTaxId.trimmingCharacters(in: .whitespacesAndNewlines).count < 5 {
                return isPt ? "Informe o documento do sócio/administrador." : "Ingresa el documento del socio o administrador."
            }
            if ownerRole.trimmingCharacters(in: .whitespacesAndNewlines).count < 2 {
                return isPt ? "Informe o cargo do beneficiário final." : "Indica el cargo del beneficiario final."
            }
            if percentVal < 1 || percentVal > 100 {
                return isPt ? "O percentual de participação deve estar entre 1% e 100%." : "El porcentaje de participación debe estar entre 1% y 100%."
            }
        }
        if isBrazil && !sameTitularConfirmed {
            return isPt
                ? "Confirme a declaração de mesma titularidade PIX para continuar."
                : "Confirma la declaración de misma titularidad PIX para continuar."
        }
        return nil
    }

    private var canSubmit: Bool { missingHint == nil }

    // MARK: - Vista principal

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()

                ScrollView {
                    VStack(spacing: 16) {
                        headerBanner

                        if needsTaxId {
                            taxIdentificationCard
                        }

                        activityAndFundsCard

                        if isCompany {
                            beneficialOwnerCard
                        }

                        declarationsCard

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        submitFooter
                    }
                    .padding(.horizontal, 18)
                    .padding(.top, 10)
                    .padding(.bottom, 28)
                }
                .scrollDismissesKeyboard(.interactively)
            }
            .navigationTitle(isPt ? "Origem de Fundos" : "Origen de Fondos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isPt ? "Cancelar" : "Cancelar") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isPt ? "Enviar" : "Enviar") {
                        focusedField = nil
                        Task { await submit() }
                    }
                    .fontWeight(.semibold)
                    .disabled(!canSubmit || isSubmitting)
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button(isPt ? "Concluir" : "Listo") {
                        focusedField = nil
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }

    // MARK: - Secciones

    private var headerBanner: some View {
        HStack(spacing: 14) {
            Image(systemName: "checkmark.shield.fill")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 46, height: 46)
                .background(Theme.blueSolid, in: .rect(cornerRadius: 14))

            VStack(alignment: .leading, spacing: 3) {
                Text(isPt ? "Declaração regulatória (PLD)" : "Declaración regulatoria (PLD)")
                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Text(
                    isPt
                        ? "Preencha uma única vez para validar a origem dos seus recursos com segurança."
                        : "Complétalo una sola vez para validar el origen de tus fondos de forma segura."
                )
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .neoSurface(cornerRadius: 20)
    }

    private var taxIdentificationCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeader(
                icon: "person.text.rectangle.fill",
                title: isPt ? "Identificação fiscal" : "Identificación fiscal"
            )

            labeledField(
                label: isCompany ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)",
                trailingBadge: "\(cleanTaxDigits.count)/\(requiredTaxDigits)",
                isFocused: focusedField == .taxId
            ) {
                TextField(isCompany ? "00000000000191" : "00000000000", text: $taxIdNumber)
                    .keyboardType(.numberPad)
                    .autocorrectionDisabled()
                    .focused($focusedField, equals: .taxId)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(
                    isCompany
                        ? (isPt ? "Data de constituição" : "Fecha de constitución")
                        : (isPt ? "Data de nascimento" : "Fecha de nacimiento")
                )
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)

                HStack {
                    Image(systemName: "calendar")
                        .foregroundStyle(Theme.blueSolid)
                    DatePicker(
                        "",
                        selection: $birthDateValue,
                        in: ...Date(),
                        displayedComponents: .date
                    )
                    .labelsHidden()
                    .datePickerStyle(.compact)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Theme.ink.opacity(0.045), in: .rect(cornerRadius: 12))
            }
        }
        .padding(16)
        .neoSurface(cornerRadius: 20)
    }

    private var activityAndFundsCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            sectionHeader(
                icon: "briefcase.fill",
                title: isPt ? "Atividade e Origem dos Recursos" : "Actividad y Origen de Fondos"
            )

            // 1. Profesión o actividad económica
            labeledField(
                label: isCompany
                    ? (isPt ? "Ramo de atividade / natureza do negócio" : "Ramo de actividad / naturaleza del negocio")
                    : (isPt ? "Profissão ou atividade econômica" : "Profesión o actividad económica"),
                isFocused: focusedField == .occupation
            ) {
                TextField(
                    isCompany
                        ? (isPt ? "Ex. Tecnologia, Comércio varejista" : "Ej. Tecnología, Comercio al por mayor")
                        : (isPt ? "Ex. Engenharia, Comércio, Consultoria" : "Ej. Ingeniería, Comercio, Consultoría"),
                    text: $occupationOrActivity
                )
                .textInputAutocapitalization(.sentences)
                .submitLabel(.next)
                .focused($focusedField, equals: .occupation)
                .onSubmit { focusedField = .income }
            }

            // 2. Ingreso / facturación mensual estimada + chips rápidos
            VStack(alignment: .leading, spacing: 8) {
                labeledField(
                    label: isCompany
                        ? (isPt ? "Faturamento mensal estimado (\(resolvedCurrency))" : "Facturación mensual estimada (\(resolvedCurrency))")
                        : (isPt ? "Renda mensal estimada (\(resolvedCurrency))" : "Ingreso mensual estimado (\(resolvedCurrency))"),
                    isFocused: focusedField == .income
                ) {
                    TextField(
                        isPt ? "Ex. R$ 15.000 – R$ 30.000" : "Ej. \(incomePresets.dropFirst().first ?? "R$ 15.000")",
                        text: $monthlyIncomeOrRevenueRange
                    )
                    .submitLabel(.next)
                    .focused($focusedField, equals: .income)
                    .onSubmit { focusedField = .sourceOfFunds }
                }

                chipGrid(options: incomePresets, selected: monthlyIncomeOrRevenueRange) { choice in
                    monthlyIncomeOrRevenueRange = choice
                    focusedField = nil
                }
            }

            // 3. Origen principal de los fondos + chips rápidos
            VStack(alignment: .leading, spacing: 8) {
                labeledField(
                    label: isPt ? "Origem principal dos recursos" : "Origen principal de los fondos",
                    isFocused: focusedField == .sourceOfFunds
                ) {
                    TextField(
                        isPt ? "Ex. Vendas, Serviços digitais, Salário" : "Ej. Comercio, Servicios digitales, Salario",
                        text: $sourceOfFunds
                    )
                    .textInputAutocapitalization(.sentences)
                    .submitLabel(.next)
                    .focused($focusedField, equals: .sourceOfFunds)
                    .onSubmit { focusedField = .operationsDescription }
                }

                chipGrid(options: sourcePresets, selected: sourceOfFunds) { choice in
                    sourceOfFunds = choice
                    focusedField = nil
                }
            }

            // 4. Descripción de operaciones (opcional)
            labeledField(
                label: isPt ? "Descrição breve das operações (opcional)" : "Descripción breve de las operaciones (opcional)",
                isFocused: focusedField == .operationsDescription
            ) {
                TextField(
                    isPt
                        ? "Ex. Recebimento de vendas digitais e serviços"
                        : "Ej. Cobro de ventas digitales y servicios comerciales",
                    text: $operationsDescription,
                    axis: .vertical
                )
                .lineLimit(2...4)
                .textInputAutocapitalization(.sentences)
                .focused($focusedField, equals: .operationsDescription)
            }

            if !addressLine.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "mappin.and.ellipse")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.blueSolid)
                        .padding(.top, 2)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isPt ? "Endereço cadastrado" : "Dirección registrada")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text(verbatim: addressLine)
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .padding(12)
                .background(Theme.blueSolid.opacity(0.06), in: .rect(cornerRadius: 12))
            }
        }
        .padding(16)
        .neoSurface(cornerRadius: 20)
    }

    private var beneficialOwnerCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeader(
                icon: "person.2.badge.key.fill",
                title: isPt ? "Beneficiário Final (≥ 25% do capital)" : "Beneficiario Final (≥ 25% del capital)"
            )

            labeledField(
                label: isPt ? "Nome completo do sócio / administrador" : "Nombre completo del socio / administrador",
                isFocused: focusedField == .ownerFullName
            ) {
                TextField(
                    isPt ? "Nome e sobrenome" : "Nombre y apellidos",
                    text: $ownerFullName
                )
                .textInputAutocapitalization(.words)
                .submitLabel(.next)
                .focused($focusedField, equals: .ownerFullName)
                .onSubmit { focusedField = .ownerTaxId }
            }

            labeledField(
                label: isPt ? "CPF ou documento de identidade" : "Cédula / CPF / Pasaporte",
                isFocused: focusedField == .ownerTaxId
            ) {
                TextField(isPt ? "Número do documento" : "Número de documento", text: $ownerTaxId)
                    .autocorrectionDisabled()
                    .submitLabel(.next)
                    .focused($focusedField, equals: .ownerTaxId)
                    .onSubmit { focusedField = .ownerPercent }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(isPt ? "Data de nascimento do beneficiário" : "Fecha de nacimiento del beneficiario")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)

                HStack {
                    Image(systemName: "calendar")
                        .foregroundStyle(Theme.blueSolid)
                    DatePicker(
                        "",
                        selection: $ownerBirthDateValue,
                        in: ...Date(),
                        displayedComponents: .date
                    )
                    .labelsHidden()
                    .datePickerStyle(.compact)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Theme.ink.opacity(0.045), in: .rect(cornerRadius: 12))
            }

            HStack(spacing: 12) {
                labeledField(
                    label: isPt ? "Participação (%)" : "Participación (%)",
                    isFocused: focusedField == .ownerPercent
                ) {
                    TextField("100", text: $ownerPercent)
                        .keyboardType(.decimalPad)
                        .focused($focusedField, equals: .ownerPercent)
                }
                .frame(maxWidth: 130)

                labeledField(
                    label: isPt ? "Cargo exercido" : "Cargo ejercido",
                    isFocused: focusedField == .ownerRole
                ) {
                    TextField(isPt ? "Sócio / Diretor" : "Socio / Representante", text: $ownerRole)
                        .textInputAutocapitalization(.sentences)
                        .focused($focusedField, equals: .ownerRole)
                }
            }
        }
        .padding(16)
        .neoSurface(cornerRadius: 20)
    }

    private var declarationsCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            sectionHeader(
                icon: "doc.plaintext.fill",
                title: isPt ? "Declarações obrigatórias (PLD)" : "Declaraciones obligatorias (PLD)"
            )

            toggleRow(
                title: isPt ? "Sou Pessoa Exposta Politicamente (PEP)" : "Soy Persona Expuesta Políticamente (PEP)",
                subtitle: isPt
                    ? "Exerce ou exerceu cargo público relevante nos últimos 5 anos."
                    : "Ejerce o ha ejercido un cargo público relevante o es familiar directo.",
                isOn: $isPep
            )

            Divider()

            toggleRow(
                title: isPt ? "Sou US Person (residente fiscal nos EUA)" : "Soy US Person (residente fiscal en EE.UU.)",
                subtitle: isPt
                    ? "Cidadania, residência ou obrigação tributária nos Estados Unidos."
                    : "Ciudadanía, residencia o declaración tributaria en Estados Unidos.",
                isOn: $isUsPerson
            )

            if isUsPerson {
                labeledField(
                    label: "SSN / TIN (US Person)",
                    isFocused: focusedField == .usPersonNumber
                ) {
                    TextField("XXX-XX-XXXX", text: $usPersonNumber)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .usPersonNumber)
                }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }

            if isBrazil {
                Divider()
                toggleRow(
                    title: isPt ? "Mesma titularidade bancária (PIX)" : "Misma titularidad bancaria (PIX)",
                    subtitle: isPt
                        ? "Confirmo que os depósitos PIX sairão apenas de conta bancária com o mesmo CPF/CNPJ."
                        : "Confirmo que los pagos PIX provienen únicamente de una cuenta bancaria del mismo CPF/CNPJ.",
                    isOn: $sameTitularConfirmed
                )
            }
        }
        .padding(16)
        .neoSurface(cornerRadius: 20)
        .animation(.smooth(duration: 0.2), value: isUsPerson)
    }

    private var submitFooter: some View {
        VStack(spacing: 10) {
            if let missingHint {
                HStack(spacing: 6) {
                    Image(systemName: "info.circle.fill")
                        .font(.caption)
                    Text(missingHint)
                        .font(.caption.weight(.medium))
                }
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
            }

            PrimaryButton(
                title: LocalizedStringKey(isPt ? "Salvar e enviar" : "Guardar y enviar"),
                systemImage: "checkmark.circle.fill",
                isLoading: isSubmitting,
                isEnabled: canSubmit
            ) {
                focusedField = nil
                Task { await submit() }
            }
        }
        .padding(.top, 4)
    }

    // MARK: - Componentes auxiliares

    private func sectionHeader(icon: String, title: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: icon)
                .font(.subheadline.weight(.bold))
                .foregroundStyle(Theme.blueSolid)
            Text(title)
                .font(Theme.font(15, weight: .bold, relativeTo: .headline))
                .foregroundStyle(Theme.ink)
            Spacer(minLength: 0)
        }
    }

    private func labeledField<Content: View>(
        label: String,
        trailingBadge: String? = nil,
        isFocused: Bool,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(label)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(isFocused ? Theme.blueSolid : .secondary)
                Spacer(minLength: 4)
                if let trailingBadge {
                    Text(verbatim: trailingBadge)
                        .font(.caption2.weight(.bold).monospacedDigit())
                        .foregroundStyle(Theme.blueSolid)
                }
            }

            content()
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 12)
                .padding(.vertical, 11)
                .background(Theme.ink.opacity(0.045), in: .rect(cornerRadius: 12))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(isFocused ? Theme.blueSolid : Theme.ink.opacity(0.08), lineWidth: isFocused ? 1.5 : 1)
                )
        }
    }

    private func chipGrid(options: [String], selected: String, onSelect: @escaping (String) -> Void) -> some View {
        let trimmedSelected = selected.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return LazyVGrid(
            columns: [GridItem(.adaptive(minimum: 135), spacing: 8)],
            alignment: .leading,
            spacing: 8
        ) {
            ForEach(options, id: \.self) { option in
                let isSelected = trimmedSelected == option.lowercased()
                Button {
                    onSelect(option)
                } label: {
                    Text(option)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(isSelected ? .white : Theme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(
                            isSelected ? Theme.blueSolid : Theme.blueSolid.opacity(0.08),
                            in: .capsule
                        )
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func toggleRow(title: String, subtitle: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.ink)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.trailing, 8)
        }
        .tint(Theme.blueSolid)
    }

    // MARK: - Envío

    private func submit() async {
        guard !isSubmitting, canSubmit else { return }

        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }

        let formattedBirthDate = Self.formatIsoDate(birthDateValue)
        let formattedOwnerBirthDate = Self.formatIsoDate(ownerBirthDateValue)

        let owners: [BeneficialOwnerInput]? = isCompany
            ? [
                BeneficialOwnerInput(
                    fullName: ownerFullName.trimmingCharacters(in: .whitespacesAndNewlines),
                    taxIdNumber: ownerTaxId.trimmingCharacters(in: .whitespacesAndNewlines),
                    birthDate: formattedOwnerBirthDate,
                    ownershipPercent: Double(ownerPercent.replacingOccurrences(of: ",", with: ".")) ?? 100,
                    role: ownerRole.trimmingCharacters(in: .whitespacesAndNewlines),
                    isPep: isPep,
                    isUsPerson: isUsPerson
                )
            ]
            : nil

        let cleanDesc = operationsDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanUsNumber = usPersonNumber.trimmingCharacters(in: .whitespacesAndNewlines)

        let req = SourceOfFundsRequest(
            occupationOrActivity: occupationOrActivity.trimmingCharacters(in: .whitespacesAndNewlines),
            monthlyIncomeOrRevenueRange: monthlyIncomeOrRevenueRange.trimmingCharacters(in: .whitespacesAndNewlines),
            sourceOfFunds: sourceOfFunds.trimmingCharacters(in: .whitespacesAndNewlines),
            operationsDescription: cleanDesc.isEmpty ? nil : cleanDesc,
            isPep: isPep,
            isUsPerson: isUsPerson,
            usPersonNumber: isUsPerson && !cleanUsNumber.isEmpty ? cleanUsNumber : nil,
            sameTitularConfirmed: sameTitularConfirmed || !isBrazil,
            beneficialOwners: owners,
            taxIdNumber: needsTaxId ? cleanTaxDigits : nil,
            birthDate: needsTaxId ? formattedBirthDate : nil
        )

        do {
            try await onSubmit(req)
            dismiss()
        } catch {
            errorMessage = error.userMessage
        }
    }
}
