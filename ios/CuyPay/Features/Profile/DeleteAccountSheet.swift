import SwiftUI

/// Flujo nativo de eliminación / cierre definitivo de cuenta dentro de la app
/// (cumplimiento obligatorio de Apple App Store Review Guideline 5.1.1(v) y Ley 1581 de 2012).
struct DeleteAccountSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var isPt: Bool = false

    @State private var password: String = ""
    @State private var reason: String = ""
    @State private var acknowledged: Bool = false
    @State private var isDeleting: Bool = false
    @State private var errorMessage: String?

    private var canSubmit: Bool {
        acknowledged && !password.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isDeleting
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()

                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        HStack(spacing: 14) {
                            Image(systemName: "trash.circle.fill")
                                .font(.system(size: 36))
                                .foregroundStyle(Theme.negative)

                            VStack(alignment: .leading, spacing: 4) {
                                Text(isPt ? "Encerrar e excluir minha conta Neo" : "Cerrar y eliminar mi cuenta Neo")
                                    .font(.headline.weight(.bold))
                                    .foregroundStyle(Theme.ink)
                                Text(isPt ? "Encerramento definitivo e irreversível" : "Cierre definitivo e irreversible")
                                    .font(.footnote)
                                    .foregroundStyle(Theme.negative)
                            }
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.negative.opacity(0.08), in: .rect(cornerRadius: 18))

                        VStack(alignment: .leading, spacing: 10) {
                            Text(isPt ? "O que acontece ao encerrar sua conta:" : "Qué ocurre al cerrar tu cuenta:")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(Theme.ink)

                            bullet(
                                icon: "lock.slash",
                                text: isPt
                                    ? "O acesso é revogado permanentemente: removemos sua senha, sessões ativas, chave deste dispositivo, notificações push, chaves Bre-B, cartões zerados e credenciais API."
                                    : "Tu acceso se revoca de forma permanente: eliminamos tu contraseña, sesiones activas, la llave de este dispositivo, tokens de notificaciones push, llaves Bre-B, tarjetas en $0 y credenciales API."
                            )
                            bullet(
                                icon: "building.columns",
                                text: isPt
                                    ? "Retenção legal financeira (10 anos): por obrigação legal regulatória, contábil e de prevenção à lavagem de dinheiro (SARLAFT/UIAF e Código de Comércio Art. 60), sua identidade (KYC) e seu histórico completo de transações NÃO são apagados; permanecem bloqueados sob custódia legal restrita por 10 anos."
                                    : "Retención legal financiera (10 años): por obligación legal en Colombia (Código de Comercio Art. 60, Ley 1581 de 2012 Art. 15 y normas SARLAFT/UIAF), tu identidad (KYC) y tu historial de movimientos y comprobantes NO se borran; quedan bloqueados en custodia legal restringida por 10 años."
                            )
                            bullet(
                                icon: "dollarsign.circle",
                                text: isPt
                                    ? "Requisitos: saldo zerado em todos os bolsos, sem poupança, empréstimos, operações pendentes ou revisão de compliance em andamento. Não será possível reabrir ou criar outra conta com os mesmos dados."
                                    : "Requisitos: saldo en $0 en todos los bolsillos, sin ahorros bloqueados, créditos vigentes, operaciones en curso ni revisión de cumplimiento activa. No podrás volver a iniciar sesión ni crear otra cuenta con estos datos."
                            )
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .neoSurface(cornerRadius: 18)

                        VStack(alignment: .leading, spacing: 12) {
                            Text(isPt ? "Confirme sua senha atual" : "Confirma tu contraseña actual")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(Theme.ink)

                            SecureField(isPt ? "Senha atual" : "Contraseña actual", text: $password)
                                .textContentType(.password)
                                .padding(14)
                                .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 12))

                            Text(isPt ? "Motivo (opcional)" : "Motivo (opcional)")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.top, 4)

                            TextField(
                                isPt ? "Ex.: não preciso mais da conta" : "Ej.: ya no necesito la cuenta",
                                text: $reason
                            )
                            .padding(14)
                            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 12))

                            Toggle(isOn: $acknowledged) {
                                Text(
                                    isPt
                                        ? "Entendo que o encerramento é definitivo, perderei o acesso ao app e meus dados de identidade e histórico financeiro serão conservados por 10 anos por obrigação legal."
                                        : "Entiendo que el cierre es definitivo, perderé el acceso a la app y mi identidad e historial financiero se conservarán por 10 años en custodia legal."
                                )
                                .font(.footnote)
                                .foregroundStyle(Theme.ink)
                            }
                            .tint(Theme.negative)
                            .padding(.top, 4)
                        }
                        .padding(16)
                        .neoSurface(cornerRadius: 18)

                        if let errorMessage {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundStyle(Theme.negative)
                                Text(errorMessage)
                                    .font(.footnote)
                                    .foregroundStyle(Theme.negative)
                            }
                            .padding(14)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.negative.opacity(0.09), in: .rect(cornerRadius: 14))
                        }

                        Button(role: .destructive) {
                            Task { await performDeletion() }
                        } label: {
                            HStack(spacing: 8) {
                                if isDeleting {
                                    ProgressView().tint(.white)
                                } else {
                                    Image(systemName: "trash.fill")
                                }
                                Text(
                                    isDeleting
                                        ? (isPt ? "Encerrando conta…" : "Cerrando cuenta…")
                                        : (isPt ? "Encerrar e excluir conta permanentemente" : "Cerrar y eliminar cuenta permanentemente")
                                )
                                .font(.subheadline.weight(.bold))
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 15)
                            .background(canSubmit ? Theme.negative : Color.gray.opacity(0.35), in: .rect(cornerRadius: 14))
                            .foregroundStyle(.white)
                        }
                        .disabled(!canSubmit)
                    }
                    .padding(20)
                }
            }
            .navigationTitle(isPt ? "Excluir conta" : "Eliminar cuenta")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
        }
    }

    private func bullet(icon: String, text: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.subheadline)
                .foregroundStyle(Theme.blueSolid)
                .frame(width: 20)
                .padding(.top, 2)
            Text(text)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func performDeletion() async {
        isDeleting = true
        errorMessage = nil
        defer { isDeleting = false }

        do {
            let trimmedReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
            try await app.deleteAccount(
                password: password,
                reason: trimmedReason.isEmpty ? nil : trimmedReason
            )
            dismiss()
        } catch {
            errorMessage = error.userMessage
        }
    }
}
