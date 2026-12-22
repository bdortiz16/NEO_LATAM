import SwiftUI
import UIKit

/// Hub principal de Perfil e Identidad inspirado en un diseño limpio y minimalista:
/// sin opciones muertas y sin fila de 4x1000 (CuyPay no cobra 4x1000).
struct ProfileView: View {
    @Environment(AppModel.self) private var app
    @Environment(WalletStore.self) private var store

    @State private var editContactTarget: EditContactProfileSheet.Target?
    @State private var showReceiveSheet = false
    @State private var showSavingsSheet = false
    @State private var showLoansSheet = false
    @State private var showNotificationsSheet = false
    @State private var showHelpSheet = false
    @State private var showKYCSheet = false
    @State private var confirmLogout = false
    @State private var showDeleteAccountSheet = false

    var body: some View {
        ZStack {
            BrandBackground()

            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let user = app.user {
                        userHeaderButton(for: user)

                        if user.hasPlaceholderContact {
                            contactWarningCard
                        }
                    }

                    // Tarjeta destacada: Recibe dinero al instante · Elige tus llaves Bre-B
                    Button {
                        if app.isKYCApproved {
                            showReceiveSheet = true
                        } else {
                            showKYCSheet = true
                        }
                    } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "key.horizontal.fill")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(Theme.spruce)
                                .frame(width: 38, height: 38)
                                .background(Theme.spruce.opacity(0.12), in: .circle)

                            VStack(alignment: .leading, spacing: 3) {
                                Text("Recibe dinero al instante")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(.primary)
                                Text(
                                    store.brebKey.map { "Tu llave activa: \($0.alias)" }
                                        ?? "Genera y activa tu llave Bre-B al instante"
                                )
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            }

                            Spacer()

                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.secondary)
                        }
                        .padding(18)
                        .contentShape(.rect(cornerRadius: 20))
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 20))

                    // Lista limpia de secciones funcionales (sin 4x1000)
                    VStack(spacing: 0) {
                        hubButtonRow(
                            icon: "lock.rotation",
                            title: "Bolsillo de Ahorro",
                            subtitle: "Bloquea a 30, 60, 90, 180 o 360 días y gana intereses"
                        ) {
                            if app.isKYCApproved {
                                showSavingsSheet = true
                            } else {
                                showKYCSheet = true
                            }
                        }

                        Divider().padding(.leading, 56)

                        hubButtonRow(
                            icon: "banknote",
                            title: "Créditos Neo",
                            subtitle: "Solicita de 30 a 360 días con Pagaré electrónico"
                        ) {
                            if app.isKYCApproved {
                                showLoansSheet = true
                            } else {
                                showKYCSheet = true
                            }
                        }

                        Divider().padding(.leading, 56)

                        NavigationLink {
                            AccountConfigurationView()
                        } label: {
                            hubRowContent(
                                icon: "gearshape",
                                title: "Configurar",
                                subtitle: "Mis datos, tarjeta, llaves y límites"
                            )
                        }
                        .buttonStyle(.plain)

                        Divider().padding(.leading, 56)

                        NavigationLink {
                            SecurityCenterView()
                        } label: {
                            hubRowContent(
                                icon: "shield",
                                title: "Centro de Seguridad",
                                subtitle: "Rostro, Face ID, contraseña y dispositivos"
                            )
                        }
                        .buttonStyle(.plain)

                        Divider().padding(.leading, 56)

                        NavigationLink {
                            LegalDocumentsHubView()
                        } label: {
                            hubRowContent(
                                icon: "doc.text",
                                title: "Documentos",
                                subtitle: "Pagarés, Paz y Salvo, Certificados de ahorro y términos"
                            )
                        }
                        .buttonStyle(.plain)

                        Divider().padding(.leading, 56)

                        ShareLink(
                            item: URL(string: "https://neolatam.com")!,
                            subject: Text("Únete a Neo"),
                            message: Text("Envía y recibe al instante con Bre-B, usa tu tarjeta virtual en Apple Pay y ahorra sin 4x1000 en Neo: https://neolatam.com")
                        ) {
                            hubRowContent(
                                icon: "person.badge.plus",
                                title: "Invitar a Neo",
                                subtitle: "Comparte la app con amigos y familiares"
                            )
                        }
                        .buttonStyle(.plain)

                        Divider().padding(.leading, 56)

                        hubButtonRow(
                            icon: "trash",
                            title: "Eliminar cuenta",
                            subtitle: "Cierre definitivo de acceso (retención legal financiera)",
                            tint: Theme.negative
                        ) {
                            showDeleteAccountSheet = true
                        }

                        Divider().padding(.leading, 56)

                        hubButtonRow(
                            icon: "arrow.turn.down.left",
                            title: "Salir de la aplicación",
                            subtitle: nil,
                            tint: Theme.negative
                        ) {
                            confirmLogout = true
                        }
                    }
                    .padding(.vertical, 4)
                    .glassEffect(.regular, in: .rect(cornerRadius: 24))

                    footerVersionLabel
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 32)
            }
        }
        .navigationTitle("Tu cuenta")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    showHelpSheet = true
                } label: {
                    Image(systemName: "questionmark.circle")
                }
                .accessibilityLabel(Text("Ayuda y soporte"))

                Button {
                    showNotificationsSheet = true
                } label: {
                    Image(systemName: store.unreadNotificationsCount > 0 ? "bell.badge.fill" : "bell")
                }
                .accessibilityLabel(Text("Notificaciones"))
            }
        }
        .sheet(item: $editContactTarget) { target in
            EditContactProfileSheet(target: target)
        }
        .sheet(isPresented: $showReceiveSheet) {
            ReceiveView()
                .presentationDetents([.fraction(0.88), .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showSavingsSheet) {
            SavingsView()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showLoansSheet) {
            LoansView()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showNotificationsSheet) {
            NotificationsSheet()
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showHelpSheet) {
            HelpSupportSheet()
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showKYCSheet) {
            KYCFlowSheet()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showDeleteAccountSheet) {
            DeleteAccountSheet()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $confirmLogout) {
            BankingConfirmationSheet(
                icon: "rectangle.portrait.and.arrow.right",
                tint: Theme.negative,
                title: "¿Quieres cerrar tu sesión?",
                message: "Tu cuenta y la llave segura seguirán vinculadas a este iPhone. Podrás volver a entrar rápido con Face ID o tu contraseña.",
                confirmTitle: "Cerrar sesión",
                cancelTitle: "Seguir en Neo"
            ) {
                await app.logout()
            }
        }
        .task {
            await app.refreshUser()
            if !store.brebKeyLoaded {
                await store.refreshBrebKey()
            }
        }
    }

    // MARK: - Subvistas del Hub

    private func userHeaderButton(for user: User) -> some View {
        NavigationLink {
            MyPersonalDataView()
        } label: {
            HStack(spacing: 14) {
                AvatarView(initials: user.initials, size: 58, seed: user.id)

                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(verbatim: user.displayFullName)
                            .font(.title3.weight(.bold))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        StatusBadge(text: user.kycStatus.badgeText, color: user.kycStatus.badgeColor)
                    }

                    let keyPart = store.brebKey.map { "Llave \($0.alias)" } ?? "Cuenta COP"
                    Text(verbatim: "\(keyPart) · \(user.formattedPhone)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)

                    if !user.hasPlaceholderEmail {
                        HStack(spacing: 4) {
                            Text(verbatim: user.email)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                            if user.emailVerified == true {
                                Image(systemName: "checkmark.seal.fill")
                                    .font(.caption2)
                                    .foregroundStyle(Theme.positive)
                            }
                        }
                    }
                }

                Spacer(minLength: 4)

                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 6)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var contactWarningCard: some View {
        Button {
            if let user = app.user, user.hasPlaceholderEmail && (!user.hasPlaceholderName || user.identityLocked == true || user.kycStatus == .approved) {
                editContactTarget = .email
            } else {
                editContactTarget = .all
            }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(Theme.warning)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Completa tu correo y datos reales")
                        .font(.footnote.weight(.bold))
                        .foregroundStyle(.primary)
                    Text("Necesario para emitir Pagarés, recibir alertas y vincular tu tarjeta virtual a Apple Wallet.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
            }
            .padding(14)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.tint(Theme.warning.opacity(0.14)), in: .rect(cornerRadius: 18))
    }

    private func hubButtonRow(
        icon: String,
        title: LocalizedStringKey,
        subtitle: LocalizedStringKey?,
        tint: Color = .primary,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            hubRowContent(icon: icon, title: title, subtitle: subtitle, tint: tint)
        }
        .buttonStyle(.plain)
    }

    private func hubRowContent(
        icon: String,
        title: LocalizedStringKey,
        subtitle: LocalizedStringKey?,
        tint: Color = .primary
    ) -> some View {
        HStack(spacing: 16) {
            Image(systemName: icon)
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(tint == .primary ? Theme.spruce : tint)
                .frame(width: 28)

            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(tint)
                if let subtitle {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                }
            }

            Spacer(minLength: 8)

            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 15)
        .contentShape(.rect)
    }

    private var footerVersionLabel: some View {
        let appVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "2.0"
        let modeSuffix = app.environment.isMock ? " · demo" : ""
        return VStack(spacing: 2) {
            Text(verbatim: "Neo \(appVersion)\(modeSuffix) · Sin cobro de 4x1000")
                .font(.caption2.weight(.medium))
                .foregroundStyle(.secondary)
            Text("Operado por XATECH SERVICES S.A.S. · NIT 901.799.579")
                .font(.caption2)
                .foregroundStyle(.tertiary)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
    }
}

// MARK: - Subvista: Mis datos (identidad verificada + contacto estilo bancario)

private struct MyPersonalDataView: View {
    @Environment(AppModel.self) private var app
    @State private var editTarget: EditContactProfileSheet.Target?
    @State private var showHelp = false
    @State private var showKYC = false
    @State private var faceRequired = false

    private var nameLocked: Bool {
        app.user?.identityLocked == true || app.user?.kycStatus == .approved
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                if let user = app.user {
                    VStack(alignment: .leading, spacing: 18) {
                        // Tarjeta de identidad (titular + documento verificado)
                        GlassCard(cornerRadius: 24, padding: 18) {
                            VStack(alignment: .leading, spacing: 14) {
                                HStack(spacing: 14) {
                                    AvatarView(initials: user.initials, size: 54, seed: user.id, solidBlue: true)
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(verbatim: user.displayFullName)
                                            .font(.headline.weight(.bold))
                                        StatusBadge(text: user.kycStatus.badgeText, color: user.kycStatus.badgeColor)
                                    }
                                    Spacer(minLength: 0)
                                }

                                Divider()

                                if user.kycStatus == .approved {
                                    DetailRow(
                                        title: "Documento",
                                        value: user.documentSummary ?? String(localized: "Verificado con Sumsub"),
                                        systemImage: "person.text.rectangle"
                                    )
                                    DetailRow(
                                        title: "Nivel de cuenta",
                                        value: user.tier == .full ? String(localized: "Completa · Sin 4x1000") : String(localized: "Básica"),
                                        systemImage: "rosette"
                                    )

                                    HStack(alignment: .top, spacing: 10) {
                                        Image(systemName: "lock.fill")
                                            .font(.footnote.weight(.semibold))
                                            .foregroundStyle(Theme.blueSolid)
                                            .padding(.top, 2)
                                        Text("Tu nombre y documento provienen de tu verificación oficial y no se editan desde la app.")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }

                                    Button {
                                        showHelp = true
                                    } label: {
                                        Label("¿Hay un error en tu nombre? Contactar soporte", systemImage: "headphones")
                                            .font(.footnote.weight(.semibold))
                                            .foregroundStyle(Theme.blueSolid)
                                    }
                                    .padding(.top, 2)
                                } else {
                                    DetailRow(
                                        title: "Nombre del titular",
                                        value: user.hasPlaceholderName ? String(localized: "Sin completar") : user.displayFullName,
                                        systemImage: "person.fill"
                                    )

                                    HStack(spacing: 12) {
                                        Button {
                                            editTarget = .name
                                        } label: {
                                            Label("Editar nombre", systemImage: "pencil")
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(Theme.blueSolid)
                                        }

                                        Spacer()

                                        if user.kycStatus != .pending {
                                            Button {
                                                showKYC = true
                                            } label: {
                                                Label("Verificar identidad", systemImage: "person.badge.shield.checkmark")
                                                    .font(.subheadline.weight(.semibold))
                                                    .foregroundStyle(Theme.spruce)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Sección de contacto (cada dato independiente)
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Datos de contacto")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 4)

                            GlassCard(cornerRadius: 24, padding: 18) {
                                VStack(alignment: .leading, spacing: 16) {
                                    contactRow(
                                        icon: "envelope.fill",
                                        label: "Correo electrónico",
                                        value: user.hasPlaceholderEmail ? String(localized: "Sin registrar") : user.email,
                                        badgeText: user.hasPlaceholderEmail ? "Pendiente" : (user.emailVerified == true ? "Verificado" : "Sin verificar"),
                                        badgeColor: user.hasPlaceholderEmail ? Theme.warning : (user.emailVerified == true ? Theme.positive : Theme.warning),
                                        actionTitle: user.hasPlaceholderEmail ? "Agregar" : "Cambiar"
                                    ) {
                                        editTarget = .email
                                    }

                                    if !user.hasPlaceholderEmail && user.emailVerified != true {
                                        Button {
                                            editTarget = .verifyEmail
                                        } label: {
                                            Label("Verificar este correo con un código", systemImage: "checkmark.shield")
                                                .font(.caption.weight(.semibold))
                                                .foregroundStyle(Theme.blueSolid)
                                        }
                                        .padding(.leading, 38)
                                    }

                                    Divider()

                                    contactRow(
                                        icon: "phone.fill",
                                        label: "Celular (WhatsApp)",
                                        value: user.formattedPhone,
                                        badgeText: "Verificado",
                                        badgeColor: Theme.positive,
                                        actionTitle: "Cambiar"
                                    ) {
                                        editTarget = .phone
                                    }
                                }
                            }
                        }

                        // Cómo protegemos los cambios
                        GlassCard(cornerRadius: 20, padding: 16) {
                            VStack(alignment: .leading, spacing: 10) {
                                Label("Protección bancaria en tus cambios", systemImage: "shield.lefthalf.filled")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(Theme.spruce)
                                if faceRequired {
                                    Label("Validamos tu rostro primero antes de cambiar tu celular o correo.", systemImage: "faceid")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Label("Confirmamos el nuevo dato con un código de 6 dígitos.", systemImage: "number.circle")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Label("A estos canales llegan alertas de movimientos, tarjeta virtual y Apple Wallet.", systemImage: "bell.badge")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 10)
                    .padding(.bottom, 32)
                }
            }
        }
        .navigationTitle("Mis datos")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editTarget) { target in
            EditContactProfileSheet(target: target)
        }
        .sheet(isPresented: $showHelp) {
            HelpSupportSheet()
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showKYC) {
            KYCFlowSheet()
                .presentationDragIndicator(.visible)
        }
        .task {
            await app.refreshUser()
            if let sec = try? await app.api.securitySettings() {
                faceRequired = sec.faceRequired == true
            }
        }
    }

    private func contactRow(
        icon: String,
        label: LocalizedStringKey,
        value: String,
        badgeText: LocalizedStringKey,
        badgeColor: Color,
        actionTitle: LocalizedStringKey,
        action: @escaping () -> Void
    ) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.body.weight(.semibold))
                .foregroundStyle(Theme.blueSolid)
                .frame(width: 26)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(label)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    StatusBadge(text: badgeText, color: badgeColor)
                }
                Text(verbatim: value)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            Button(action: action) {
                Text(actionTitle)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Theme.blueSolid)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Theme.blueSolid.opacity(0.1), in: .capsule)
            }
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Subvista 1: Configurar (Tarjeta, Cuenta, Llaves, Límites, Perfil)

private struct AccountConfigurationView: View {
    @Environment(AppModel.self) private var app
    @State private var editTarget: EditContactProfileSheet.Target?
    @State private var showReceive = false
    @State private var showCard = false
    @State private var showSavings = false
    @State private var showLoans = false
    @State private var showKYC = false

    private var nameLocked: Bool {
        app.user?.identityLocked == true || app.user?.kycStatus == .approved
    }

    var body: some View {
        ZStack {
            BrandBackground()
            List {
                if let user = app.user {
                    Section("Mis datos") {
                        Button {
                            editTarget = .phone
                        } label: {
                            HStack {
                                Label("Celular", systemImage: "phone.badge.checkmark")
                                Spacer()
                                Text(verbatim: user.formattedPhone)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                Image(systemName: "chevron.right")
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .foregroundStyle(.primary)

                        Button {
                            editTarget = .email
                        } label: {
                            HStack {
                                Label("Correo electrónico", systemImage: "envelope.badge.shield.half.filled")
                                Spacer()
                                Text(verbatim: user.hasPlaceholderEmail ? "Pendiente" : user.email)
                                    .font(.footnote)
                                    .foregroundStyle(user.hasPlaceholderEmail ? Theme.warning : .secondary)
                                    .lineLimit(1)
                                Image(systemName: "chevron.right")
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .foregroundStyle(.primary)

                        if nameLocked {
                            NavigationLink {
                                MyPersonalDataView()
                            } label: {
                                HStack {
                                    Label("Titular y documento", systemImage: "person.text.rectangle")
                                    Spacer()
                                    Text(verbatim: user.displayFullName)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                    Image(systemName: "lock.fill")
                                        .font(.caption2)
                                        .foregroundStyle(Theme.blueSolid)
                                }
                            }
                        } else {
                            Button {
                                editTarget = .name
                            } label: {
                                HStack {
                                    Label("Nombre del titular", systemImage: "person.text.rectangle")
                                    Spacer()
                                    Text(verbatim: user.displayFullName)
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                    Image(systemName: "chevron.right")
                                        .font(.caption2)
                                        .foregroundStyle(.tertiary)
                                }
                            }
                            .foregroundStyle(.primary)
                        }
                    }
                    .listRowBackground(Rectangle().fill(.thinMaterial))

                    Section("Productos y límites de tu cuenta") {
                        Button {
                            if app.isKYCApproved { showReceive = true } else { showKYC = true }
                        } label: {
                            HStack {
                                Label("Mi llave Bre-B", systemImage: "key.fill")
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .foregroundStyle(.primary)

                        Button {
                            if app.isKYCApproved { showSavings = true } else { showKYC = true }
                        } label: {
                            HStack {
                                Label("Bolsillo de Ahorro", systemImage: "lock.rotation")
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .foregroundStyle(.primary)

                        Button {
                            if app.isKYCApproved { showLoans = true } else { showKYC = true }
                        } label: {
                            HStack {
                                Label("Créditos Neo", systemImage: "banknote.fill")
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption2)
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .foregroundStyle(.primary)

                        NavigationLink {
                            BeneficiariesView()
                        } label: {
                            Label("Beneficiarios inscritos", systemImage: "person.2.fill")
                        }

                        NavigationLink {
                            LimitsView()
                        } label: {
                            Label("Límites transaccionales", systemImage: "gauge.with.dots.needle.67percent")
                        }
                    }
                    .listRowBackground(Rectangle().fill(.thinMaterial))

                    Section("Verificación de identidad") {
                        Button {
                            showKYC = true
                        } label: {
                            HStack {
                                Label("Estado KYC", systemImage: "checkmark.shield")
                                Spacer()
                                StatusBadge(text: user.kycStatus.badgeText, color: user.kycStatus.badgeColor)
                            }
                        }
                        .foregroundStyle(.primary)

                        if let doc = user.documentSummary {
                            HStack {
                                Label("Documento", systemImage: "doc.plaintext")
                                Spacer()
                                Text(verbatim: doc)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        HStack {
                            Label("Nivel de cuenta", systemImage: "rosette")
                            Spacer()
                            Text(user.tier == .full ? LocalizedStringKey("Completo") : LocalizedStringKey("Básico"))
                                .foregroundStyle(.secondary)
                        }
                    }
                    .listRowBackground(Rectangle().fill(.thinMaterial))
                }
            }
            .scrollContentBackground(.hidden)
        }
        .navigationTitle("Configurar")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editTarget) { target in
            EditContactProfileSheet(target: target)
        }
        .sheet(isPresented: $showReceive) {
            ReceiveView()
                .presentationDetents([.fraction(0.88), .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showCard) {
            CardView()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showSavings) {
            SavingsView()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showLoans) {
            LoansView()
                .presentationDragIndicator(.visible)
        }
        .sheet(isPresented: $showKYC) {
            KYCFlowSheet()
        }
    }
}

// MARK: - Subvista 2: Centro de Seguridad (Biometría, Validación Facial, Contraseña, Bloqueo automático, Dispositivos)

private struct SecurityCenterView: View {
    @Environment(AppModel.self) private var app
    @AppStorage(AppModel.autoLockKey) private var autoLockInterval: Int = 60

    @State private var devices: [Device] = []
    @State private var devicesLoaded = false
    @State private var hasPassword = true
    @State private var faceRequired = false
    @State private var showChangePassword = false
    @State private var deviceToRemove: Device?
    @State private var confirmForget = false
    @State private var errorMessage: String?

    private var biometryName: String {
        switch BiometricAuthenticator.availableBiometry() {
        case .faceID: "Face ID"
        case .touchID: "Touch ID"
        case .opticID: "Optic ID"
        case .none: String(localized: "No disponible")
        }
    }

    private var usesSoftwareKey: Bool {
        (app.deviceKeys as? SecureEnclaveKeyManager)?.isUsingSoftwareFallback ?? false
    }

    var body: some View {
        ZStack {
            BrandBackground()
            List {
                if let errorMessage {
                    Section {
                        ErrorBanner(message: errorMessage)
                    }
                    .listRowBackground(Color.clear)
                }

                Section {
                    HStack {
                        Label("Validación facial (Sumsub)", systemImage: "person.badge.shield.checkmark")
                        Spacer()
                        if faceRequired {
                            StatusBadge(text: "Activa", color: Theme.positive, systemImage: "checkmark.seal.fill")
                        } else {
                            StatusBadge(
                                text: app.isKYCApproved ? "Pendiente de activar" : "Requiere KYC",
                                color: .secondary
                            )
                        }
                    }

                    HStack {
                        Label("Biometría del teléfono", systemImage: "faceid")
                        Spacer()
                        Text(verbatim: biometryName)
                            .foregroundStyle(.secondary)
                    }

                    HStack {
                        Label("Llave de seguridad", systemImage: "lock.shield")
                        Spacer()
                        Text(usesSoftwareKey ? LocalizedStringKey("Modo desarrollo") : LocalizedStringKey("Secure Enclave activo"))
                            .foregroundStyle(usesSoftwareKey ? Theme.warning : Theme.positive)
                    }

                    Button {
                        showChangePassword = true
                    } label: {
                        HStack {
                            Label(hasPassword ? "Cambiar contraseña de acceso" : "Crear contraseña de respaldo", systemImage: "key.viewfinder")
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                        }
                    }
                    .foregroundStyle(.primary)

                    Picker(selection: $autoLockInterval) {
                        Text("Inmediato").tag(0)
                        Text("1 minuto").tag(60)
                        Text("5 minutos").tag(300)
                        Text("15 minutos").tag(900)
                    } label: {
                        Label("Bloqueo automático", systemImage: "timer")
                    }
                } header: {
                    Text("Protección bancaria")
                } footer: {
                    Text(
                        faceRequired
                            ? "La validación facial protege el ingreso en dispositivos nuevos y cambios de contraseña, celular o correo. Cada operación se firma con Face ID desde el Secure Enclave."
                            : "Cada envío, retiro, bloqueo de ahorro o firma de Pagaré se autoriza con Face ID desde la llave protegida en tu iPhone."
                    )
                }
                .listRowBackground(Rectangle().fill(.thinMaterial))

                Section("Dispositivos autorizados") {
                    if !devicesLoaded {
                        ProgressView()
                    }
                    ForEach(devices) { device in
                        HStack(spacing: 12) {
                            Image(systemName: device.name.localizedCaseInsensitiveContains("ipad") ? "ipad" : "iphone")
                                .font(.title3)
                                .foregroundStyle(Theme.spruce)
                                .frame(width: 28)
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(verbatim: device.name)
                                        .font(.body.weight(.medium))
                                    if device.current {
                                        StatusBadge(text: "Este iPhone", color: Theme.spruce)
                                    }
                                }
                                if let lastUsed = device.lastUsedAt {
                                    Text("Último uso: \(lastUsed.formatted(.relative(presentation: .named)))")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                if let endsAt = device.cooldownEndsAt, endsAt > Date() {
                                    StatusBadge(
                                        text: "Límite 24 h · hasta $500 mil por envío",
                                        color: Theme.warning,
                                        systemImage: "clock.badge.exclamationmark"
                                    )
                                }
                            }
                            Spacer()
                            if !device.current {
                                Button(role: .destructive) {
                                    deviceToRemove = device
                                } label: {
                                    Image(systemName: "trash")
                                        .foregroundStyle(Theme.negative)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
                .listRowBackground(Rectangle().fill(.thinMaterial))

                Section {
                    Button("Desvincular este dispositivo", systemImage: "iphone.slash", role: .destructive) {
                        confirmForget = true
                    }
                } footer: {
                    Text("Usa esta opción solo si vas a entregar o cambiar de iPhone.")
                }
                .listRowBackground(Rectangle().fill(.thinMaterial))
            }
            .scrollContentBackground(.hidden)
        }
        .navigationTitle("Centro de Seguridad")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showChangePassword) {
            ChangePasswordSheet(hasExistingPassword: hasPassword) {
                hasPassword = true
            }
        }
        .confirmationDialog(
            "¿Eliminar dispositivo?",
            isPresented: Binding(get: { deviceToRemove != nil }, set: { if !$0 { deviceToRemove = nil } }),
            titleVisibility: .visible,
            presenting: deviceToRemove
        ) { device in
            Button("Revocar acceso a \(device.name)", role: .destructive) {
                Task { await remove(device) }
            }
        } message: { _ in
            Text("Ese dispositivo perderá acceso inmediato a tu cuenta. Confirmaremos con Face ID.")
        }
        .sheet(isPresented: $confirmForget) {
            BankingConfirmationSheet(
                icon: "iphone.slash",
                tint: Theme.negative,
                title: "¿Desvincular este iPhone?",
                message: "Se eliminará la llave segura de este dispositivo y deberás volver a iniciar sesión para usarlo.",
                confirmTitle: "Desvincular dispositivo",
                cancelTitle: "Cancelar"
            ) {
                await app.forgetDevice()
            }
        }
        .task {
            if ![0, 60, 300, 900].contains(autoLockInterval) {
                autoLockInterval = 60
            }
            async let secTask = app.api.securitySettings()
            async let devTask: Void = loadDevices()
            if let sec = try? await secTask {
                if let hasPwd = sec.hasPassword { hasPassword = hasPwd }
                faceRequired = sec.faceRequired == true
            }
            _ = await devTask
        }
    }

    private func loadDevices() async {
        do {
            devices = try await app.api.devices()
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
        devicesLoaded = true
    }

    private func remove(_ device: Device) async {
        do {
            try await app.api.deleteDevice(id: device.id)
            await loadDevices()
        } catch {
            errorMessage = error.userMessage
        }
    }
}

private struct ChangePasswordSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    let hasExistingPassword: Bool
    let onUpdated: () -> Void

    @State private var currentPassword = ""
    @State private var newPassword = ""
    @State private var confirmPassword = ""
    @State private var isSaving = false
    @State private var faceRequired = false
    @State private var errorMessage: String?

    private var canSubmit: Bool {
        (!hasExistingPassword || !currentPassword.isEmpty) &&
            newPassword.count >= 4 &&
            newPassword == confirmPassword &&
            !isSaving
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        if faceRequired {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: "faceid")
                                    .foregroundStyle(Theme.blueSolid)
                                Text("Al guardar validaremos tu rostro para proteger tu cuenta.")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .glassEffect(.regular, in: .rect(cornerRadius: 16))
                        }

                        if hasExistingPassword {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Contraseña actual")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                SecureField("Tu contraseña actual", text: $currentPassword)
                                    .textContentType(.password)
                                    .formFieldStyle()
                            }
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            Text("Nueva contraseña (mínimo 4 caracteres)")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                            SecureField("Nueva contraseña", text: $newPassword)
                                .textContentType(.newPassword)
                                .formFieldStyle()
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            Text("Confirmar nueva contraseña")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                            SecureField("Repite la nueva contraseña", text: $confirmPassword)
                                .textContentType(.newPassword)
                                .formFieldStyle()
                        }

                        if !confirmPassword.isEmpty && newPassword != confirmPassword {
                            Label("Las contraseñas no coinciden.", systemImage: "exclamationmark.circle")
                                .font(.caption)
                                .foregroundStyle(Theme.negative)
                        }

                        PrimaryButton(
                            title: faceRequired ? "Validar rostro y guardar" : "Guardar contraseña",
                            systemImage: faceRequired ? "faceid" : "checkmark.shield.fill",
                            isLoading: isSaving,
                            isEnabled: canSubmit
                        ) {
                            Task { await submit() }
                        }
                        .padding(.top, 8)
                    }
                    .padding(20)
                }
            }
            .navigationTitle(hasExistingPassword ? "Cambiar contraseña" : "Crear contraseña")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
            .task {
                if let sec = try? await app.api.securitySettings() {
                    faceRequired = sec.faceRequired == true
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func submit() async {
        isSaving = true
        errorMessage = nil
        do {
            var faceProof: String?
            if (try? await app.api.securitySettings())?.faceRequired == true {
                guard let proof = try await app.obtainFaceProof(purpose: "password_change") else {
                    errorMessage = String(localized: "Necesitamos tu validación facial para cambiar tu contraseña.")
                    isSaving = false
                    return
                }
                faceProof = proof
            }
            try await app.api.changePassword(
                currentPassword: hasExistingPassword ? currentPassword : nil,
                newPassword: newPassword,
                faceProof: faceProof
            )
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            onUpdated()
            dismiss()
        } catch {
            errorMessage = error.userMessage
            isSaving = false
        }
    }
}

// MARK: - Subvista 3: Documentos (Pagarés, Paz y Salvo, Certificados de Ahorro y Contratos)

private struct LegalDocumentsHubView: View {
    @Environment(AppModel.self) private var app
    @State private var loans: [LoanItem] = []
    @State private var blocks: [SavingsBlock] = []
    @State private var isLoading = true
    @State private var selectedLoan: LoanItem?
    @State private var selectedBlock: SavingsBlock?

    var body: some View {
        ZStack {
            BrandBackground()
            List {
                Section("Pagarés Electrónicos y Paz y Salvo") {
                    if isLoading {
                        ProgressView()
                    } else if loans.isEmpty {
                        Text("No tienes Pagarés suscritos todavía.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(loans) { loan in
                            Button {
                                selectedLoan = loan
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(verbatim: loan.promissoryNoteNumber)
                                            .font(.subheadline.monospaced().weight(.bold))
                                        Text("\(loan.principal.formatted()) · \(loan.termDays) días")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    StatusBadge(
                                        text: LocalizedStringKey(loan.status.title),
                                        color: loan.status == .paid ? Theme.positive : Theme.spruce
                                    )
                                }
                            }
                            .foregroundStyle(.primary)
                        }
                    }
                }
                .listRowBackground(Rectangle().fill(.thinMaterial))

                Section("Certificados de Bolsillo de Ahorro") {
                    if isLoading {
                        ProgressView()
                    } else if blocks.isEmpty {
                        Text("No tienes certificados de ahorro registrados.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(blocks) { block in
                            Button {
                                selectedBlock = block
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text("Bolsillo \(block.termDays) días · \(String(format: "%.1f", block.lockedRate))% E.A.")
                                            .font(.subheadline.weight(.semibold))
                                        Text("\(block.principal.formatted()) · Reintegro \(block.maturesAt.formatted(date: .abbreviated, time: .shortened))")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "doc.badge.checkmark")
                                        .foregroundStyle(Theme.spruce)
                                }
                            }
                            .foregroundStyle(.primary)
                        }
                    }
                }
                .listRowBackground(Rectangle().fill(.thinMaterial))

                Section("Marco Legal y Privacidad") {
                    Link(destination: URL(string: "https://neolatam.com/terminos")!) {
                        HStack {
                            Label("Términos y Condiciones de Uso", systemImage: "book.closed")
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .foregroundStyle(.primary)

                    Link(destination: URL(string: "https://neolatam.com/privacidad")!) {
                        HStack {
                            Label("Política de Tratamiento de Datos (Habeas Data)", systemImage: "hand.raised")
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .foregroundStyle(.primary)
                }
                .listRowBackground(Rectangle().fill(.thinMaterial))
            }
            .scrollContentBackground(.hidden)
        }
        .navigationTitle("Documentos")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $selectedLoan) { loan in
            PromissoryNoteViewerSheet(loan: loan)
        }
        .sheet(item: $selectedBlock) { block in
            SavingsCertificateSheet(block: block)
        }
        .task {
            async let l = app.api.userLoans()
            async let s = app.api.userSavings()
            if let loanRes = try? await l { loans = loanRes.loans }
            if let savRes = try? await s { blocks = savRes.blocks }
            isLoading = false
        }
    }
}

// MARK: - Subvista 4: Ayuda y Soporte

private struct HelpSupportSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        GlassCard {
                            VStack(alignment: .leading, spacing: 10) {
                                Label("Atención directa Neo", systemImage: "headphones.circle.fill")
                                    .font(.headline)
                                    .foregroundStyle(Theme.spruce)
                                Text("¿Tienes dudas sobre un depósito Bre-B, tu tarjeta virtual Apple Pay, tu Bolsillo de Ahorro o un Crédito? Escríbenos y nuestro equipo te acompaña.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)

                                Divider()

                                Link(destination: URL(string: "mailto:soporte@neolatam.com")!) {
                                    HStack {
                                        Label("soporte@neolatam.com", systemImage: "envelope.fill")
                                            .font(.subheadline.weight(.semibold))
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption)
                                    }
                                    .padding(.vertical, 6)
                                }
                                .foregroundStyle(Theme.spruce)

                                Link(destination: URL(string: "https://neolatam.com")!) {
                                    HStack {
                                        Label("Centro web neolatam.com", systemImage: "globe")
                                            .font(.subheadline.weight(.semibold))
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption)
                                    }
                                    .padding(.vertical, 6)
                                }
                                .foregroundStyle(Theme.spruce)
                            }
                        }

                        GlassCard {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("Preguntas rápidas")
                                    .font(.subheadline.weight(.bold))
                                faqItem(
                                    q: "¿Neo cobra 4x1000?",
                                    a: "No. En Neo no te cobramos 4x1000 en tus movimientos internos, recargas de tarjeta ni bolsillos de ahorro."
                                )
                                Divider()
                                faqItem(
                                    q: "¿Cuándo recibo los intereses de mi Bolsillo de Ahorro?",
                                    a: "Automáticamente en tu saldo disponible a la fecha y hora exacta en que se cumplen los 30, 60, 90, 180 o 360 días."
                                )
                                Divider()
                                faqItem(
                                    q: "¿Puedo pagar mi crédito antes de tiempo?",
                                    a: "Sí. Puedes abonar o pagar la totalidad en cualquier momento desde la sección Créditos sin ninguna penalidad."
                                )
                            }
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle("Ayuda y soporte")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
        }
    }

    private func faqItem(q: String, a: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: q)
                .font(.footnote.weight(.semibold))
            Text(verbatim: a)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

// MARK: - Hoja reutilizable para actualizar nombre, correo y celular (rostro primero como en Lulo Bank + OTP)

struct EditContactProfileSheet: View {
    enum Target: String, Identifiable {
        case all
        case phone
        case email
        case verifyEmail
        case name

        var id: String { rawValue }
    }

    enum FocusField: Hashable {
        case firstName
        case lastName
        case email
        case phone
    }

    private enum Step {
        case form
        case otp
    }

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    var target: Target = .all
    var subtitle: String? = nil
    var saveButtonTitle: LocalizedStringKey = "Guardar datos"
    var onSaved: ((User) -> Void)? = nil

    @State private var step: Step = .form
    @State private var firstName = ""
    @State private var lastName = ""
    @State private var email = ""
    @State private var phoneDigits = ""
    @State private var otpResponse: ContactOTPResponse?
    @State private var otpCode = ""
    @State private var isSaving = false
    @State private var errorMessage: String?
    @State private var didInitialize = false
    @State private var faceRequired = false
    @State private var emailOtpAvailable = true
    @State private var faceProof: String?
    @State private var preferredEmailChannel = "email"
    @State private var showHelpSheet = false
    @FocusState private var focusedField: FocusField?
    @FocusState private var otpFocused: Bool

    private var cleanFirstName: String {
        firstName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var cleanLastName: String {
        lastName.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var cleanEmail: String {
        email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var e164Phone: String {
        "+57" + phoneDigits
    }

    private var formattedPhone: String {
        guard phoneDigits.count == 10 else { return e164Phone }
        let d = Array(phoneDigits)
        return "+57 \(String(d[0..<3])) \(String(d[3..<6])) \(String(d[6..<10]))"
    }

    private var phoneChanged: Bool {
        guard target == .phone || target == .all else { return false }
        guard let user = app.user else { return isPhoneValid }
        return isPhoneValid && e164Phone != user.phone.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var emailChanged: Bool {
        guard target == .email || target == .all else { return false }
        guard let user = app.user else { return isEmailValid }
        return isEmailValid && cleanEmail != user.email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Con KYC aprobado el nombre viene del documento (Sumsub) y no se edita.
    private var nameLocked: Bool {
        app.user?.identityLocked == true || app.user?.kycStatus == .approved
    }

    private var sendsName: Bool {
        (target == .all || target == .name) && !nameLocked
    }

    private var nameChanged: Bool {
        guard sendsName, let user = app.user else { return false }
        let origFirst = user.hasPlaceholderName ? "" : user.firstName.trimmingCharacters(in: .whitespacesAndNewlines)
        let origLast = user.hasPlaceholderName ? "" : user.lastName.trimmingCharacters(in: .whitespacesAndNewlines)
        return cleanFirstName != origFirst || cleanLastName != origLast
    }

    private var requiresOTPConfirmation: Bool {
        switch target {
        case .phone, .email, .verifyEmail:
            return true
        case .name:
            return false
        case .all:
            return phoneChanged || emailChanged
        }
    }

    /// Verificar o cambiar correo envía el código al correo; cambiar celular lo envía al nuevo WhatsApp.
    private var activeOtpChannel: String {
        if target == .verifyEmail { return "email" }
        if phoneChanged { return "whatsapp" }
        if emailChanged && emailOtpAvailable {
            return preferredEmailChannel
        }
        return "whatsapp"
    }

    private var needsFaceBeforeOtp: Bool {
        faceRequired && requiresOTPConfirmation && faceProof == nil
    }

    private var isNameValid: Bool {
        if nameLocked { return target != .name }
        let isPlaceholderName = cleanFirstName.lowercased() == "usuario" && cleanLastName.lowercased() == "cuypay"
        return cleanFirstName.count >= 2 && cleanLastName.count >= 2 && !isPlaceholderName
    }

    private var isEmailValid: Bool {
        guard cleanEmail != "usuario@cuypay.com",
              cleanEmail != "usuario@neolatam.com",
              !cleanEmail.hasSuffix("@pendiente.cuypay.com"),
              !cleanEmail.hasSuffix("@pendiente.neolatam.com") else {
            return false
        }
        let parts = cleanEmail.split(separator: "@")
        return parts.count == 2 && parts[1].contains(".") && !parts[0].isEmpty && parts[1].last != "."
    }

    private var isPhoneValid: Bool {
        phoneDigits.count == 10 && phoneDigits.hasPrefix("3")
    }

    private var isFormValid: Bool {
        switch target {
        case .phone:
            return isPhoneValid && phoneChanged
        case .email:
            return isEmailValid && emailChanged
        case .verifyEmail:
            return isEmailValid
        case .name:
            return !nameLocked && isNameValid && nameChanged
        case .all:
            if nameLocked {
                guard phoneChanged || emailChanged else { return false }
                return (!phoneChanged || isPhoneValid) && (!emailChanged || isEmailValid)
            }
            return isNameValid && isEmailValid && isPhoneValid && (nameChanged || phoneChanged || emailChanged)
        }
    }

    private var navigationHeading: LocalizedStringKey {
        if step == .otp {
            return otpResponse?.channel == .email ? "Confirmar código de correo" : "Confirmar código WhatsApp"
        }
        switch target {
        case .phone: return "Cambiar celular"
        case .email: return "Cambiar correo"
        case .verifyEmail: return "Verificar correo"
        case .name: return "Nombre del titular"
        case .all: return "Datos de contacto"
        }
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    if target == .name && nameLocked {
                        lockedIdentityOnlyContent
                    } else if step == .form {
                        formContent
                    } else {
                        otpContent
                    }
                }
                .scrollDismissesKeyboard(.interactively)
            }
            .navigationTitle(navigationHeading)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if step == .otp {
                    ToolbarItem(placement: .topBarLeading) {
                        Button("Editar") {
                            withAnimation(.smooth(duration: 0.25)) {
                                step = .form
                                errorMessage = nil
                            }
                        }
                        .disabled(isSaving)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
            .sheet(isPresented: $showHelpSheet) {
                HelpSupportSheet()
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
            .onAppear {
                guard !didInitialize else { return }
                didInitialize = true
                if let user = app.user {
                    firstName = user.hasPlaceholderName ? "" : user.firstName
                    lastName = user.hasPlaceholderName ? "" : user.lastName
                    email = (target == .email || user.hasPlaceholderEmail) ? "" : user.email
                    if target == .phone {
                        phoneDigits = ""
                    } else {
                        let digits = user.phone.filter(\.isASCIIDigit)
                        if digits.count == 12, digits.hasPrefix("57") {
                            phoneDigits = String(digits.dropFirst(2))
                        } else {
                            phoneDigits = String(digits.suffix(10))
                        }
                    }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                    switch target {
                    case .phone: focusedField = .phone
                    case .email: focusedField = .email
                    case .verifyEmail: break
                    case .name, .all:
                        focusedField = nameLocked ? .email : .firstName
                    }
                }
            }
            .task {
                if let sec = try? await app.api.securitySettings() {
                    faceRequired = sec.faceRequired == true
                    if let available = sec.emailOtpAvailable {
                        emailOtpAvailable = available
                        if !available {
                            preferredEmailChannel = "whatsapp"
                        }
                    }
                }
            }
        }
    }

    private var lockedIdentityOnlyContent: some View {
        VStack(alignment: .leading, spacing: 18) {
            if let user = app.user {
                GlassCard(cornerRadius: 22, padding: 18) {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(spacing: 12) {
                            Image(systemName: "lock.fill")
                                .font(.title3)
                                .foregroundStyle(Theme.blueSolid)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: user.displayFullName)
                                    .font(.headline.weight(.bold))
                                Text("Verificado con tu documento de identidad")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                        }
                        if let doc = user.documentSummary {
                            Divider()
                            DetailRow(title: "Documento", value: doc, systemImage: "person.text.rectangle")
                        }
                    }
                }

                Text("Tu nombre proviene de tu verificación en Sumsub y no puede cambiarse directamente desde la app. Si hay un error de digitación o cambio legal, escríbenos a soporte.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)

                PrimaryButton(title: "Contactar soporte", systemImage: "headphones") {
                    showHelpSheet = true
                }
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 28)
    }

    private var defaultSubtitle: String {
        switch target {
        case .phone:
            return faceRequired
                ? "Validaremos tu rostro y luego enviaremos un código de 6 dígitos por WhatsApp a tu nuevo número."
                : "Ingresa tu nuevo número de celular. Enviaremos un código de 6 dígitos por WhatsApp para confirmar que te pertenece."
        case .email:
            return faceRequired
                ? "Validaremos tu rostro y luego confirmaremos tu nuevo correo con un código de 6 dígitos."
                : "Ingresa tu nuevo correo electrónico. Confirmaremos el cambio con un código de 6 dígitos."
        case .verifyEmail:
            return "Confirma que este correo te pertenece para recibir alertas de movimientos, tarjeta virtual y Apple Wallet."
        case .name:
            return "Actualiza tus nombres y apellidos tal como aparecen en tu documento de identidad."
        case .all:
            if nameLocked {
                return faceRequired
                    ? "Edita tu celular o correo. Por seguridad validaremos tu rostro y un código de 6 dígitos al guardar."
                    : "Edita tu celular o correo. Confirmaremos los cambios con un código de 6 dígitos."
            }
            return "Actualiza tus datos reales para operar con tranquilidad y recibir alertas de tu tarjeta y Apple Wallet."
        }
    }

    private var primaryFormTitle: LocalizedStringKey {
        if !requiresOTPConfirmation { return saveButtonTitle }
        if needsFaceBeforeOtp { return "Validar rostro y continuar" }
        return activeOtpChannel == "email" ? "Enviar código al correo" : "Enviar código por WhatsApp"
    }

    private var primaryFormIcon: String {
        if !requiresOTPConfirmation { return "checkmark" }
        if needsFaceBeforeOtp { return "faceid" }
        return activeOtpChannel == "email" ? "envelope.badge.fill" : "paperplane.fill"
    }

    private var formContent: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(verbatim: subtitle ?? defaultSubtitle)
                .font(.subheadline)
                .foregroundStyle(.secondary)

            if target == .phone, let user = app.user, !user.phone.isEmpty {
                HStack(spacing: 10) {
                    Image(systemName: "phone.badge.checkmark")
                        .foregroundStyle(Theme.spruce)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Celular actual registrado")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(verbatim: user.formattedPhone)
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                    }
                    Spacer()
                }
                .padding(14)
                .glassEffect(.regular, in: .rect(cornerRadius: 16))
            }

            if (target == .email || target == .verifyEmail), let user = app.user, !user.hasPlaceholderEmail {
                HStack(spacing: 10) {
                    Image(systemName: "envelope.badge.shield.half.filled")
                        .foregroundStyle(Theme.spruce)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(target == .verifyEmail ? "Correo por confirmar" : "Correo actual registrado")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(verbatim: user.email)
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                    }
                    Spacer()
                }
                .padding(14)
                .glassEffect(.regular, in: .rect(cornerRadius: 16))
            }

            if target == .all && nameLocked, let user = app.user {
                HStack(spacing: 12) {
                    Image(systemName: "lock.fill")
                        .foregroundStyle(Theme.blueSolid)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: user.displayFullName)
                            .font(.subheadline.weight(.semibold))
                        Text("Nombre verificado con tu documento de identidad.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .padding(14)
                .glassEffect(.regular, in: .rect(cornerRadius: 16))
            } else if target == .name || target == .all {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Nombres")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    TextField("Nombres reales", text: $firstName)
                        .textContentType(.givenName)
                        .textInputAutocapitalization(.words)
                        .focused($focusedField, equals: .firstName)
                        .formFieldStyle()
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("Apellidos")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    TextField("Apellidos reales", text: $lastName)
                        .textContentType(.familyName)
                        .textInputAutocapitalization(.words)
                        .focused($focusedField, equals: .lastName)
                        .formFieldStyle()
                }
            }

            if target == .email || target == .all {
                VStack(alignment: .leading, spacing: 6) {
                    Text(target == .email ? "Nuevo correo electrónico" : "Correo electrónico")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    TextField("tucorreo@ejemplo.com", text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .email)
                        .formFieldStyle()
                }
            }

            if target == .phone || target == .all {
                VStack(alignment: .leading, spacing: 6) {
                    Text(target == .phone ? "Nuevo celular con WhatsApp (Colombia)" : "Celular con WhatsApp (Colombia)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    HStack(spacing: 10) {
                        Text(verbatim: "🇨🇴 +57")
                            .font(.body.weight(.semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 16)
                            .glassEffect(.regular, in: .rect(cornerRadius: 18))
                        TextField("300 123 4567", text: $phoneDigits)
                            .keyboardType(.numberPad)
                            .textContentType(.telephoneNumber)
                            .monospacedDigit()
                            .focused($focusedField, equals: .phone)
                            .formFieldStyle()
                            .onChange(of: phoneDigits) {
                                var digits = phoneDigits.filter(\.isASCIIDigit)
                                if digits.count == 12 && digits.hasPrefix("57") {
                                    digits = String(digits.dropFirst(2))
                                }
                                let filtered = String(digits.prefix(10))
                                if filtered != phoneDigits { phoneDigits = filtered }
                            }
                    }
                }
            }

            if (emailChanged || target == .verifyEmail) && !phoneChanged && emailOtpAvailable && target != .verifyEmail {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Dónde recibir el código de confirmación")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Picker("Canal de código", selection: $preferredEmailChannel) {
                        Text("Nuevo correo").tag("email")
                        Text("WhatsApp").tag("whatsapp")
                    }
                    .pickerStyle(.segmented)
                }
            }

            if requiresOTPConfirmation && isFormValid {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: faceRequired && faceProof == nil ? "faceid" : (activeOtpChannel == "email" ? "envelope.badge.fill" : "message.badge.filled.fill"))
                        .font(.body)
                        .foregroundStyle(Theme.blueSolid)
                    Text(
                        faceRequired && faceProof == nil
                            ? LocalizedStringKey("Paso 1: validación rápida de tu rostro. Paso 2: código de 6 dígitos para confirmar el cambio.")
                            : phoneChanged
                                ? LocalizedStringKey("Enviaremos un código de 6 dígitos por WhatsApp al \(formattedPhone) para confirmar que te pertenece.")
                                : activeOtpChannel == "email"
                                    ? LocalizedStringKey("Enviaremos un código de 6 dígitos al correo \(cleanEmail) para confirmar que te pertenece.")
                                    : LocalizedStringKey("Enviaremos un código de 6 dígitos a tu WhatsApp registrado para confirmar el cambio.")
                    )
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassEffect(.regular, in: .rect(cornerRadius: 16))
            }

            if let errorMessage {
                ErrorBanner(message: errorMessage)
            }

            PrimaryButton(
                title: primaryFormTitle,
                systemImage: primaryFormIcon,
                isLoading: isSaving,
                isEnabled: isFormValid
            ) {
                Task { await handleFormSubmit() }
            }
            .padding(.top, 6)
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 28)
    }

    private var otpContent: some View {
        let isEmailOtp = otpResponse?.channel == .email
        return VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text(isEmailOtp ? "Ingresa el código del correo" : "Ingresa el código de WhatsApp")
                    .font(.title3.weight(.bold))
                if let otpResponse {
                    Text(
                        isEmailOtp
                            ? LocalizedStringKey("Enviamos un código de 6 dígitos al correo \(otpResponse.maskedDestination).")
                            : LocalizedStringKey("Te enviamos un código de 6 dígitos por WhatsApp a \(otpResponse.maskedDestination).")
                    )
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                if phoneChanged {
                    Label("Nuevo celular: \(formattedPhone)", systemImage: "phone.fill")
                        .font(.footnote.weight(.medium))
                }
                if emailChanged || target == .verifyEmail {
                    Label(target == .verifyEmail ? "Correo: \(cleanEmail)" : "Nuevo correo: \(cleanEmail)", systemImage: "envelope.fill")
                        .font(.footnote.weight(.medium))
                }
                if faceProof != nil {
                    Label("Identidad facial confirmada", systemImage: "checkmark.seal.fill")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.positive)
                }
            }
            .foregroundStyle(.secondary)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassEffect(.regular, in: .rect(cornerRadius: 16))

            ZStack {
                TextField("", text: $otpCode)
                    .keyboardType(.numberPad)
                    .textContentType(.oneTimeCode)
                    .focused($otpFocused)
                    .opacity(0.02)
                    .onChange(of: otpCode) {
                        let filtered = String(otpCode.filter(\.isASCIIDigit).prefix(6))
                        if filtered != otpCode { otpCode = filtered }
                        if otpCode.count == 6 {
                            Task { await confirmWithOTP() }
                        }
                    }
                    .accessibilityLabel(Text("Código de verificación"))
                HStack(spacing: 10) {
                    ForEach(0..<6, id: \.self) { index in
                        let characters = Array(otpCode)
                        Text(verbatim: index < characters.count ? String(characters[index]) : "")
                            .font(.title2.weight(.semibold))
                            .monospacedDigit()
                            .frame(maxWidth: .infinity, minHeight: 56)
                            .glassEffect(
                                index == characters.count ? Glass.regular.tint(Theme.spruce.opacity(0.25)) : Glass.regular,
                                in: .rect(cornerRadius: 16)
                            )
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
            .contentShape(.rect)
            .onTapGesture { otpFocused = true }

            if app.environment.isMock {
                Label("Entorno demo: usa el código 123456", systemImage: "info.circle")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            if let errorMessage {
                ErrorBanner(message: errorMessage)
            }

            PrimaryButton(
                title: target == .phone ? "Confirmar nuevo celular" : (target == .verifyEmail ? "Confirmar correo" : saveButtonTitle),
                systemImage: "checkmark.shield.fill",
                isLoading: isSaving,
                isEnabled: otpCode.count == 6
            ) {
                Task { await confirmWithOTP() }
            }

            VStack(spacing: 12) {
                Button(isEmailOtp ? "Reenviar código al correo" : "Reenviar código por WhatsApp") {
                    Task { await requestVerificationCode(channel: isEmailOtp ? "email" : "whatsapp") }
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.spruce)
                .disabled(isSaving)

                if !phoneChanged && target != .verifyEmail {
                    if isEmailOtp {
                        Button("Enviar código por WhatsApp en su lugar") {
                            Task { await requestVerificationCode(channel: "whatsapp") }
                        }
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .disabled(isSaving)
                    } else if otpResponse?.emailOtpAvailable == true {
                        Button("Enviar código al nuevo correo electrónico") {
                            Task { await requestVerificationCode(channel: "email") }
                        }
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                        .disabled(isSaving)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 4)
        }
        .padding(.horizontal, 20)
        .padding(.top, 16)
        .padding(.bottom, 28)
        .onAppear { otpFocused = true }
    }

    private func handleFormSubmit() async {
        guard isFormValid, !isSaving else { return }
        if requiresOTPConfirmation {
            await startFaceThenRequestOtp()
        } else {
            await saveNameOnly()
        }
    }

    /// Orden bancario (como Lulo Bank): primero valida rostro, luego envía el código OTP.
    private func startFaceThenRequestOtp() async {
        isSaving = true
        errorMessage = nil
        do {
            if faceRequired && faceProof == nil {
                guard let proof = try await app.obtainFaceProof(purpose: "contact_change") else {
                    errorMessage = String(localized: "Necesitamos validar tu rostro antes de enviarte el código.")
                    isSaving = false
                    return
                }
                faceProof = proof
            }
        } catch {
            errorMessage = error.userMessage
            isSaving = false
            return
        }
        isSaving = false
        await requestVerificationCode(channel: activeOtpChannel)
    }

    private func requestVerificationCode(channel: String) async {
        guard isFormValid, !isSaving else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }

        do {
            let response = try await app.api.requestContactOTP(
                ContactOTPRequest(
                    phone: phoneChanged ? e164Phone : nil,
                    email: (emailChanged || target == .verifyEmail) ? cleanEmail : nil,
                    channel: channel
                )
            )
            otpResponse = response
            otpCode = ""
            withAnimation(.smooth(duration: 0.25)) {
                step = .otp
            }
            otpFocused = true
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func confirmWithOTP() async {
        guard otpCode.count == 6, !isSaving, let otpId = otpResponse?.otpId else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }

        do {
            // Si la prueba facial no se tomó antes o venció (> 5 min), la pedimos aquí.
            if (phoneChanged || emailChanged || target == .verifyEmail), faceRequired, faceProof == nil {
                guard let proof = try await app.obtainFaceProof(purpose: "contact_change") else {
                    errorMessage = String(localized: "Necesitamos tu validación facial para cambiar tu celular o correo.")
                    return
                }
                faceProof = proof
            }
            let updated = try await app.api.confirmContactUpdate(
                ConfirmContactUpdateRequest(
                    otpId: otpId,
                    otpCode: otpCode,
                    firstName: sendsName ? cleanFirstName : nil,
                    lastName: sendsName ? cleanLastName : nil,
                    email: (emailChanged || target == .verifyEmail) ? cleanEmail : nil,
                    phone: phoneChanged ? e164Phone : nil,
                    faceProof: faceProof
                )
            )
            app.user = updated
            dismiss()
            onSaved?(updated)
        } catch APIError.server(_, .faceRequired, let msg, _) {
            faceRequired = true
            faceProof = nil
            errorMessage = msg ?? String(localized: "Tu validación facial venció. Vuelve a confirmar tu rostro.")
        } catch {
            errorMessage = error.userMessage
            otpCode = ""
        }
    }

    private func saveNameOnly() async {
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }

        do {
            let req = UpdateProfileRequest(
                firstName: cleanFirstName,
                lastName: cleanLastName
            )
            let updated = try await app.api.updateProfile(req)
            app.user = updated
            dismiss()
            onSaved?(updated)
        } catch {
            errorMessage = error.userMessage
        }
    }
}

#Preview {
    NavigationStack {
        ProfileView()
    }
    .appEnvironment(.preview())
}
