import SwiftUI

// MARK: - Lista

struct BeneficiariesView: View {
    private enum ActiveSheet: Identifiable {
        case add
        case send(Beneficiary)
        case delete(Beneficiary)

        var id: String {
            switch self {
            case .add: "add"
            case .send(let b): "send-\(b.id)"
            case .delete(let b): "delete-\(b.id)"
            }
        }
    }

    @Environment(AppModel.self) private var app
    @Environment(WalletStore.self) private var store
    @State private var activeSheet: ActiveSheet?
    @State private var deletingId: String?
    @State private var errorMessage: String?
    @State private var deleteErrorMessage: String?

    var body: some View {
        ZStack {
            BrandBackground()
            List {
                if let errorMessage {
                    ErrorBanner(message: errorMessage)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                }
                ForEach(store.beneficiaries) { beneficiary in
                    HStack(spacing: 10) {
                        Button {
                            if beneficiary.status == .active { activeSheet = .send(beneficiary) }
                        } label: {
                            BeneficiaryRow(beneficiary: beneficiary)
                        }
                        .buttonStyle(.plain)

                        Button(role: .destructive) {
                            deleteErrorMessage = nil
                            activeSheet = .delete(beneficiary)
                        } label: {
                            Group {
                                if deletingId == beneficiary.id {
                                    ProgressView()
                                        .controlSize(.small)
                                } else {
                                    Image(systemName: "trash")
                                        .font(.system(size: 14, weight: .semibold))
                                }
                            }
                            .foregroundStyle(Theme.negative)
                            .frame(width: 34, height: 34)
                            .background(Theme.negative.opacity(0.10), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .disabled(deletingId != nil)
                        .accessibilityLabel(Text("Eliminar a \(beneficiary.displayName)"))
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button(role: .destructive) {
                            deleteErrorMessage = nil
                            activeSheet = .delete(beneficiary)
                        } label: {
                            Label("Eliminar", systemImage: "trash")
                        }
                    }
                    .contextMenu {
                        if beneficiary.status == .active {
                            Button {
                                activeSheet = .send(beneficiary)
                            } label: {
                                Label("Enviar dinero", systemImage: "paperplane.fill")
                            }
                        }
                        Button(role: .destructive) {
                            deleteErrorMessage = nil
                            activeSheet = .delete(beneficiary)
                        } label: {
                            Label("Eliminar", systemImage: "trash")
                        }
                    }
                    .listRowBackground(Rectangle().fill(.thinMaterial))
                }
            }
            .scrollContentBackground(.hidden)
            .refreshable { await store.refreshBeneficiaries() }
            .overlay {
                if store.beneficiaries.isEmpty {
                    ContentUnavailableView {
                        Label("Sin beneficiarios", systemImage: "person.2")
                    } description: {
                        Text(app.isKYCApproved
                             ? "Inscribe la llave Bre-B de las personas a las que les envías dinero."
                             : "Verifica tu identidad para inscribir beneficiarios y enviar dinero.")
                    } actions: {
                        Button("Agregar beneficiario") { activeSheet = .add }
                            .buttonStyle(.glassProminent)
                            .disabled(!app.isKYCApproved)
                    }
                }
            }
        }
        .navigationTitle("Beneficiarios")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    activeSheet = .add
                } label: {
                    Label("Agregar", systemImage: "plus")
                }
                .disabled(!app.isKYCApproved)
            }
        }
        .sheet(item: $activeSheet) { sheet in
            switch sheet {
            case .add:
                AddBeneficiaryFlowView()
            case .send(let beneficiary):
                SendFlowView(preselected: beneficiary)
            case .delete(let beneficiary):
                DeleteBeneficiarySheet(
                    beneficiary: beneficiary,
                    isDeleting: deletingId == beneficiary.id,
                    errorMessage: deleteErrorMessage,
                    onConfirm: {
                        Task {
                            let deleted = await delete(beneficiary)
                            if deleted {
                                deleteErrorMessage = nil
                                activeSheet = nil
                            }
                        }
                    },
                    onCancel: {
                        deleteErrorMessage = nil
                        activeSheet = nil
                    }
                )
                .presentationDetents([.height(deleteErrorMessage == nil ? 340 : 420), .medium])
                .presentationDragIndicator(.visible)
            }
        }
        .task { await store.refreshBeneficiaries() }
    }

    @discardableResult
    private func delete(_ beneficiary: Beneficiary) async -> Bool {
        deletingId = beneficiary.id
        deleteErrorMessage = nil
        errorMessage = nil
        defer { deletingId = nil }
        do {
            try await app.api.deleteBeneficiary(id: beneficiary.id)
            withAnimation(.snappy) {
                store.beneficiaries.removeAll { $0.id == beneficiary.id }
            }
            await store.refreshBeneficiaries()
            return true
        } catch APIError.biometricCancelled {
            return false
        } catch {
            deleteErrorMessage = error.userMessage
            return false
        }
    }
}

private struct DeleteBeneficiarySheet: View {
    let beneficiary: Beneficiary
    let isDeleting: Bool
    let errorMessage: String?
    let onConfirm: () -> Void
    let onCancel: () -> Void

    var body: some View {
        ZStack {
            BrandBackground()
            VStack(spacing: 18) {
                ZStack {
                    Circle()
                        .fill(Theme.negative.opacity(0.12))
                        .frame(width: 56, height: 56)
                    Image(systemName: "trash.fill")
                        .font(.system(size: 22, weight: .semibold))
                        .foregroundStyle(Theme.negative)
                }
                .padding(.top, 10)

                VStack(spacing: 6) {
                    Text("¿Eliminar beneficiario?")
                        .font(Theme.font(20, weight: .extrabold, relativeTo: .title3))
                        .foregroundStyle(Theme.ink)
                    Text("Podrás volver a inscribir esta llave cuando quieras.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }

                GlassCard {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: beneficiary.displayName)
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            Text(verbatim: "\(beneficiary.bankName) · \(beneficiary.alias)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer()
                    }
                }

                if let errorMessage {
                    ErrorBanner(message: errorMessage)
                }

                VStack(spacing: 10) {
                    Button(role: .destructive, action: onConfirm) {
                        HStack(spacing: 8) {
                            if isDeleting {
                                ProgressView()
                                    .tint(.white)
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "faceid")
                                    .font(.body.weight(.semibold))
                            }
                            Text(isDeleting ? "Eliminando…" : "Eliminar beneficiario")
                                .font(Theme.font(16, weight: .bold, relativeTo: .body))
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(Theme.negative, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(isDeleting)

                    Button("Cancelar", action: onCancel)
                        .font(Theme.font(15, weight: .semibold, relativeTo: .subheadline))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .disabled(isDeleting)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 12)
        }
    }
}

// MARK: - Agregar (flujo)

struct AddBeneficiaryFlowView: View {
    @Environment(AppModel.self) private var app
    @Environment(WalletStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: AddBeneficiaryModel?
    private let initialAlias: String?
    private let onComplete: ((Beneficiary) -> Void)?

    init(initialAlias: String? = nil, onComplete: ((Beneficiary) -> Void)? = nil) {
        self.initialAlias = initialAlias
        self.onComplete = onComplete
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                if let model {
                    AddBeneficiaryContent(model: model, onFinish: finish)
                }
            }
            .navigationTitle("Nuevo beneficiario")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
        }
        .interactiveDismissDisabled(isBusy)
        .onAppear {
            if model == nil {
                let m = AddBeneficiaryModel(api: app.api)
                if let initialAlias, !initialAlias.isEmpty {
                    if case .valid(let parsed) = BrebQRParser.parse(initialAlias) {
                        m.applyScannedQR(parsed)
                        Task { await m.resolve(qrPayload: parsed.isEmvCo ? parsed.rawPayload : nil) }
                    } else {
                        m.alias = initialAlias
                        Task { await m.resolve() }
                    }
                }
                model = m
            }
        }
    }

    private var isBusy: Bool {
        if case .verifying = model?.phase { return true }
        return false
    }

    private func finish(_ beneficiary: Beneficiary?) {
        dismiss()
        if let beneficiary { onComplete?(beneficiary) }
    }
}

private struct AddBeneficiaryContent: View {
    @Environment(WalletStore.self) private var store
    @Bindable var model: AddBeneficiaryModel
    let onFinish: (Beneficiary?) -> Void
    @FocusState private var keyFocused: Bool
    @State private var showQRScanner = false

    var body: some View {
        Group {
            switch model.phase {
            case .enterKey:
                enterKey
            case .resolving:
                resolving
            case .confirm(let resolution):
                confirm(resolution)
            case .verifying:
                AMLVerificationProgressView()
            case .done(let outcome):
                result(outcome)
            }
        }
        .animation(.smooth, value: model.phase)
        .sensoryFeedback(trigger: model.phase) { _, newPhase in
            switch newPhase {
            case .done(.active): .success
            case .done(.pendingReview): .warning
            case .done(.rejected): .error
            case .confirm: .selection
            default: nil
            }
        }
        .sheet(isPresented: $showQRScanner) {
            QRScannerView { parsedQR in
                keyFocused = false
                model.applyScannedQR(parsedQR)
                Task { await model.resolve(qrPayload: parsedQR.isEmvCo ? parsedQR.rawPayload : nil) }
            }
        }
    }

    // MARK: Paso 1 — llave

    private var enterKey: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Ingresa la llave Bre-B")
                    .font(Theme.font(22, weight: .bold, relativeTo: .title2))
                Text("Puede ser un celular, documento/NIT, código de comercio, correo, alias @ o un código QR Bre-B.")
                    .foregroundStyle(.secondary)

                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        TextField("3001234567, @alias, NIT, comercio…", text: $model.alias)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.emailAddress)
                            .focused($keyFocused)
                            .submitLabel(.search)
                            .onSubmit {
                                keyFocused = false
                                Task { await model.resolve() }
                            }
                            .onChange(of: model.alias) { oldValue, newValue in
                                let trimmed = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
                                if trimmed.hasPrefix("0002") && trimmed.count > 30,
                                   case .valid(let parsed) = BrebQRParser.parse(trimmed),
                                   parsed.isEmvCo {
                                    keyFocused = false
                                    model.applyScannedQR(parsed)
                                    Task { await model.resolve(qrPayload: parsed.rawPayload) }
                                } else if oldValue != newValue,
                                          model.pendingQRPayload != nil,
                                          newValue != model.pendingQRAlias {
                                    model.pendingQRPayload = nil
                                    model.pendingQRAlias = nil
                                }
                            }
                            .formFieldStyle()

                        Button {
                            keyFocused = false
                            showQRScanner = true
                        } label: {
                            Image(systemName: "qrcode.viewfinder")
                                .font(.title2)
                                .foregroundStyle(Theme.spruce)
                                .frame(width: 48, height: 48)
                                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 14))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Escanear código QR")
                    }

                    if !model.alias.isEmpty {
                        Label(model.keyKind.title, systemImage: model.keyKind.systemImage)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(model.keyKind == .invalid ? Theme.negative : Theme.spruce)
                            .transition(.opacity)
                    }
                }

                if let error = model.errorMessage {
                    ErrorBanner(message: error)
                }
            }
            .padding(20)
        }
        .safeAreaInset(edge: .bottom) {
            PrimaryButton(title: "Consultar llave", systemImage: "magnifyingglass", isEnabled: model.keyKind != .invalid) {
                keyFocused = false
                Task { await model.resolve() }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 8)
        }
        .onAppear {
            if model.alias.isEmpty {
                keyFocused = true
            }
        }
    }

    // MARK: Paso 2 — consultando

    private var resolving: some View {
        VStack(spacing: 18) {
            Spacer()
            ProgressView()
                .controlSize(.large)
            Text("Consultando llave…")
                .font(.headline)
            Text("Estamos buscando al destinatario o comercio en el directorio Bre-B.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Spacer()
        }
        .padding(24)
    }

    // MARK: Paso 3 — confirmar titular o comercio

    private func confirm(_ resolution: AliasResolution) -> some View {
        let isMerchant = resolution.isMerchantAccount
        return ScrollView {
            VStack(spacing: 18) {
                Text(isMerchant ? "¿Es el comercio correcto?" : "¿Es la persona correcta?")
                    .font(Theme.font(22, weight: .bold, relativeTo: .title2))
                    .frame(maxWidth: .infinity, alignment: .leading)

                VStack(spacing: 14) {
                    AvatarView(initials: initials(resolution.holderNameFull), size: 64, seed: resolution.alias)
                    Text(verbatim: resolution.holderName)
                        .font(.title3.weight(.bold))
                        .multilineTextAlignment(.center)
                    StatusBadge(
                        text: isMerchant ? "Comercio verificado en Bre-B" : "Titular verificado en Bre-B",
                        color: Theme.spruce,
                        systemImage: isMerchant ? "storefront.fill" : "checkmark.seal.fill"
                    )
                    Divider()
                    DetailRow(title: isMerchant ? "Llave comercio" : "Llave", value: resolution.alias)
                    DetailRow(title: "Entidad", value: resolution.bankName)
                    DetailRow(title: "Documento", value: "\(resolution.documentType) \(resolution.documentMasked)")
                }
                .padding(20)
                .glassEffect(.regular, in: .rect(cornerRadius: Theme.cardRadius))

                TextField(isMerchant ? "Apodo (opcional), ej. Cafetería" : "Apodo (opcional), ej. Mamá", text: $model.nickname)
                    .formFieldStyle()

                if let error = model.errorMessage {
                    ErrorBanner(message: error)
                }

                Label("Al inscribirlo validaremos al destinatario en listas de control (AML), como exige la regulación.", systemImage: "checkmark.shield")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(20)
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 10) {
                PrimaryButton(title: "Confirmar e inscribir", systemImage: "faceid") {
                    Task { await model.confirm(resolution, store: store) }
                }
                Button(isMerchant ? "No es este comercio" : "No es esta persona") { model.restart() }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 8)
        }
    }

    // MARK: Paso 5 — resultado

    @ViewBuilder
    private func result(_ outcome: AddBeneficiaryModel.Outcome) -> some View {
        VStack(spacing: 18) {
            Spacer()
            switch outcome {
            case .active(let beneficiary):
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 88))
                    .foregroundStyle(Theme.positive)
                    .symbolEffect(.bounce, value: beneficiary.id)
                Text("¡Beneficiario inscrito!")
                    .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                Text("Ya puedes enviarle dinero a \(beneficiary.displayName) por Bre-B.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                Spacer()
                PrimaryButton(title: "Enviar dinero ahora", systemImage: "paperplane.fill") { onFinish(beneficiary) }
                SecondaryButton(title: "Listo") { onFinish(nil) }
            case .pendingReview:
                Image(systemName: "clock.badge.checkmark")
                    .font(.system(size: 80, weight: .light))
                    .foregroundStyle(Theme.warning)
                Text("Inscripción en revisión")
                    .font(Theme.font(28, weight: .extrabold, relativeTo: .title))
                Text("Nuestro equipo de cumplimiento revisará la información. Te avisaremos cuando el beneficiario esté activo, normalmente en menos de 24 horas hábiles.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                Spacer()
                PrimaryButton(title: "Entendido") { onFinish(nil) }
            case .rejected:
                Image(systemName: "person.crop.circle.badge.xmark")
                    .font(.system(size: 80, weight: .light))
                    .foregroundStyle(.secondary)
                Text("No pudimos completar la inscripción")
                    .font(Theme.font(22, weight: .bold, relativeTo: .title2))
                    .multilineTextAlignment(.center)
                Text("En este momento no es posible inscribir esta cuenta como beneficiario. Si tienes preguntas, escríbenos a soporte@neolatam.com.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                Spacer()
                SecondaryButton(title: "Volver") { onFinish(nil) }
            }
        }
        .padding(24)
    }

    private func initials(_ name: String) -> String {
        name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined().uppercased()
    }
}

// MARK: - Paso 4 — verificación AML (progreso)

struct AMLVerificationProgressView: View {
    @State private var completedSteps = 0

    private let steps: [LocalizedStringKey] = [
        "Validando titular de la llave",
        "Verificación en listas de control (AML)",
        "Registrando cuenta destino",
    ]

    var body: some View {
        VStack(spacing: 24) {
            Spacer()
            Image(systemName: "checkmark.shield")
                .font(.system(size: 72, weight: .light))
                .foregroundStyle(Theme.spruce)
                .symbolEffect(.pulse, options: .repeating)
            Text("Verificación AML")
                .font(Theme.font(22, weight: .bold, relativeTo: .title2))
            VStack(alignment: .leading, spacing: 16) {
                ForEach(Array(steps.enumerated()), id: \.offset) { index, title in
                    HStack(spacing: 12) {
                        ZStack {
                            if index < completedSteps {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundStyle(Theme.positive)
                                    .transition(.scale.combined(with: .opacity))
                            } else if index == completedSteps {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "circle")
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .frame(width: 24, height: 24)
                        Text(title)
                            .font(.subheadline)
                            .foregroundStyle(index <= completedSteps ? .primary : .secondary)
                    }
                }
            }
            .padding(20)
            .glassEffect(.regular, in: .rect(cornerRadius: Theme.cardRadius))
            Text("Esto puede tardar unos segundos.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Spacer()
        }
        .padding(24)
        .task {
            // Progreso visual mientras el backend responde (el último paso queda activo hasta el final).
            for step in 1..<steps.count {
                try? await Task.sleep(for: .milliseconds(900))
                withAnimation(.snappy) { completedSteps = step }
            }
        }
    }
}

#Preview("Beneficiarios") {
    NavigationStack {
        BeneficiariesView()
    }
    .appEnvironment(.preview())
}

#Preview("Agregar beneficiario") {
    AddBeneficiaryFlowView()
        .appEnvironment(.preview())
}
