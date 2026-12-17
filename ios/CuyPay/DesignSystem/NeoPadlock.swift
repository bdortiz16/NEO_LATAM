import SwiftUI

// MARK: - Candado animado Neo
// Candado dibujado con formas SwiftUI: al desbloquear, el arco sube, gira en 3D sobre su pata derecha,
// el cuerpo hace un rebote, la cerradura se convierte en ✓ y se dispara una onda de luz.

/// Arco (asa) del candado: una «U» invertida hueca, abierta por abajo.
private struct NeoShackle: View {
    let width: CGFloat
    let height: CGFloat
    let thickness: CGFloat
    let fill: LinearGradient

    var body: some View {
        let innerWidth = width - thickness * 2
        ZStack {
            UnevenRoundedRectangle(
                topLeadingRadius: width / 2,
                bottomLeadingRadius: 0,
                bottomTrailingRadius: 0,
                topTrailingRadius: width / 2,
                style: .continuous
            )
            .fill(fill)
            .frame(width: width, height: height)

            UnevenRoundedRectangle(
                topLeadingRadius: innerWidth / 2,
                bottomLeadingRadius: 0,
                bottomTrailingRadius: 0,
                topTrailingRadius: innerWidth / 2,
                style: .continuous
            )
            .fill(Color.black)
            .frame(width: innerWidth, height: height - thickness)
            .frame(width: width, height: height, alignment: .bottom)
            .blendMode(.destinationOut)
        }
        .compositingGroup()
    }
}

struct NeoPadlock: View {
    /// `true` dispara la animación de desbloqueo (el arco sube, gira y la cerradura pasa a ✓).
    var isUnlocked: Bool
    var size: CGFloat = 132
    /// Respiración suave del brillo cuando está bloqueado (se apaga en la cubierta de privacidad).
    var idleAnimation: Bool = true

    @State private var lifted = false
    @State private var swung = false
    @State private var bounce = false
    @State private var burst = false
    @State private var breathe = false

    private var bodyWidth: CGFloat { size * 0.80 }
    private var bodyHeight: CGFloat { size * 0.62 }
    private var shackleWidth: CGFloat { size * 0.50 }
    private var shackleHeight: CGFloat { size * 0.52 }
    private var thickness: CGFloat { size * 0.105 }

    private var shackleGradient: LinearGradient {
        LinearGradient(
            colors: [Color(red: 0.93, green: 0.95, blue: 1.0), Color(red: 0.62, green: 0.68, blue: 0.93)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    private var bodyGradient: LinearGradient {
        LinearGradient(
            colors: [Color(red: 0.30, green: 0.38, blue: 1.0), Color(red: 0.11, green: 0.14, blue: 0.62)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var body: some View {
        ZStack {
            // Halo y onda de luz
            Circle()
                .fill(
                    RadialGradient(
                        colors: [Theme.blueSolid.opacity(isUnlocked ? 0.34 : 0.20), .clear],
                        center: .center,
                        startRadius: size * 0.1,
                        endRadius: size * 0.95
                    )
                )
                .frame(width: size * 2.0, height: size * 2.0)
                .scaleEffect(breathe && idleAnimation && !isUnlocked ? 1.08 : 1.0)

            Circle()
                .strokeBorder(Theme.blueSolid.opacity(0.55), lineWidth: 2.5)
                .frame(width: size * 0.9, height: size * 0.9)
                .scaleEffect(burst ? 2.1 : 0.7)
                .opacity(burst ? 0 : (isUnlocked ? 0.6 : 0))

            // Arco
            NeoShackle(width: shackleWidth, height: shackleHeight, thickness: thickness, fill: shackleGradient)
                .rotation3DEffect(
                    .degrees(swung ? 180 : 0),
                    axis: (x: 0, y: 1, z: 0),
                    anchor: .trailing,
                    anchorZ: 0,
                    perspective: 0.55
                )
                .offset(x: 0, y: -size * 0.40 - (lifted ? size * 0.13 : 0))
                .shadow(color: Theme.inkDeepSolid.opacity(0.18), radius: 6, y: 3)

            // Cuerpo
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.20, style: .continuous)
                    .fill(bodyGradient)
                RoundedRectangle(cornerRadius: size * 0.20, style: .continuous)
                    .strokeBorder(
                        LinearGradient(colors: [.white.opacity(0.55), .white.opacity(0.0)], startPoint: .topLeading, endPoint: .center),
                        lineWidth: size * 0.018
                    )

                if isUnlocked {
                    Image(systemName: "checkmark")
                        .font(.system(size: size * 0.26, weight: .heavy))
                        .foregroundStyle(.white)
                        .transition(.scale(scale: 0.2).combined(with: .opacity))
                } else {
                    // Cerradura
                    VStack(spacing: -size * 0.01) {
                        Circle()
                            .fill(.white)
                            .frame(width: size * 0.15, height: size * 0.15)
                        RoundedRectangle(cornerRadius: size * 0.03, style: .continuous)
                            .fill(.white)
                            .frame(width: size * 0.055, height: size * 0.13)
                    }
                    .transition(.opacity)
                }
            }
            .frame(width: bodyWidth, height: bodyHeight)
            .scaleEffect(bounce ? 1.07 : 1.0)
            .offset(y: size * 0.10)
            .shadow(color: Theme.blueSolid.opacity(0.38), radius: size * 0.16, y: size * 0.07)
        }
        .frame(width: size * 1.2, height: size * 1.3)
        .animation(.spring(response: 0.4, dampingFraction: 0.65), value: isUnlocked)
        .onAppear {
            if idleAnimation {
                withAnimation(.easeInOut(duration: 2.4).repeatForever(autoreverses: true)) { breathe = true }
            }
        }
        .onChange(of: isUnlocked) { _, unlocked in
            if unlocked {
                playUnlock()
            } else {
                lifted = false
                swung = false
                bounce = false
                burst = false
            }
        }
        .accessibilityHidden(true)
    }

    private func playUnlock() {
        // 1) el arco sube
        withAnimation(.spring(response: 0.32, dampingFraction: 0.62)) { lifted = true }
        // 2) gira sobre su pata derecha
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(260))
            withAnimation(.spring(response: 0.62, dampingFraction: 0.66)) { swung = true }
            // 3) rebote del cuerpo + onda de luz
            try? await Task.sleep(for: .milliseconds(260))
            withAnimation(.spring(response: 0.28, dampingFraction: 0.45)) { bounce = true }
            withAnimation(.easeOut(duration: 0.75)) { burst = true }
            try? await Task.sleep(for: .milliseconds(170))
            withAnimation(.spring(response: 0.3, dampingFraction: 0.7)) { bounce = false }
        }
    }
}

#Preview("Candado") {
    struct Demo: View {
        @State private var open = false
        var body: some View {
            VStack(spacing: 40) {
                NeoPadlock(isUnlocked: open)
                Button(open ? "Bloquear" : "Desbloquear") { open.toggle() }
            }
            .padding()
        }
    }
    return Demo()
}
