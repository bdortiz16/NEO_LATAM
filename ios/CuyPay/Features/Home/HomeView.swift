import SwiftUI

/// Destinos con navegación push desde el inicio.
enum HomeDestination: Hashable {
    case beneficiaries
    case limits
    case profile
    case allTransactions(Currency)
    case card
}

/// Hojas presentadas desde el inicio.
enum HomeSheet: Identifiable, Hashable {
    case send(preselected: Beneficiary?)
    case receive
    case convert
    case card
    case cardPocket(CardPocketTransferMode)
    case savingsVault
    case loans
    case menu
    case addBeneficiary
    case kyc
    case notifications

    var id: String {
        switch self {
        case .send(let beneficiary): "send-\(beneficiary?.id ?? "none")"
        case .receive: "receive"
        case .convert: "convert"
        case .card: "card"
        case .cardPocket(let mode): "cardPocket-\(mode.rawValue)"
        case .savingsVault: "savingsVault"
        case .loans: "loans"
        case .menu: "menu"
        case .addBeneficiary: "addBeneficiary"
        case .kyc: "kyc"
        case .notifications: "notifications"
        }
    }
}

/// Inicio **neo**: limpio, espacioso y enfocado en saldo, tarjeta virtual con acciones directas y movimientos.
struct HomeView: View {
    @Environment(AppModel.self) private var app
    @Environment(WalletStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(AppModel.hideAmountsKey) private var hideAmounts = false

    /// Inicio muestra solo el bolsillo COP; el selector COP/BRL vive en «Recibir».
    private let pocket: Currency = .cop
    @State private var path: [HomeDestination] = []
    @State private var sheet: HomeSheet?
    /// Acción a ejecutar cuando se cierre la hoja actual (p. ej. menú → otra hoja).
    @State private var pendingAction: MenuAction?

    var body: some View {
        NavigationStack(path: $path) {
            ZStack {
                NeoCleanBackground()
                ScrollView {
                    VStack(spacing: 16) {
                        header

                        if let user = app.user, user.kycStatus != .approved {
                            KYCBanner(status: user.kycStatus) { sheet = .kyc }
                        }

                        NeoBalanceCard(
                            wallet: store.wallet(for: pocket),
                            currency: pocket,
                            hideAmounts: $hideAmounts,
                            onSend: { openGated(.send(preselected: nil)) },
                            onReceive: { openGated(.receive) },
                            onMore: { sheet = .menu }
                        )
                        .redacted(reason: store.hasLoadedOnce ? [] : .placeholder)

                        NeoQuickSendCard(
                            beneficiaries: store.beneficiaries.filter { $0.status == .active },
                            onSelect: { openGated(.send(preselected: $0)) },
                            onAdd: { openGated(.addBeneficiary) },
                            onSeeAll: { path.append(.beneficiaries) }
                        )

                        if let error = store.errorMessage, store.wallets.isEmpty {
                            ErrorBanner(message: error)
                        }

                        TransactionsSection(
                            transactions: store.transactions(for: pocket),
                            pocket: pocket,
                            hideAmounts: hideAmounts,
                            isLoading: !store.hasLoadedOnce,
                            onSeeAll: { path.append(.allTransactions(pocket)) }
                        )
                    }
                    .padding(.horizontal, Theme.horizontalPadding)
                    .padding(.bottom, 20)
                }
                .scrollIndicators(.hidden)
                .refreshable {
                    await store.refreshAll()
                    await app.refreshUser()
                }
            }
            .safeAreaInset(edge: .bottom) {
                NeoFloatingTabBar(
                    items: [
                        NeoTabItem(id: "home", systemImage: "house.fill", label: "Inicio"),
                        NeoTabItem(id: "activity", systemImage: "list.bullet.rectangle.fill", label: "Movimientos"),
                        NeoTabItem(id: "card", systemImage: "creditcard.fill", label: "Tarjeta"),
                        NeoTabItem(id: "menu", systemImage: "square.grid.2x2.fill", label: "Menú"),
                    ],
                    selectedID: "home"
                ) { item in
                    switch item.id {
                    case "activity": path.append(.allTransactions(pocket))
                    case "card": openGated(.card)
                    case "menu": sheet = .menu
                    default: break
                    }
                }
            }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: HomeDestination.self) { destination in
                switch destination {
                case .beneficiaries:
                    BeneficiariesView()
                case .limits:
                    LimitsView()
                case .profile:
                    ProfileView()
                case .allTransactions(let currency):
                    AllTransactionsView(pocket: currency)
                case .card:
                    CardView(onOpenProfile: {
                        if !path.isEmpty {
                            path.removeLast()
                        }
                        path.append(.profile)
                    })
                }
            }
            .sheet(item: $sheet, onDismiss: runPendingAction) { sheet in
                sheetContent(sheet)
            }
            .task {
                if !store.hasLoadedOnce {
                    await store.refreshAll()
                }
                // Sincronización silenciosa continua cada 5 s mientras la app está visible:
                // actualiza saldos y dispara notificaciones de depósitos sin necesidad de deslizar hacia abajo.
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(5))
                    guard !Task.isCancelled else { break }
                    if !app.isPrivacyCoverVisible && !app.isLocked {
                        await store.refreshLiveState()
                    }
                }
            }
        }
    }

    // MARK: Encabezado

    private var header: some View {
        HStack(spacing: 12) {
            NeoLogo(size: 26)
            Spacer()
            NeoHeaderCircleButton(
                systemImage: store.unreadNotificationsCount > 0 ? "bell.badge.fill" : "bell",
                showsBadge: store.unreadNotificationsCount > 0,
                accessibility: "Notificaciones"
            ) {
                sheet = .notifications
            }
            Button {
                path.append(.profile)
            } label: {
                AvatarView(
                    initials: app.user?.initials ?? "",
                    size: 46,
                    seed: app.user?.id ?? "",
                    solidBlue: true
                )
                .shadow(color: Theme.blueSolid.opacity(0.24), radius: 8, x: 0, y: 4)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text("Perfil y seguridad"))
        }
        .padding(.top, 6)
    }

    // MARK: Hojas

    @ViewBuilder
    private func sheetContent(_ sheet: HomeSheet) -> some View {
        switch sheet {
        case .send(let beneficiary):
            SendFlowView(preselected: beneficiary)
                .presentationDragIndicator(.visible)
        case .receive:
            ReceiveView()
                .presentationDetents([.fraction(0.88), .large])
                .presentationDragIndicator(.visible)
        case .convert:
            ConvertView()
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        case .card:
            CardView(onOpenProfile: {
                pendingAction = .profile
                self.sheet = nil
            })
            .presentationDragIndicator(.visible)
        case .cardPocket(let mode):
            if let card = store.activeCard {
                CardPocketTransferSheet(card: card, initialMode: mode)
                    .presentationDragIndicator(.visible)
            } else {
                CardView(onOpenProfile: {
                    pendingAction = .profile
                    self.sheet = nil
                })
                .presentationDragIndicator(.visible)
            }
        case .savingsVault:
            SavingsView()
                .presentationDragIndicator(.visible)
        case .loans:
            LoansView()
                .presentationDragIndicator(.visible)
        case .menu:
            MainMenuSheet(canConvert: store.wallets.count > 1 || store.fxRate != nil) { action in
                pendingAction = action
                self.sheet = nil
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        case .addBeneficiary:
            AddBeneficiaryFlowView()
                .presentationDragIndicator(.visible)
        case .kyc:
            KYCFlowSheet()
                .presentationDragIndicator(.visible)
        case .notifications:
            NotificationsSheet()
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    /// Envío, conversión e inscripción requieren KYC aprobado.
    private func openGated(_ target: HomeSheet) {
        if app.isKYCApproved {
            sheet = target
        } else {
            sheet = .kyc
        }
    }

    private func runPendingAction() {
        guard let action = pendingAction else { return }
        pendingAction = nil
        switch action {
        case .card: openGated(.card)
        case .savingsVault: openGated(.savingsVault)
        case .loans: openGated(.loans)
        case .convert: openGated(.convert)
        case .brebKey: openGated(.receive)
        case .beneficiaries: path.append(.beneficiaries)
        case .limits: path.append(.limits)
        case .profile: path.append(.profile)
        }
    }
}

// MARK: - Sección de movimientos (tarjeta limpia Neo)

struct TransactionsSection: View {
    let transactions: [WalletTransaction]
    let pocket: Currency
    let hideAmounts: Bool
    let isLoading: Bool
    let onSeeAll: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var selectedTransaction: WalletTransaction? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                Text("Historial")
                    .font(Theme.font(17, weight: .extrabold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Spacer()
                Button("Ver todo", action: onSeeAll)
                    .font(Theme.font(13, weight: .bold, relativeTo: .footnote))
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(
                        colorScheme == .dark
                            ? Color.white.opacity(0.08)
                            : Color(red: 245 / 255, green: 247 / 255, blue: 254 / 255),
                        in: Capsule()
                    )
                    .overlay(
                        Capsule()
                            .strokeBorder(
                                colorScheme == .dark ? Color.white.opacity(0.10) : Theme.inkDeepSolid.opacity(0.05),
                                lineWidth: 0.8
                            )
                    )
            }

            if isLoading {
                ForEach(0..<3, id: \.self) { _ in
                    TransactionRow(transaction: .placeholder, pocket: pocket, hideAmounts: false)
                        .redacted(reason: .placeholder)
                }
            } else if transactions.isEmpty {
                ContentUnavailableView(
                    LocalizedStringKey("Sin movimientos"),
                    systemImage: "tray",
                    description: Text("Aquí verás tus depósitos, envíos y movimientos de tarjeta.")
                )
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
            } else {
                ForEach(DayGrouping.sections(for: Array(transactions.prefix(8)))) { section in
                    Text(verbatim: section.title)
                        .font(Theme.font(13, weight: .medium, relativeTo: .footnote))
                        .foregroundStyle(.secondary)
                        .padding(.top, 2)
                    ForEach(section.items) { transaction in
                        Button {
                            selectedTransaction = transaction
                        } label: {
                            TransactionRow(transaction: transaction, pocket: pocket, hideAmounts: hideAmounts)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .padding(18)
        .neoSurface(cornerRadius: Theme.cardRadius)
        .sheet(item: $selectedTransaction) { txn in
            TransactionDetailSheet(transaction: txn, pocket: pocket)
        }
    }
}

enum TransactionFilter: String, CaseIterable, Identifiable, Hashable {
    case all, incoming, outgoing, cards, conversions

    var id: String { rawValue }

    var title: LocalizedStringKey {
        switch self {
        case .all: "Todos"
        case .incoming: "Recibidos"
        case .outgoing: "Enviados"
        case .cards: "Tarjeta"
        case .conversions: "Conversiones"
        }
    }

    var systemImage: String {
        switch self {
        case .all: "list.bullet"
        case .incoming: "arrow.down.left"
        case .outgoing: "arrow.up.right"
        case .cards: "creditcard.fill"
        case .conversions: "arrow.left.arrow.right"
        }
    }

    func matches(_ transaction: WalletTransaction, pocket: Currency) -> Bool {
        let isIncomingConversion = transaction.type == .conversion
            && transaction.conversion?.toCurrency == pocket
            && transaction.currency != pocket
        switch self {
        case .all: return true
        case .incoming: return transaction.direction == .in || isIncomingConversion
        case .outgoing: return transaction.direction == .out && !isIncomingConversion
        case .cards: return transaction.type == .cardPocket || transaction.type == .cardPurchase
        case .conversions: return transaction.type == .conversion
        }
    }
}

extension WalletTransaction {
    /// Para estados de carga (`.redacted`).
    static let placeholder = WalletTransaction(
        id: "placeholder", type: .deposit, direction: .in, currency: .cop, amountMinor: 10_000_000, feeMinor: 0,
        status: .completed, title: "Cargando movimiento", subtitle: "Bre-B", conversion: nil, createdAt: Date()
    )
}

// MARK: - Menú (⊞)

enum MenuAction: Hashable {
    case card, convert, brebKey, beneficiaries, savingsVault, loans, limits, profile
}

struct MainMenuSheet: View {
    var canConvert: Bool = true
    let onSelect: (MenuAction) -> Void

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 12), count: 3)

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("¿Qué quieres hacer?")
                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                    .foregroundStyle(Theme.ink)
                    .padding(.top, 24)
                LazyVGrid(columns: columns, spacing: 12) {
                    tile("Bolsillo de Ahorro", "lock.rotation", .savingsVault)
                    tile("Créditos", "banknote.fill", .loans)
                    tile("Mi llave Bre-B", "key.fill", .brebKey)
                    tile("Beneficiarios", "person.2.fill", .beneficiaries)
                    tile("Límites", "gauge.with.dots.needle.67percent", .limits)
                    tile("Perfil y seguridad", "lock.shield.fill", .profile)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 20)
        }
        .scrollIndicators(.hidden)
    }

    private func tile(_ title: LocalizedStringKey, _ systemImage: String, _ action: MenuAction) -> some View {
        Button {
            onSelect(action)
        } label: {
            VStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.title2)
                    .foregroundStyle(Theme.blue)
                    .symbolRenderingMode(.hierarchical)
                Text(title)
                    .font(Theme.font(12, weight: .semibold, relativeTo: .caption))
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                    .foregroundStyle(Theme.ink)
            }
            .frame(maxWidth: .infinity, minHeight: 92)
            .contentShape(.rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
        .neoSurface(cornerRadius: 22)
    }
}

// MARK: - Centro de notificaciones en tiempo real

struct NotificationsSheet: View {
    @Environment(WalletStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @AppStorage(AppModel.hideAmountsKey) private var hideAmounts = false

    @State private var selectedTransaction: WalletTransaction?

    private var notificationItems: [WalletTransaction] {
        Array(store.transactions.prefix(25))
    }

    var body: some View {
        NavigationStack {
            ZStack {
                BrandBackground()

                if notificationItems.isEmpty {
                    ContentUnavailableView(
                        "Estás al día",
                        systemImage: "bell.badge",
                        description: Text("Aquí recibirás avisos inmediatos cada vez que te envíen dinero o uses tu cuenta.")
                    )
                } else {
                    ScrollView {
                        VStack(spacing: 10) {
                            ForEach(notificationItems) { txn in
                                Button {
                                    selectedTransaction = txn
                                } label: {
                                    notificationCard(for: txn)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 18)
                        .padding(.vertical, 12)
                    }
                    .scrollIndicators(.hidden)
                }
            }
            .navigationTitle("Notificaciones")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CloseToolbarButton { dismiss() }
                }
            }
            .onAppear {
                store.markNotificationsRead()
            }
            .sheet(item: $selectedTransaction) { txn in
                TransactionDetailSheet(transaction: txn, pocket: txn.currency)
            }
        }
    }

    private func notificationCard(for txn: WalletTransaction) -> some View {
        let sender = txn.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowerTitle = sender.lowercased()
        let isSavingsLiquidation = (txn.type == .savings && txn.direction == .in)
            || (txn.type == .deposit && txn.direction == .in && (txn.providerRef?.hasPrefix("sbk_") == true || lowerTitle.contains("ahorro")))
        let isLoanDisbursement = (txn.type == .loan && txn.direction == .in)
            || (txn.type == .deposit && txn.direction == .in && (txn.providerRef?.hasPrefix("loan_") == true || lowerTitle.contains("crédito") || lowerTitle.contains("credito")))
        let isIncomingDeposit = txn.type == .deposit && txn.direction == .in && !isSavingsLiquidation && !isLoanDisbursement
        let isIncomingCredit = (txn.type == .deposit || txn.type == .loan || txn.type == .savings) && txn.direction == .in
        let amountStr = hideAmounts ? txn.amount.maskedString : txn.amount.formatted()
        let hasNamedSender = !sender.isEmpty && lowerTitle != "depósito bre-b" && lowerTitle != "deposito bre-b"

        let headline: String = if isSavingsLiquidation {
            "¡Bolsillo de Ahorro liquidado · \(amountStr)!"
        } else if isLoanDisbursement {
            "¡Crédito desembolsado · \(amountStr)!"
        } else {
            switch txn.type {
            case .deposit:
                "¡Recibiste \(amountStr)!"
            case .transfer:
                "Enviaste \(amountStr)"
            case .cardPurchase:
                "Compra con tarjeta · \(amountStr)"
            case .cardPocket:
                txn.direction == .out ? "Recargaste tu tarjeta · \(amountStr)" : "Retiro de tarjeta · \(amountStr)"
            case .conversion:
                "Conversión realizada · \(amountStr)"
            case .savings:
                "Ahorro bloqueado · \(amountStr)"
            case .loan:
                "Pago de crédito · \(amountStr)"
            case .unknown:
                "\(txn.title) · \(amountStr)"
            }
        }

        let detail: String = if isSavingsLiquidation {
            "Se reintegraron \(amountStr) (capital + intereses) de tu Ahorro Neo en tu saldo disponible."
        } else if isLoanDisbursement {
            "Ya tienes \(amountStr) disponibles en tu cuenta Neo por tu Crédito Neo."
        } else if isIncomingDeposit {
            hasNamedSender
                ? "Recibiste \(amountStr) de \(sender) en tu cuenta Neo."
                : "Depósito recibido por Bre-B en tu cuenta Neo."
        } else {
            [txn.title, txn.subtitle].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }

        let iconName: String = if isSavingsLiquidation {
            "lock.open.fill"
        } else if isLoanDisbursement {
            "banknote.fill"
        } else {
            switch txn.type {
            case .deposit: "arrow.down.left.circle.fill"
            case .transfer: "arrow.up.right.circle.fill"
            case .cardPurchase, .cardPocket: "creditcard.circle.fill"
            case .conversion: "arrow.left.arrow.right.circle.fill"
            case .savings: "lock.circle.fill"
            case .loan: "banknote.fill"
            case .unknown: "bell.circle.fill"
            }
        }

        let iconTint: Color = isIncomingCredit ? Theme.positive : Theme.blue

        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: iconName)
                .font(.system(size: 26))
                .foregroundStyle(iconTint)
                .symbolRenderingMode(.hierarchical)

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(verbatim: headline)
                        .font(Theme.font(14, weight: .bold, relativeTo: .subheadline))
                        .foregroundStyle(Theme.ink)
                    Spacer()
                    Text(txn.createdAt, style: .relative)
                        .font(Theme.font(11, weight: .medium, relativeTo: .caption2))
                        .foregroundStyle(.secondary)
                }

                Text(verbatim: detail)
                    .font(Theme.font(12, weight: .regular, relativeTo: .caption))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: 18)
    }
}

#Preview("Inicio") {
    HomeView()
        .appEnvironment(.preview())
}

#Preview("Inicio · sin KYC") {
    HomeView()
        .appEnvironment(.preview(kycStatus: .notStarted))
}

#Preview("Inicio · oscuro") {
    HomeView()
        .appEnvironment(.preview())
        .preferredColorScheme(.dark)
}
