import SwiftUI
import UIKit

/// «Recibir → Cuenta Bre-B»: muestra la llave y el QR principal de la empresa.
/// Si todavía no tiene llave, permite crearla. Las subcuentas/QR de cobro quedan en un acceso secundario.
struct BusinessMainBrebReceiveView: View {
    @Environment(AppModel.self) private var app

    @State private var key: BusinessKeyDTO?
    @State private var qrImage: UIImage?
    @State private var isLoading = true
    @State private var isLoadingQr = false
    @State private var errorMessage: String?
    @State private var copied = false
    @State private var confirmDelete = false
    @State private var isDeleting = false

    // Crear llave
    @State private var newKind = "document"
    @State private var newValue = ""
    @State private var isCreating = false

    private var keyText: String? {
        guard let k = key?.key, !k.isEmpty else { return nil }
        return k
    }

    var body: some View {
        ZStack {
            NeoCleanBackground()
            ScrollView {
                VStack(spacing: 18) {
                    if let errorMessage {
                        ErrorBanner(message: errorMessage)
                    }

                    if isLoading && key == nil {
                        loadingCard
                    } else if key == nil {
                        createCard
                    } else if keyText == nil {
                        pendingCard
                    } else {
                        qrCard
                    }

                    NavigationLink {
                        BusinessAccountsView()
                    } label: {
                        HStack(spacing: 14) {
                            Image(systemName: "square.stack.3d.up.fill")
                                .font(.system(size: 18, weight: .semibold))
                                .foregroundStyle(Theme.blueSolid)
                                .frame(width: 44, height: 44)
                                .background(Theme.blueSolid.opacity(0.12), in: Circle())
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Subcuentas y cobros Bre-B")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(Theme.ink)
                                Text("Crea llaves o QR adicionales para cobrar.")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(.tertiary)
                        }
                        .padding(14)
                        .neoSurface(cornerRadius: 20)
                    }
                    .buttonStyle(.plain)
                }
                .padding(20)
            }
            .scrollIndicators(.hidden)
            .refreshable { await load() }
        }
        .navigationTitle("Cuenta Bre-B")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .neoConfirmDialog(
            isPresented: $confirmDelete,
            icon: "trash.fill",
            tint: Theme.negative,
            title: "¿Eliminar tu llave Bre-B?",
            message: "Tus clientes dejarán de poder pagarte con esta llave y su QR. Podrás crear una nueva cuando quieras.",
            confirmTitle: "Eliminar llave"
        ) {
            Task { await deleteKey() }
        }
        // Mientras la llave se activa en Bre-B, consulta cada 4 s (antes quedaba pegada hasta deslizar).
        .task(id: key?.status) {
            guard key != nil, keyText == nil else { return }
            for _ in 0..<45 {
                try? await Task.sleep(for: .seconds(4))
                if Task.isCancelled { return }
                await refreshSilently()
                if keyText != nil || key == nil { return }
            }
        }
    }

    // MARK: Tarjetas

    private var loadingCard: some View {
        VStack(spacing: 16) {
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(Theme.inkDeepSolid.opacity(0.07))
                .frame(width: 230, height: 230)
            RoundedRectangle(cornerRadius: 8).fill(Theme.inkDeepSolid.opacity(0.07)).frame(width: 160, height: 18)
        }
        .padding(28)
        .frame(maxWidth: .infinity)
        .neoSurface(cornerRadius: 30)
        .redacted(reason: .placeholder)
    }

    private var qrCard: some View {
        VStack(spacing: 18) {
            HStack(spacing: 6) {
                Circle().fill(Theme.spruce).frame(width: 8, height: 8)
                Text("Llave activa")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Theme.spruce)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Theme.spruce.opacity(0.12), in: Capsule())

            if let qrImage {
                Image(uiImage: qrImage)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 230, height: 230)
                    .padding(14)
                    .background(.white, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 24, style: .continuous)
                            .strokeBorder(Theme.inkDeepSolid.opacity(0.08), lineWidth: 1)
                    )
            } else {
                VStack(spacing: 12) {
                    if isLoadingQr {
                        ProgressView()
                        Text("Cargando QR oficial Bre-B…")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    } else {
                        Image(systemName: "qrcode")
                            .font(.system(size: 36, weight: .semibold))
                            .foregroundStyle(Theme.blueSolid.opacity(0.7))
                        Text("El QR oficial Bre-B todavía no está listo.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                        Button {
                            Task { await generateOfficialQr() }
                        } label: {
                            Label("Generar QR oficial", systemImage: "arrow.clockwise")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 10)
                                .background(Theme.blueSolid, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(20)
                .frame(width: 230, height: 230)
                .background(Theme.inkDeepSolid.opacity(0.04), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 24, style: .continuous)
                        .strokeBorder(Theme.inkDeepSolid.opacity(0.08), lineWidth: 1)
                )
            }

            VStack(spacing: 4) {
                Text("Tu llave Bre-B")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Text(keyText ?? "")
                    .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)
                    .textSelection(.enabled)
            }

            HStack(spacing: 10) {
                Button {
                    UIPasteboard.general.string = keyText
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.7)) { copied = true }
                    Task {
                        try? await Task.sleep(for: .seconds(1.8))
                        withAnimation { copied = false }
                    }
                } label: {
                    Label(copied ? "Copiada" : "Copiar", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(copied ? Theme.spruce : Theme.blueSolid)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .background((copied ? Theme.spruce : Theme.blueSolid).opacity(0.12), in: Capsule())
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.success, trigger: copied) { _, new in new }

                ShareLink(item: "Págame por Bre-B con mi llave: \(keyText ?? "")") {
                    Label("Compartir", systemImage: "square.and.arrow.up")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .background(Theme.blueSolid, in: Capsule())
                }
            }

            Button(role: .destructive) {
                confirmDelete = true
            } label: {
                HStack(spacing: 6) {
                    if isDeleting { ProgressView().controlSize(.small) } else { Image(systemName: "trash") }
                    Text("Eliminar llave Bre-B")
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.red)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
            }
            .buttonStyle(.plain)
            .disabled(isDeleting)
        }
        .padding(22)
        .frame(maxWidth: .infinity)
        .neoSurface(cornerRadius: 30)
    }

    private var pendingCard: some View {
        VStack(spacing: 14) {
            ProgressView()
            Text("Activando tu llave Bre-B…")
                .font(.headline)
                .foregroundStyle(Theme.ink)
            Text("Estamos terminando de crearla. Se actualiza sola en unos segundos.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button(role: .destructive) {
                Task { await deleteKey() }
            } label: {
                Text(isDeleting ? "Cancelando…" : "Cancelar y crear otra")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Color.red)
                    .padding(.vertical, 8)
            }
            .buttonStyle(.plain)
            .disabled(isDeleting)
        }
        .padding(28)
        .frame(maxWidth: .infinity)
        .neoSurface(cornerRadius: 30)
    }

    private var createCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Crea tu llave Bre-B")
                .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                .foregroundStyle(Theme.ink)
            Text("Con ella tus clientes te pagan escaneando un QR o escribiendo tu llave.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Picker("Tipo de llave", selection: $newKind) {
                Text("Documento").tag("document")
                Text("Nombre").tag("name")
                Text("Número").tag("number")
            }
            .pickerStyle(.segmented)
            TextField(newKind == "document" ? "NIT o documento" : (newKind == "name" ? "Nombre de la llave" : "Número"), text: $newValue)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(14)
                .background(Theme.inkDeepSolid.opacity(0.05), in: .rect(cornerRadius: 14))
            PrimaryButton(
                title: "Crear llave",
                systemImage: "key.fill",
                isLoading: isCreating,
                isEnabled: newValue.trimmingCharacters(in: .whitespaces).count >= 2
            ) {
                Task { await createKey() }
            }
        }
        .padding(22)
        .neoSurface(cornerRadius: 30)
    }

    // MARK: Datos

    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            let overview = try await app.api.businessOverview()
            key = overview.key
            errorMessage = nil
            await loadQr()
        } catch {
            if error.isCancelledRequest { return }
            if Self.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    /// Refresca la llave sin mostrar el skeleton ni errores (sondeo mientras se activa).
    private func refreshSilently() async {
        guard let overview = try? await app.api.businessOverview() else { return }
        key = overview.key
        if keyText != nil { await loadQr() }
    }

    /// Carga únicamente el QR EMVCo oficial de Mono (nunca genera un QR de texto plano @XT como fallback).
    /// Si `GET /business/qrs` devuelve lista vacía (o sin QR válido) y la llave principal está activa,
    /// invoca automáticamente `POST /business/qrs` para crearlo.
    private func loadQr() async {
        guard keyText != nil else { qrImage = nil; return }
        isLoadingQr = true
        defer { isLoadingQr = false }

        if let res = try? await app.api.businessQrs() {
            let existing = res.items.first(where: { $0.usageMode == "multiple_use" && $0.imageDataUrl != nil })
                ?? res.items.first(where: { $0.imageDataUrl != nil })
            if let img = Self.image(fromDataURL: existing?.imageDataUrl) {
                qrImage = img
                return
            }
            if (res.items.isEmpty || existing == nil), key?.status == "active" {
                if let created = try? await app.api.createBusinessQr(),
                   let img = Self.image(fromDataURL: created.imageDataUrl) {
                    qrImage = img
                    return
                }
            }
        }
    }

    private func generateOfficialQr() async {
        guard !isLoadingQr else { return }
        isLoadingQr = true
        errorMessage = nil
        defer { isLoadingQr = false }
        do {
            let created = try await app.api.createBusinessQr()
            if let img = Self.image(fromDataURL: created.imageDataUrl) {
                qrImage = img
                return
            }
            if let res = try? await app.api.businessQrs(),
               let existing = res.items.first(where: { $0.usageMode == "multiple_use" && $0.imageDataUrl != nil })
                ?? res.items.first(where: { $0.imageDataUrl != nil }),
               let img = Self.image(fromDataURL: existing.imageDataUrl) {
                qrImage = img
                return
            }
            errorMessage = "El QR oficial aún se está generando en Bre-B. Intenta de nuevo en unos segundos."
        } catch {
            if error.isCancelledRequest { return }
            if Self.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func createKey() async {
        guard !isCreating else { return }
        isCreating = true
        errorMessage = nil
        defer { isCreating = false }
        do {
            key = try await app.api.createBusinessKey(
                CreateBusinessKeyRequest(kind: newKind, value: newValue.trimmingCharacters(in: .whitespacesAndNewlines))
            )
            await load()
        } catch {
            if Self.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private func deleteKey() async {
        guard !isDeleting else { return }
        isDeleting = true
        errorMessage = nil
        defer { isDeleting = false }
        do {
            try await app.api.deleteBusinessKey()
            key = nil
            qrImage = nil
            await load()
        } catch {
            if Self.isSessionExpired(error) { app.handleSessionExpired(); return }
            errorMessage = error.userMessage
        }
    }

    private static func isSessionExpired(_ error: Error) -> Bool {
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

    private static func image(fromDataURL url: String?) -> UIImage? {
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
}
