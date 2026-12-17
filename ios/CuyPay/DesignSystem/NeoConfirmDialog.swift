import SwiftUI

// MARK: - Diálogo de confirmación Neo
// Reemplaza la alerta del sistema por una tarjeta animada con icono, texto y dos botones.

private struct NeoConfirmDialogModifier: ViewModifier {
    @Binding var isPresented: Bool
    let icon: String
    let tint: Color
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    let confirmTitle: LocalizedStringKey
    let cancelTitle: LocalizedStringKey
    let onConfirm: () -> Void

    @State private var iconPop = false

    func body(content: Content) -> some View {
        content
            .overlay {
                ZStack {
                    if isPresented {
                        Color.black.opacity(0.38)
                            .ignoresSafeArea()
                            .onTapGesture { dismiss() }
                            .transition(.opacity)

                        card
                            .padding(.horizontal, 28)
                            .transition(.scale(scale: 0.86).combined(with: .opacity))
                    }
                }
                .animation(.spring(response: 0.42, dampingFraction: 0.78), value: isPresented)
            }
            .onChange(of: isPresented) { _, shown in
                iconPop = false
                if shown {
                    withAnimation(.spring(response: 0.5, dampingFraction: 0.5).delay(0.12)) { iconPop = true }
                }
            }
    }

    private var card: some View {
        VStack(spacing: 18) {
            ZStack {
                Circle()
                    .fill(tint.opacity(0.12))
                    .frame(width: 86, height: 86)
                    .scaleEffect(iconPop ? 1 : 0.5)
                Circle()
                    .fill(LinearGradient(colors: [tint, tint.opacity(0.78)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    .frame(width: 62, height: 62)
                    .shadow(color: tint.opacity(0.4), radius: 12, y: 6)
                    .scaleEffect(iconPop ? 1 : 0.4)
                Image(systemName: icon)
                    .font(.system(size: 26, weight: .bold))
                    .foregroundStyle(.white)
                    .scaleEffect(iconPop ? 1 : 0.2)
                    .rotationEffect(.degrees(iconPop ? 0 : -25))
            }
            .padding(.top, 6)

            VStack(spacing: 8) {
                Text(title)
                    .font(Theme.font(21, weight: .extrabold, relativeTo: .title3))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 10) {
                Button {
                    isPresented = false
                    onConfirm()
                } label: {
                    Text(confirmTitle)
                        .font(Theme.font(16, weight: .bold, relativeTo: .body))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 15)
                        .background(tint, in: Capsule())
                        .shadow(color: tint.opacity(0.35), radius: 10, y: 5)
                }
                .buttonStyle(.plain)

                Button {
                    dismiss()
                } label: {
                    Text(cancelTitle)
                        .font(Theme.font(16, weight: .semibold, relativeTo: .body))
                        .foregroundStyle(Theme.ink)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(Theme.inkDeepSolid.opacity(0.06), in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(22)
        .frame(maxWidth: 360)
        .background(.white, in: RoundedRectangle(cornerRadius: 32, style: .continuous))
        .shadow(color: .black.opacity(0.25), radius: 30, y: 14)
        .accessibilityAddTraits(.isModal)
    }

    private func dismiss() {
        isPresented = false
    }
}

extension View {
    /// Diálogo de confirmación animado con el estilo Neo (sustituye a `.alert`).
    func neoConfirmDialog(
        isPresented: Binding<Bool>,
        icon: String,
        tint: Color = Theme.blueSolid,
        title: LocalizedStringKey,
        message: LocalizedStringKey,
        confirmTitle: LocalizedStringKey,
        cancelTitle: LocalizedStringKey = "Cancelar",
        onConfirm: @escaping () -> Void
    ) -> some View {
        modifier(NeoConfirmDialogModifier(
            isPresented: isPresented,
            icon: icon,
            tint: tint,
            title: title,
            message: message,
            confirmTitle: confirmTitle,
            cancelTitle: cancelTitle,
            onConfirm: onConfirm
        ))
    }
}

#Preview("Confirmación") {
    struct Demo: View {
        @State private var show = true
        var body: some View {
            Button("Mostrar") { show = true }
                .neoConfirmDialog(
                    isPresented: $show,
                    icon: "rectangle.portrait.and.arrow.right",
                    tint: Theme.negative,
                    title: "¿Salir de tu cuenta?",
                    message: "Volverás a la pantalla de cuentas guardadas. Podrás volver a entrar con Face ID cuando quieras.",
                    confirmTitle: "Salir",
                    onConfirm: {}
                )
        }
    }
    return Demo()
}
