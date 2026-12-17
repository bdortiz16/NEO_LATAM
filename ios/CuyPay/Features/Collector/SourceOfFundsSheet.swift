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

    @State private var occupationOrActivity = ""
    @State private var monthlyIncomeOrRevenueRange = ""
    @State private var sourceOfFunds = ""
    @State private var operationsDescription = ""
    @State private var isPep = false
    @State private var isUsPerson = false
    @State private var usPersonNumber = ""
    @State private var sameTitularConfirmed = false
    @State private var taxIdNumber = ""
    @State private var birthDate = ""

    // Beneficiario final (>= 25% capital) para Personas Jurídicas
    @State private var ownerFullName = ""
    @State private var ownerTaxId = ""
    @State private var ownerBirthDate = "1990-01-01"
    @State private var ownerPercent = "100"
    @State private var ownerRole = "Administrador / Socio"

    @State private var isSubmitting = false
    @State private var errorMessage: String?

    private var requiredTaxDigits: Int { isCompany ? 14 : 11 }

    private var taxIdOk: Bool {
        guard needsTaxId else { return true }
        return taxIdNumber.filter(\.isASCIIDigit).count == requiredTaxDigits
            && birthDate.trimmingCharacters(in: .whitespaces).count == 10
    }

    private var canSubmit: Bool {
        let baseOk =
            occupationOrActivity.trimmingCharacters(in: .whitespaces).count >= 2
            && monthlyIncomeOrRevenueRange.trimmingCharacters(in: .whitespaces).count >= 2
            && sourceOfFunds.trimmingCharacters(in: .whitespaces).count >= 2
            && (sameTitularConfirmed || !isBrazil)
            && taxIdOk
        if !isCompany { return baseOk }
        return baseOk
            && ownerFullName.trimmingCharacters(in: .whitespaces).count >= 3
            && ownerTaxId.trimmingCharacters(in: .whitespaces).count >= 5
    }

    var body: some View {
        NavigationStack {
            Form {
                if needsTaxId {
                    Section(isPt ? "Identificação fiscal" : "Identificación fiscal") {
                        TextField(isCompany ? "CNPJ (14 dígitos)" : "CPF (11 dígitos)", text: $taxIdNumber)
                            .keyboardType(.numberPad)
                            .autocorrectionDisabled()
                        TextField(
                            isCompany
                                ? (isPt ? "Data de constituição (AAAA-MM-DD)" : "Fecha de constitución (AAAA-MM-DD)")
                                : (isPt ? "Data de nascimento (AAAA-MM-DD)" : "Fecha de nacimiento (AAAA-MM-DD)"),
                            text: $birthDate
                        )
                        .autocorrectionDisabled()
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
                }

                if isCompany {
                    Section(isPt ? "Beneficiário Final (≥ 25% do capital)" : "Beneficiario Final (≥ 25% del capital)") {
                        TextField(isPt ? "Nome completo do sócio/administrador" : "Nombre completo del socio/administrador", text: $ownerFullName)
                        TextField(isPt ? "CPF ou documento" : "CPF / Cédula / Pasaporte", text: $ownerTaxId)
                            .autocorrectionDisabled()
                        TextField(isPt ? "Data de nascimento (AAAA-MM-DD)" : "Fecha de nacimiento (AAAA-MM-DD)", text: $ownerBirthDate)
                            .autocorrectionDisabled()
                        TextField(isPt ? "Percentual de participação (%)" : "Porcentaje de participación (%)", text: $ownerPercent)
                            .keyboardType(.numberPad)
                        TextField(isPt ? "Cargo exercido" : "Cargo ejercido", text: $ownerRole)
                    }
                }

                Section(isPt ? "Declarações obrigatórias (Foxbit / PLD)" : "Declaraciones obligatorias (Foxbit / PLD)") {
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
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }

        let owners: [BeneficialOwnerInput]? = isCompany
            ? [
                BeneficialOwnerInput(
                    fullName: ownerFullName.trimmingCharacters(in: .whitespacesAndNewlines),
                    taxIdNumber: ownerTaxId.trimmingCharacters(in: .whitespacesAndNewlines),
                    birthDate: ownerBirthDate.trimmingCharacters(in: .whitespacesAndNewlines),
                    ownershipPercent: Double(ownerPercent) ?? 100,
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
            birthDate: needsTaxId ? birthDate.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        )

        do {
            try await onSubmit(req)
            dismiss()
        } catch {
            errorMessage = error.userMessage
        }
    }
}
