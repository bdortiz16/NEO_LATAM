import SwiftUI

/// Pantalla de ingreso para un dispositivo ya vinculado: identidad Neo limpia, Face ID
/// inmediato y acceso alternativo con contraseña sin volver a pedir el número.
struct LoginView: View {
    @Environment(AppModel.self) private var app
    var playLaunchIntro: Bool = false
    var onLaunchIntroFinished: (() -> Void)? = nil

    @State private var attemptedAutomatically = false
    @State private var introFinished = false

    private enum ActiveSheet: Identifiable {
        case passwordLogin
        case reauth(SavedAccount)
        case forgetConfirmation

        var id: String {
            switch self {
            case .passwordLogin: return "passwordLogin"
            case .reauth(let acc): return "reauth-\(acc.id)"
            case .forgetConfirmation: return "forgetConfirmation"
            }
        }
    }

    @State private var activeSheet: ActiveSheet?

    private var showsMultiAccountPicker: Bool {
        app.savedAccounts.count >= 2 || app.savedAccounts.contains(where: { $0.accountType != "person" })
    }

    private var greetingTitle: String {
        if showsMultiAccountPicker {
            return "Bienvenido de nuevo"
        }
        if let first = app.rememberedFirstName, !first.isEmpty {
            return "Hola, \(first)"
        }
        return "Bienvenido de nuevo"
    }

    private var greetingSubtitle: String {
        if showsMultiAccountPicker {
            return "Elige tu cuenta para ingresar rápido con Face ID."
        }
        if let maskedPhone = app.rememberedMaskedPhone {
            return "Cuenta vinculada · \(maskedPhone)"
        }
        return "Tu cuenta Neo está protegida en este iPhone."
    }

    var body: some View {
        NeoLaunchAuthScaffold(
            playIntro: playLaunchIntro,
            onIntroFinished: {
                introFinished = true
                onLaunchIntroFinished?()
            },
            headerTitle: greetingTitle,
            headerSubtitle: greetingSubtitle,
            headerHeight: 174,
            isOverlayPresented: activeSheet != nil
        ) {
            Label("Dispositivo verificado", systemImage: "checkmark.shield.fill")
                .font(Theme.font(11.5, weight: .semibold, relativeTo: .caption))
                .foregroundStyle(.white)
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(.white.opacity(0.14), in: .capsule)
                .overlay {
                    Capsule().strokeBorder(.white.opacity(0.20), lineWidth: 0.8)
                }
        } sheetContent: {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(spacing: 16) {
                        if showsMultiAccountPicker {
                            SavedAccountsPickerCard(
                                accounts: app.savedAccounts,
                                embeddedInSheet: true
                            ) {
                                activeSheet = .passwordLogin
                            }
                        } else {
                            VStack(spacing: 18) {
                                HStack(spacing: 14) {
                                    if let initials = app.rememberedInitials, !initials.isEmpty {
                                        AvatarView(
                                            initials: initials,
                                            size: 56,
                                            seed: app.rememberedUserId ?? "neo",
                                            solidBlue: true
                                        )
                                        .shadow(color: Theme.blueSolid.opacity(0.22), radius: 12, y: 4)
                                    } else {
                                        NeoIsotype()
                                            .frame(width: 44, height: 44)
                                            .padding(6)
                                            .background(Theme.blueSolid.opacity(0.08), in: .circle)
                                    }

                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(verbatim: app.rememberedFirstName.map { "Cuenta de \($0)" } ?? "Cuenta Neo")
                                            .font(Theme.font(17, weight: .bold, relativeTo: .headline))
                                            .foregroundStyle(Theme.ink)
                                        if let maskedPhone = app.rememberedMaskedPhone {
                                            Text(verbatim: maskedPhone)
                                                .font(Theme.font(13, weight: .semibold, relativeTo: .footnote))
                                                .monospacedDigit()
                                                .foregroundStyle(.secondary)
                                        } else {
                                            Text("Acceso protegido con Face ID")
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }
                                    }

                                    Spacer(minLength: 0)
                                }

                                Button {
                                    if let single = app.savedAccounts.first {
                                        Task { await app.switchToSavedAccount(single) }
                                    } else {
                                        Task { await app.loginWithFaceID() }
                                    }
                                } label: {
                                    HStack(spacing: 14) {
                                        Image(systemName: "faceid")
                                            .font(.system(size: 24, weight: .medium))
                                            .foregroundStyle(.white)
                                            .frame(width: 46, height: 46)
                                            .background(Theme.blueSolid, in: .circle)
                                            .symbolEffect(.pulse, options: .repeating, isActive: app.isAuthenticating)

                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(app.isAuthenticating ? "Verificando Face ID…" : "Toca para entrar con Face ID")
                                                .font(Theme.font(15, weight: .bold, relativeTo: .subheadline))
                                                .foregroundStyle(Theme.ink)
                                            Text("Acceso rápido y seguro sin escribir claves")
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                        }

                                        Spacer(minLength: 0)

                                        Image(systemName: "chevron.right")
                                            .font(.caption.weight(.bold))
                                            .foregroundStyle(.tertiary)
                                    }
                                    .padding(13)
                                    .background(Color(red: 244 / 255, green: 246 / 255, blue: 253 / 255), in: .rect(cornerRadius: 18))
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                                            .stroke(Theme.blueSolid.opacity(0.10), lineWidth: 1)
                                    }
                                    .contentShape(.rect(cornerRadius: 18))
                                }
                                .buttonStyle(.plain)
                                .allowsHitTesting(!app.isAuthenticating)
                            }
                            .padding(.top, 4)
                        }

                        if let error = app.loginError {
                            ErrorBanner(message: error)
                                .transition(.move(edge: .bottom).combined(with: .opacity))
                        }
                    }
                    .padding(.horizontal, 22)
                    .padding(.top, 8)
                    .padding(.bottom, 14)
                }
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize)

                // Acciones inferiores fijas (misma infraestructura de ingreso y registro Neo)
                VStack(spacing: 10) {
                    if !showsMultiAccountPicker {
                        PrimaryButton(
                            title: "Ingresar con Face ID",
                            systemImage: "faceid",
                            isLoading: app.isAuthenticating
                        ) {
                            if let single = app.savedAccounts.first {
                                Task { await app.switchToSavedAccount(single) }
                            } else {
                                Task { await app.loginWithFaceID() }
                            }
                        }
                    }

                    Button {
                        activeSheet = .passwordLogin
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "person.2.badge.key.fill")
                                .font(.subheadline.weight(.semibold))
                            Text("Iniciar sesión o crear cuenta")
                                .font(Theme.font(15, weight: .bold, relativeTo: .body))
                        }
                        .foregroundStyle(showsMultiAccountPicker ? Color.white : Theme.blueSolid)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 15)
                        .background(
                            showsMultiAccountPicker ? Theme.blueSolid : Color(red: 242 / 255, green: 245 / 255, blue: 254 / 255),
                            in: Capsule()
                        )
                        .overlay {
                            if !showsMultiAccountPicker {
                                Capsule().strokeBorder(Theme.blueSolid.opacity(0.18), lineWidth: 1)
                            }
                        }
                        .shadow(
                            color: showsMultiAccountPicker ? Theme.blueSolid.opacity(0.24) : .clear,
                            radius: 12,
                            y: 5
                        )
                    }
                    .buttonStyle(.plain)

                    Button {
                        activeSheet = .forgetConfirmation
                    } label: {
                        Text("Olvidar cuentas de este iPhone")
                            .font(Theme.font(13, weight: .semibold, relativeTo: .footnote))
                            .foregroundStyle(.secondary)
                            .padding(.top, 4)
                            .padding(.bottom, 2)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 22)
                .padding(.top, 8)
            }
            .animation(.smooth, value: app.loginError)
        }
        .sensoryFeedback(.error, trigger: app.loginError) { _, newValue in newValue != nil }
        .onChange(of: app.reauthAccount) { _, account in
            if let account {
                activeSheet = .reauth(account)
            } else if case .reauth = activeSheet {
                activeSheet = nil
            }
        }
        .sheet(item: $activeSheet, onDismiss: {
            app.reauthAccount = nil
        }) { sheet in
            switch sheet {
            case .passwordLogin:
                AccountLoginSelectorSheet()
            case .reauth(let account):
                switch account.accountType {
                case "collector":
                    NavigationStack {
                        CollectorLoginView(initialIdentifier: account.subtitle) { user in
                            activeSheet = nil
                            app.reauthAccount = nil
                            app.didAuthenticate(user)
                            Task { await app.refreshSavedAccounts() }
                        }
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Cerrar") {
                                    activeSheet = nil
                                    app.reauthAccount = nil
                                }
                            }
                        }
                    }
                case "business":
                    NavigationStack {
                        BusinessAuthView(initialMode: .login, initialEmail: account.subtitle) { user in
                            activeSheet = nil
                            app.reauthAccount = nil
                            app.didAuthenticate(user)
                            Task { await app.refreshSavedAccounts() }
                        }
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Cerrar") {
                                    activeSheet = nil
                                    app.reauthAccount = nil
                                }
                            }
                        }
                    }
                default:
                    PasswordLoginSheet {
                        activeSheet = nil
                        app.reauthAccount = nil
                    }
                }
            case .forgetConfirmation:
                BankingConfirmationSheet(
                    icon: "person.crop.circle.badge.minus",
                    tint: Theme.negative,
                    title: "¿Olvidar las cuentas de este iPhone?",
                    message: "Desvincularemos las cuentas guardadas de este dispositivo para que puedas empezar desde cero.",
                    confirmTitle: "Olvidar cuentas",
                    cancelTitle: "Cancelar"
                ) {
                    await app.forgetDevice()
                }
            }
        }
        .task {
            await app.refreshSavedAccounts()
            if !playLaunchIntro {
                introFinished = true
            }
        }
        .task(id: introFinished) {
            guard introFinished else { return }
            guard !attemptedAutomatically else { return }
            attemptedAutomatically = true
            guard !app.didExplicitLogout else { return }
            guard app.savedAccounts.count < 2 else { return }
            try? await Task.sleep(for: .milliseconds(280))
            if let single = app.savedAccounts.first {
                await app.switchToSavedAccount(single)
            } else {
                await app.loginWithFaceID()
            }
        }
    }
}

// MARK: - Hoja de login con contraseña

struct PasswordLoginSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var embeddedInNavigationStack: Bool = false
    var onAuthenticated: (() -> Void)? = nil

    @State private var phoneDigits = ""
    @State private var password = ""
    @State private var errorMessage: String?
    @State private var stepUp: LoginStepUp?
    @State private var showForgot = false
    @State private var useAnotherAccount = false
    @FocusState private var focused: Field?

    private enum Field { case phone, password }

    private var savedPhone: String? { app.rememberedPhone }
    private var usingSavedPhone: Bool { savedPhone != nil && !useAnotherAccount }

    private var targetPhone: String {
        if let savedPhone, usingSavedPhone {
            return savedPhone
        }
        return phoneDigits
    }

    private var canSubmit: Bool {
        let phoneOk = usingSavedPhone || phoneDigits.filter(\.isASCIIDigit).count == 10
        return phoneOk && password.count >= 4
    }

    var body: some View {
        if embeddedInNavigationStack {
            loginContent
        } else {
            NavigationStack {
                loginContent
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Cancelar") { dismiss() }
                                .foregroundStyle(Theme.blueSolid)
                        }
                    }
            }
            .presentationDetents(stepUp == nil && !showForgot ? [.medium, .large] : [.large])
            .presentationDragIndicator(.visible)
        }
    }

    private var loginContent: some View {
        ZStack {
            BrandBackground()
            VStack(spacing: 20) {
                VStack(spacing: 10) {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 26, weight: .semibold))
                        .foregroundStyle(Theme.blueSolid)
                        .frame(width: 58, height: 58)
                        .background(Theme.blueSolid.opacity(0.11), in: .circle)
                    Text("Ingresa tu contraseña")
                            .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                            .foregroundStyle(Theme.ink)
                        Text(usingSavedPhone
                             ? "Escribe tu contraseña o PIN de Neo para continuar."
                             : "Escribe tu número de celular y contraseña de Neo.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.top, 8)

                    VStack(spacing: 14) {
                        if usingSavedPhone {
                            // Cuenta vinculada ya conocida: no pedimos volver a digitar el número
                            HStack(spacing: 12) {
                                AvatarView(
                                    initials: app.rememberedInitials ?? "N",
                                    size: 40,
                                    seed: app.rememberedUserId ?? "neo",
                                    solidBlue: true
                                )
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: app.rememberedFirstName.map { "Cuenta de \($0)" } ?? "Cuenta Neo")
                                        .font(.subheadline.weight(.bold))
                                        .foregroundStyle(Theme.ink)
                                    if let masked = app.rememberedMaskedPhone {
                                        Text(verbatim: masked)
                                            .font(.caption.weight(.medium))
                                            .monospacedDigit()
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Spacer(minLength: 4)
                                Button("Otro número") {
                                    withAnimation(.snappy) {
                                        useAnotherAccount = true
                                        errorMessage = nil
                                        focused = .phone
                                    }
                                }
                                .font(.caption.weight(.bold))
                                .foregroundStyle(Theme.blueSolid)
                            }
                            .padding(14)
                            .neoSurface(cornerRadius: 18)
                        } else {
                            VStack(alignment: .trailing, spacing: 6) {
                                HStack(spacing: 10) {
                                    Text(verbatim: "🇨🇴 +57")
                                        .font(.body.weight(.semibold))
                                        .padding(.horizontal, 12)
                                        .padding(.vertical, 14)
                                        .glassEffect(.regular, in: .rect(cornerRadius: 16))

                                    TextField("300 123 4567", text: $phoneDigits)
                                        .keyboardType(.numberPad)
                                        .textContentType(.telephoneNumber)
                                        .monospacedDigit()
                                        .focused($focused, equals: .phone)
                                        .padding(14)
                                        .glassEffect(.regular, in: .rect(cornerRadius: 16))
                                        .onChange(of: phoneDigits) {
                                            var digits = phoneDigits.filter(\.isASCIIDigit)
                                            if digits.count == 12 && digits.hasPrefix("57") {
                                                digits = String(digits.dropFirst(2))
                                            }
                                            let cleaned = String(digits.prefix(10))
                                            if cleaned != phoneDigits { phoneDigits = cleaned }
                                        }
                                }
                                if savedPhone != nil {
                                    Button("Usar mi cuenta guardada") {
                                        withAnimation(.snappy) {
                                            useAnotherAccount = false
                                            errorMessage = nil
                                            focused = .password
                                        }
                                    }
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(Theme.blueSolid)
                                }
                            }
                        }

                        SecureField("Contraseña o PIN", text: $password)
                            .textContentType(.password)
                            .focused($focused, equals: .password)
                            .padding(16)
                            .glassEffect(.regular, in: .rect(cornerRadius: 16))

                        HStack {
                            Spacer()
                            Button("¿Olvidaste tu contraseña?") {
                                showForgot = true
                            }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.blueSolid)
                        }

                        if let error = errorMessage {
                            ErrorBanner(message: error)
                        }
                    }

                    Spacer()

                    PrimaryButton(
                        title: "Ingresar",
                        isLoading: app.isAuthenticating,
                        isEnabled: canSubmit
                    ) {
                        Task {
                            errorMessage = nil
                            switch await app.loginWithPassword(phone: targetPhone, password: password) {
                            case .success:
                                if let onAuthenticated { onAuthenticated() } else { dismiss() }
                            case .stepUp(let challenge):
                                stepUp = challenge
                            case .failed:
                                errorMessage = app.loginError ?? "Celular o contraseña incorrectos"
                            }
                        }
                    }
                }
                .padding(24)
            }
            .navigationDestination(item: $stepUp) { challenge in
                NewDeviceVerificationView(stepUp: challenge) {
                    if let onAuthenticated { onAuthenticated() } else { dismiss() }
                }
                .background(BrandBackground())
            }
            .navigationDestination(isPresented: $showForgot) {
                ForgotPasswordView(
                    initialPhone: usingSavedPhone ? nil : phoneDigits,
                    rememberedPhone: usingSavedPhone ? savedPhone : nil
                ) {
                    if let onAuthenticated { onAuthenticated() } else { dismiss() }
                }
                .background(BrandBackground())
            }
            .onAppear {
                focused = usingSavedPhone ? .password : .phone
            }
    }
}

private struct ForgotPasswordView: View {
    @Environment(AppModel.self) private var app
    @State private var phoneDigits: String
    @State private var useCustomPhone: Bool
    @State private var newPassword = ""
    @State private var confirmPassword = ""
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var stepUp: LoginStepUp?
    private let rememberedPhone: String?
    var onAuthenticated: () -> Void

    init(initialPhone: String?, rememberedPhone: String?, onAuthenticated: @escaping () -> Void) {
        self.rememberedPhone = rememberedPhone
        _phoneDigits = State(initialValue: initialPhone ?? "")
        _useCustomPhone = State(initialValue: rememberedPhone == nil)
        self.onAuthenticated = onAuthenticated
    }

    private var targetPhone: String {
        if let rememberedPhone, !useCustomPhone { return rememberedPhone }
        return phoneDigits
    }

    private var canSubmit: Bool {
        let phoneOk = (rememberedPhone != nil && !useCustomPhone) || phoneDigits.filter(\.isASCIIDigit).count == 10
        return phoneOk
            && newPassword.count >= 4
            && newPassword == confirmPassword
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 20) {
                VStack(spacing: 8) {
                    Image(systemName: "key.fill")
                        .font(.system(size: 32))
                        .foregroundStyle(Theme.blueSolid)
                        .frame(width: 60, height: 60)
                        .background(Theme.blueSolid.opacity(0.1), in: .circle)
                    Text("Recuperar contraseña")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Theme.ink)
                    Text("Elige tu nueva contraseña. Luego confirmaremos tu identidad con códigos y, si tienes verificación aprobada, con tu rostro.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .padding(.top, 8)

                VStack(spacing: 14) {
                    if let _ = rememberedPhone, !useCustomPhone {
                        HStack(spacing: 12) {
                            AvatarView(
                                initials: app.rememberedInitials ?? "N",
                                size: 38,
                                seed: app.rememberedUserId ?? "neo",
                                solidBlue: true
                            )
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: app.rememberedFirstName.map { "Cuenta de \($0)" } ?? "Cuenta Neo")
                                    .font(.subheadline.weight(.bold))
                                if let masked = app.rememberedMaskedPhone {
                                    Text(verbatim: masked)
                                        .font(.caption)
                                        .monospacedDigit()
                                        .foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            Button("Cambiar") {
                                useCustomPhone = true
                            }
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.blueSolid)
                        }
                        .padding(14)
                        .neoSurface(cornerRadius: 18)
                    } else {
                        HStack(spacing: 10) {
                            Text(verbatim: "🇨🇴 +57")
                                .font(.body.weight(.semibold))
                                .padding(.horizontal, 12)
                                .padding(.vertical, 14)
                                .glassEffect(.regular, in: .rect(cornerRadius: 16))

                            TextField("300 123 4567", text: $phoneDigits)
                                .keyboardType(.numberPad)
                                .textContentType(.telephoneNumber)
                                .monospacedDigit()
                                .padding(14)
                                .glassEffect(.regular, in: .rect(cornerRadius: 16))
                                .onChange(of: phoneDigits) {
                                    var digits = phoneDigits.filter(\.isASCIIDigit)
                                    if digits.count == 12 && digits.hasPrefix("57") {
                                        digits = String(digits.dropFirst(2))
                                    }
                                    let cleaned = String(digits.prefix(10))
                                    if cleaned != phoneDigits { phoneDigits = cleaned }
                                }
                        }
                    }

                    SecureField("Nueva contraseña (mínimo 4 caracteres)", text: $newPassword)
                        .textContentType(.newPassword)
                        .padding(14)
                        .glassEffect(.regular, in: .rect(cornerRadius: 16))

                    SecureField("Confirmar nueva contraseña", text: $confirmPassword)
                        .textContentType(.newPassword)
                        .padding(14)
                        .glassEffect(.regular, in: .rect(cornerRadius: 16))

                    if !confirmPassword.isEmpty && newPassword != confirmPassword {
                        Text("Las contraseñas no coinciden.")
                            .font(.caption)
                            .foregroundStyle(Theme.negative)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }
                }

                PrimaryButton(
                    title: "Continuar",
                    isLoading: isLoading,
                    isEnabled: canSubmit
                ) {
                    Task { await submit() }
                }
            }
            .padding(24)
        }
        .scrollIndicators(.hidden)
        .navigationTitle("Recuperar contraseña")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $stepUp) { challenge in
            NewDeviceVerificationView(stepUp: challenge, isPasswordReset: true) {
                onAuthenticated()
            }
            .background(BrandBackground())
        }
    }

    private func submit() async {
        isLoading = true
        errorMessage = nil
        defer { isLoading = false }
        if let challenge = await app.startPasswordReset(phone: targetPhone, newPassword: newPassword) {
            stepUp = challenge
        } else {
            errorMessage = app.loginError ?? String(localized: "No pudimos iniciar la recuperación.")
        }
    }
}

#Preview {
    LoginView()
        .appEnvironment(.preview(route: .login))
}
