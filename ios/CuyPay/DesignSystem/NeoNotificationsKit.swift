import SwiftUI

// MARK: - Notificaciones dentro de la app (Empresas y Recaudadores)
// Solo presentación + estado de «leído» local. Cada pantalla arma su lista a partir de los datos que ya carga.

struct NeoNotificationItem: Identifiable {
    let id: String
    let systemImage: String
    let tint: Color
    let title: String
    let detail: String
    let date: Date?
    /// Requiere una acción del usuario (p. ej. aprobar a un recaudador): cuenta como no leída hasta resolverse.
    var actionable: Bool = false
    /// Al tocarla (p. ej. abrir la ficha del recaudador). Se ejecuta tras cerrar la ventana.
    var action: (@MainActor () -> Void)?
}

enum NeoNotificationStore {
    private static func key(_ userID: String) -> String { "neo.notifications.lastRead.\(userID)" }

    static func lastRead(for userID: String) -> Date {
        let t = UserDefaults.standard.double(forKey: key(userID))
        return t > 0 ? Date(timeIntervalSince1970: t) : .distantPast
    }

    @discardableResult
    static func markRead(for userID: String) -> Date {
        let now = Date()
        UserDefaults.standard.set(now.timeIntervalSince1970, forKey: key(userID))
        return now
    }

    static func unreadCount(_ items: [NeoNotificationItem], lastRead: Date) -> Int {
        items.filter { $0.actionable || ($0.date ?? .distantPast) > lastRead }.count
    }
}

struct NeoNotificationsSheet: View {
    let title: LocalizedStringKey
    let emptyText: LocalizedStringKey
    let items: [NeoNotificationItem]
    let lastRead: Date
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(spacing: 12) {
                        if items.isEmpty {
                            VStack(spacing: 12) {
                                Image(systemName: "bell.slash")
                                    .font(.system(size: 34, weight: .semibold))
                                    .foregroundStyle(.tertiary)
                                Text(emptyText)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 60)
                        } else {
                            ForEach(items) { item in
                                row(item)
                            }
                        }
                    }
                    .padding(Theme.horizontalPadding)
                }
                .scrollIndicators(.hidden)
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton(action: onClose)
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }

    private func row(_ item: NeoNotificationItem) -> some View {
        let unread = item.actionable || (item.date ?? .distantPast) > lastRead
        let content = HStack(alignment: .top, spacing: 12) {
            Image(systemName: item.systemImage)
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(item.tint)
                .frame(width: 42, height: 42)
                .background(item.tint.opacity(0.12), in: Circle())

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(verbatim: item.title)
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(Theme.ink)
                    if unread {
                        Circle().fill(Theme.orangeSolid).frame(width: 8, height: 8)
                    }
                    Spacer(minLength: 0)
                }
                Text(verbatim: item.detail)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
                if let date = item.date {
                    Text(date.formatted(.relative(presentation: .named)))
                        .font(.caption2)
                        .foregroundStyle(.tertiary)
                }
            }
            if item.action != nil {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.tertiary)
                    .padding(.top, 6)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 22)

        return Group {
            if let action = item.action {
                Button {
                    onClose()
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(450))
                        action()
                    }
                } label: { content }
                .buttonStyle(.plain)
            } else {
                content
            }
        }
    }
}
