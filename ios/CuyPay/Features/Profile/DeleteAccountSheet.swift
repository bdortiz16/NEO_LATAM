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
                                Text(isPt ? "Excluir minha conta Neo" : "Eliminar mi cuenta Neo")
                                    .font(.headline.weight(.bold))
                                    .foregroundStyle(Theme.ink)
                                Text(isPt ? "Ação permanente e irreversível" : "Acción permanente e irreversible")
                                    .font(.footnote)
                                    .foregroundStyle(Theme.negative)
                            }
                        }
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.negative.opacity(0.08), in: .rect(cornerRadius: 18))

                        VStack(alignment: .leading, spacing: 10) {
                            Text(isPt ? "Antes de continuar, verifique:" : "Antes de continuar, ten en cuenta:")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(Theme.ink)

                            bullet(
                                icon: "dollarsign.circle",
                                text: isPt
                                    ? "Seu saldo deve estar zerado (sem valores disponíveis, retidos, poupança ou empréstimos ativos)."
                                    : "Tu saldo en todos los bolsillos debe estar en $0 y sin ahorros bloqueados, créditos vigentes ni movimientos pendientes."
                            )
                            bullet(
                                icon: "lock.slash",
                                text: isPt
                                    ? "Todas as sessões, chaves deste dispositivo, notificações e credenciais vinculadas serão revogadas imediatamente."
                                    : "Se revocarán al instante tus sesiones, la llave de este dispositivo, notificaciones y credenciales vinculadas."
                            )
                            bullet(
                                icon: "doc.text.magnifyingglass",
                                text: isPt
                                    ? "Seus dados de acesso serão anonimizados; conservamos apenas os registros financeiros mínimos exigidos pela regulação vigente."
                                    : "Tus datos personales de acceso serán anonimizados; solo conservamos los registros contables y de cumplimiento exigidos por ley (Ley 1581 / SARLAFT)."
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
                                        ? "Entendo que a exclusão da minha conta é definitiva e não poderá ser revertida."
                                        : "Entiendo que la eliminación de mi cuenta es definitiva y no se puede deshacer."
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
                                        ? (isPt ? "Excluindo conta…" : "Eliminando cuenta…")
                                        : (isPt ? "Excluir minha conta permanentemente" : "Eliminar mi cuenta permanentemente")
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
