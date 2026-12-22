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
    @State private var selectedDispersion: BusinessDispersionItem?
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
                                    Button {
                                        selectedDispersion = item
                                    } label: {
                                        HStack(spacing: 10) {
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
                                                    .monospacedDigit()
                                                Text(item.status.uppercased())
                                                    .font(.caption2.weight(.bold))
                                                    .foregroundStyle(item.status == "completed" ? Theme.spruce : (item.status == "failed" ? .red : .orange))
                                            }
                                            Image(systemName: "chevron.right")
                                                .font(.caption2.weight(.bold))
                                                .foregroundStyle(.tertiary)
                                        }
                                        .padding(12)
                                        .background(Color.white.opacity(0.75), in: .rect(cornerRadius: 14))
                                        .contentShape(.rect(cornerRadius: 14))
                                    }
                                    .buttonStyle(.plain)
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
            .sheet(item: $selectedDispersion) { item in
                TransactionDetailSheet(
                    transaction: walletTransaction(for: item),
                    pocket: .cop,
                    senderNameOverride: app.user?.fullName,
                    skipStoreRefresh: true
                )
            }
    }

    private func walletTransaction(for item: BusinessDispersionItem) -> WalletTransaction {
        let mappedStatus: TransactionStatus = switch item.status.lowercased() {
        case "completed", "settled", "paid": .completed
        case "failed", "rejected", "canceled": .failed
        case "reversed": .reversed
        default: .pending
        }
        return WalletTransaction(
            id: item.transactionId ?? item.id,
            type: .transfer,
            direction: .out,
            currency: Currency(rawValue: item.currency.uppercased()) ?? .cop,
            amountMinor: item.amountMinor,
            feeMinor: 0,
            status: mappedStatus,
            title: item.destinationHolderName,
            subtitle: item.destinationAccount,
            conversion: nil,
            createdAt: item.createdAt,
            description: item.reference.isEmpty ? nil : item.reference,
            failureReason: item.failureReason,
            providerRef: item.providerReference,
            payerName: nil,
            payerDocument: nil,
            payerBankIspb: nil,
            endToEndId: item.providerReference
        )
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
    @State private var showDeleteAccountSheet = false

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

                        Button {
                            showDeleteAccountSheet = true
                        } label: {
                            hubRow(
                                icon: "trash.fill",
                                tint: Theme.negative,
                                title: "Eliminar cuenta",
                                subtitle: "Cierre definitivo de acceso (con retención legal financiera)."
                            )
                        }
                        .buttonStyle(.plain)
                    }
                    .padding(20)
                }
            }
            .navigationTitle("Gestión Empresa")
            .sheet(isPresented: $showDeleteAccountSheet) {
                DeleteAccountSheet()
                    .presentationDragIndicator(.visible)
            }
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
            var lines = ["id,fecha,recaudador,pagador,pais,moneda_origen,monto_origen,tasa_aplicada,monto_cop,estado,proveedor,referencia,end_to_end_id,transaction_hash,motivo_fallo"]
            let iso = ISO8601DateFormatter()
            for c in res.collections {
                let ref = c.endToEndId ?? c.depositSn ?? c.providerRequestId
                let row = [
                    Self.csvEscape(c.id),
                    iso.string(from: c.createdAt),
                    Self.csvEscape(c.collectorName),
                    Self.csvEscape(c.payerName),
                    c.country,
                    c.originalCurrency,
                    String(format: "%.2f", Double(c.originalAmountMinor) / 100.0),
                    String(format: "%.4f", c.appliedRate),
                    String(format: "%.2f", Double(c.copAmountMinor) / 100.0),
                    c.status,
                    Self.csvEscape(c.provider),
                    Self.csvEscape(ref),
                    Self.csvEscape(c.endToEndId),
                    Self.csvEscape(c.transactionHash),
                    Self.csvEscape(c.failureReason ?? c.rejectionReason),
                ].joined(separator: ",")
                lines.append(row)
            }
            let csv = lines.joined(separator: "\r\n")
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("neo-empresas-cobros-\(Int(Date().timeIntervalSince1970)).csv")
            try csv.write(to: url, atomically: true, encoding: .utf8)
            exportedCount = res.collections.count
            exportedFileURL = url
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private static func csvEscape(_ raw: String?) -> String {
        let value = raw ?? ""
        let escaped = value.replacingOccurrences(of: "\"", with: "\"\"")
        return "\"\(escaped)\""
    }
}

// MARK: - Cuentas Bre-B de Empresa

struct BusinessAccountsView: View {
    @Environment(AppModel.self) private var app
    @State private var items: [BusinessAccountItem] = []
    @State private var newLabel = ""
    @State private var isLoading = true
    @State private var isCreating = false
    @State private var errorMessage: String?
    @State private var copiedAccountId: String?
    @State private var pendingDelete: BusinessAccountItem?
    @State private var showDeleteConfirm = false
    @State private var qrAccount: BusinessAccountItem?
    @State private var qrImage: UIImage?
    @State private var isLoadingQr = false
    @State private var qrError: String?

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
                        Button {
                            Task { await createAccount() }
                        } label: {
                            if isCreating {
                                ProgressView()
                                    .controlSize(.small)
                                    .tint(.white)
                                    .frame(minWidth: 44)
                            } else {
                                Text("Crear")
                                    .font(.subheadline.weight(.bold))
                            }
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(Theme.blueSolid, in: .rect(cornerRadius: 12))
                        .disabled(isCreating || newLabel.trimmingCharacters(in: .whitespaces).count < 2)
                    }

                    if isLoading && items.isEmpty {
                        ProgressView().frame(maxWidth: .infinity).padding()
                    } else if items.isEmpty {
                        Text("No hay subcuentas Bre-B creadas aún.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(items) { acc in
                            accountRow(acc)
                        }
                    }
                }
                .padding(20)
            }
            .refreshable { await load() }
        }
        .navigationTitle("Cuentas Bre-B")
        .task { await load() }
        .neoConfirmDialog(
            isPresented: $showDeleteConfirm,
            icon: "trash.fill",
            tint: Theme.negative,
            title: "¿Desactivar subcuenta Bre-B?",
            message: "Los clientes dejarán de poder pagar con la llave y el QR de «\(pendingDelete?.label ?? pendingDelete?.alias ?? "esta cuenta")».",
            confirmTitle: "Desactivar"
        ) {
            if let acc = pendingDelete {
                pendingDelete = nil
                Task { await deleteAccount(acc.id) }
            }
        }
        .sheet(item: $qrAccount) { acc in
            accountQrSheet(acc)
        }
    }

    private func accountRow(_ acc: BusinessAccountItem) -> some View {
        let isDisabled = acc.status == "disabled"
        let displayKey = acc.key ?? acc.alias
        let isCopied = copiedAccountId == acc.id
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(acc.label ?? acc.alias ?? acc.id)
                        .font(.headline)
                        .foregroundStyle(Theme.ink)
                    if let displayKey, !displayKey.isEmpty {
                        Text(displayKey)
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    if let balStr = acc.balanceMinor, let minor = Int64(balStr) {
                        Text("Saldo: \(BusinessParityHelpers.formatCop(minor))")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.spruce)
                            .monospacedDigit()
                    }
                }
                Spacer()
                Text(accountStatusLabel(acc.status))
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(accountStatusColor(acc.status))
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(accountStatusColor(acc.status).opacity(0.12), in: .capsule)
            }

            HStack(spacing: 8) {
                if let displayKey, !displayKey.isEmpty {
                    Button {
                        UIPasteboard.general.string = displayKey
                        copiedAccountId = acc.id
                        Task {
                            try? await Task.sleep(for: .milliseconds(1600))
                            if copiedAccountId == acc.id { copiedAccountId = nil }
                        }
                    } label: {
                        Label(isCopied ? "Copiada" : "Copiar llave", systemImage: isCopied ? "checkmark" : "doc.on.doc")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(isCopied ? Theme.spruce : Theme.blueSolid)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background((isCopied ? Theme.spruce : Theme.blueSolid).opacity(0.10), in: .rect(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)
                }

                if !isDisabled {
                    Button {
                        qrImage = nil
                        qrError = nil
                        qrAccount = acc
                        Task { await loadAccountQr(acc.id) }
                    } label: {
                        Label("Ver QR", systemImage: "qrcode")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(Theme.blueSolid)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .background(Theme.blueSolid.opacity(0.10), in: .rect(cornerRadius: 10))
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    Button(role: .destructive) {
                        pendingDelete = acc
                        showDeleteConfirm = true
                    } label: {
                        Image(systemName: "trash")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.red)
                            .frame(width: 34, height: 34)
                            .background(Color.red.opacity(0.09), in: Circle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(14)
        .neoSurface(cornerRadius: 16)
    }

    private func accountQrSheet(_ acc: BusinessAccountItem) -> some View {
        let displayKey = acc.key ?? acc.alias ?? ""
        return NavigationStack {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(spacing: 18) {
                        if let qrError {
                            ErrorBanner(message: qrError)
                        }

                        VStack(spacing: 16) {
                            Text(acc.label ?? acc.alias ?? "Subcuenta Bre-B")
                                .font(Theme.font(20, weight: .extrabold, relativeTo: .title3))
                                .foregroundStyle(Theme.ink)

                            if let qrImage {
                                Image(uiImage: qrImage)
                                    .interpolation(.none)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(width: 230, height: 230)
                                    .padding(14)
                                    .background(.white, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 22, style: .continuous)
                                            .strokeBorder(Theme.inkDeepSolid.opacity(0.08), lineWidth: 1)
                                    )
                            } else if isLoadingQr {
                                VStack(spacing: 10) {
                                    ProgressView()
                                    Text("Cargando QR oficial Bre-B…")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.secondary)
                                }
                                .frame(width: 230, height: 230)
                                .background(Theme.inkDeepSolid.opacity(0.04), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                            } else {
                                VStack(spacing: 10) {
                                    Image(systemName: "qrcode")
                                        .font(.system(size: 34, weight: .semibold))
                                        .foregroundStyle(Theme.blueSolid.opacity(0.6))
                                    Text("No se pudo cargar el QR oficial.")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Button("Reintentar") {
                                        Task { await loadAccountQr(acc.id) }
                                    }
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 8)
                                    .background(Theme.blueSolid, in: Capsule())
                                }
                                .frame(width: 230, height: 230)
                                .background(Theme.inkDeepSolid.opacity(0.04), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                            }

                            if !displayKey.isEmpty {
                                Text(displayKey)
                                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                                    .foregroundStyle(Theme.ink)
                                    .textSelection(.enabled)
                                HStack(spacing: 10) {
                                    Button {
                                        UIPasteboard.general.string = displayKey
                                        copiedAccountId = acc.id
                                        Task {
                                            try? await Task.sleep(for: .milliseconds(1600))
                                            if copiedAccountId == acc.id { copiedAccountId = nil }
                                        }
                                    } label: {
                                        Label(copiedAccountId == acc.id ? "Copiada" : "Copiar llave", systemImage: copiedAccountId == acc.id ? "checkmark" : "doc.on.doc")
                                            .font(.subheadline.weight(.bold))
                                            .foregroundStyle(Theme.blueSolid)
                                            .frame(maxWidth: .infinity)
                                            .padding(.vertical, 12)
                                            .background(Theme.blueSolid.opacity(0.12), in: Capsule())
                                    }
                                    .buttonStyle(.plain)

                                    ShareLink(item: "Págame por Bre-B con la llave: \(displayKey)") {
                                        Label("Compartir", systemImage: "square.and.arrow.up")
                                            .font(.subheadline.weight(.bold))
                                            .foregroundStyle(.white)
                                            .frame(maxWidth: .infinity)
                                            .padding(.vertical, 12)
                                            .background(Theme.blueSolid, in: Capsule())
                                    }
                                }
                            }
                        }
                        .padding(20)
                        .frame(maxWidth: .infinity)
                        .neoSurface(cornerRadius: 26)
                    }
                    .padding(20)
                }
            }
            .navigationTitle("QR oficial Bre-B")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cerrar") { qrAccount = nil }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func accountStatusLabel(_ status: String) -> String {
        switch status {
        case "active", "enabled": return "Activa"
        case "pending": return "Activando"
        case "disabled": return "Desactivada"
        default: return status.capitalized
        }
    }

    private func accountStatusColor(_ status: String) -> Color {
        switch status {
        case "active", "enabled": return Theme.spruce
        case "pending": return .orange
        case "disabled": return .secondary
        default: return .secondary
        }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            items = try await app.api.businessAccounts().items
            errorMessage = nil
        } catch {
            if error.isCancelledRequest { return }
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func loadAccountQr(_ id: String) async {
        isLoadingQr = true
        qrError = nil
        defer { isLoadingQr = false }
        do {
            let dto = try await app.api.businessAccountQr(id: id)
            if let img = BusinessParityHelpers.image(fromDataURL: dto.imageDataUrl) {
                qrImage = img
            } else {
                qrError = "El QR oficial aún no está disponible. Intenta de nuevo en unos segundos."
            }
        } catch {
            if error.isCancelledRequest { return }
            if BusinessParityHelpers.isSessionExpired(error) { qrAccount = nil; app.handleSessionExpired(); return }
            qrError = error.userMessage
        }
    }

    private func createAccount() async {
        guard !isCreating else { return }
        let clean = newLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard clean.count >= 2 else { return }
        isCreating = true
        errorMessage = nil
        defer { isCreating = false }
        do {
            _ = try await app.api.createBusinessAccount(label: clean, usageMode: "multiple_use")
            newLabel = ""
            await load()
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func deleteAccount(_ id: String) async {
        errorMessage = nil
        do {
            try await app.api.deleteBusinessAccount(id: id)
            await load()
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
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
    @State private var isIssuing = false
    @State private var updatingCardId: String?
    @State private var errorMessage: String?

    private static let minCardAmountMinor: Int64 = 100_000 // $1.000 COP

    private var parsedAmountMinor: Int64 {
        BusinessParityHelpers.parseDecimalMinor(amountInput)
    }

    private var canIssue: Bool {
        recipientName.trimmingCharacters(in: .whitespaces).count >= 2
            && !cardLabel.trimmingCharacters(in: .whitespaces).isEmpty
            && cardLabel.trimmingCharacters(in: .whitespaces).count <= 30
            && parsedAmountMinor >= Self.minCardAmountMinor
    }

    var body: some View {
        ZStack {
            BrandBackground()
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let errorMessage { ErrorBanner(message: errorMessage) }

                    VStack(alignment: .leading, spacing: 10) {
                        TextField("Nombre del colaborador", text: $recipientName)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        TextField("Etiqueta (ej. Viáticos · máx. 30)", text: $cardLabel)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                            .onChange(of: cardLabel) { _, value in
                                if value.count > 30 {
                                    cardLabel = String(value.prefix(30))
                                }
                            }
                        TextField("Saldo inicial COP (mín. 1.000)", text: $amountInput)
                            .keyboardType(.decimalPad)
                            .padding(12)
                            .background(Color.white.opacity(0.85), in: .rect(cornerRadius: 12))
                        if parsedAmountMinor > 0 && parsedAmountMinor < Self.minCardAmountMinor {
                            Text("El saldo inicial mínimo es $ 1.000 COP.")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(Theme.negative)
                        }
                        PrimaryButton(
                            title: "Emitir tarjeta virtual",
                            systemImage: "creditcard.fill",
                            isLoading: isIssuing,
                            isEnabled: canIssue && !isIssuing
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
                            HStack(alignment: .center, spacing: 10) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(card.label ?? card.recipientName ?? "Tarjeta")
                                        .font(.headline)
                                        .foregroundStyle(Theme.ink)
                                    if let recipient = card.recipientName, !recipient.isEmpty, recipient != card.label {
                                        Text(recipient)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Text("•••• \(card.lastFour ?? "0000") · \(cardStatusLabel(card.status))")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    if let balStr = card.balanceMinor, let minor = Int64(balStr) {
                                        Text("Saldo asignado: \(BusinessParityHelpers.formatCop(minor))")
                                            .font(.caption.weight(.bold))
                                            .foregroundStyle(Theme.spruce)
                                            .monospacedDigit()
                                    }
                                }
                                Spacer()
                                if card.status != "canceled" {
                                    Button(card.status == "frozen" ? "Activar" : "Congelar") {
                                        Task { await toggleState(card) }
                                    }
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(Theme.blueSolid)
                                    .disabled(updatingCardId == card.id)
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
        .navigationTitle("Tarjetas")
        .task { await load() }
    }

    private func cardStatusLabel(_ status: String) -> String {
        switch status {
        case "active": return "ACTIVA"
        case "frozen": return "CONGELADA"
        case "canceled": return "CANCELADA"
        default: return status.uppercased()
        }
    }

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            items = try await app.api.businessCards().items
            errorMessage = nil
        } catch {
            if error.isCancelledRequest { return }
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func issueCard() async {
        guard !isIssuing else { return }
        let minor = parsedAmountMinor
        let cleanRecipient = recipientName.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanLabel = String(cardLabel.trimmingCharacters(in: .whitespacesAndNewlines).prefix(30))
        guard cleanRecipient.count >= 2, !cleanLabel.isEmpty, minor >= Self.minCardAmountMinor else { return }
        isIssuing = true
        errorMessage = nil
        defer { isIssuing = false }
        do {
            _ = try await app.api.createBusinessCard(recipientName: cleanRecipient, label: cleanLabel, amountMinor: minor)
            recipientName = ""
            cardLabel = ""
            amountInput = ""
            await load()
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func toggleState(_ card: BusinessCardItem) async {
        guard updatingCardId == nil, card.status != "canceled" else { return }
        updatingCardId = card.id
        errorMessage = nil
        defer { updatingCardId = nil }
        let next = card.status == "frozen" ? "active" : "frozen"
        do {
            _ = try await app.api.updateBusinessCardState(id: card.id, state: next)
            await load()
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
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
    @State private var isRegistering = false
    @State private var errorMessage: String?
    @State private var toastMessage: String?

    private var canRegister: Bool {
        serialNumber.trimmingCharacters(in: .whitespaces).count >= 4
            && deviceLabel.trimmingCharacters(in: .whitespaces).count >= 2
    }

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
                            isLoading: isRegistering,
                            isEnabled: canRegister && !isRegistering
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
                                if dev.status != "blocked" {
                                    Button("Probar voz") {
                                        Task { await testVoice(dev.id) }
                                    }
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(Theme.blueSolid)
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
            if error.isCancelledRequest { return }
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func registerDevice() async {
        guard !isRegistering else { return }
        let cleanSerial = serialNumber.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let cleanLabel = deviceLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleanSerial.count >= 4, cleanLabel.count >= 2 else { return }
        isRegistering = true
        errorMessage = nil
        toastMessage = nil
        defer { isRegistering = false }
        do {
            _ = try await app.api.registerBusinessDevice(serialNumber: cleanSerial, label: cleanLabel)
            serialNumber = ""
            deviceLabel = ""
            errorMessage = nil
            toastMessage = "Dispositivo vinculado correctamente."
            await load()
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func testVoice(_ id: String) async {
        errorMessage = nil
        do {
            try await app.api.testBusinessDeviceVoice(id: id)
            errorMessage = nil
            toastMessage = "Prueba de voz enviada al dispositivo."
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }
}

// MARK: - Auxiliares compartidos de vistas de Paridad Empresa

private enum BusinessParityHelpers {
    static func isSessionExpired(_ error: Error) -> Bool {
        guard let apiError = error as? APIError else { return false }
        switch apiError {
        case .notAuthenticated:
            return true
        case .server(let status, let code, _, _):
            return status == 401 || code == .unauthorized
        default:
            return false
        }
    }

    static func image(fromDataURL url: String?) -> UIImage? {
        guard let raw = url?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        let b64: String
        if let comma = raw.firstIndex(of: ",") {
            b64 = String(raw[raw.index(after: comma)...])
        } else {
            b64 = raw
        }
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return nil }
        return UIImage(data: data)
    }

    static func formatCop(_ minor: Int64) -> String {
        let value = Double(minor) / 100.0
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "es_CO")
        f.maximumFractionDigits = value.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        let formatted = f.string(from: NSNumber(value: value)) ?? String(format: "%.0f", value)
        return "$ \(formatted) COP"
    }

    /// Parsea montos en formato colombiano/local (acepta punto de miles y coma/punto decimal)
    /// con aritmética segura sin desbordamientos.
    static func parseDecimalMinor(_ raw: String) -> Int64 {
        let trimmed = raw
            .replacingOccurrences(of: " ", with: "")
            .replacingOccurrences(of: "$", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return 0 }
        guard trimmed.allSatisfy({ $0.isASCIIDigit || $0 == "." || $0 == "," }) else { return 0 }

        let dotCount = trimmed.filter { $0 == "." }.count
        let commaCount = trimmed.filter { $0 == "," }.count

        let intPartStr: String
        let fracPartStr: String

        if dotCount > 0 && commaCount > 0 {
            let lastDot = trimmed.lastIndex(of: ".")!
            let lastComma = trimmed.lastIndex(of: ",")!
            let decimalSep: Character = lastComma > lastDot ? "," : "."
            let parts = trimmed.split(separator: decimalSep, maxSplits: 1, omittingEmptySubsequences: false)
            guard parts.count == 2, !parts[1].contains(decimalSep) else { return 0 }
            intPartStr = parts[0].filter(\.isASCIIDigit)
            fracPartStr = parts[1].filter(\.isASCIIDigit)
        } else if commaCount > 0 {
            let parts = trimmed.split(separator: ",", omittingEmptySubsequences: false)
            if commaCount > 1 {
                guard parts.dropFirst().allSatisfy({ $0.count == 3 }) else { return 0 }
                intPartStr = trimmed.filter(\.isASCIIDigit)
                fracPartStr = ""
            } else {
                let after = String(parts[1])
                if after.count == 3 && !parts[0].isEmpty && parts[0] != "0" {
                    intPartStr = String(parts[0]) + after
                    fracPartStr = ""
                } else {
                    intPartStr = String(parts[0])
                    fracPartStr = after
                }
            }
        } else if dotCount > 0 {
            let parts = trimmed.split(separator: ".", omittingEmptySubsequences: false)
            if dotCount > 1 {
                guard parts.dropFirst().allSatisfy({ $0.count == 3 }) else { return 0 }
                intPartStr = trimmed.filter(\.isASCIIDigit)
                fracPartStr = ""
            } else {
                let after = String(parts[1])
                if after.count == 3 && !parts[0].isEmpty && parts[0] != "0" {
                    intPartStr = String(parts[0]) + after
                    fracPartStr = ""
                } else {
                    intPartStr = String(parts[0])
                    fracPartStr = after
                }
            }
        } else {
            intPartStr = trimmed
            fracPartStr = ""
        }

        let cleanInt = intPartStr.isEmpty ? "0" : intPartStr
        guard let whole = Int64(cleanInt), whole >= 0 else { return 0 }
        let (wholeMinor, mulOverflow) = whole.multipliedReportingOverflow(by: 100)
        if mulOverflow { return 0 }

        let cents: Int64
        if fracPartStr.isEmpty {
            cents = 0
        } else if fracPartStr.count == 1 {
            guard let d = Int64(fracPartStr) else { return 0 }
            cents = d * 10
        } else {
            guard let d = Int64(String(fracPartStr.prefix(2))) else { return 0 }
            cents = d
        }

        let (total, addOverflow) = wholeMinor.addingReportingOverflow(cents)
        if addOverflow || total <= 0 { return 0 }
        return total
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
                                        .keyboardType(documentType == "PA" ? .asciiCapable : .numberPad)
                                        .autocorrectionDisabled()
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
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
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
            if BusinessParityHelpers.isSessionExpired(error) { showForm = false; app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func deleteBeneficiary(_ id: String) async {
        do {
            try await app.api.deleteBusinessBeneficiary(id: id)
            await load()
        } catch {
            if BusinessParityHelpers.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }
}
