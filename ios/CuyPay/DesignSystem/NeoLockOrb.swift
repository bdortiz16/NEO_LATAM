import SwiftUI

// MARK: - Orbe de bloqueo Neo
// Medallón con ondas concéntricas suaves, marco tipo Face ID y un candado limpio.
// Al desbloquear el candado se transforma en ✓, el marco se cierra y sale una onda de luz.

/// Esquina del marco de Face ID.
private struct NeoFrameCorner: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        let r = rect.width * 0.45
        p.move(to: CGPoint(x: rect.minX, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        p.addQuadCurve(to: CGPoint(x: rect.minX + r, y: rect.minY), control: CGPoint(x: rect.minX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        return p
    }
}

struct NeoLockOrb: View {
    /// `true` dispara la animación de desbloqueo.
    var isUnlocked: Bool
    var size: CGFloat = 150
    /// Ondas en reposo (se apagan en la cubierta de privacidad).
    var idleAnimation: Bool = true

    @State private var pulse = false
    @State private var burst = false

    private var core: CGFloat { size * 0.58 }

    private var coreGradient: LinearGradient {
        LinearGradient(
            colors: isUnlocked
                ? [Color(red: 0.20, green: 0.78, blue: 0.52), Color(red: 0.05, green: 0.55, blue: 0.38)]
                : [Color(red: 0.30, green: 0.38, blue: 1.0), Color(red: 0.11, green: 0.14, blue: 0.62)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var body: some View {
        ZStack {
            // Ondas concéntricas
            ForEach(0..<3, id: \.self) { i in
                Circle()
                    .strokeBorder(Theme.blueSolid.opacity(0.18 - Double(i) * 0.04), lineWidth: 1.5)
                    .frame(width: size * (0.78 + CGFloat(i) * 0.19), height: size * (0.78 + CGFloat(i) * 0.19))
                    .scaleEffect(pulse && idleAnimation && !isUnlocked ? 1.06 : 0.97)
                    .animation(
                        idleAnimation
                            ? .easeInOut(duration: 2.2).repeatForever(autoreverses: true).delay(Double(i) * 0.25)
                            : nil,
                        value: pulse
                    )
            }

            // Onda de luz al desbloquear
            Circle()
                .strokeBorder(Color(red: 0.20, green: 0.78, blue: 0.52).opacity(0.7), lineWidth: 3)
                .frame(width: core, height: core)
                .scaleEffect(burst ? 2.3 : 1.0)
                .opacity(burst ? 0 : (isUnlocked ? 0.8 : 0))

            // Marco tipo Face ID
            ForEach(0..<4, id: \.self) { i in
                NeoFrameCorner()
                    .stroke(
                        (isUnlocked ? Color(red: 0.20, green: 0.78, blue: 0.52) : Theme.blueSolid).opacity(0.85),
                        style: StrokeStyle(lineWidth: 3.5, lineCap: .round, lineJoin: .round)
                    )
                    .frame(width: size * 0.17, height: size * 0.17)
                    .rotationEffect(.degrees(Double(i) * 90))
                    .offset(
                        x: (i == 0 || i == 3 ? -1 : 1) * size * (isUnlocked ? 0.30 : 0.34),
                        y: (i < 2 ? -1 : 1) * size * (isUnlocked ? 0.30 : 0.34)
                    )
            }

            // Núcleo
            ZStack {
                Circle().fill(coreGradient)
                Circle()
                    .strokeBorder(
                        LinearGradient(colors: [.white.opacity(0.6), .white.opacity(0)], startPoint: .topLeading, endPoint: .center),
                        lineWidth: 2
                    )
                Image(systemName: isUnlocked ? "checkmark" : "lock.fill")
                    .font(.system(size: core * 0.42, weight: .bold))
                    .foregroundStyle(.white)
                    .contentTransition(.symbolEffect(.replace))
            }
            .frame(width: core, height: core)
            .scaleEffect(isUnlocked ? 1.08 : 1.0)
            .shadow(
                color: (isUnlocked ? Color(red: 0.20, green: 0.78, blue: 0.52) : Theme.blueSolid).opacity(0.40),
                radius: size * 0.14, y: size * 0.06
            )
        }
        .frame(width: size * 1.2, height: size * 1.2)
        .animation(.spring(response: 0.45, dampingFraction: 0.66), value: isUnlocked)
        .onAppear {
            if idleAnimation { pulse = true }
        }
        .onChange(of: isUnlocked) { _, unlocked in
            if unlocked {
                withAnimation(.easeOut(duration: 0.8)) { burst = true }
            } else {
                burst = false
            }
        }
        .accessibilityHidden(true)
    }
}

#Preview("Orbe") {
    struct Demo: View {
        @State private var open = false
        var body: some View {
            VStack(spacing: 40) {
                NeoLockOrb(isUnlocked: open)
                Button(open ? "Bloquear" : "Desbloquear") { open.toggle() }
            }
            .padding()
        }
    }
    return Demo()
}
