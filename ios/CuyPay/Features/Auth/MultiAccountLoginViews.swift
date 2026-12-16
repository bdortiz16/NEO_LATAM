import SwiftUI
import UIKit

// MARK: - Selector de Tipo de Usuario al Iniciar Sesión (Recaudador · Empresa · Persona)

struct AccountLoginSelectorSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var app

    enum SelectedRole: Hashable {
        case collector
        case business
        case person
    }

    @State private var selectedRole: SelectedRole?

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Iniciar sesión")
                                .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                                .foregroundStyle(Theme.ink)
                            Text("Elige el tipo de cuenta con la que vas a ingresar en este iPhone.")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.top, 8)

                        roleOption(
                            icon: "qrcode.viewfinder",
                            tint: Theme.spruce,
                            badge: "Brasil · Perú",
                            title: "1. Recaudador",
                            subtitle: "Ingresa con tu correo o teléfono y contraseña de recaudador."
                        ) {
                            selectedRole = .collector
                        }

                        roleOption(
                            icon: "building.2.fill",
                            tint: Theme.blueSolid,
                            badge: "Neo Empresas",
                            title: "2. Empresa",
                            subtitle: "Ingresa con tu correo corporativo, contraseña y código OTP."
                        ) {
                            selectedRole = .business
                        }

                        roleOption(
                            icon: "person.fill",
                            tint: Theme.coral,
                            badge: "Cuenta personal",
                            title: "3. Persona",
                            subtitle: "Ingresa con tu celular y contraseña personal de Neo."
                        ) {
                            selectedRole = .person
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle("Tipo de cuenta")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { dismiss() }
                }
            }
            .navigationDestination(item: $selectedRole) { role in
                switch role {
                case .collector:
                    CollectorLoginView { user in
                        app.user = user
                        app.rememberProfileHint(user)
                        app.didAuthenticate(user)
                        Task { await app.refreshSavedAccounts() }
                        dismiss()
                    }
                case .business:
                    BusinessAuthView(initialMode: .login) { user in
                        app.user = user
                        app.rememberProfileHint(user)
                        app.didAuthenticate(user)
                        Task { await app.refreshSavedAccounts() }
                        dismiss()
                    }
                case .person:
                    PasswordLoginSheet(embeddedInNavigationStack: true) {
                        dismiss()
                    }
                }
            }
        }
    }

    private func roleOption(
        icon: String,
        tint: Color,
        badge: String,
        title: String,
        subtitle: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 48, height: 48)
                    .background(tint, in: .rect(cornerRadius: 14))

                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(title)
                            .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                            .foregroundStyle(Theme.ink)
                        Spacer()
                        Text(badge)
                            .font(Theme.font(11, weight: .semibold, relativeTo: .caption2))
                            .foregroundStyle(tint)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(tint.opacity(0.12), in: .capsule)
                    }
                    Text(subtitle)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                }

                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.tertiary)
                    .padding(.top, 16)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoSurface(cornerRadius: 22)
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Inicio de Sesión de Recaudador (Correo o Teléfono + Contraseña)

struct CollectorLoginView: View {
    @Environment(AppModel.self) private var app
    let onAuthenticated: (User) -> Void

    @State private var identifier = ""
    @State private var password = ""
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    private var canSubmit: Bool {
        identifier.trimmingCharacters(in: .whitespaces).count >= 4 && password.count >= 4
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Ingreso Recaudador")
                            .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                            .foregroundStyle(Theme.ink)
                        Text("Ingresa con tu correo electrónico o teléfono (+55 / +51) y tu contraseña.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }

                    VStack(spacing: 12) {
                        TextField("Correo o teléfono (+55...)", text: $identifier)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(14)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                        SecureField("Contraseña", text: $password)
                            .padding(14)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))
                    }

                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }

                    PrimaryButton(
                        title: "Ingresar como Recaudador",
                        systemImage: "qrcode.viewfinder",
                        isLoading: isSubmitting,
                        isEnabled: canSubmit
                    ) {
                        Task { await submit() }
                    }
                }
                .padding(20)
            }
        }
        .navigationTitle("Recaudador")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func submit() async {
        isSubmitting = true
        errorMessage = nil
        defer { isSubmitting = false }

        do {
            let publicKey = try? await app.deviceKeys.createKey()
            let req = LoginCollectorRequest(
                identifier: identifier.trimmingCharacters(in: .whitespacesAndNewlines),
                password: password,
                deviceName: UIDevice.current.name,
                devicePublicKey: publicKey
            )
            let res = try await app.api.loginCollector(req)
            onAuthenticated(res.user)
        } catch {
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Lista de Cuentas Guardadas en este iPhone (1 toque + Face ID)

struct SavedAccountsPickerCard: View {
    @Environment(AppModel.self) private var app
    let accounts: [SavedAccount]
    let onAddAnother: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Cuentas en este iPhone")
                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Spacer()
                Label("Face ID", systemImage: "faceid")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.blueSolid)
            }

            VStack(spacing: 10) {
                ForEach(accounts) { acc in
                    Button {
                        Task { await app.switchToSavedAccount(acc) }
                    } label: {
                        HStack(spacing: 12) {
                            AvatarView(
                                initials: acc.initials,
                                size: 44,
                                seed: acc.id,
                                solidBlue: acc.accountType == "business"
                            )

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(acc.displayName)
                                        .font(.subheadline.weight(.bold))
                                        .foregroundStyle(Theme.ink)
                                        .lineLimit(1)
                                    Text(acc.roleLabel)
                                        .font(.caption2.weight(.bold))
                                        .foregroundStyle(roleColor(acc.accountType))
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 2)
                                        .background(roleColor(acc.accountType).opacity(0.12), in: .capsule)
                                }
                                Text(acc.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 4)

                            Image(systemName: "faceid")
                                .font(.title3)
                                .foregroundStyle(Theme.blueSolid)
                        }
                        .padding(12)
                        .background(Theme.blueSolid.opacity(0.06), in: .rect(cornerRadius: 16))
                    }
                    .buttonStyle(.plain)
                    .disabled(app.isAuthenticating)
                }
            }

            Button(action: onAddAnother) {
                HStack(spacing: 8) {
                    Image(systemName: "plus.circle.fill")
                    Text("Agregar otra cuenta (Recaudador, Empresa o Persona)")
                        .font(.footnote.weight(.semibold))
                }
                .foregroundStyle(Theme.blueSolid)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
            }
            .buttonStyle(.plain)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 24)
    }

    private func roleColor(_ type: String) -> Color {
        switch type {
        case "business": return Theme.blueSolid
        case "collector": return Theme.spruce
        default: return Theme.coral
        }
    }
}
