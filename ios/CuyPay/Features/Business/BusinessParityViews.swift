import LocalAuthentication
import SwiftUI
import UIKit

// MARK: - Tab 4: Transferencias / Dispersiones COP de Empresa (con Face ID / Touch ID o código)

struct BusinessDispersionsTabView: View {
    @Environment(AppModel.self) private var app

    @State private var response: BusinessDispersionsResponse?
    @State private var holderName = ""
    @State private var destinationAccount = ""
    @State private var amountInput = ""
    @State private var reference = ""
    @State private var isLoading = true
    @State private var isSending = false
    @State private var errorMessage: String?
    @State private var successMessage: String?
    /// Idempotency key estable por intento: se conserva ante reintentos/dobles toques y se regenera
    /// tras un envío exitoso o si el usuario cambia los datos del formulario.
    @State private var attemptIdempotencyKey = "ios_disp_\(UUID().uuidString)"

    private var formFingerprint: String {
        "\(holderName)|\(destinationAccount)|\(amountInput)|\(reference)"
    }

    private var parsedAmountMinor: Int64 {
        let clean = amountInput.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let v = Double(clean), v > 0 else { return 0 }
        return Int64((v * 100.0).rounded())
    }

    private var canSubmit: Bool {
        !holderName.trimmingCharacters(in: .whitespaces).isEmpty
            && destinationAccount.trimmingCharacters(in: .whitespaces).count >= 4
            && parsedAmountMinor > 0
            && (response?.dispersorConfigured ?? false)
    }

    var body: some View {
        ZStack {
            BrandBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        if let res = response, !res.dispersorConfigured {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: "info.circle.fill")
                                    .foregroundStyle(.orange)
                                Text("Las transferencias de Empresa saldrán por el nuevo dispersor COP (no por Mono). En cuanto definas el proveedor se habilitará el botón de envío automáticamente.")
                                    .font(.footnote)
                                    .foregroundStyle(Theme.ink)
                            }
                            .padding(14)
                            .background(Color.orange.opacity(0.12), in: .rect(cornerRadius: 16))
                        }

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        if let successMessage {
                            Text(successMessage)
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.spruce)
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Theme.spruce.opacity(0.10), in: .rect(cornerRadius: 14))
                        }

                        VStack(alignment: .leading, spacing: 12) {
                            Label("Nueva transferencia en COP", systemImage: "lock.shield.fill")
                                .font(.headline)
                                .foregroundStyle(Theme.ink)

                            TextField("Nombre del destinatario", text: $holderName)
                                .padding(14)
                                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                            TextField("Cuenta / llave destino", text: $destinationAccount)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .padding(14)
                                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                            HStack {
                                Text("$ COP")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(Theme.ink)
                                TextField("100000.00", text: $amountInput)
                                    .keyboardType(.decimalPad)
                                    .monospacedDigit()
                            }
                            .padding(14)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                            TextField("Referencia (opcional)", text: $reference)
                                .padding(14)
                                .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 14))

                            PrimaryButton(
                                title: "Autorizar con Face ID y enviar",
                                systemImage: "faceid",
                                isLoading: isSending,
                                isEnabled: canSubmit
                            ) {
                                Task { await authenticateAndSend() }
                            }
                        }
                        .padding(16)
                        .neoSurface(cornerRadius: 22)

                        VStack(alignment: .leading, spacing: 12) {
                            Text("Historial de transferencias")
                                .font(.headline)
                                .foregroundStyle(Theme.ink)

                            let items = response?.items ?? []
                            if isLoading && response == nil {
                                ProgressView().frame(maxWidth: .infinity).padding()
                            } else if items.isEmpty {
                                Text("Aún no has realizado transferencias desde tu empresa.")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            } else {
                                ForEach(items) { item in
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(item.destinationHolderName)
                                                .font(.subheadline.weight(.bold))
                                                .foregroundStyle(Theme.ink)
                                            Text("\(item.destinationAccount) · \(item.createdAt.formatted(date: .abbreviated, time: .shortened))")
                                                .font(.caption2)
                                                .foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        VStack(alignment: .trailing, spacing: 2) {
                                            Text(String(format: "$ %.2f COP", Double(item.amountMinor) / 100.0))
                                                .font(.subheadline.weight(.bold))
                                                .foregroundStyle(Theme.ink)
                                            Text(item.status.uppercased())
                                                .font(.caption2.weight(.bold))
                                                .foregroundStyle(item.status == "completed" ? Theme.spruce : (item.status == "failed" ? .red : .orange))
                                        }
                                    }
                                    .padding(12)
                                    .background(Color.white.opacity(0.75), in: .rect(cornerRadius: 14))
                                }
                            }
                        }
                        .padding(16)
                        .neoSurface(cornerRadius: 22)
                    }
                    .padding(20)
                }
                .refreshable { await load() }
            }
            .navigationTitle("Recaudo LATAM")
            .navigationBarTitleDisplayMode(.inline)
            .task { await load() }
            .onChange(of: formFingerprint) { _, _ in
                attemptIdempotencyKey = "ios_disp_\(UUID().uuidString)"
            }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            response = try await app.api.businessDispersions()
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func authenticateAndSend() async {
        // Bloquea dobles toques ANTES del prompt biométrico.
        guard !isSending else { return }
        isSending = true
        defer { isSending = false }
        errorMessage = nil
        successMessage = nil

        // Exigir Face ID / Touch ID o código del dispositivo antes de dispersar fondos (fail-closed).
        switch await BiometricAuthenticator.authenticateDeviceOwner(reason: "Autoriza esta transferencia empresarial en COP") {
        case .passed:
            break
        case .failed:
            errorMessage = "Autenticación biométrica o código cancelado."
            return
        case .unavailable:
            errorMessage = BiometricAuthenticator.passcodeRequiredMessage
            return
        }

        do {
            let req = BusinessDispersionRequest(
                destinationAccount: destinationAccount.trimmingCharacters(in: .whitespacesAndNewlines),
                destinationHolderName: holderName.trimmingCharacters(in: .whitespacesAndNewlines),
                amountCopMinor: parsedAmountMinor,
                reference: reference.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : reference.trimmingCharacters(in: .whitespacesAndNewlines),
                idempotencyKey: attemptIdempotencyKey
            )
            let created = try await app.api.createBusinessDispersion(req)
            if created.status == "failed" {
                errorMessage = created.failureReason ?? "No se pudo completar la dispersión."
            } else {
                successMessage = "Transferencia enviada (\(created.status))."
                attemptIdempotencyKey = "ios_disp_\(UUID().uuidString)"
                holderName = ""
                destinationAccount = ""
                amountInput = ""
                reference = ""
            }
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Tab 5: Hub de Gestión (Paridad completa con Web Empresas)

struct BusinessManagementHubView: View {
    var collectorsView: AnyView? = nil

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(spacing: 14) {
                        if let collectorsView {
                            NavigationLink {
                                collectorsView
                            } label: {
                                hubRow(
                                    icon: "person.2.fill",
                                    tint: Theme.blueSolid,
                                    title: "Recaudadores",
                                    subtitle: "Aprueba, bloquea y configura límites de tus recaudadores LATAM."
                                )
                            }
                        }

                        NavigationLink {
                            BusinessReportsView()
                        } label: {
                            hubRow(
                                icon: "doc.text.magnifyingglass",
                                tint: Theme.spruce,
                                title: "Reportes y descargas (CSV)",
                                subtitle: "Exporta cobros por país, estado y recaudador para conciliación."
                            )
                        }

                        NavigationLink {
                            BusinessAccountsView()
                        } label: {
                            hubRow(
                                icon: "rectangle.stack.badge.person.crop",
                                tint: Theme.blueSolid,
                                title: "Cuentas Bre-B",
                                subtitle: "Administra subcuentas y QRs de tu empresa."
                            )
                        }

                        NavigationLink {
                            BusinessCardsView()
                        } label: {
                            hubRow(
                                icon: "creditcard.fill",
                                tint: Theme.coral,
                                title: "Tarjetas de colaboradores",
                                subtitle: "Emite, fondea, congela o reactiva tarjetas virtuales."
                            )
                        }

                        NavigationLink {
                            BusinessDevicesView()
                        } label: {
                            hubRow(
                                icon: "speaker.wave.3.fill",
                                tint: .indigo,
                                title: "Dispositivos (Neo Box)",
                                subtitle: "Vincula terminales de cobro y envía pruebas de voz."
                            )
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle("Gestión Empresa")
        }
    }

    private func hubRow(icon: String, tint: Color, title: String, subtitle: String) -> some View {
        HStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 46, height: 46)
                .background(tint, in: .rect(cornerRadius: 14))

            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.caption.weight(.bold))
                .foregroundStyle(.tertiary)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 20)
    }
}

// MARK: - Reportes y Descargas CSV

struct BusinessReportsView: View {
    @Environment(AppModel.self) private var app
    @State private var countryFilter = "all"
    @State private var statusFilter = "all"
    @State private var isExporting = false
    @State private var exportedFileURL: URL?
    @State private var exportedCount = 0
    @State private var errorMessage: String?

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Genera un archivo CSV con todos los cobros de tus recaudadores (valor original, tasa aplicada, monto COP, proveedor y referencias de conciliación).")
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                    HStack(spacing: 10) {
                        Picker("País", selection: $countryFilter) {
                            Text("Todos").tag("all")
                            Text("🇧🇷 Brasil").tag("BR")
                            Text("🇵🇪 Perú").tag("PE")
                            Text("🇨🇱 Chile").tag("CL")
                            Text("🇲🇽 México").tag("MX")
                        }
                        .pickerStyle(.menu)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))

                        Picker("Estado", selection: $statusFilter) {
                            Text("Todos").tag("all")
                            Text("Pagados").tag("paid")
                            Text("Pend. liquidación").tag("pending_settlement")
                            Text("Pendientes").tag("pending")
                            Text("Vencidos").tag("expired")
                        }
                        .pickerStyle(.menu)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                    }

                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }

                    PrimaryButton(
                        title: "Generar reporte CSV",
                        systemImage: "arrow.down.doc.fill",
                        isLoading: isExporting
                    ) {
                        Task { await generateCsv() }
                    }

                    if let url = exportedFileURL {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Reporte listo (\(exportedCount) registros)")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(Theme.spruce)
                            ShareLink(item: url) {
                                Label("Descargar / Compartir CSV", systemImage: "square.and.arrow.up")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(.white)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 12)
                                    .background(Theme.spruce, in: .rect(cornerRadius: 12))
                            }
                        }
                        .padding(16)
                        .neoSurface(cornerRadius: 18)
                    }
                }
                .padding(20)
            }
        }
        .navigationTitle("Reportes CSV")
    }

    private func generateCsv() async {
        isExporting = true
        errorMessage = nil
        defer { isExporting = false }

        do {
            let res = try await app.api.businessCollections(
                country: countryFilter == "all" ? nil : countryFilter,
                status: statusFilter == "all" ? nil : statusFilter
            )
            var lines = ["id,fecha,recaudador,pais,moneda_origen,monto_origen,tasa_aplicada,monto_cop,estado,proveedor,referencia"]
            let iso = ISO8601DateFormatter()
            for c in res.collections {
                let ref = c.endToEndId ?? c.depositSn ?? c.providerRequestId
                let row = [
                    c.id,
                    iso.string(from: c.createdAt),
                    "\"\(c.collectorName.replacingOccurrences(of: "\"", with: "\"\""))\"",
                    c.country,
                    c.originalCurrency,
                    String(format: "%.2f", Double(c.originalAmountMinor) / 100.0),
                    String(format: "%.4f", c.appliedRate),
                    String(format: "%.2f", Double(c.copAmountMinor) / 100.0),
                    c.status,
                    c.provider,
                    ref,
                ].joined(separator: ",")
                lines.append(row)
            }
            let csv = lines.joined(separator: "\r\n")
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("neo-empresas-cobros-\(Int(Date().timeIntervalSince1970)).csv")
            try csv.write(to: url, atomically: true, encoding: .utf8)
            exportedCount = res.collections.count
            exportedFileURL = url
        } catch {
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Cuentas Bre-B de Empresa

struct BusinessAccountsView: View {
    @Environment(AppModel.self) private var app
    @State private var items: [BusinessAccountItem] = []
    @State private var newLabel = ""
    @State private var isLoading = true
    @State private var errorMessage: String?

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let errorMessage { ErrorBanner(message: errorMessage) }

                    HStack(spacing: 10) {
                        TextField("Nombre nueva cuenta (ej. Caja Norte)", text: $newLabel)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        Button("Crear") {
                            Task { await createAccount() }
                        }
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                        .disabled(newLabel.trimmingCharacters(in: .whitespaces).count < 2)
                    }

                    if isLoading && items.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding()
                    } else if items.isEmpty {
                        Text("No hay subcuentas Bre-B creadas aún.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(items) { acc in
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(acc.label ?? acc.alias ?? acc.id)
                                        .font(.headline)
                                        .foregroundStyle(Theme.ink)
                                    Text(acc.key ?? acc.alias ?? acc.status)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(role: .destructive) {
                                    Task { await deleteAccount(acc.id) }
                                } label: {
                                    Image(systemName: "trash")
                                        .foregroundStyle(.red)
                                }
                            }
                            .padding(14)
                            .neoSurface(cornerRadius: 16)
                        }
                    }
                }
                .padding(20)
            }
            .refreshable { await load() }
        }
        .navigationTitle("Cuentas Bre-B")
        .task { await load() }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            items = try await app.api.businessAccounts().items
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func createAccount() async {
        do {
            _ = try await app.api.createBusinessAccount(label: newLabel.trimmingCharacters(in: .whitespacesAndNewlines))
            newLabel = ""
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func deleteAccount(_ id: String) async {
        do {
            try await app.api.deleteBusinessAccount(id: id)
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Tarjetas de Colaboradores

struct BusinessCardsView: View {
    @Environment(AppModel.self) private var app
    @State private var items: [BusinessCardItem] = []
    @State private var recipientName = ""
    @State private var cardLabel = ""
    @State private var amountInput = ""
    @State private var isLoading = true
    @State private var errorMessage: String?

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let errorMessage { ErrorBanner(message: errorMessage) }

                    VStack(spacing: 10) {
                        TextField("Nombre del colaborador", text: $recipientName)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        TextField("Etiqueta (ej. Viáticos)", text: $cardLabel)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        TextField("Saldo inicial COP (ej. 50000)", text: $amountInput)
                            .keyboardType(.decimalPad)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        PrimaryButton(
                            title: "Emitir tarjeta virtual",
                            systemImage: "creditcard.fill",
                            isEnabled: !recipientName.isEmpty && !cardLabel.isEmpty && (Double(amountInput) ?? 0) > 0
                        ) {
                            Task { await issueCard() }
                        }
                    }
                    .padding(14)
                    .neoSurface(cornerRadius: 18)

                    if isLoading && items.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding()
                    } else {
                        ForEach(items) { card in
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(card.label ?? card.recipientName ?? "Tarjeta")
                                        .font(.headline)
                                        .foregroundStyle(Theme.ink)
                                    Text("•••• \(card.lastFour ?? "0000") · \(card.status.uppercased())")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(card.status == "frozen" ? "Activar" : "Congelar") {
                                    Task { await toggleState(card) }
                                }
                                .font(.caption.weight(.bold))
                                .foregroundStyle(Theme.blueSolid)
                            }
                            .padding(14)
                            .neoSurface(cornerRadius: 16)
                        }
                    }
                }
                .padding(20)
            }
            .refreshable { await load() }
        }
        .navigationTitle("Tarjetas")
        .task { await load() }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            items = try await app.api.businessCards().items
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func issueCard() async {
        let minor = Int64(((Double(amountInput) ?? 0) * 100.0).rounded())
        guard minor > 0 else { return }
        do {
            _ = try await app.api.createBusinessCard(recipientName: recipientName, label: cardLabel, amountMinor: minor)
            recipientName = ""
            cardLabel = ""
            amountInput = ""
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func toggleState(_ card: BusinessCardItem) async {
        let next = card.status == "frozen" ? "active" : "frozen"
        do {
            _ = try await app.api.updateBusinessCardState(id: card.id, state: next)
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Dispositivos (Neo Box)

struct BusinessDevicesView: View {
    @Environment(AppModel.self) private var app
    @State private var items: [BusinessDeviceItem] = []
    @State private var serialNumber = ""
    @State private var deviceLabel = ""
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var toastMessage: String?

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let errorMessage { ErrorBanner(message: errorMessage) }
                    if let toastMessage {
                        Text(toastMessage)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.spruce)
                            .padding(10)
                            .background(Theme.spruce.opacity(0.10), in: .rect(cornerRadius: 10))
                    }

                    VStack(spacing: 10) {
                        TextField("Número de serie (ej. JT26-001234)", text: $serialNumber)
                            .textInputAutocapitalization(.characters)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        TextField("Nombre del punto (ej. Caja 1)", text: $deviceLabel)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        PrimaryButton(
                            title: "Vincular dispositivo Neo Box",
                            systemImage: "speaker.wave.2.fill",
                            isEnabled: serialNumber.count >= 4 && !deviceLabel.isEmpty
                        ) {
                            Task { await registerDevice() }
                        }
                    }
                    .padding(14)
                    .neoSurface(cornerRadius: 18)

                    if isLoading && items.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding()
                    } else {
                        ForEach(items) { dev in
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(dev.label ?? dev.serialNumber)
                                        .font(.headline)
                                        .foregroundStyle(Theme.ink)
                                    Text("\(dev.serialNumber) · \(dev.status.uppercased())")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Probar voz") {
                                    Task { await testVoice(dev.id) }
                                }
                                .font(.caption.weight(.bold))
                                .foregroundStyle(Theme.blueSolid)
                            }
                            .padding(14)
                            .neoSurface(cornerRadius: 16)
                        }
                    }
                }
                .padding(20)
            }
            .refreshable { await load() }
        }
        .navigationTitle("Dispositivos")
        .task { await load() }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            items = try await app.api.businessDevices().items
            errorMessage = nil
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func registerDevice() async {
        do {
            _ = try await app.api.registerBusinessDevice(serialNumber: serialNumber.uppercased(), label: deviceLabel)
            serialNumber = ""
            deviceLabel = ""
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func testVoice(_ id: String) async {
        do {
            try await app.api.testBusinessDeviceVoice(id: id)
            toastMessage = "Prueba de voz enviada al dispositivo."
        } catch {
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Beneficiarios inscritos de Empresa (Llaves Bre-B y Cuentas Bancarias Colombia)

struct BusinessBeneficiariesView: View {
    @Environment(AppModel.self) private var app

    @State private var items: [BusinessBeneficiaryItem] = []
    @State private var isLoading = true
    @State private var isSaving = false
    @State private var errorMessage: String?

    @State private var destinationType = "breb"
    @State private var holderName = ""
    @State private var documentType = "CC"
    @State private var documentNumber = ""
    @State private var bankName = "Bre-B Colombia"
    @State private var accountType = "breb_key"
    @State private var accountNumberOrKey = ""
    @State private var alias = ""

    @State private var showForm = false
    @State private var query = ""
    @State private var pendingDelete: BusinessBeneficiaryItem?

    private var canSubmit: Bool {
        holderName.trimmingCharacters(in: .whitespaces).count >= 2
            && documentNumber.trimmingCharacters(in: .whitespaces).count >= 4
            && accountNumberOrKey.trimmingCharacters(in: .whitespaces).count >= 3
            && (destinationType == "breb" || bankName.trimmingCharacters(in: .whitespaces).count >= 2)
    }

    private var filteredItems: [BusinessBeneficiaryItem] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return items }
        return items.filter {
            $0.holderName.localizedCaseInsensitiveContains(q)
                || $0.accountNumberOrKey.localizedCaseInsensitiveContains(q)
                || ($0.alias ?? "").localizedCaseInsensitiveContains(q)
        }
    }

    private func initials(_ name: String) -> String {
        let parts = name.split(separator: " ").prefix(2)
        let letters = parts.compactMap { $0.first }.map { String($0) }.joined()
        return letters.isEmpty ? "?" : letters.uppercased()
    }

    var body: some View {
        ZStack {
            NeoCleanBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(alignment: .center) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Beneficiarios")
                                .font(Theme.font(30, weight: .extrabold, relativeTo: .largeTitle))
                                .foregroundStyle(Theme.ink)
                            Text("\(items.count) inscritos para enviar dinero")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button {
                            errorMessage = nil
                            showForm = true
                        } label: {
                            Label("Nuevo", systemImage: "plus")
                                .font(Theme.font(14, weight: .bold, relativeTo: .subheadline))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 11)
                                .background(Theme.blueSolid, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }

                    if let errorMessage, !showForm {
                        ErrorBanner(message: errorMessage)
                    }

                    if items.count > 4 {
                        HStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .foregroundStyle(.secondary)
                            TextField("Buscar por nombre, llave o alias", text: $query)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .neoSurface(cornerRadius: 16)
                    }

                    if isLoading && items.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 40)
                    } else if items.isEmpty {
                        VStack(spacing: 12) {
                            Image(systemName: "person.crop.circle.badge.plus")
                                .font(.system(size: 40, weight: .semibold))
                                .foregroundStyle(Theme.blueSolid)
                            Text("Aún no tienes beneficiarios")
                                .font(.headline)
                                .foregroundStyle(Theme.ink)
                            Text("Toca «Nuevo» para inscribir una llave Bre-B o una cuenta bancaria y enviar dinero rápido y seguro.")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .padding(22)
                        .frame(maxWidth: .infinity)
                        .neoSurface(cornerRadius: 26)
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(filteredItems.enumerated()), id: \.element.id) { idx, item in
                                if idx > 0 { Divider().padding(.leading, 62) }
                                beneficiaryRow(item)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity)
                        .neoSurface(cornerRadius: 26)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .scrollIndicators(.hidden)
            .refreshable { await load() }
        }
        .navigationBarHidden(true)
        .task { await load() }
        .sheet(isPresented: $showForm) { formSheet }
        .alert(
            "¿Eliminar beneficiario?",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } })
        ) {
            Button("Cancelar", role: .cancel) { pendingDelete = nil }
            Button("Eliminar", role: .destructive) {
                if let item = pendingDelete { Task { await deleteBeneficiary(item.id) } }
                pendingDelete = nil
            }
        } message: {
            Text("\(pendingDelete?.holderName ?? "") dejará de aparecer en tus beneficiarios inscritos.")
        }
    }

    private func beneficiaryRow(_ item: BusinessBeneficiaryItem) -> some View {
        HStack(spacing: 12) {
            Text(initials(item.holderName))
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Theme.blueSolid)
                .frame(width: 46, height: 46)
                .background(Theme.blueSolid.opacity(0.12), in: Circle())

            VStack(alignment: .leading, spacing: 3) {
                Text(item.alias ?? item.holderName)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Text("\(item.bankName) · \(item.accountNumberOrKey)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Text("\(item.holderName) · \(item.documentType) \(item.documentNumber)")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .lineLimit(1)
            }
            Spacer(minLength: 6)
            Button {
                pendingDelete = item
            } label: {
                Image(systemName: "trash")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.red)
                    .frame(width: 34, height: 34)
                    .background(Color.red.opacity(0.09), in: Circle())
            }
            .buttonStyle(.plain)
        }
        .padding(.vertical, 12)
    }

    private func formField<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content()
            .padding(14)
            .background(Theme.inkDeepSolid.opacity(0.05), in: .rect(cornerRadius: 14))
    }

    private var formSheet: some View {
        NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }

                        Picker("Tipo", selection: $destinationType) {
                            Text("Llave Bre-B").tag("breb")
                            Text("Cuenta bancaria").tag("bank_account")
                        }
                        .pickerStyle(.segmented)
                        .onChange(of: destinationType) { _, val in
                            if val == "breb" {
                                accountType = "breb_key"
                                bankName = "Bre-B Colombia"
                            } else {
                                accountType = "savings"
                                if bankName == "Bre-B Colombia" { bankName = "" }
                            }
                        }

                        VStack(spacing: 10) {
                            formField {
                                TextField("Nombre completo o razón social", text: $holderName)
                            }

                            HStack(spacing: 10) {
                                formField {
                                    Picker("Doc", selection: $documentType) {
                                        Text("CC").tag("CC")
                                        Text("NIT").tag("NIT")
                                        Text("CE").tag("CE")
                                        Text("PA").tag("PA")
                                    }
                                    .pickerStyle(.menu)
                                    .labelsHidden()
                                }
                                formField {
                                    TextField("Número de documento", text: $documentNumber)
                                        .keyboardType(.numberPad)
                                }
                            }

                            if destinationType == "bank_account" {
                                formField {
                                    TextField("Banco (ej. Bancolombia, Davivienda)", text: $bankName)
                                }
                                Picker("Tipo de cuenta", selection: $accountType) {
                                    Text("Ahorros").tag("savings")
                                    Text("Corriente").tag("checking")
                                }
                                .pickerStyle(.segmented)
                            }

                            formField {
                                TextField(
                                    destinationType == "breb" ? "Llave Bre-B (@llave, celular o correo)" : "Número de cuenta bancaria",
                                    text: $accountNumberOrKey
                                )
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            }

                            formField {
                                TextField("Alias o etiqueta (opcional)", text: $alias)
                            }
                        }
                        .padding(16)
                        .neoSurface(cornerRadius: 24)

                        PrimaryButton(
                            title: "Inscribir beneficiario",
                            systemImage: "person.badge.plus",
                            isLoading: isSaving,
                            isEnabled: canSubmit
                        ) {
                            Task { await createBeneficiary() }
                        }
                    }
                    .padding(20)
                }
            }
            .navigationTitle("Nuevo beneficiario")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { showForm = false }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            items = try await app.api.businessBeneficiaries().items
            errorMessage = nil
        } catch {
            if error.isCancelledRequest { return }
            errorMessage = error.userMessage
        }
    }

    private func createBeneficiary() async {
        guard !isSaving else { return }
        isSaving = true
        errorMessage = nil
        defer { isSaving = false }
        do {
            let req = CreateBusinessBeneficiaryRequest(
                holderName: holderName.trimmingCharacters(in: .whitespacesAndNewlines),
                documentType: documentType,
                documentNumber: documentNumber.trimmingCharacters(in: .whitespacesAndNewlines),
                destinationType: destinationType,
                bankName: bankName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Bre-B Colombia" : bankName.trimmingCharacters(in: .whitespacesAndNewlines),
                accountType: destinationType == "breb" ? "breb_key" : accountType,
                accountNumberOrKey: accountNumberOrKey.trimmingCharacters(in: .whitespacesAndNewlines),
                alias: alias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : alias.trimmingCharacters(in: .whitespacesAndNewlines)
            )
            _ = try await app.api.createBusinessBeneficiary(req)
            holderName = ""
            documentNumber = ""
            accountNumberOrKey = ""
            alias = ""
            showForm = false
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func deleteBeneficiary(_ id: String) async {
        do {
            try await app.api.deleteBusinessBeneficiary(id: id)
            await load()
        } catch {
            errorMessage = error.userMessage
        }
    }
}
