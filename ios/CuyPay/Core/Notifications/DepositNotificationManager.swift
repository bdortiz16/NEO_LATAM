import Foundation
import UIKit
@preconcurrency import UserNotifications

/// Gestiona permisos, token APNs y notificaciones nativas inmediatas (banner + sonido)
/// cuando ingresa dinero a la cuenta del cliente (tanto en segundo plano como en primer plano).
@MainActor
final class DepositNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = DepositNotificationManager()

    private static let deliveredPushIdsKey = "neo.deliveredRemotePushIds.v1"
    private static let maxDeliveredPushIds = 300

    private(set) var apnsTokenHex: String?
    private(set) var lastRegistrationError: String?
    var onTokenReceived: (@MainActor (String) -> Void)?
    var onPushReceived: (@MainActor () -> Void)?
    private var isConfigured = false
    private var hasRequestedAuthorization = false
    private var lastRemoteRegistrationAt: Date?
    private var deliveredRemotePushIds: [String] = []
    private var deliveredRemotePushIdSet: Set<String> = []
    private var didLoadDeliveredPushIds = false

    static var apnsEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    private var isRunningInPreview: Bool {
        ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
    }

    func configure() {
        guard !isRunningInPreview, !isConfigured else { return }
        isConfigured = true
        UNUserNotificationCenter.current().delegate = self
        loadDeliveredPushIdsIfNeeded()
    }

    nonisolated private static func isAuthorizedForNotifications() async -> Bool {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
            return true
        default:
            return false
        }
    }

    private func triggerRemoteRegistrationIfNeeded(force: Bool = false) {
        if !force {
            if let token = apnsTokenHex, !token.isEmpty { return }
            if let last = lastRemoteRegistrationAt, Date().timeIntervalSince(last) < 60 { return }
        }
        lastRemoteRegistrationAt = Date()
        UIApplication.shared.registerForRemoteNotifications()
    }

    func registerIfAuthorized() {
        guard !isRunningInPreview else { return }
        configure()
        Task { @MainActor in
            if await Self.isAuthorizedForNotifications() {
                self.triggerRemoteRegistrationIfNeeded()
            }
        }
    }

    func requestAuthorizationAndRegister() async {
        guard !isRunningInPreview else { return }
        configure()
        if !hasRequestedAuthorization {
            hasRequestedAuthorization = true
            let center = UNUserNotificationCenter.current()
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        // Solo solicita un token nuevo a iOS si todavía no tenemos uno en memoria (y con enfriamiento de 60 s).
        // Evita re-disparar didRegisterForRemoteNotificationsWithDeviceToken en bucle.
        triggerRemoteRegistrationIfNeeded()
    }

    func handleDeviceToken(_ deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard !hex.isEmpty else { return }
        lastRegistrationError = nil
        let changed = (apnsTokenHex != hex)
        apnsTokenHex = hex
        if changed {
            onTokenReceived?(hex)
        }
    }

    func handleRegistrationFailure(_ error: any Error) {
        lastRegistrationError = error.localizedDescription
    }

    private func loadDeliveredPushIdsIfNeeded() {
        guard !didLoadDeliveredPushIds else { return }
        didLoadDeliveredPushIds = true
        let stored = UserDefaults.standard.stringArray(forKey: Self.deliveredPushIdsKey) ?? []
        deliveredRemotePushIds = Array(stored.prefix(Self.maxDeliveredPushIds))
        deliveredRemotePushIdSet = Set(deliveredRemotePushIds)
    }

    private func recordRemotePushIds(_ ids: [String]) {
        guard !ids.isEmpty else { return }
        loadDeliveredPushIdsIfNeeded()
        var changed = false
        for raw in ids {
            let id = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !id.isEmpty, !deliveredRemotePushIdSet.contains(id) else { continue }
            deliveredRemotePushIdSet.insert(id)
            deliveredRemotePushIds.insert(id, at: 0)
            changed = true
        }
        guard changed else { return }
        if deliveredRemotePushIds.count > Self.maxDeliveredPushIds {
            deliveredRemotePushIds = Array(deliveredRemotePushIds.prefix(Self.maxDeliveredPushIds))
            deliveredRemotePushIdSet = Set(deliveredRemotePushIds)
        }
        UserDefaults.standard.set(deliveredRemotePushIds, forKey: Self.deliveredPushIdsKey)
    }

    nonisolated private static func extractPushIds(from userInfo: [AnyHashable: Any]) -> [String] {
        var ids: [String] = []
        for key in ["txnId", "collectionId", "transactionId"] {
            if let value = userInfo[key] as? String, !value.isEmpty {
                ids.append(value)
            }
        }
        return ids
    }

    nonisolated private static func fetchDeliveredPushIds() async -> [String] {
        let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
        var ids: [String] = []
        for notification in delivered {
            ids.append(contentsOf: extractPushIds(from: notification.request.content.userInfo))
        }
        return ids
    }

    func recordRemotePush(userInfo: [AnyHashable: Any]) {
        recordRemotePushIds(Self.extractPushIds(from: userInfo))
    }

    func wasDeliveredByRemotePush(_ id: String) -> Bool {
        loadDeliveredPushIdsIfNeeded()
        return deliveredRemotePushIdSet.contains(id)
    }

    func syncDeliveredNotificationIds() async {
        guard !isRunningInPreview else { return }
        let ids = await Self.fetchDeliveredPushIds()
        recordRemotePushIds(ids)
    }

    func notifyIncomingDeposit(_ txn: WalletTransaction) {
        guard !isRunningInPreview else { return }
        configure()

        let amountText = txn.amount.formatted()
        let sender = txn.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let lowerSender = sender.lowercased()

        let content = UNMutableNotificationContent()
        if txn.type == .loan || lowerSender.contains("crédito") || lowerSender.contains("credito") {
            content.title = "¡Crédito desembolsado!"
            content.body = "Ya tienes \(amountText) disponibles en tu cuenta Neo."
        } else if txn.type == .savings || lowerSender.contains("ahorro") {
            content.title = "¡Bolsillo de Ahorro liquidado!"
            content.body = "Se reintegraron \(amountText) (capital + intereses) en tu saldo disponible."
        } else {
            let hasNamedSender =
                !sender.isEmpty &&
                lowerSender != "depósito bre-b" &&
                lowerSender != "deposito bre-b"
            content.title = "¡Recibiste \(amountText)!"
            content.body = hasNamedSender
                ? "Recibiste \(amountText) de \(sender) en tu cuenta Neo."
                : "Recibiste \(amountText) por Bre-B en tu cuenta Neo."
        }
        content.sound = .default
        content.userInfo = [
            "txnId": txn.id,
            "type": txn.type.rawValue
        ]

        let request = UNNotificationRequest(
            identifier: "deposit-\(txn.id)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request)
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let ids = Self.extractPushIds(from: notification.request.content.userInfo)
        await MainActor.run {
            DepositNotificationManager.shared.recordRemotePushIds(ids)
            DepositNotificationManager.shared.onPushReceived?()
        }
        return [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let ids = Self.extractPushIds(from: response.notification.request.content.userInfo)
        await MainActor.run {
            DepositNotificationManager.shared.recordRemotePushIds(ids)
            DepositNotificationManager.shared.onPushReceived?()
        }
    }
}
