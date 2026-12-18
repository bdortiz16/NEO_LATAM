import Foundation
import Observation
import SwiftUI
import UIKit

/// Estado compartido de la cuenta (bolsillos, movimientos, beneficiarios, tasa, límites, llave Bre-B).
@Observable
@MainActor
final class WalletStore {
    private let api: any CuyPayAPI

    var wallets: [Wallet] = []
    var transactions: [WalletTransaction] = []
    var transactionsCursor: String?
    var beneficiaries: [Beneficiary] = []
    var fxRate: FxRate?
    var limits: LimitsSnapshot?
    var brebKey: BrebKey?
    var brebKeyLoaded = false
    var cards: [CardItem] = []
    var cardsLoaded = false
    /// Tarjeta elegida en el carrusel de Mis Tarjetas (fijas y temporales).
    var selectedCardId: String?
    var savingsConfig: SavingsConfig?
    var userSavings: UserSavingsResponse?
    var savingsLoaded = false
    var loansConfig: LoanConfig?
    var userLoans: UserLoansResponse?
    var loansLoaded = false

    var isLoading = false
    var hasLoadedOnce = false
    var errorMessage: String?
    var unreadNotificationsCount = 0
    var isRemotePushRegistered = false
    var onSessionExpired: (@MainActor () -> Void)?

    private var activeUserId: String?
    private var isLiveRefreshing = false
    private var needsAnotherLiveRefresh = false

    init(api: any CuyPayAPI) {
        self.api = api
    }

    func configureSession(userId: String) {
        activeUserId = userId
        recalculateUnreadNotifications(from: transactions)
    }

    func wallet(for currency: Currency) -> Wallet? {
        wallets.first { $0.currency == currency }
    }

    var activeBeneficiaries: [Beneficiary] {
        beneficiaries.filter { $0.status == .active }
    }

    /// Tarjetas vigentes (activas o congeladas, sin temporales vencidas): primero las FIJAS, luego las TEMPORALES.
    var usableCards: [CardItem] {
        let now = Date()
        return cards
            .filter { $0.isUsable(now: now) }
            .sorted { lhs, rhs in
                if lhs.isTemporary != rhs.isTemporary { return !lhs.isTemporary }
                return lhs.createdAt < rhs.createdAt
            }
    }

    /// Tarjeta seleccionada (o la primera vigente). Ignora canceladas y temporales vencidas.
    var activeCard: CardItem? {
        let usable = usableCards
        if let selectedCardId, let selected = usable.first(where: { $0.id == selectedCardId }) {
            return selected
        }
        return usable.first
    }

    /// Saldo disponible en el bolsillo dedicado de la tarjeta virtual COP.
    var cardPocketBalance: Money {
        activeCard?.pocketBalance ?? .zero(.cop)
    }

    /// Saldo disponible en el bolsillo principal COP (Bre-B).
    var copMainAvailable: Money {
        wallet(for: .cop)?.available ?? .zero(.cop)
    }

    /// Movimientos asociados a la tarjeta virtual (recargas/retiros de bolsillo y compras).
    var cardTransactions: [WalletTransaction] {
        transactions.filter { $0.type == .cardPocket || $0.type == .cardPurchase }
    }

    /// Movimientos relevantes para un bolsillo.
    /// Una conversión COP→BRL aparece una sola vez (con `currency` = COP) pero también la mostramos en BRL como ingreso.
    func transactions(for currency: Currency) -> [WalletTransaction] {
        transactions.filter { $0.currency == currency || $0.conversion?.toCurrency == currency }
    }

    func refreshAll() async {
        await performRefreshAll()
        if needsAnotherLiveRefresh && !Task.isCancelled {
            needsAnotherLiveRefresh = false
            await refreshLiveState(allowHaptic: false)
        }
    }

    private func performRefreshAll() async {
        isLoading = true
        defer {
            isLoading = false
            hasLoadedOnce = true
        }
        let api = self.api
        async let walletsTask = api.wallets(syncDeposits: true)
        async let transactionsTask = api.transactions(currency: nil, limit: 30, cursor: nil)
        async let beneficiariesTask = api.beneficiaries()
        async let rateTask = api.fxRate(from: .cop, to: .brl)
        async let limitsTask = api.limits()
        async let keyTask = api.brebKey()
        async let savingsCfgTask = api.savingsConfig()
        async let userSavingsTask = api.userSavings()
        async let loansCfgTask = api.loansConfig()
        async let userLoansTask = api.userLoans()

        do {
            wallets = try await walletsTask
            errorMessage = nil
        } catch let apiErr as APIError {
            if case .server(let status, _, _, _) = apiErr, status == 401 {
                onSessionExpired?()
            } else if case .notAuthenticated = apiErr {
                onSessionExpired?()
            }
            errorMessage = apiErr.userMessage
        } catch {
            errorMessage = error.userMessage
        }
        if let page = try? await transactionsTask {
            transactions = page.items
            transactionsCursor = page.nextCursor
            processIncomingDeposits(page.items, allowHaptic: true)
        }
        if let items = try? await beneficiariesTask { beneficiaries = items }
        fxRate = try? await rateTask
        if let snapshot = try? await limitsTask { limits = snapshot }
        do {
            brebKey = try await keyTask
            brebKeyLoaded = true
        } catch {
            // Se reintenta al abrir "Recibir".
        }
        if let savCfg = try? await savingsCfgTask { savingsConfig = savCfg }
        if let sav = try? await userSavingsTask { userSavings = sav }
        savingsLoaded = true
        if let lnCfg = try? await loansCfgTask { loansConfig = lnCfg }
        if let ln = try? await userLoansTask { userLoans = ln }
        loansLoaded = true
    }

    /// Sincronización silenciosa en vivo (sin parpadeo ni esqueletos de carga):
    /// actualiza saldo disponible, movimientos entrantes, ahorros y créditos automáticamente.
    func refreshLiveState(allowHaptic: Bool = true) async {
        if isLiveRefreshing || isLoading {
            needsAnotherLiveRefresh = true
            return
        }
        isLiveRefreshing = true
        repeat {
            needsAnotherLiveRefresh = false
            await performLiveRefreshPass(allowHaptic: allowHaptic)
        } while needsAnotherLiveRefresh && !Task.isCancelled && !isLoading
        isLiveRefreshing = false
    }

    private func performLiveRefreshPass(allowHaptic: Bool) async {
        let api = self.api
        async let walletsTask = api.wallets(syncDeposits: true)
        async let transactionsTask = api.transactions(currency: nil, limit: 30, cursor: nil)
        async let savingsTask = api.userSavings()
        async let loansTask = api.userLoans()

        do {
            let freshWallets = try await walletsTask
            if freshWallets != wallets {
                withAnimation(.snappy) {
                    wallets = freshWallets
                }
            }
            errorMessage = nil
        } catch let apiErr as APIError {
            if case .server(let status, _, _, _) = apiErr, status == 401 {
                onSessionExpired?()
            } else if case .notAuthenticated = apiErr {
                onSessionExpired?()
            }
            return
        } catch {
            return
        }

        if let page = try? await transactionsTask {
            processIncomingDeposits(page.items, allowHaptic: allowHaptic)
            if page.items != transactions {
                withAnimation(.snappy) {
                    transactions = page.items
                    transactionsCursor = page.nextCursor
                }
            }
        }

        if let freshSavings = try? await savingsTask {
            if freshSavings != userSavings || !savingsLoaded {
                withAnimation(.snappy) {
                    userSavings = freshSavings
                    savingsLoaded = true
                }
            }
        }

        if let freshLoans = try? await loansTask {
            if freshLoans != userLoans || !loansLoaded {
                withAnimation(.snappy) {
                    userLoans = freshLoans
                    loansLoaded = true
                }
            }
        }
    }

    func refreshWallets() async {
        if let items = try? await api.wallets(syncDeposits: true) {
            if items != wallets {
                withAnimation(.snappy) { wallets = items }
            }
        }
    }

    func refreshTransactions() async {
        if let page = try? await api.transactions(currency: nil, limit: 30, cursor: nil) {
            processIncomingDeposits(page.items, allowHaptic: true)
            transactions = page.items
            transactionsCursor = page.nextCursor
        }
    }

    func loadMoreTransactions() async {
        guard let cursor = transactionsCursor else { return }
        if let page = try? await api.transactions(currency: nil, limit: 30, cursor: cursor) {
            let known = Set(transactions.map(\.id))
            transactions.append(contentsOf: page.items.filter { !known.contains($0.id) })
            transactionsCursor = page.nextCursor
        }
    }

    func refreshBeneficiaries() async {
        if let items = try? await api.beneficiaries() { beneficiaries = items }
    }

    func refreshLimits() async {
        if let snapshot = try? await api.limits() { limits = snapshot }
    }

    func refreshBrebKey() async {
        do {
            brebKey = try await api.brebKey()
            brebKeyLoaded = true
        } catch {
            brebKeyLoaded = true
        }
    }

    func clearBrebKey() {
        brebKey = nil
        brebKeyLoaded = true
    }

    func refreshCards() async {
        do {
            cards = try await api.cards()
            cardsLoaded = true
        } catch {
            cardsLoaded = true
        }
    }

    func refreshSavings() async {
        let api = self.api
        async let cfgTask = api.savingsConfig()
        async let savTask = api.userSavings()
        if let cfg = try? await cfgTask { savingsConfig = cfg }
        if let sav = try? await savTask { userSavings = sav }
        savingsLoaded = true
    }

    func refreshLoans() async {
        let api = self.api
        async let cfgTask = api.loansConfig()
        async let lnTask = api.userLoans()
        if let cfg = try? await cfgTask { loansConfig = cfg }
        if let ln = try? await lnTask { userLoans = ln }
        loansLoaded = true
    }

    /// Aplica al instante el resultado de recargar o retirar del bolsillo de la tarjeta y sincroniza con el backend.
    func applyCardPocketTransfer(_ response: CardPocketTransferResponse) async {
        if let idx = cards.firstIndex(where: { $0.id == response.card.id }) {
            cards[idx] = response.card
        }
        for i in cards.indices where cards[i].status != .canceled {
            cards[i].balanceMinor = response.pocketBalanceMinor
            cards[i].availableMinor = response.pocketBalanceMinor
        }
        if let wIdx = wallets.firstIndex(where: { $0.currency == .cop }) {
            wallets[wIdx].availableMinor = response.mainAvailableMinor
            wallets[wIdx].balanceMinor = response.mainAvailableMinor + wallets[wIdx].heldMinor
        }
        if !transactions.contains(where: { $0.id == response.transaction.id }) {
            transactions.insert(response.transaction, at: 0)
        }
        async let w: Void = refreshWallets()
        async let c: Void = refreshCards()
        async let t: Void = refreshTransactions()
        _ = await (w, c, t)
    }

    /// Después de un envío, bloqueo de ahorro, crédito o conversión.
    func refreshAfterMovement() async {
        async let w: Void = refreshWallets()
        async let t: Void = refreshTransactions()
        async let l: Void = refreshLimits()
        async let s: Void = refreshSavings()
        async let ln: Void = refreshLoans()
        _ = await (w, t, l, s, ln)
    }

    // MARK: - Detección de nuevos depósitos y centro de notificaciones

    func markNotificationsRead() {
        guard let uid = activeUserId, !uid.isEmpty else {
            unreadNotificationsCount = 0
            return
        }
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "cuypay.notificationsLastRead.\(uid)")
        unreadNotificationsCount = 0
    }

    private func recalculateUnreadNotifications(from items: [WalletTransaction]) {
        guard let uid = activeUserId, !uid.isEmpty else {
            unreadNotificationsCount = 0
            return
        }
        let key = "cuypay.notificationsLastRead.\(uid)"
        let defaults = UserDefaults.standard
        if defaults.object(forKey: key) == nil {
            let baseline = items.first?.createdAt.timeIntervalSince1970 ?? Date().timeIntervalSince1970
            defaults.set(baseline, forKey: key)
            unreadNotificationsCount = 0
            return
        }
        let lastRead = defaults.double(forKey: key)
        unreadNotificationsCount = items.filter { $0.createdAt.timeIntervalSince1970 > lastRead + 0.5 }.count
    }

    private func processIncomingDeposits(_ items: [WalletTransaction], allowHaptic: Bool) {
        guard let uid = activeUserId, !uid.isEmpty else { return }
        let seenKey = "cuypay.seenDepositIds.\(uid)"
        let defaults = UserDefaults.standard
        let deposits = items.filter {
            ($0.type == .deposit || $0.type == .loan || $0.type == .savings) &&
                $0.direction == .in &&
                $0.status == .completed
        }

        // Primera sincronización en este dispositivo para este usuario: sembramos los IDs actuales
        // sin disparar notificaciones retroactivas del historial pasado.
        guard let stored = defaults.stringArray(forKey: seenKey) else {
            let seeded = ["__initialized__"] + deposits.map(\.id)
            defaults.set(Array(seeded.prefix(400)), forKey: seenKey)
            recalculateUnreadNotifications(from: items)
            return
        }

        var seenSet = Set(stored)
        let newlySeen = deposits.filter { !seenSet.contains($0.id) }

        if !newlySeen.isEmpty {
            var updatedList = stored
            for dep in newlySeen {
                seenSet.insert(dep.id)
                updatedList.insert(dep.id, at: min(1, updatedList.count))
            }
            defaults.set(Array(updatedList.prefix(400)), forKey: seenKey)

            let unseenByRemotePush = newlySeen.filter {
                !DepositNotificationManager.shared.wasDeliveredByRemotePush($0.id)
            }

            if !unseenByRemotePush.isEmpty {
                if allowHaptic {
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                }
                // Respaldo local SOLO cuando APNs remoto no está registrado (ej. simulador).
                // Con APNs registrado, el backend ya entrega el push nativo (cero duplicados).
                if !isRemotePushRegistered {
                    for dep in unseenByRemotePush.reversed() {
                        DepositNotificationManager.shared.notifyIncomingDeposit(dep)
                    }
                }
            }
        }

        recalculateUnreadNotifications(from: items)
    }

    func reset() {
        wallets = []
        transactions = []
        transactionsCursor = nil
        beneficiaries = []
        fxRate = nil
        limits = nil
        brebKey = nil
        brebKeyLoaded = false
        cards = []
        cardsLoaded = false
        selectedCardId = nil
        savingsConfig = nil
        userSavings = nil
        savingsLoaded = false
        loansConfig = nil
        userLoans = nil
        loansLoaded = false
        hasLoadedOnce = false
        errorMessage = nil
        unreadNotificationsCount = 0
        isRemotePushRegistered = false
        activeUserId = nil
        needsAnotherLiveRefresh = false
    }
}
