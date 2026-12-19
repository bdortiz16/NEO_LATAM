import SwiftUI
import UIKit

// MARK: - Selector de Acción (Iniciar sesión / Crear cuenta) y Tipo de Usuario (Recaudador · Empresa · Persona)

struct AccountLoginSelectorSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var app

    enum AuthIntent: String, CaseIterable {
        case login = "Iniciar sesión"
        case register = "Crear cuenta"
    }

    enum Destination: Hashable {
        case loginCollector
        case loginBusiness
        case loginPerson
        case registerCollector
        case registerBusiness
    }

    @State private var intent: AuthIntent = .login
    @State private var destination: Destination?
    @State private var showPersonRegistration = false

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(intent == .login ? "Iniciar sesión" : "Crear cuenta")
                                .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                                .foregroundStyle(Theme.ink)
                            Text(
                                intent == .login
                                    ? "Elige el tipo de cuenta con la que vas a ingresar en este iPhone."
                                    : "Elige qué tipo de cuenta nueva quieres crear en Neo."
                            )
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.top, 4)

                        // Selector limpio: Iniciar sesión vs Crear cuenta
                        HStack(spacing: 6) {
                            ForEach(AuthIntent.allCases, id: \.self) { option in
                                let active = intent == option
                                Button {
                                    withAnimation(.snappy(duration: 0.22)) {
                                        intent = option
                                    }
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: option == .login ? "person.badge.key.fill" : "person.crop.circle.badge.plus")
                                            .font(.caption.weight(.bold))
                                        Text(option.rawValue)
                                            .font(Theme.font(14, weight: .bold, relativeTo: .subheadline))
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 11)
                                    .foregroundStyle(active ? .white : Theme.ink)
                                    .background(
                                        active ? Theme.blueSolid : Color.clear,
                                        in: .rect(cornerRadius: 12)
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(4)
                        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 16))

                        roleOption(
                            icon: "qrcode.viewfinder",
                            tint: Theme.spruce,
                            badge: "Brasil · Perú",
                            title: "1. Recaudador",
                            subtitle: intent == .login
                                ? "Ingresa con tu correo y contraseña de recaudador."
                                : "Crea tu cuenta de recaudador (persona o empresa) y verifica con Sumsub."
                        ) {
                            destination = intent == .login ? .loginCollector : .registerCollector
                        }

                        roleOption(
                            icon: "building.2.fill",
                            tint: Theme.blueSolid,
                            badge: "Neo Empresas",
                            title: "2. Empresa",
                            subtitle: intent == .login
                                ? "Ingresa con tu correo corporativo, contraseña y código OTP."
                                : "Registra tu empresa colombiana para recibir recaudos en COP y dispersar."
                        ) {
                            destination = intent == .login ? .loginBusiness : .registerBusiness
                        }

                        roleOption(
                            icon: "person.fill",
                            tint: Theme.coral,
                            badge: "Cuenta personal",
                            title: "3. Persona",
                            subtitle: intent == .login
                                ? "Ingresa con tu celular y contraseña personal de Neo."
                                : "Abre tu cuenta personal de Neo en minutos con tu celular."
                        ) {
                            if intent == .login {
                                destination = .loginPerson
                            } else {
                                showPersonRegistration = true
                            }
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle(intent == .login ? "Iniciar sesión" : "Crear cuenta")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { dismiss() }
                }
            }
            .navigationDestination(item: $destination) { dest in
                switch dest {
                case .loginCollector:
                    CollectorLoginView { user in
                        app.user = user
                        app.rememberProfileHint(user)
                        app.didAuthenticate(user)
                        Task { await app.refreshSavedAccounts() }
                        dismiss()
                    }
                case .registerCollector:
                    CollectorRegistrationView { user in
                        app.user = user
                        app.rememberProfileHint(user)
                        app.didAuthenticate(user)
                        Task { await app.refreshSavedAccounts() }
                        dismiss()
                    }
                case .loginBusiness:
                    BusinessAuthView(initialMode: .login) { user in
                        app.user = user
                        app.rememberProfileHint(user)
                        app.didAuthenticate(user)
                        Task { await app.refreshSavedAccounts() }
                        dismiss()
                    }
                case .registerBusiness:
                    BusinessAuthView(initialMode: .signup) { user in
                        app.user = user
                        app.rememberProfileHint(user)
                        app.didAuthenticate(user)
                        Task { await app.refreshSavedAccounts() }
                        dismiss()
                    }
                case .loginPerson:
                    PasswordLoginSheet(embeddedInNavigationStack: true) {
                        dismiss()
                    }
                }
            }
            .fullScreenCover(isPresented: $showPersonRegistration) {
                OnboardingFlowView(startAtPhone: true) {
                    showPersonRegistration = false
                    dismiss()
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

    @State private var identifier: String
    @State private var password = ""
    @State private var isSubmitting = false
    @State private var errorMessage: String?

    init(initialIdentifier: String = "", onAuthenticated: @escaping (User) -> Void) {
        self.onAuthenticated = onAuthenticated
        _identifier = State(initialValue: initialIdentifier)
    }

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
            let pubKey = await app.devicePublicKeyForSession()
            let req = LoginCollectorRequest(
                identifier: identifier.trimmingCharacters(in: .whitespacesAndNewlines),
                password: password,
                deviceName: UIDevice.current.name,
                devicePublicKey: pubKey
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
    var embeddedInSheet: Bool = false
    let onAddAnother: () -> Void

    var body: some View {
        let content = VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Cuentas en este iPhone")
                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Spacer()
                Label("Face ID", systemImage: "faceid")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.blueSolid)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Theme.blueSolid.opacity(0.08), in: .capsule)
            }

            VStack(spacing: 10) {
                ForEach(accounts) { acc in
                    let isLoadingRow = app.authenticatingAccountId == acc.id
                    let isOtherDisabled = app.isAuthenticating && !isLoadingRow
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
                                Text(isLoadingRow ? "Ingresando…" : acc.subtitle)
                                    .font(.caption)
                                    .foregroundStyle(isLoadingRow ? Theme.blueSolid : .secondary)
                                    .lineLimit(1)
                            }

                            Spacer(minLength: 4)

                            if isLoadingRow {
                                ProgressView()
                                    .tint(Theme.blueSolid)
                                    .controlSize(.regular)
                            } else {
                                Image(systemName: "faceid")
                                    .font(.title3)
                                    .foregroundStyle(Theme.blueSolid)
                            }
                        }
                        .padding(13)
                        .background(
                            isLoadingRow ? Theme.blueSolid.opacity(0.11) : Color(red: 244 / 255, green: 246 / 255, blue: 253 / 255),
                            in: .rect(cornerRadius: 18)
                        )
                        .overlay {
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .stroke(
                                    isLoadingRow ? Theme.blueSolid.opacity(0.42) : Theme.blueSolid.opacity(0.08),
                                    lineWidth: isLoadingRow ? 1.3 : 1
                                )
                        }
                        .opacity(isOtherDisabled ? 0.55 : 1)
                    }
                    .buttonStyle(.plain)
                    .allowsHitTesting(!app.isAuthenticating)
                }
            }

            Button(action: onAddAnother) {
                HStack(spacing: 8) {
                    Image(systemName: "plus.circle.fill")
                    Text("Agregar otra cuenta (Recaudador, Empresa o Persona)")
                        .font(.footnote.weight(.semibold))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .foregroundStyle(Theme.blueSolid)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
            }
            .buttonStyle(.plain)
            .allowsHitTesting(!app.isAuthenticating)
        }
        .frame(maxWidth: .infinity, alignment: .leading)

        if embeddedInSheet {
            content
        } else {
            content
                .padding(18)
                .neoSurface(cornerRadius: 24)
        }
    }

    private func roleColor(_ type: String) -> Color {
        switch type {
        case "business": return Theme.blueSolid
        case "collector": return Theme.spruce
        default: return Theme.coral
        }
    }
}
