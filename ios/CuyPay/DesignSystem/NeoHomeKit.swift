import SwiftUI

// MARK: - Kit visual de inicio (tarjetas blancas suaves, acciones circulares, barra flotante oscura)
// Solo presentación: no contiene lógica de negocio. Lo usan el inicio de Personas y el de Recaudador.

/// Fondo limpio gris-perla (claro) / tinta profunda (oscuro) para que las tarjetas blancas destaquen.
struct NeoCleanBackground: View {
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        (colorScheme == .dark ? Theme.inkDeep : Color(red: 243 / 255, green: 244 / 255, blue: 248 / 255))
            .ignoresSafeArea()
    }
}

/// Botón circular con etiqueta debajo (Transferir / Solicitar / Depositar).
struct NeoRoundAction: View {
    let title: LocalizedStringKey
    let systemImage: String
    let action: () -> Void

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                    .frame(maxWidth: .infinity)
                    .frame(height: 58)
                    .background(
                        colorScheme == .dark ? Color.white.opacity(0.08) : Color(red: 245 / 255, green: 246 / 255, blue: 250 / 255),
                        in: Capsule()
                    )
                    .overlay(
                        Capsule().strokeBorder(
                            colorScheme == .dark ? Color.white.opacity(0.10) : Theme.inkDeepSolid.opacity(0.04),
                            lineWidth: 1
                        )
                    )
                Text(title)
                    .font(Theme.font(12, weight: .semibold, relativeTo: .caption))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
        }
        .buttonStyle(.plain)
    }
}

/// Pastilla oscura (p. ej. «🇨🇴 COP ⌄») de la esquina de la tarjeta de saldo.
struct NeoDarkPill: View {
    let text: String
    var systemImage: String? = nil

    var body: some View {
        HStack(spacing: 7) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.system(size: 12, weight: .semibold))
            }
            Text(verbatim: text)
                .font(Theme.font(13, weight: .bold, relativeTo: .footnote))
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(Theme.inkDeepSolid, in: Capsule())
    }
}

/// Botón circular blanco del encabezado (notificaciones, cuenta…).
struct NeoHeaderCircleButton: View {
    let systemImage: String
    var showsBadge: Bool = false
    var accessibility: LocalizedStringKey = ""
    let action: () -> Void

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.ink)
                .frame(width: 46, height: 46)
                .background(colorScheme == .dark ? Theme.inkSurface : Color.white, in: Circle())
                .overlay(
                    Circle().strokeBorder(
                        colorScheme == .dark ? Color.white.opacity(0.10) : Theme.inkDeepSolid.opacity(0.05),
                        lineWidth: 1
                    )
                )
                .shadow(color: Theme.inkDeepSolid.opacity(colorScheme == .dark ? 0.34 : 0.07), radius: 10, x: 0, y: 4)
                .overlay(alignment: .topTrailing) {
                    if showsBadge {
                        Circle()
                            .fill(Theme.orangeSolid)
                            .frame(width: 10, height: 10)
                            .overlay(Circle().strokeBorder(colorScheme == .dark ? Theme.inkDeep : Color.white, lineWidth: 2))
                            .offset(x: -3, y: 3)
                    }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(accessibility))
    }
}

/// Elemento de la barra inferior flotante.
struct NeoTabItem: Identifiable {
    let id: String
    let systemImage: String
    let label: LocalizedStringKey
}

/// Barra inferior flotante oscura en forma de cápsula (como la referencia).
struct NeoFloatingTabBar: View {
    let items: [NeoTabItem]
    let selectedID: String
    let onSelect: (NeoTabItem) -> Void

    var body: some View {
        HStack(spacing: 6) {
            ForEach(items) { item in
                let selected = item.id == selectedID
                Button {
                    onSelect(item)
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: item.systemImage)
                            .font(.system(size: 18, weight: .semibold))
                        if selected {
                            Text(item.label)
                                .font(Theme.font(13, weight: .bold, relativeTo: .footnote))
                                .lineLimit(1)
                        }
                    }
                    .foregroundStyle(selected ? Theme.inkDeepSolid : Color.white.opacity(0.62))
                    .padding(.horizontal, selected ? 16 : 14)
                    .frame(height: 46)
                    .background(selected ? Color.white : Color.clear, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(item.label))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(6)
        .background(Theme.inkDeepSolid, in: Capsule())
        .shadow(color: Theme.inkDeepSolid.opacity(0.30), radius: 18, x: 0, y: 10)
        .frame(maxWidth: .infinity)
        .padding(.bottom, 6)
        .animation(.snappy(duration: 0.25), value: selectedID)
    }
}
