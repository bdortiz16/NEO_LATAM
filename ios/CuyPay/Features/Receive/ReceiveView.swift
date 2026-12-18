import SwiftUI
import WebKit
import UIKit

/// Recibir: selector COP / BRL.
/// - COP: llave Bre-B propia (grande, copiar/compartir, QR) o generarla automáticamente por el sistema (🔐).
/// - BRL: recibir por PIX con QR dinámico (Ia2Pay) y acreditación automática en COP, más llave fija si fue asignada.
struct ReceiveView: View {
    @Environment(AppModel.self) private var app
    @Environment(WalletStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var isCreating = false
    @State private var isChanging = false
    @State private var isDeleting = false
    @State private var showRegenerateConfirm = false
    @State private var showDeleteConfirm = false
    @State private var showKYCSheet = false
    @State private var customBrebAlias: String = ""
    @State private var newBrebAlias: String = ""
    @FocusState private var isBrebAliasFocused: Bool
    @State private var errorMessage: String?
    @State private var copied = false
    @State private var didDeleteKey = false
    @State private var createdCount = 0
    @State private var deletedCount = 0
    private enum ReceiveTab: String, Hashable {
        case cop
        case brl
        case pen
    }

    @State private var selectedTab: ReceiveTab = .cop
    @State private var pix: PixKeyInfo?
    @State private var pixCopied = false

    // ReceivePix (Ia2Pay — QR dinámico BRL → COP)
    @State private var pixAmountText: String = "100"
    @State private var pixQuote: PixReceiveQuote?
    @State private var isLoadingPixQuote = false
    @State private var isCreatingPixOrder = false
    @State private var isCancelingPixOrder = false
    @State private var isRefreshingPixOrder = false
    @State private var pixOrders: [PixOrderItem] = []
    @State private var pixOrdersLoaded = false
    @State private var activePixOrder: PixOrderItem?
    @State private var pixOrderCopied = false
    @State private var pixPaidJustNow: PixOrderItem?
    @FocusState private var isPixAmountFocused: Bool

    // Perú (Culqi — Link de pago Yape / Plin / Tarjeta → COP)
    @State private var peruAmountText: String = "100"
    @State private var peruDescriptionText: String = ""
    @State private var peruQuote: PeruReceiveQuote?
    @State private var isLoadingPeruQuote = false
    @State private var isCreatingPeruOrder = false
    @State private var isCancelingPeruOrder = false
    @State private var isRefreshingPeruOrder = false
    @State private var peruOrders: [PeruOrderItem] = []
    @State private var peruOrdersLoaded = false
    @State private var activePeruOrder: PeruOrderItem?
    @State private var peruLinkCopied = false
    @State private var peruPaidJustNow: PeruOrderItem?
    @FocusState private var isPeruAmountFocused: Bool

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()
                ScrollView {
                    VStack(spacing: 20) {
                        receiveTabSelector
                            .padding(.top, 6)

                        if selectedTab == .brl {
                            pixContent
                        } else if selectedTab == .pen {
                            peruContent
                        } else {
                            Group {
                                if !store.brebKeyLoaded {
                                    ProgressView("Cargando tu llave…")
                                        .padding(.top, 80)
                                } else if let key = store.brebKey {
                                    keyContent(key)
                                } else if !app.isKYCApproved {
                                    kycRequired
                                } else {
                                    createContent
                                }
                            }
                            .id(store.brebKey?.id ?? "create-breb-key")
                        }

                        if let errorMessage {
                            ErrorBanner(message: errorMessage)
                        }
                    }
                    .padding(.horizontal, 20)
                    .padding(.bottom, 24)
                    .animation(.snappy, value: store.brebKey?.id)
                }
                .scrollIndicators(.hidden)
                .scrollDismissesKeyboard(.interactively)
            }
            .navigationTitle("Recibir")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
            .task {
                await store.refreshBrebKey()
            }
            .task(id: "\(store.brebKey?.status.rawValue ?? "")-\(store.brebKey?.qrPayload == nil)") {
                let needsPoll = store.brebKey?.status == .pending
                    || (store.brebKey?.status == .active && (store.brebKey?.qrPayload ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                guard needsPoll else { return }
                while !Task.isCancelled {
                    let stillNeedsPoll = store.brebKey?.status == .pending
                        || (store.brebKey?.status == .active && (store.brebKey?.qrPayload ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    guard stillNeedsPoll else { break }
                    try? await Task.sleep(for: .seconds(3))
                    guard !Task.isCancelled else { break }
                    if !app.isPrivacyCoverVisible && !app.isLocked {
                        await store.refreshBrebKey()
                    }
                }
            }
            .sensoryFeedback(.success, trigger: copied) { _, newValue in newValue }
            .sensoryFeedback(.success, trigger: pixCopied) { _, newValue in newValue }
            .sensoryFeedback(.success, trigger: pixOrderCopied) { _, newValue in newValue }
            .sensoryFeedback(.success, trigger: peruLinkCopied) { _, newValue in newValue }
            .sensoryFeedback(.selection, trigger: selectedTab)
            .task(id: selectedTab) {
                if selectedTab == .brl {
                    await loadPixTab()
                } else if selectedTab == .pen {
                    await loadPeruTab()
                }
            }
            .task(id: pixAmountText) {
                guard selectedTab == .brl, activePixOrder == nil, pixPaidJustNow == nil else { return }
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                await refreshPixQuote()
            }
            .task(id: "\(selectedTab.rawValue)-\(activePixOrder?.id ?? "")") {
                guard selectedTab == .brl, let orderId = activePixOrder?.id else { return }
                while !Task.isCancelled, selectedTab == .brl, activePixOrder?.id == orderId, activePixOrder?.status.isPending == true {
                    try? await Task.sleep(for: .seconds(3))
                    guard !Task.isCancelled else { break }
                    if !app.isPrivacyCoverVisible && !app.isLocked {
                        await pollActivePixOrder(id: orderId, silent: true)
                    }
                }
            }
            .task(id: peruAmountText) {
                guard selectedTab == .pen, activePeruOrder == nil, peruPaidJustNow == nil else { return }
                try? await Task.sleep(for: .milliseconds(350))
                guard !Task.isCancelled else { return }
                await refreshPeruQuote()
            }
            .task(id: "\(selectedTab.rawValue)-\(activePeruOrder?.id ?? "")") {
                guard selectedTab == .pen, let orderId = activePeruOrder?.id else { return }
                while !Task.isCancelled, selectedTab == .pen, activePeruOrder?.id == orderId, activePeruOrder?.status.isPending == true {
                    try? await Task.sleep(for: .seconds(3))
                    guard !Task.isCancelled else { break }
                    if !app.isPrivacyCoverVisible && !app.isLocked {
                        await pollActivePeruOrder(id: orderId, silent: true)
                    }
                }
            }
            .onChange(of: app.liveRefreshTrigger) { _, _ in
                Task {
                    switch selectedTab {
                    case .brl:
                        if let order = activePixOrder, order.status.isPending {
                            await pollActivePixOrder(id: order.id, silent: true)
                        }
                        await loadPixOrders()
                    case .pen:
                        if let order = activePeruOrder, order.status.isPending {
                            await pollActivePeruOrder(id: order.id, silent: true)
                        }
                        await loadPeruOrders()
                    case .cop:
                        await store.refreshBrebKey()
                        await store.refreshLiveState()
                    }
                }
            }
            .sensoryFeedback(.success, trigger: createdCount)
            .sensoryFeedback(.success, trigger: deletedCount)
            .sheet(isPresented: $showKYCSheet) {
                KYCFlowSheet()
            }
            .sheet(isPresented: $showRegenerateConfirm) {
                ChangeBrebKeySheet(
                    aliasText: $newBrebAlias,
                    isBusy: isChanging,
                    normalize: Self.normalizeBrebSuffix
                ) { chosen in
                    showRegenerateConfirm = false
                    newBrebAlias = ""
                    Task { await regenerateKey(preferredAlias: chosen) }
                } onCancel: {
                    showRegenerateConfirm = false
                    newBrebAlias = ""
                }
                .presentationDetents([.height(370)])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(28)
            }
            .sheet(isPresented: $showDeleteConfirm) {
                DeleteBrebKeySheet(isBusy: isDeleting) {
                    showDeleteConfirm = false
                    Task { await deleteKey() }
                } onCancel: {
                    showDeleteConfirm = false
                }
                .presentationDetents([.height(310)])
                .presentationDragIndicator(.visible)
                .presentationCornerRadius(28)
            }
        }
    }

    // MARK: Selector de país / método (Colombia · Brasil · Perú)

    private var receiveTabSelector: some View {
        HStack(spacing: 6) {
            receiveTabButton(.cop, flag: "🇨🇴", title: "Colombia", subtitle: "Bre-B")
            receiveTabButton(.brl, flag: "🇧🇷", title: "Brasil", subtitle: "Pix")
            receiveTabButton(.pen, flag: "🇵🇪", title: "Perú", subtitle: "Yape · Plin")
        }
        .padding(4)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func receiveTabButton(_ tab: ReceiveTab, flag: String, title: String, subtitle: String) -> some View {
        let isSelected = selectedTab == tab
        return Button {
            withAnimation(.snappy(duration: 0.25)) {
                selectedTab = tab
                errorMessage = nil
                isPixAmountFocused = false
                isPeruAmountFocused = false
                isBrebAliasFocused = false
            }
        } label: {
            VStack(spacing: 2) {
                HStack(spacing: 4) {
                    Text(verbatim: flag)
                        .font(.system(size: 13))
                    Text(verbatim: title)
                        .font(.system(size: 13, weight: isSelected ? .bold : .semibold))
                        .foregroundStyle(isSelected ? Theme.ink : .secondary)
                }
                Text(verbatim: subtitle)
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(isSelected ? Theme.blue : .secondary.opacity(0.8))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 9)
            .background {
                if isSelected {
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(Color(.systemBackground))
                        .shadow(color: Color.black.opacity(0.07), radius: 8, x: 0, y: 2)
                }
            }
        }
        .buttonStyle(.plain)
    }

    // MARK: Llave existente (diseño limpio estilo fintech)

    private func keyContent(_ key: BrebKey) -> some View {
        VStack(spacing: 18) {
            // Tarjeta blanca limpia con QR + alias + titular
            VStack(spacing: 18) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(key.status == .active ? Theme.spruce : (key.status == .pending ? Theme.warning : Theme.negative))
                        .frame(width: 7, height: 7)
                    Text(
                        key.status == .active
                            ? "Llave Bre-B activa"
                            : (key.status == .pending ? "Activando llave Bre-B…" : "Llave Bre-B bloqueada")
                    )
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(key.status == .active ? Theme.spruce : .secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(
                    (key.status == .active ? Theme.spruce : Color.secondary).opacity(0.10),
                    in: Capsule()
                )

                if let image = Self.brebQRImage(for: key) {
                    Image(uiImage: image)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 210, height: 210)
                        .padding(12)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 20, style: .continuous)
                                .strokeBorder(Color.black.opacity(0.06), lineWidth: 1)
                        )
                        .accessibilityLabel(Text("Código QR de tu llave Bre-B"))
                } else if key.status != .blocked {
                    VStack(spacing: 12) {
                        ProgressView()
                            .controlSize(.regular)
                        Text("Generando QR Bre-B…")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                    }
                    .frame(width: 210, height: 210)
                    .padding(12)
                    .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 20, style: .continuous)
                            .strokeBorder(Color.black.opacity(0.06), lineWidth: 1)
                    )
                }

                VStack(spacing: 6) {
                    Button {
                        UIPasteboard.general.string = key.alias
                        copied = true
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            copied = false
                        }
                    } label: {
                        HStack(spacing: 8) {
                            Text(verbatim: key.alias)
                                .font(.system(size: 16, weight: .bold, design: .monospaced))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                            Image(systemName: copied ? "checkmark.circle.fill" : "doc.on.doc")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(copied ? Theme.spruce : Theme.blue)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .frame(maxWidth: .infinity)
                        .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Copiar llave \(key.alias)"))

                    Text(verbatim: key.holderName.localizedCapitalized)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                }

                // Acciones principales con jerarquía clara (Copiar azul + Compartir suave)
                HStack(spacing: 10) {
                    Button {
                        UIPasteboard.general.string = key.alias
                        copied = true
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            copied = false
                        }
                    } label: {
                        Label(copied ? LocalizedStringKey("¡Copiada!") : LocalizedStringKey("Copiar llave"), systemImage: copied ? "checkmark" : "doc.on.doc")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .background(copied ? Theme.spruce : Theme.blue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .foregroundStyle(.white)
                    }
                    .buttonStyle(.plain)

                    ShareLink(
                        item: key.alias,
                        subject: Text("Mi llave Bre-B"),
                        message: Text("Envíame dinero por Bre-B a mi llave \(key.alias) (Neo).")
                    ) {
                        Label("Compartir", systemImage: "square.and.arrow.up")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .background(Theme.blue.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .foregroundStyle(Theme.blue)
                    }
                }
            }
            .padding(20)
            .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 26, style: .continuous)
                    .strokeBorder(Color.black.opacity(0.05), lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.06), radius: 18, x: 0, y: 8)

            if key.status == .pending {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("Activando tu llave en Bre-B… se actualizará en unos segundos.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }

            // Acciones secundarias discretas debajo de la tarjeta
            HStack(spacing: 24) {
                Button {
                    errorMessage = nil
                    newBrebAlias = ""
                    showRegenerateConfirm = true
                } label: {
                    HStack(spacing: 5) {
                        if isChanging {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.triangle.2.circlepath")
                        }
                        Text(isChanging ? "Cambiando…" : "Cambiar llave")
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .disabled(isChanging || isDeleting)

                Text(verbatim: "·")
                    .foregroundStyle(.tertiary)

                Button(role: .destructive) {
                    showDeleteConfirm = true
                } label: {
                    HStack(spacing: 5) {
                        if isDeleting {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "trash")
                        }
                        Text(isDeleting ? "Eliminando…" : "Eliminar llave")
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.negative)
                }
                .buttonStyle(.plain)
                .disabled(isDeleting || isChanging)
            }
            .padding(.top, 2)

            Text("Recibe dinero al instante 24/7 desde cualquier banco o billetera Bre-B.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 12)
        }
    }

    // MARK: Crear llave personalizada Bre-B (Mono · prefijo @XT)

    private var normalizedBrebSuffix: String {
        Self.normalizeBrebSuffix(customBrebAlias)
    }

    private var isValidCustomBrebAlias: Bool {
        !normalizedBrebSuffix.isEmpty && normalizedBrebSuffix.count <= 12
    }

    private var createContent: some View {
        VStack(spacing: 20) {
            if didDeleteKey {
                GlassCard {
                    HStack(spacing: 12) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.title3)
                            .foregroundStyle(Theme.spruce)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Llave Bre-B eliminada")
                                .font(.subheadline.weight(.semibold))
                            Text("Crea una nueva llave abajo o cierra esta ventana.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 4)
                        Button("Cerrar") {
                            dismiss()
                        }
                        .font(.caption.weight(.semibold))
                        .buttonStyle(.bordered)
                        .tint(Theme.spruce)
                    }
                }
                .padding(.top, 8)
            }

            Image(systemName: "key.viewfinder")
                .font(.system(size: 60, weight: .light))
                .foregroundStyle(Theme.spruce)
                .padding(.top, didDeleteKey ? 4 : 16)

            Text("Crea tu llave Bre-B")
                .font(Theme.font(28, weight: .extrabold, relativeTo: .title))

            Text("Elige tu alias (1 a 12 letras o números). Se registrará con el prefijo @XT para que recibas pesos al instante desde cualquier banco, 24/7.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            GlassCard {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text("Tu alias personalizado")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(verbatim: "\(normalizedBrebSuffix.count)/12")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }

                    HStack(spacing: 6) {
                        Text(verbatim: "@XT")
                            .font(Theme.font(22, weight: .extrabold, relativeTo: .title3))
                            .foregroundStyle(Theme.spruce)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(Theme.spruce.opacity(0.12), in: .rect(cornerRadius: 10))

                        TextField("BRYAN", text: $customBrebAlias)
                            .font(Theme.font(22, weight: .bold, relativeTo: .title3))
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .focused($isBrebAliasFocused)
                            .onChange(of: customBrebAlias) { _, newValue in
                                let clean = Self.normalizeBrebSuffix(newValue)
                                if clean != newValue {
                                    customBrebAlias = clean
                                }
                            }
                            .accessibilityLabel(Text("Alias de tu llave Bre-B"))
                    }

                    Divider()

                    HStack {
                        Text("Tu llave quedará así:")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(verbatim: isValidCustomBrebAlias ? "@XT\(normalizedBrebSuffix)" : "@XTBRYAN")
                            .font(.subheadline.weight(.bold).monospaced())
                            .foregroundStyle(isValidCustomBrebAlias ? Theme.spruce : .secondary)
                    }
                }
            }

            PrimaryButton(title: "Crear mi llave Bre-B", systemImage: "faceid", isLoading: isCreating) {
                isBrebAliasFocused = false
                Task { await createKey() }
            }
            .disabled(isCreating || !isValidCustomBrebAlias)

            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Solo letras (A-Z) y números (0-9), sin espacios.", systemImage: "textformat.abc")
                    Label("Recibe dinero 24/7 desde cualquier banco sin costo.", systemImage: "bolt.fill")
                    Label("Incluye código QR oficial listo para compartir.", systemImage: "qrcode")
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .symbolRenderingMode(.hierarchical)
            }

            Label("Te pediremos Face ID para firmar esta operación.", systemImage: "lock.fill")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var kycRequired: some View {
        ContentUnavailableView {
            Label("Verifica tu identidad", systemImage: "person.badge.shield.checkmark")
        } description: {
            Text("Para recibir dinero necesitamos verificar tu identidad.")
        } actions: {
            PrimaryButton(title: "Verificar identidad", systemImage: "person.badge.shield.checkmark.fill") {
                showKYCSheet = true
            }
            .frame(maxWidth: 260)
        }
        .padding(.top, 40)
    }

    // MARK: Pix (BRL → COP automático vía Ia2Pay)

    private var parsedPixBrlMinor: Int64? {
        Self.parseBrlMinor(pixAmountText)
    }

    private var isValidPixAmount: Bool {
        guard let minor = parsedPixBrlMinor else { return false }
        return minor >= 500 && minor <= 100_000_000
    }

    @ViewBuilder
    private var pixContent: some View {
        if !app.isKYCApproved {
            kycRequired
        } else if !pixOrdersLoaded {
            ProgressView("Cargando Pix…")
                .padding(.top, 80)
        } else {
            VStack(spacing: 20) {
                if let paid = pixPaidJustNow {
                    pixPaidSuccessCard(paid)
                } else if let order = activePixOrder, order.status.isPending {
                    pixActiveOrderCard(order)
                } else {
                    pixCreateOrderView
                }

                if !pixOrders.isEmpty {
                    pixOrdersHistorySection
                }

                if let pix, pix.status == .active, let key = pix.key {
                    pixStaticKeyCard(pix, key: key)
                }
            }
        }
    }

    private var pixCreateOrderView: some View {
        VStack(spacing: 18) {
            VStack(spacing: 6) {
                Image(systemName: "brazilianrealsign.circle.fill")
                    .font(.system(size: 54, weight: .light))
                    .foregroundStyle(Theme.spruce)
                    .padding(.top, 8)

                Text("Recibe reales con PIX")
                    .font(Theme.font(26, weight: .extrabold, relativeTo: .title))

                Text("Genera un código QR PIX al instante. Cuando te paguen desde Brasil, el dinero se acredita automáticamente en pesos (COP).")
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            GlassCard {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Monto a recibir (BRL)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)

                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: "R$")
                            .font(Theme.font(28, weight: .bold, relativeTo: .title))
                            .foregroundStyle(.secondary)

                        TextField("100,00", text: $pixAmountText)
                            .font(Theme.font(34, weight: .extrabold, relativeTo: .largeTitle))
                            .keyboardType(.decimalPad)
                            .focused($isPixAmountFocused)
                            .accessibilityLabel(Text("Monto en reales brasileños"))
                    }

                    HStack(spacing: 8) {
                        ForEach([50, 100, 250, 500], id: \.self) { preset in
                            Button {
                                isPixAmountFocused = false
                                pixAmountText = "\(preset)"
                            } label: {
                                Text(verbatim: "R$ \(preset)")
                                    .font(.caption.weight(.semibold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 7)
                            }
                            .buttonStyle(.glass)
                        }
                    }

                    Divider()

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Recibirás aprox.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if isLoadingPixQuote {
                                HStack(spacing: 6) {
                                    ProgressView()
                                        .controlSize(.mini)
                                    Text("Calculando conversión…")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                            } else if let quote = pixQuote, isValidPixAmount {
                                Text(verbatim: quote.amountCop.formatted())
                                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                                    .foregroundStyle(Theme.spruce)
                            } else if !pixAmountText.isEmpty && !isValidPixAmount {
                                if let minor = parsedPixBrlMinor, minor > 100_000_000 {
                                    Text("Monto máximo: R$ 1.000.000,00")
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(Theme.negative)
                                } else {
                                    Text("Monto mínimo: R$ 5,00")
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(Theme.negative)
                                }
                            } else {
                                Text("Ingresa un monto")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        Spacer()

                        if let quote = pixQuote, isValidPixAmount, !isLoadingPixQuote {
                            VStack(alignment: .trailing, spacing: 2) {
                                Text("Tasa estimada")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                Text(verbatim: "1 BRL ≈ $ \(Money.groupThousands(UInt64(max(0, Int64(quote.rate.rounded()))), separator: "."))")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }

            PrimaryButton(
                title: "Generar QR PIX",
                systemImage: "qrcode",
                isLoading: isCreatingPixOrder
            ) {
                isPixAmountFocused = false
                Task { await createPixOrder() }
            }
            .disabled(!isValidPixAmount || isCreatingPixOrder)

            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    Label("QR dinámico válido para el monto exacto en reales.", systemImage: "qrcode")
                    Label("Pueden pagarte desde cualquier banco de Brasil 24/7.", systemImage: "building.columns")
                    Label("Conversión automática BRL → COP directo a tu cuenta.", systemImage: "arrow.left.arrow.right")
                }
                .font(.subheadline)
                .symbolRenderingMode(.hierarchical)
            }
        }
    }

    private func pixActiveOrderCard(_ order: PixOrderItem) -> some View {
        VStack(spacing: 18) {
            VStack(spacing: 8) {
                StatusBadge(
                    text: LocalizedStringKey(order.status.label),
                    color: pixStatusColor(order.status),
                    systemImage: pixStatusIcon(order.status)
                )

                Text(verbatim: order.amountBrl.formatted())
                    .font(Theme.font(34, weight: .extrabold, relativeTo: .largeTitle))

                Text("Recibirás aprox. \(order.quotedCop.formatted()) COP")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.spruce)
            }
            .padding(.top, 8)

            if !order.pixCode.isEmpty, let image = QRCodeGenerator.image(for: order.pixCode) {
                Image(uiImage: image)
                    .interpolation(.none)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 220, height: 220)
                    .padding(18)
                    .background(.white, in: .rect(cornerRadius: 24))
                    .padding(10)
                    .glassEffect(.regular, in: .rect(cornerRadius: 32))
                    .accessibilityLabel(Text("Código QR PIX para recibir \(order.amountBrl.formatted())"))
            }

            GlassEffectContainer(spacing: 12) {
                HStack(spacing: 12) {
                    Button {
                        UIPasteboard.general.string = order.pixCode
                        pixOrderCopied = true
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            pixOrderCopied = false
                        }
                    } label: {
                        Label(
                            pixOrderCopied ? LocalizedStringKey("¡Copiado!") : LocalizedStringKey("Copiar PIX"),
                            systemImage: pixOrderCopied ? "checkmark" : "doc.on.doc"
                        )
                        .contentTransition(.symbolEffect(.replace))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.glass)
                    .controlSize(.large)
                    .disabled(order.pixCode.isEmpty)

                    ShareLink(
                        item: order.pixCode,
                        subject: Text("Código PIX · \(order.amountBrl.formatted())"),
                        message: Text("Paga \(order.amountBrl.formatted()) por PIX (Copia e Cola):\n\(order.pixCode)")
                    ) {
                        Label("Compartir", systemImage: "square.and.arrow.up")
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.glass)
                    .controlSize(.large)
                    .disabled(order.pixCode.isEmpty)
                }
            }

            HStack(spacing: 12) {
                Button {
                    Task { await pollActivePixOrder(id: order.id, silent: false) }
                } label: {
                    HStack(spacing: 6) {
                        if isRefreshingPixOrder {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                        Text(isRefreshingPixOrder ? "Verificando…" : "Verificar pago")
                    }
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                }
                .buttonStyle(.glass)
                .disabled(isRefreshingPixOrder || isCancelingPixOrder)

                if order.status == .open {
                    Button(role: .destructive) {
                        Task { await cancelPixOrder(order) }
                    } label: {
                        HStack(spacing: 6) {
                            if isCancelingPixOrder {
                                ProgressView()
                                    .controlSize(.small)
                            } else {
                                Image(systemName: "xmark.circle")
                            }
                            Text(isCancelingPixOrder ? "Cancelando…" : "Cancelar")
                        }
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Theme.negative)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                    }
                    .buttonStyle(.glass)
                    .disabled(isCancelingPixOrder || isRefreshingPixOrder)
                }
            }

            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    Label("Escanea el QR o usa PIX Copia e Cola desde tu banco en Brasil.", systemImage: "qrcode.viewfinder")
                    Label("Verificamos el pago automáticamente y acreditamos en COP al instante.", systemImage: "bolt.fill")
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .symbolRenderingMode(.hierarchical)
            }
        }
    }

    private func pixPaidSuccessCard(_ order: PixOrderItem) -> some View {
        GlassCard {
            VStack(spacing: 16) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 56))
                    .foregroundStyle(Theme.spruce)
                    .padding(.top, 8)

                Text("¡Pago PIX recibido!")
                    .font(Theme.font(24, weight: .extrabold, relativeTo: .title2))

                Text("Recibiste \(order.amountBrl.formatted()) y acreditamos \(order.quotedCop.formatted()) COP en tu cuenta.")
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(.secondary)

                if order.payerName != nil || order.payerDocument != nil || order.endToEndId != nil {
                    VStack(spacing: 4) {
                        if let payer = order.payerName, !payer.isEmpty {
                            Text("Depositado por: \(payer)")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(Theme.ink)
                        }
                        if let doc = order.payerDocument, !doc.isEmpty {
                            Text("Documento: \(CuyPayVoucherCard.formatDepositorDocument(doc, isBrazil: true))")
                                .font(.caption)
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        if let e2e = order.endToEndId, !e2e.isEmpty {
                            Text("ID del pago: \(e2e)")
                                .font(.caption2.monospaced())
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity)
                    .background(Theme.inkDeepSolid.opacity(0.04), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }

                PrimaryButton(title: "Generar nuevo QR PIX", systemImage: "qrcode") {
                    withAnimation(.snappy) {
                        pixPaidJustNow = nil
                        activePixOrder = nil
                    }
                    Task { await refreshPixQuote() }
                }
            }
            .padding(.vertical, 6)
        }
    }

    private var pixOrdersHistorySection: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Órdenes PIX recientes")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    Button {
                        Task { await loadPixOrders() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                }

                ForEach(pixOrders.prefix(5)) { item in
                    Button {
                        if item.status.isPending {
                            withAnimation(.snappy) {
                                pixPaidJustNow = nil
                                activePixOrder = item
                            }
                        }
                    } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: item.payerName.map { "\(item.amountBrl.formatted()) · \($0)" } ?? item.amountBrl.formatted())
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Text(verbatim: "≈ \(item.quotedCop.formatted()) · \(item.createdAt.formatted(date: .abbreviated, time: .shortened))")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            StatusBadge(
                                text: LocalizedStringKey(item.status.label),
                                color: pixStatusColor(item.status),
                                systemImage: pixStatusIcon(item.status)
                            )
                        }
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                    .disabled(!item.status.isPending)

                    if item.id != pixOrders.prefix(5).last?.id {
                        Divider()
                    }
                }
            }
        }
    }

    private func pixStaticKeyCard(_ pix: PixKeyInfo, key: String) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label("Tu llave Pix fija", systemImage: "key.fill")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    if let label = pix.keyTypeLabel {
                        StatusBadge(text: LocalizedStringKey(label), color: Theme.blueSolid, systemImage: "checkmark.seal.fill")
                    }
                }
                Text(verbatim: key)
                    .font(.subheadline.monospaced())
                    .textSelection(.enabled)
                HStack(spacing: 10) {
                    Button {
                        UIPasteboard.general.string = key
                        pixCopied = true
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            pixCopied = false
                        }
                    } label: {
                        Label(pixCopied ? LocalizedStringKey("¡Copiada!") : LocalizedStringKey("Copiar llave"), systemImage: pixCopied ? "checkmark" : "doc.on.doc")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.glass)

                    ShareLink(item: key) {
                        Label("Compartir", systemImage: "square.and.arrow.up")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.glass)
                }
            }
        }
    }

    private func pixStatusColor(_ status: PixOrderStatus) -> Color {
        switch status {
        case .completed: Theme.spruce
        case .open, .processing: Theme.warning
        case .canceled, .expired, .failed: Theme.negative
        case .unknown: Theme.blueSolid
        }
    }

    private func pixStatusIcon(_ status: PixOrderStatus) -> String {
        switch status {
        case .completed: "checkmark.circle.fill"
        case .open: "clock.fill"
        case .processing: "arrow.triangle.2.circlepath"
        case .canceled, .expired, .failed: "xmark.circle.fill"
        case .unknown: "questionmark.circle"
        }
    }

    private static func parseBrlMinor(_ raw: String) -> Int64? {
        let cleaned = raw
            .replacingOccurrences(of: "R$", with: "")
            .replacingOccurrences(of: " ", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return nil }

        // Acepta formato BR/CO ("1.250,50" o "100,50") y teclado US ("100.50").
        let normalized: String
        if cleaned.contains(",") && cleaned.contains(".") {
            normalized = cleaned.replacingOccurrences(of: ".", with: "").replacingOccurrences(of: ",", with: ".")
        } else if cleaned.contains(",") {
            normalized = cleaned.replacingOccurrences(of: ",", with: ".")
        } else {
            normalized = cleaned
        }

        let parts = normalized.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2 else { return nil }
        let wholeStr = parts[0].isEmpty ? "0" : String(parts[0])
        guard let whole = Int64(wholeStr), whole >= 0 else { return nil }

        var cents: Int64 = 0
        if parts.count == 2 {
            let fracStr = String(parts[1].prefix(2))
            if !fracStr.isEmpty {
                guard let parsedFrac = Int64(fracStr), parsedFrac >= 0 else { return nil }
                cents = fracStr.count == 1 ? parsedFrac * 10 : parsedFrac
            }
        }

        let (majorMinor, overflow1) = whole.multipliedReportingOverflow(by: 100)
        guard !overflow1 else { return nil }
        let (total, overflow2) = majorMinor.addingReportingOverflow(cents)
        guard !overflow2 else { return nil }
        return total
    }

    private func loadPixTab() async {
        async let orders: Void = loadPixOrders()
        async let key: Void = loadPixKeyQuietly()
        async let quote: Void = refreshPixQuote()
        _ = await (orders, key, quote)
    }

    private func loadPixKeyQuietly() async {
        if let latest = try? await app.api.pixKey() {
            pix = latest
        }
    }

    private func loadPixOrders() async {
        do {
            let items = try await app.api.pixOrders()
            var completedNow = false
            withAnimation(.snappy) {
                pixOrders = items
                pixOrdersLoaded = true
                if activePixOrder == nil, let pending = items.first(where: { $0.status.isPending }) {
                    activePixOrder = pending
                } else if let current = activePixOrder,
                          let refreshed = items.first(where: { $0.id == current.id }) {
                    if refreshed.status == .completed {
                        pixPaidJustNow = refreshed
                        activePixOrder = nil
                        completedNow = true
                    } else if refreshed.status.isPending {
                        activePixOrder = refreshed
                    } else {
                        activePixOrder = nil
                    }
                }
            }
            if completedNow {
                await store.refreshAfterMovement()
            }
        } catch {
            pixOrdersLoaded = true
            if selectedTab == .brl { errorMessage = error.userMessage }
        }
    }

    private func refreshPixQuote() async {
        guard let minor = parsedPixBrlMinor, minor >= 500, minor <= 100_000_000 else {
            pixQuote = nil
            return
        }
        isLoadingPixQuote = true
        defer { isLoadingPixQuote = false }
        do {
            pixQuote = try await app.api.pixQuote(amountBrlMinor: minor)
        } catch {
            pixQuote = nil
        }
    }

    private func createPixOrder() async {
        guard let minor = parsedPixBrlMinor, minor >= 500 else {
            errorMessage = "El monto mínimo para recibir por PIX es R$ 5,00."
            return
        }
        guard minor <= 100_000_000 else {
            errorMessage = "El monto máximo por cobro PIX es R$ 1.000.000,00."
            return
        }
        isCreatingPixOrder = true
        errorMessage = nil
        defer { isCreatingPixOrder = false }
        do {
            let order = try await app.api.createPixOrder(amountBrlMinor: minor, idempotencyKey: nil)
            withAnimation(.snappy) {
                pixPaidJustNow = nil
                activePixOrder = order
                pixOrders.removeAll { $0.id == order.id }
                pixOrders.insert(order, at: 0)
            }
            createdCount += 1
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func pollActivePixOrder(id: String, silent: Bool) async {
        if !silent {
            isRefreshingPixOrder = true
            errorMessage = nil
        }
        defer {
            if !silent { isRefreshingPixOrder = false }
        }
        do {
            let updated = try await app.api.pixOrder(id: id)
            withAnimation(.snappy) {
                if let idx = pixOrders.firstIndex(where: { $0.id == updated.id }) {
                    pixOrders[idx] = updated
                } else {
                    pixOrders.insert(updated, at: 0)
                }

                if updated.status == .completed {
                    pixPaidJustNow = updated
                    activePixOrder = nil
                    createdCount += 1
                } else if updated.status.isPending {
                    activePixOrder = updated
                } else {
                    activePixOrder = nil
                }
            }
            if updated.status == .completed {
                await store.refreshAfterMovement()
            }
        } catch {
            if !silent { errorMessage = error.userMessage }
        }
    }

    private func cancelPixOrder(_ order: PixOrderItem) async {
        isCancelingPixOrder = true
        errorMessage = nil
        defer { isCancelingPixOrder = false }
        do {
            let canceled = try await app.api.cancelPixOrder(id: order.id)
            withAnimation(.snappy) {
                if let idx = pixOrders.firstIndex(where: { $0.id == canceled.id }) {
                    pixOrders[idx] = canceled
                } else {
                    pixOrders.insert(canceled, at: 0)
                }
                if canceled.status == .completed {
                    pixPaidJustNow = canceled
                    activePixOrder = nil
                    createdCount += 1
                } else if canceled.status == .processing {
                    activePixOrder = canceled
                } else {
                    activePixOrder = nil
                    deletedCount += 1
                }
            }
            if canceled.status == .completed {
                await store.refreshAfterMovement()
            }
        } catch {
            errorMessage = error.userMessage
        }
    }

    private static func normalizeBrebSuffix(_ raw: String) -> String {
        let folded = raw
            .folding(options: [.diacriticInsensitive, .widthInsensitive], locale: .current)
            .uppercased()
            .replacingOccurrences(of: "@", with: "")
        var filtered = folded.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        if filtered.hasPrefix("XT") && filtered.count > 2 {
            filtered = String(filtered.dropFirst(2))
        }
        return String(filtered.prefix(12))
    }

    private static func brebQRImage(for key: BrebKey) -> UIImage? {
        guard let qr = key.qrPayload?.trimmingCharacters(in: .whitespacesAndNewlines), !qr.isEmpty else {
            return nil
        }
        if qr.hasPrefix("data:image/") {
            guard let commaIdx = qr.firstIndex(of: ",") else { return nil }
            let base64 = String(qr[qr.index(after: commaIdx)...])
            guard let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters),
                  let img = UIImage(data: data) else {
                return nil
            }
            return img
        }
        return QRCodeGenerator.image(for: qr)
    }

    private func createKey() async {
        let chosen = normalizedBrebSuffix
        guard !chosen.isEmpty else {
            errorMessage = "Escribe tu alias (1 a 12 letras o números) para crear tu llave Bre-B."
            return
        }
        isCreating = true
        errorMessage = nil
        defer { isCreating = false }
        do {
            let key = try await app.api.createBrebKey(preferredAlias: chosen)
            withAnimation(.snappy) {
                didDeleteKey = false
                customBrebAlias = ""
                store.brebKey = key
            }
            createdCount += 1
        } catch APIError.biometricCancelled {
            // El usuario canceló Face ID voluntariamente.
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func regenerateKey(preferredAlias: String?) async {
        isChanging = true
        errorMessage = nil
        defer { isChanging = false }
        do {
            let key = try await app.api.changeBrebKey(preferredAlias: preferredAlias)
            withAnimation(.snappy) {
                didDeleteKey = false
                store.brebKey = key
            }
            createdCount += 1
        } catch APIError.biometricCancelled {
            // El usuario canceló Face ID voluntariamente.
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func deleteKey() async {
        isDeleting = true
        errorMessage = nil
        defer { isDeleting = false }
        do {
            try await app.api.deleteBrebKey()
            withAnimation(.snappy) {
                store.clearBrebKey()
                didDeleteKey = true
            }
            deletedCount += 1
        } catch APIError.biometricCancelled {
            // El usuario canceló Face ID voluntariamente.
        } catch {
            errorMessage = error.userMessage
        }
    }

    // MARK: - Perú (Culqi: Yape, Plin y Tarjeta → COP)

    private static func parsePenMinor(_ raw: String) -> Int64? {
        let cleaned = raw
            .replacingOccurrences(of: "S/", with: "")
            .replacingOccurrences(of: "s/", with: "")
            .replacingOccurrences(of: " ", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return nil }

        let normalized: String
        if cleaned.contains(",") && cleaned.contains(".") {
            if let lastComma = cleaned.lastIndex(of: ","),
               let lastDot = cleaned.lastIndex(of: ".") {
                if lastComma > lastDot {
                    normalized = cleaned.replacingOccurrences(of: ".", with: "").replacingOccurrences(of: ",", with: ".")
                } else {
                    normalized = cleaned.replacingOccurrences(of: ",", with: "")
                }
            } else {
                normalized = cleaned
            }
        } else if cleaned.contains(",") {
            let parts = cleaned.split(separator: ",", omittingEmptySubsequences: false)
            if parts.count > 2 || (parts.count == 2 && parts[1].count == 3 && !parts[0].isEmpty && parts[0] != "0") {
                normalized = cleaned.replacingOccurrences(of: ",", with: "")
            } else {
                normalized = cleaned.replacingOccurrences(of: ",", with: ".")
            }
        } else if cleaned.contains(".") {
            let parts = cleaned.split(separator: ".", omittingEmptySubsequences: false)
            if parts.count > 2 || (parts.count == 2 && parts[1].count == 3 && !parts[0].isEmpty && parts[0] != "0") {
                normalized = cleaned.replacingOccurrences(of: ".", with: "")
            } else {
                normalized = cleaned
            }
        } else {
            normalized = cleaned
        }

        let parts = normalized.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 2 else { return nil }
        let wholeStr = parts[0].isEmpty ? "0" : String(parts[0])
        guard let whole = Int64(wholeStr), whole >= 0 else { return nil }

        var cents: Int64 = 0
        if parts.count == 2 {
            let fracStr = String(parts[1].prefix(2))
            if !fracStr.isEmpty {
                guard let parsedFrac = Int64(fracStr), parsedFrac >= 0 else { return nil }
                cents = fracStr.count == 1 ? parsedFrac * 10 : parsedFrac
            }
        }

        let (majorMinor, overflow1) = whole.multipliedReportingOverflow(by: 100)
        guard !overflow1 else { return nil }
        let (total, overflow2) = majorMinor.addingReportingOverflow(cents)
        guard !overflow2 else { return nil }
        return total
    }

    private var parsedPeruMinor: Int64 {
        Self.parsePenMinor(peruAmountText) ?? 0
    }

    private var isValidPeruAmount: Bool {
        parsedPeruMinor >= 600 && parsedPeruMinor <= 500_000
    }

    @ViewBuilder
    private var peruContent: some View {
        if !app.isKYCApproved {
            kycRequired
        } else if !peruOrdersLoaded {
            ProgressView("Cargando Perú…")
                .padding(.top, 80)
        } else {
            VStack(spacing: 20) {
                if let paid = peruPaidJustNow {
                    peruPaidSuccessCard(paid)
                } else if let active = activePeruOrder, active.status.isPending {
                    peruActiveOrderCard(active)
                } else {
                    peruCreateFormCard
                }

                if !peruOrders.isEmpty {
                    peruRecentOrdersCard
                }
            }
        }
    }

    private var peruCreateFormCard: some View {
        VStack(spacing: 16) {
            VStack(spacing: 6) {
                Text("Recibir desde Perú")
                    .font(Theme.font(22, weight: .bold, relativeTo: .title2))
                Text("Cobra con Yape, Plin o Tarjeta directamente en Neo y recibe pesos colombianos en tu cuenta.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.top, 4)

            GlassCard {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Monto a cobrar en Soles (PEN)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)

                    HStack(spacing: 8) {
                        Text(verbatim: "S/")
                            .font(Theme.font(28, weight: .bold, relativeTo: .title))
                            .foregroundStyle(.secondary)
                        TextField("100", text: $peruAmountText)
                            .keyboardType(.decimalPad)
                            .focused($isPeruAmountFocused)
                            .font(Theme.font(34, weight: .bold, relativeTo: .largeTitle))
                    }

                    HStack(spacing: 8) {
                        ForEach(["50", "100", "250", "500"], id: \.self) { preset in
                            Button {
                                peruAmountText = preset
                            } label: {
                                Text(verbatim: "S/ \(preset)")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 6)
                                    .background(
                                        peruAmountText == preset
                                            ? Theme.spruce.opacity(0.16)
                                            : Color.secondary.opacity(0.1),
                                        in: Capsule()
                                    )
                                    .foregroundStyle(peruAmountText == preset ? Theme.spruce : .primary)
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    TextField("Concepto (opcional, ej. Pago servicio)", text: $peruDescriptionText)
                        .font(.subheadline)
                        .onChange(of: peruDescriptionText) { _, newValue in
                            if newValue.count > 80 {
                                peruDescriptionText = String(newValue.prefix(80))
                            }
                        }
                        .padding(10)
                        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))

                    Divider()

                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Recibirás aprox.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if isLoadingPeruQuote {
                                HStack(spacing: 6) {
                                    ProgressView()
                                        .controlSize(.mini)
                                    Text("Calculando conversión…")
                                        .font(.subheadline)
                                        .foregroundStyle(.secondary)
                                }
                            } else if let quote = peruQuote, isValidPeruAmount {
                                Text(verbatim: quote.quotedCop.formatted())
                                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                                    .foregroundStyle(Theme.spruce)
                            } else if !peruAmountText.isEmpty && !isValidPeruAmount {
                                Text("Monto permitido: S/ 6,00 a S/ 5.000,00")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(Theme.negative)
                            } else {
                                Text("Ingresa un monto")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                        }

                        Spacer()

                        if let quote = peruQuote, isValidPeruAmount, !isLoadingPeruQuote {
                            VStack(alignment: .trailing, spacing: 2) {
                                Text("Tasa estimada")
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                Text(verbatim: "1 PEN ≈ $ \(Money.groupThousands(UInt64(max(0, Int64(quote.ratePenToCop.rounded()))), separator: "."))")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }

            PrimaryButton(
                title: "Cobrar ahora",
                systemImage: "arrow.right.circle.fill",
                isLoading: isCreatingPeruOrder
            ) {
                isPeruAmountFocused = false
                Task { await createPeruOrder() }
            }
            .disabled(!isValidPeruAmount || isCreatingPeruOrder)

            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Yape (hasta S/ 2.000) con código de aprobación.", systemImage: "iphone.radiowaves.left.and.right")
                    Label("Plin y billeteras QR (S/ 6 a S/ 500) escaneando QR.", systemImage: "qrcode")
                    Label("Tarjetas Visa / Mastercard con acreditación inmediata en COP.", systemImage: "creditcard")
                }
                .font(.subheadline)
                .symbolRenderingMode(.hierarchical)
            }
        }
    }

    private func peruActiveOrderCard(_ order: PeruOrderItem) -> some View {
        VStack(spacing: 18) {
            VStack(spacing: 8) {
                StatusBadge(
                    text: LocalizedStringKey(order.status.label),
                    color: pixStatusColor(order.status),
                    systemImage: pixStatusIcon(order.status)
                )

                Text(verbatim: order.formattedPen)
                    .font(Theme.font(34, weight: .extrabold, relativeTo: .largeTitle))

                Text("Recibirás aprox. \(order.quotedCop.formatted()) COP")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Theme.spruce)
            }

            VStack(spacing: 0) {
                if let embedURL = URL(string: "\(order.paymentUrl)&embed=1") {
                    EmbeddedCulqiWebView(url: embedURL) {
                        Task { await pollActivePeruOrder(id: order.id, silent: false) }
                    }
                    .frame(height: 650)
                }
            }
            .padding(8)
            .background(Color(.systemBackground), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(Color.black.opacity(0.05), lineWidth: 1)
            )
            .shadow(color: Color.black.opacity(0.06), radius: 16, x: 0, y: 6)

            // Botón principal abajo para copiar o compartir el link de pago
            HStack(spacing: 10) {
                Button {
                    UIPasteboard.general.string = order.paymentUrl
                    peruLinkCopied = true
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        peruLinkCopied = false
                    }
                } label: {
                    Label(peruLinkCopied ? "¡Link copiado!" : "Copiar link", systemImage: peruLinkCopied ? "checkmark" : "doc.on.doc")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .background(peruLinkCopied ? Theme.spruce : Theme.blue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .foregroundStyle(.white)
                }
                .buttonStyle(.plain)

                if let shareURL = URL(string: order.paymentUrl) {
                    ShareLink(
                        item: shareURL,
                        message: Text("Págame \(order.formattedPen) con Yape, Plin o Tarjeta en Neo:")
                    ) {
                        Label("Compartir", systemImage: "square.and.arrow.up")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .background(Theme.blue.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .foregroundStyle(Theme.blue)
                    }
                }
            }

            HStack(spacing: 12) {
                Button {
                    Task { await pollActivePeruOrder(id: order.id, silent: false) }
                } label: {
                    HStack(spacing: 6) {
                        if isRefreshingPeruOrder {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                        Text("Verificar pago")
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 12)
                    .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .disabled(isRefreshingPeruOrder || isCancelingPeruOrder)

                if order.status == .open {
                    Button(role: .destructive) {
                        Task { await cancelPeruOrder(order) }
                    } label: {
                        HStack(spacing: 6) {
                            if isCancelingPeruOrder {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: "xmark.circle")
                            }
                            Text("Cancelar")
                        }
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Theme.negative.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                        .foregroundStyle(Theme.negative)
                    }
                    .buttonStyle(.plain)
                    .disabled(isCancelingPeruOrder || isRefreshingPeruOrder)
                }
            }
        }
    }

    private func peruPaidSuccessCard(_ order: PeruOrderItem) -> some View {
        GlassCard {
            VStack(spacing: 14) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 52))
                    .foregroundStyle(Theme.spruce)
                Text("¡Pago recibido desde Perú!")
                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                Text("\(order.formattedPen) → \(order.quotedCop.formatted()) COP acreditados en tu cuenta.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                if let payer = order.payerLabel {
                    Text(payer)
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 5)
                        .background(Theme.spruce.opacity(0.12), in: Capsule())
                        .foregroundStyle(Theme.spruce)
                }
                PrimaryButton(title: "Nuevo cobro", systemImage: "plus") {
                    withAnimation(.snappy) {
                        peruPaidJustNow = nil
                        activePeruOrder = nil
                    }
                    Task { await refreshPeruQuote() }
                }
            }
            .padding(.vertical, 8)
        }
    }

    private var peruRecentOrdersCard: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Cobros recientes de Perú")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    Button {
                        Task { await loadPeruOrders() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.plain)
                }

                ForEach(peruOrders.prefix(8)) { ord in
                    Button {
                        if ord.status.isPending {
                            withAnimation(.snappy) {
                                peruPaidJustNow = nil
                                activePeruOrder = ord
                            }
                        }
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: "\(ord.formattedPen) → \(ord.quotedCop.formatted())")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                Text(ord.payerLabel ?? ord.description)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            StatusBadge(
                                text: LocalizedStringKey(ord.status.label),
                                color: pixStatusColor(ord.status),
                                systemImage: pixStatusIcon(ord.status)
                            )
                        }
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                    .disabled(!ord.status.isPending)
                }
            }
        }
    }

    private func loadPeruTab() async {
        await refreshPeruQuote()
        await loadPeruOrders()
    }

    private func refreshPeruQuote() async {
        guard isValidPeruAmount else {
            peruQuote = nil
            return
        }
        isLoadingPeruQuote = true
        defer { isLoadingPeruQuote = false }
        do {
            peruQuote = try await app.api.peruQuote(amountPenMinor: parsedPeruMinor)
        } catch {
            peruQuote = nil
        }
    }

    private func loadPeruOrders() async {
        do {
            let list = try await app.api.peruOrders()
            var completedNow = false
            withAnimation(.snappy) {
                peruOrders = list
                peruOrdersLoaded = true
                if let current = activePeruOrder, let refreshed = list.first(where: { $0.id == current.id }) {
                    if refreshed.status == .completed {
                        peruPaidJustNow = refreshed
                        activePeruOrder = nil
                        completedNow = true
                    } else if refreshed.status.isPending {
                        activePeruOrder = refreshed
                    } else {
                        activePeruOrder = nil
                    }
                } else if let open = list.first(where: { $0.status.isPending }), activePeruOrder == nil, peruPaidJustNow == nil {
                    activePeruOrder = open
                }
            }
            if completedNow {
                await store.refreshAfterMovement()
            }
        } catch {
            let wasFirstLoad = !peruOrdersLoaded
            peruOrdersLoaded = true
            if wasFirstLoad && selectedTab == .pen { errorMessage = error.userMessage }
        }
    }

    private func createPeruOrder() async {
        guard isValidPeruAmount else { return }
        isCreatingPeruOrder = true
        errorMessage = nil
        defer { isCreatingPeruOrder = false }
        do {
            let desc = String(peruDescriptionText.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
            let created = try await app.api.createPeruOrder(
                amountPenMinor: parsedPeruMinor,
                description: desc.isEmpty ? nil : desc,
                idempotencyKey: nil
            )
            withAnimation(.snappy) {
                activePeruOrder = created
                peruPaidJustNow = nil
                peruOrders.removeAll { $0.id == created.id }
                peruOrders.insert(created, at: 0)
            }
        } catch {
            errorMessage = error.userMessage
        }
    }

    private func pollActivePeruOrder(id: String, silent: Bool) async {
        if !silent { isRefreshingPeruOrder = true }
        defer { if !silent { isRefreshingPeruOrder = false } }
        do {
            let updated = try await app.api.peruOrder(id: id)
            if let idx = peruOrders.firstIndex(where: { $0.id == updated.id }) {
                peruOrders[idx] = updated
            }
            if updated.status == .completed {
                withAnimation(.snappy) {
                    activePeruOrder = nil
                    peruPaidJustNow = updated
                }
                await store.refreshAfterMovement()
            } else if !updated.status.isPending {
                withAnimation(.snappy) {
                    activePeruOrder = nil
                }
            } else {
                activePeruOrder = updated
            }
        } catch {
            if !silent { errorMessage = error.userMessage }
        }
    }

    private func cancelPeruOrder(_ order: PeruOrderItem) async {
        isCancelingPeruOrder = true
        errorMessage = nil
        defer { isCancelingPeruOrder = false }
        do {
            let updated = try await app.api.cancelPeruOrder(id: order.id)
            if let idx = peruOrders.firstIndex(where: { $0.id == updated.id }) {
                peruOrders[idx] = updated
            }
            withAnimation(.snappy) {
                if updated.status == .completed {
                    peruPaidJustNow = updated
                    activePeruOrder = nil
                } else if updated.status == .processing {
                    activePeruOrder = updated
                } else {
                    activePeruOrder = nil
                }
            }
            if updated.status == .completed {
                await store.refreshAfterMovement()
            }
        } catch {
            errorMessage = error.userMessage
        }
    }
}

private struct EmbeddedCulqiWebView: UIViewRepresentable {
    let url: URL
    let onCompleted: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onCompleted: onCompleted)
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "neoCulqi")
        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.allowsInlineMediaPlayback = true

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .white
        webView.scrollView.backgroundColor = .white
        webView.scrollView.bounces = false
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        context.coordinator.loadedURL = url
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.loadedURL != url {
            context.coordinator.loadedURL = url
            webView.load(URLRequest(url: url))
        }
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "neoCulqi")
    }

    final class Coordinator: NSObject, WKScriptMessageHandler {
        let onCompleted: () -> Void
        var loadedURL: URL?

        init(onCompleted: @escaping () -> Void) {
            self.onCompleted = onCompleted
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            if let dict = message.body as? [String: Any], (dict["type"] as? String) == "completed" {
                DispatchQueue.main.async {
                    self.onCompleted()
                }
            }
        }
    }
}

private struct ChangeBrebKeySheet: View {
    @Binding var aliasText: String
    let isBusy: Bool
    let normalize: (String) -> String
    let onConfirm: (String?) -> Void
    let onCancel: () -> Void
    @FocusState private var isFocused: Bool

    private var normalized: String {
        normalize(aliasText)
    }

    var body: some View {
        VStack(spacing: 18) {
            ZStack {
                Circle()
                    .fill(Theme.blue.opacity(0.12))
                    .frame(width: 56, height: 56)
                Image(systemName: "key.horizontal.fill")
                    .font(.system(size: 24, weight: .semibold))
                    .foregroundStyle(Theme.blue)
            }
            .padding(.top, 8)

            VStack(spacing: 6) {
                Text("Cambiar llave Bre-B")
                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                    .foregroundStyle(Theme.ink)
                Text("Elige tu nuevo alias (1 a 12 letras o números). Tu llave anterior se desactivará al confirmar con Face ID.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text(verbatim: "@XT")
                        .font(.system(size: 16, weight: .bold, design: .monospaced))
                        .foregroundStyle(Theme.blue)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Theme.blue.opacity(0.10), in: RoundedRectangle(cornerRadius: 8, style: .continuous))

                    TextField("Ej. BRYAN o tu celular", text: $aliasText)
                        .font(.system(size: 16, weight: .semibold, design: .monospaced))
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .focused($isFocused)
                        .onChange(of: aliasText) { _, newValue in
                            let clean = normalize(newValue)
                            if clean != newValue { aliasText = clean }
                        }

                    Text(verbatim: "\(normalized.count)/12")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(isFocused ? Theme.blue : Color.black.opacity(0.06), lineWidth: 1.2)
                )

                if !normalized.isEmpty {
                    Text(verbatim: "Tu nueva llave quedará así: @XT\(normalized)")
                        .font(.caption)
                        .foregroundStyle(Theme.spruce)
                        .padding(.horizontal, 4)
                }
            }

            VStack(spacing: 10) {
                Button {
                    isFocused = false
                    onConfirm(normalized.isEmpty ? nil : normalized)
                } label: {
                    HStack(spacing: 8) {
                        if isBusy {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: "faceid")
                        }
                        Text(isBusy ? "Cambiando…" : "Cambiar llave")
                    }
                    .font(.subheadline.weight(.bold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(Theme.blue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .foregroundStyle(.white)
                }
                .buttonStyle(.plain)
                .disabled(isBusy)

                Button(action: onCancel) {
                    Text("Cancelar")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }
        }
        .padding(.horizontal, 22)
        .padding(.bottom, 16)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                isFocused = true
            }
        }
    }
}

private struct DeleteBrebKeySheet: View {
    let isBusy: Bool
    let onConfirm: () -> Void
    let onCancel: () -> Void

    var body: some View {
        VStack(spacing: 18) {
            ZStack {
                Circle()
                    .fill(Theme.negative.opacity(0.12))
                    .frame(width: 56, height: 56)
                Image(systemName: "trash.fill")
                    .font(.system(size: 23, weight: .semibold))
                    .foregroundStyle(Theme.negative)
            }
            .padding(.top, 8)

            VStack(spacing: 6) {
                Text("¿Eliminar tu llave Bre-B?")
                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                    .foregroundStyle(Theme.ink)
                Text("Ya no podrás recibir transferencias por Bre-B hasta que crees una nueva llave. Se confirmará con Face ID.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 10) {
                Button(action: onConfirm) {
                    HStack(spacing: 8) {
                        if isBusy {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: "trash")
                        }
                        Text(isBusy ? "Eliminando…" : "Eliminar llave")
                    }
                    .font(.subheadline.weight(.bold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(Theme.negative, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .foregroundStyle(.white)
                }
                .buttonStyle(.plain)
                .disabled(isBusy)

                Button(action: onCancel) {
                    Text("Cancelar")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                }
                .buttonStyle(.plain)
                .disabled(isBusy)
            }
        }
        .padding(.horizontal, 22)
        .padding(.bottom, 16)
    }
}

#Preview("Recibir") {
    ReceiveView()
        .appEnvironment(.preview())
}
