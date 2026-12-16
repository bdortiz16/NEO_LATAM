import SwiftUI
import UIKit

/// Tarjeta animada de verificación OTP de 6 dígitos con identidad visual Neo:
/// - 2 cápsulas (3 + 3 dígitos): la izquierda se pinta en azul Neo al completarse, el dígito activo muestra círculo elevado con cursor.
/// - Al completar los 6 dígitos, las 2 cápsulas se fusionan en una sola cápsula azul Neo con "Verificando…".
/// - Si falla, se separa con "!" rojo y sacudida horizontal.
/// - Si aprueba, se transforma en un checkmark (✓) azul Neo con punto verde esmeralda en el vértice.
/// - Incluye botones "Pegar código" y "Reenviar en 0:30" con contador en vivo.
struct NeoOTPVerificationCard: View {
    enum VerificationPhase: Equatable {
        case typing
        case checking
        case error(String)
        case success
    }

    let title: String
    let subtitle: String
    let destination: String
    @Binding var code: String
    let phase: VerificationPhase
    let resendCooldownSeconds: Int
    let onCodeCompleted: (String) -> Void
    let onResend: (() -> Void)?

    @FocusState private var isFieldFocused: Bool
    @State private var remainingSeconds: Int
    @State private var cursorVisible = true
    @State private var shakeOffset: CGFloat = 0

    init(
        title: String = "Ingresa el código de verificación",
        subtitle: String = "Enviamos un código de 6 dígitos a",
        destination: String,
        code: Binding<String>,
        phase: VerificationPhase,
        resendCooldownSeconds: Int = 30,
        onCodeCompleted: @escaping (String) -> Void,
        onResend: (() -> Void)? = nil
    ) {
        self.title = title
        self.subtitle = subtitle
        self.destination = destination
        self._code = code
        self.phase = phase
        self.resendCooldownSeconds = resendCooldownSeconds
        self.onCodeCompleted = onCodeCompleted
        self.onResend = onResend
        self._remainingSeconds = State(initialValue: resendCooldownSeconds)
    }

    private var digits: [String] {
        Array(code.filter(\.isASCIIDigit).prefix(6)).map(String.init)
    }

    private var leftComplete: Bool { digits.count >= 3 }
    private var isMerged: Bool { phase == .checking }
    private var isSuccess: Bool { phase == .success }
    private var isError: Bool {
        if case .error = phase { return true }
        return false
    }

    var body: some View {
        VStack(spacing: 22) {
            // Logo Neo centrado arriba
            NeoLogo(size: 24)
                .padding(.top, 4)

            // Título + destino enmascarado
            VStack(spacing: 6) {
                Text(title)
                    .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)

                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)

                Text(destination)
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)
            }

            // Campo oculto con soporte nativo .oneTimeCode (autofill SMS/Correo iOS)
            ZStack {
                TextField("", text: $code)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .focused($isFieldFocused)
                    .frame(width: 1, height: 1)
                    .opacity(0.01)
                    .onChange(of: code) { _, newValue in
                        let cleaned = String(newValue.filter(\.isASCIIDigit).prefix(6))
                        if cleaned != newValue {
                            code = cleaned
                        }
                        if cleaned.count == 6, phase == .typing || isError {
                            onCodeCompleted(cleaned)
                        }
                    }

                Group {
                    if isSuccess {
                        successCheckmarkGraphic
                            .transition(.scale(scale: 0.72).combined(with: .opacity))
                    } else if isMerged {
                        mergedCheckingPill
                            .transition(.scale(scale: 0.94).combined(with: .opacity))
                    } else {
                        splitInputPills
                            .transition(.opacity)
                    }
                }
                .offset(x: shakeOffset)
                .contentShape(Rectangle())
                .onTapGesture {
                    if !isSuccess && !isMerged {
                        isFieldFocused = true
                    }
                }
            }
            .frame(minHeight: 74)
            .animation(.spring(response: 0.42, dampingFraction: 0.78), value: phase)
            .animation(.spring(response: 0.30, dampingFraction: 0.80), value: code)

            // Estado inferior (Verificando… / Error / espacio reservado)
            Group {
                switch phase {
                case .checking:
                    HStack(spacing: 8) {
                        ProgressView()
                            .controlSize(.small)
                            .tint(Theme.blueSolid)
                        Text("Verificando…")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(.secondary)
                    }
                case .error(let message):
                    Text(message)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.negative)
                        .multilineTextAlignment(.center)
                case .success:
                    Text("Código verificado")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(Theme.spruce)
                case .typing:
                    Text(" ")
                        .font(.footnote)
                }
            }
            .frame(minHeight: 20)

            // Footer: Pegar código | Reenviar en 0:30
            HStack {
                Button {
                    pasteFromClipboard()
                } label: {
                    Label("Pegar código", systemImage: "doc.on.clipboard")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                }
                .buttonStyle(.plain)
                .disabled(isMerged || isSuccess)

                Spacer()

                if remainingSeconds > 0 {
                    Text("Reenviar en 0:\(String(format: "%02d", remainingSeconds))")
                        .font(.subheadline.weight(.medium).monospacedDigit())
                        .foregroundStyle(.secondary)
                } else if let onResend {
                    Button {
                        remainingSeconds = resendCooldownSeconds
                        onResend()
                    } label: {
                        Text("Reenviar código")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(Theme.blueSolid)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 4)
        }
        .padding(.horizontal, 22)
        .padding(.vertical, 26)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 30, style: .continuous)
                .fill(Color.white)
                .shadow(color: Color.black.opacity(0.08), radius: 22, y: 10)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 30, style: .continuous)
                .stroke(Color.black.opacity(0.05), lineWidth: 1)
        )
        .onAppear {
            isFieldFocused = true
        }
        .onChange(of: phase) { _, newPhase in
            if case .error = newPhase {
                triggerShake()
            }
        }
        .task {
            // Contador de reenvío (1s)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                if remainingSeconds > 0 {
                    remainingSeconds -= 1
                }
            }
        }
        .task {
            // Parpadeo suave del cursor vertical
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(550))
                cursorVisible.toggle()
            }
        }
    }

    // MARK: - Subvistas de los 4 estados

    private var splitInputPills: some View {
        HStack(spacing: 10) {
            // Cápsula izquierda (dígitos 0, 1, 2)
            HStack(spacing: 2) {
                ForEach(0..<3, id: \.self) { idx in
                    digitCell(at: idx, filledCapsule: leftComplete && !isError)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(
                Capsule()
                    .fill(leftComplete && !isError ? Theme.blueSolid : Color(.systemGray6))
            )
            .overlay(
                Capsule()
                    .stroke(isError ? Theme.negative.opacity(0.35) : Color.black.opacity(0.05), lineWidth: 1)
            )

            // Separador central ("–" normal, "!" rojo en error)
            if isError {
                Text("!")
                    .font(.system(size: 28, weight: .heavy, design: .rounded))
                    .foregroundStyle(Theme.negative)
                    .frame(width: 18)
            } else {
                Capsule()
                    .fill(Theme.ink.opacity(0.45))
                    .frame(width: 10, height: 2.5)
                    .frame(width: 18)
            }

            // Cápsula derecha (dígitos 3, 4, 5)
            HStack(spacing: 2) {
                ForEach(3..<6, id: \.self) { idx in
                    digitCell(at: idx, filledCapsule: false)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(
                Capsule()
                    .fill(Color(.systemGray6))
            )
            .overlay(
                Capsule()
                    .stroke(isError ? Theme.negative.opacity(0.35) : Color.black.opacity(0.05), lineWidth: 1)
            )
        }
    }

    @ViewBuilder
    private func digitCell(at index: Int, filledCapsule: Bool) -> some View {
        let char: String? = index < digits.count ? digits[index] : nil
        let isActive = !isError && index == digits.count && isFieldFocused
        let isErrorEdge = isError && (index == 0 || index == 5)

        ZStack {
            if isErrorEdge {
                Circle()
                    .fill(Theme.blueSolid)
                    .frame(width: 42, height: 42)
            } else if isActive {
                Circle()
                    .fill(Color.white)
                    .frame(width: 42, height: 42)
                    .shadow(color: Color.black.opacity(0.12), radius: 6, y: 2)
            }

            if let char {
                Text(char)
                    .font(.system(size: 22, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle((filledCapsule || isErrorEdge) ? .white : Theme.ink)
            } else if isActive {
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(Theme.blueSolid)
                    .frame(width: 2.2, height: 20)
                    .opacity(cursorVisible ? 1 : 0.15)
            } else {
                Circle()
                    .fill(Theme.ink.opacity(0.22))
                    .frame(width: 5, height: 5)
            }
        }
        .frame(width: 40, height: 44)
    }

    /// Estado "Verificando…": una sola cápsula azul Neo continua con los 6 dígitos y punto central.
    private var mergedCheckingPill: some View {
        HStack(spacing: 12) {
            ForEach(0..<3, id: \.self) { i in
                Text(i < digits.count ? digits[i] : "•")
                    .font(.system(size: 22, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            }
            Circle()
                .fill(Color.white.opacity(0.9))
                .frame(width: 6, height: 6)
            ForEach(3..<6, id: \.self) { i in
                Text(i < digits.count ? digits[i] : "•")
                    .font(.system(size: 22, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(.white)
            }
        }
        .padding(.horizontal, 22)
        .padding(.vertical, 14)
        .background(
            Capsule()
                .fill(
                    LinearGradient(
                        colors: [Theme.blueSolid, Color(red: 0.08, green: 0.19, blue: 0.52)],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .shadow(color: Theme.blueSolid.opacity(0.28), radius: 12, y: 6)
        )
    }

    /// Estado "Éxito": las dos cápsulas rotan y forman un checkmark (✓) azul Neo con punto verde esmeralda.
    private var successCheckmarkGraphic: some View {
        ZStack {
            // Brazo corto izquierdo del ✓
            Capsule()
                .fill(Theme.blueSolid)
                .frame(width: 44, height: 22)
                .rotationEffect(.degrees(45))
                .offset(x: -16, y: 8)

            // Brazo largo derecho del ✓
            Capsule()
                .fill(Theme.blueSolid)
                .frame(width: 78, height: 22)
                .rotationEffect(.degrees(-45))
                .offset(x: 12, y: -4)

            // Punto verde esmeralda en el vértice
            Circle()
                .fill(Theme.spruce)
                .frame(width: 10, height: 10)
                .offset(x: -5, y: 18)
        }
        .frame(width: 120, height: 84)
        .shadow(color: Theme.blueSolid.opacity(0.25), radius: 12, y: 6)
    }

    private func pasteFromClipboard() {
        guard let pasted = UIPasteboard.general.string else { return }
        let digitsOnly = String(pasted.filter(\.isASCIIDigit).prefix(6))
        guard !digitsOnly.isEmpty else { return }
        code = digitsOnly
    }

    private func triggerShake() {
        withAnimation(.linear(duration: 0.06)) { shakeOffset = -10 }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
            withAnimation(.linear(duration: 0.06)) { shakeOffset = 10 }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
            withAnimation(.linear(duration: 0.06)) { shakeOffset = -6 }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
            withAnimation(.spring(response: 0.25, dampingFraction: 0.6)) { shakeOffset = 0 }
        }
    }
}
