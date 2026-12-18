import SwiftUI

/// Cuestionario de Origen de Fondos y Cumplimiento (alineado a Foxbit_Requisitos_KYC.pdf).
/// Reutilizable para Recaudadores (PF / PJ, en Español o Portugués) y Empresas Colombianas.
struct SourceOfFundsSheet: View {
    @Environment(\.dismiss) private var dismiss

    let isCompany: Bool
    let isPt: Bool
    /// Sumsub no entregó el CPF/CNPJ: se pide aquí para poder crear la cuenta de cobro en Foxbit.
    var needsTaxId: Bool = false
    var isBrazil: Bool = true
    let onSubmit: (SourceOfFundsRequest) async throws -> Void

    @State private var occupationOrActivity: String
    @State private var monthlyIncomeOrRevenueRange: String
    @State private var sourceOfFunds: String
    @State private var operationsDescription = ""
    @State private var isPep: Bool
    @State private var isUsPerson: Bool
    @State private var usPersonNumber = ""
    @State private var sameTitularConfirmed: Bool
    @State private var taxIdNumber = ""
    @State private var birthDate: String
    @State private var addressLine: String

    // Beneficiario final (>= 25% capital) para Personas Jurídicas
    @State private var ownerFullName = ""
    @State private var ownerTaxId = ""
    @State private var ownerBirthDate = "1990-01-01"
    @State private var ownerPercent = "100"
    @State private var ownerRole = "Administrador / Socio"

    @State private var isSubmitting = false
    @State private var errorMessage: String?

    init(
        isCompany: Bool,
        isPt: Bool,
        needsTaxId: Bool = false,
        isBrazil: Bool = true,
        initialOccupation: String = "",
        initialSourceOfFunds: String = "",
        initialMonthlyIncomeRange: String = "",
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
        self.onSubmit = onSubmit
        _occupationOrActivity = State(initialValue: initialOccupation)
        _sourceOfFunds = State(initialValue: initialSourceOfFunds)
        _monthlyIncomeOrRevenueRange = State(initialValue: initialMonthlyIncomeRange)
        _birthDate = State(initialValue: initialBirthDate)
        _addressLine = State(initialValue: initialAddressLine)
        _isPep = State(initialValue: initialIsPep)
        _isUsPerson = State(initialValue: initialIsUsPerson)
        _sameTitularConfirmed = State(initialValue: !isBrazil)
    }

    private var requiredTaxDigits: Int { isCompany ? 14 : 11 }

    private static func isValidIsoDate(_ raw: String) -> Bool {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else {
            return false
        }
        let parts = s.split(separator: "-")
        guard parts.count == 3,
              let year = Int(parts[0]),
              let month = Int(parts[1]),
              let day = Int(parts[2]),
              (1900...2100).contains(year),
              (1...12).contains(month),
              (1...31).contains(day) else {
            return false
        }
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.year = year
        comps.month = month
        comps.day = day
        return comps.isValidDate
    }

    private var birthDateTrimmed: String {
        birthDate.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var ownerBirthDateTrimmed: String {
        ownerBirthDate.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var birthDateInvalid: Bool {
        !birthDateTrimmed.isEmpty && !Self.isValidIsoDate(birthDateTrimmed)
    }

    private var ownerBirthDateInvalid: Bool {
        !ownerBirthDateTrimmed.isEmpty && !Self.isValidIsoDate(ownerBirthDateTrimmed)
    }

    private var taxIdOk: Bool {
        guard needsTaxId else { return true }
        return taxIdNumber.filter(\.isASCIIDigit).count == requiredTaxDigits
            && Self.isValidIsoDate(birthDateTrimmed)
    }

    private var canSubmit: Bool {
        let baseOk =
            occupationOrActivity.trimmingCharacters(in: .whitespaces).count >= 2
            && monthlyIncomeOrRevenueRange.trimmingCharacters(in: .whitespaces).count >= 2
            && sourceOfFunds.trimmingCharacters(in: .whitespaces).count >= 2
            && (sameTitularConfirmed || !isBrazil)
            && taxIdOk
        if !isCompany { return baseOk }
        let percentVal = Double(ownerPercent.replacingOccurrences(of: ",", with: ".")) ?? 0
        return baseOk
            && ownerFullName.trimmingCharacters(in: .whitespaces).count >= 3
            && ownerTaxId.trimmingCharacters(in: .whitespaces).count >= 5
            && Self.isValidIsoDate(ownerBirthDateTrimmed)
            && ownerRole.trimmingCharacters(in: .whitespaces).count >= 2
            && percentVal >= 1
            && percentVal <= 100
    }

    var body: some View {
        NavigationStack {
            Form {
                if needsTaxId {
                    Section {
                        TextField(isCompany ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)", text: $taxIdNumber)
                            .keyboardType(.numberPad)
                            .autocorrectionDisabled()
                        TextField(
                            isCompany
                                ? (isPt ? "Data de constituição · AAAA-MM-DD (ex. 2018-05-15)" : "Fecha de constitución · AAAA-MM-DD (ej. 1990-05-15)")
                                : (isPt ? "Data de nascimento · AAAA-MM-DD (ex. 1990-05-15)" : "Fecha de nacimiento · AAAA-MM-DD (ej. 1990-05-15)"),
                            text: $birthDate
                        )
                        .keyboardType(.numbersAndPunctuation)
                        .autocorrectionDisabled()
                        if birthDateInvalid {
                            Text(isPt ? "Formato inválido. Use AAAA-MM-DD (ex. 1990-05-15)." : "Formato inválido. Usa AAAA-MM-DD (ej. 1990-05-15).")
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                    } header: {
                        Text(isPt ? "Identificação fiscal" : "Identificación fiscal")
                    } footer: {
                        Text(isPt ? "Formato de data: AAAA-MM-DD (ex. 1990-05-15)." : "Formato de fecha: AAAA-MM-DD (ej. 1990-05-15).")
                    }
                }

                Section(isPt ? "Atividade e Origem dos Recursos" : "Actividad y Origen de Fondos") {
                    TextField(
                        isCompany
                            ? (isPt ? "Ramo de atividade / natureza do negócio" : "Ramo de actividad / naturaleza del negocio")
                            : (isPt ? "Profissão ou atividade econômica" : "Profesión o actividad económica"),
                        text: $occupationOrActivity
                    )
                    TextField(
                        isCompany
                            ? (isPt ? "Faturamento mensal estimado (ex. R$ 50.000)" : "Facturación mensual estimada")
                            : (isPt ? "Renda mensal estimada (ex. R$ 8.000)" : "Ingreso mensual estimado"),
                        text: $monthlyIncomeOrRevenueRange
                    )
                    TextField(
                        isPt ? "Origem dos recursos (ex. serviços, comércio)" : "Origen de los fondos (ej. comercio, servicios)",
                        text: $sourceOfFunds
                    )
                    TextField(
                        isPt ? "Descrição das operações (opcional)" : "Descripción de las operaciones (opcional)",
                        text: $operationsDescription
                    )
                    if !addressLine.trimmingCharacters(in: .whitespaces).isEmpty {
                        HStack(alignment: .firstTextBaseline) {
                            Text(isPt ? "Endereço cadastrado" : "Dirección registrada")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Text(verbatim: addressLine)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.trailing)
                        }
                    }
                }

                if isCompany {
                    Section {
                        TextField(isPt ? "Nome completo do sócio/administrador" : "Nombre completo del socio/administrador", text: $ownerFullName)
                        TextField(isPt ? "CPF ou documento" : "CPF / Cédula / Pasaporte", text: $ownerTaxId)
                            .autocorrectionDisabled()
                        TextField(
                            isPt ? "Data de nascimento · AAAA-MM-DD (ex. 1990-05-15)" : "Fecha de nacimiento · AAAA-MM-DD (ej. 1990-05-15)",
                            text: $ownerBirthDate
                        )
                        .keyboardType(.numbersAndPunctuation)
                        .autocorrectionDisabled()
                        if ownerBirthDateInvalid {
                            Text(isPt ? "Formato inválido. Use AAAA-MM-DD (ex. 1990-05-15)." : "Formato inválido. Usa AAAA-MM-DD (ej. 1990-05-15).")
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        TextField(isPt ? "Percentual de participação (%)" : "Porcentaje de participación (%)", text: $ownerPercent)
                            .keyboardType(.numberPad)
                        TextField(isPt ? "Cargo exercido" : "Cargo ejercido", text: $ownerRole)
                    } header: {
                        Text(isPt ? "Beneficiário Final (≥ 25% do capital)" : "Beneficiario Final (≥ 25% del capital)")
                    } footer: {
                        Text(isPt ? "Formato de data: AAAA-MM-DD (ex. 1990-05-15)." : "Formato de fecha: AAAA-MM-DD (ej. 1990-05-15).")
                    }
                }

                Section(
                    isBrazil
                        ? (isPt ? "Declarações obrigatórias (PLD)" : "Declaraciones obligatorias (PLD)")
                        : (isPt ? "Declarações obrigatórias (PLD)" : "Declaraciones obligatorias (Cumplimiento / PLD)")
                ) {
                    Toggle(
                        isPt ? "Sou Pessoa Exposta Politicamente (PEP)" : "Soy Persona Expuesta Políticamente (PEP)",
                        isOn: $isPep
                    )
                    Toggle(
                        isPt ? "Sou US Person (residente fiscal nos EUA)" : "Soy US Person (residente fiscal en EE.UU.)",
                        isOn: $isUsPerson
                    )
                    if isUsPerson {
                        TextField("SSN / TIN (US Person)", text: $usPersonNumber)
                            .autocorrectionDisabled()
                    }
                    if isBrazil {
                        Toggle(
                            isPt
                                ? "Confirmo que os depósitos PIX sairão apenas de conta bancária de mesma titularidade (mesmo CPF/CNPJ)."
                                : "Confirmo que los pagos PIX saldrán únicamente desde una cuenta bancaria de la misma titularidad (mismo CPF/CNPJ).",
                            isOn: $sameTitularConfirmed
                        )
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle(isPt ? "Origem de Fundos" : "Origen de Fondos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(isPt ? "Cancelar" : "Cancelar") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isPt ? "Enviar" : "Enviar") {
                        Task { await submit() }
                    }
                    .disabled(!canSubmit || isSubmitting)
                }
            }
        }
    }

    private func submit() async {
        guard !isSubmitting else { return }
        if needsTaxId && !Self.isValidIsoDate(birthDateTrimmed) {
            errorMessage = isPt
                ? "Informe uma data válida no formato AAAA-MM-DD (ex. 1990-05-15)."
                : "Ingresa una fecha válida en formato AAAA-MM-DD (ej. 1990-05-15)."
            return
        }
        if isCompany && !Self.isValidIsoDate(ownerBirthDateTrimmed) {
            errorMessage = isPt
                ? "Informe a data de nascimento do beneficiário no formato AAAA-MM-DD (ex. 1990-05-15)."
                : "Ingresa la fecha de nacimiento del beneficiario en formato AAAA-MM-DD (ej. 1990-05-15)."
            return
        }

        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }

        let owners: [BeneficialOwnerInput]? = isCompany
            ? [
                BeneficialOwnerInput(
                    fullName: ownerFullName.trimmingCharacters(in: .whitespacesAndNewlines),
                    taxIdNumber: ownerTaxId.trimmingCharacters(in: .whitespacesAndNewlines),
                    birthDate: ownerBirthDateTrimmed,
                    ownershipPercent: Double(ownerPercent.replacingOccurrences(of: ",", with: ".")) ?? 100,
                    role: ownerRole.trimmingCharacters(in: .whitespacesAndNewlines),
                    isPep: isPep,
                    isUsPerson: isUsPerson
                )
            ]
            : nil

        let req = SourceOfFundsRequest(
            occupationOrActivity: occupationOrActivity.trimmingCharacters(in: .whitespacesAndNewlines),
            monthlyIncomeOrRevenueRange: monthlyIncomeOrRevenueRange.trimmingCharacters(in: .whitespacesAndNewlines),
            sourceOfFunds: sourceOfFunds.trimmingCharacters(in: .whitespacesAndNewlines),
            operationsDescription: operationsDescription.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : operationsDescription.trimmingCharacters(in: .whitespacesAndNewlines),
            isPep: isPep,
            isUsPerson: isUsPerson,
            usPersonNumber: isUsPerson && !usPersonNumber.isEmpty ? usPersonNumber.trimmingCharacters(in: .whitespacesAndNewlines) : nil,
            sameTitularConfirmed: sameTitularConfirmed || !isBrazil,
            beneficialOwners: owners,
            taxIdNumber: needsTaxId ? taxIdNumber.filter(\.isASCIIDigit) : nil,
            birthDate: needsTaxId ? birthDateTrimmed : nil
        )

        do {
            try await onSubmit(req)
            dismiss()
        } catch {
            errorMessage = error.userMessage
        }
    }
}
