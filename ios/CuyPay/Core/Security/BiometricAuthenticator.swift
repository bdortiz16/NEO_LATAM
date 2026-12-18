import Foundation
import LocalAuthentication

/// Autenticación biométrica local (desbloqueo de la app tras >2 min en segundo plano).
/// Las operaciones sensibles NO usan esto: usan la firma del Secure Enclave (ver `SecureEnclaveKeyManager`).
enum BiometricAuthenticator {
    enum BiometryKind: Sendable {
        case faceID, touchID, opticID, none
    }

    static func availableBiometry() -> BiometryKind {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else { return .none }
        switch context.biometryType {
        case .faceID: return .faceID
        case .touchID: return .touchID
        case .opticID: return .opticID
        case .none: return .none
        @unknown default: return .none
        }
    }

    /// Pide Face ID. Devuelve `true` si se autenticó.
    /// En DEBUG, si el dispositivo/simulador no tiene biometría, permite continuar (con aviso).
    static func authenticate(reason: String) async -> Bool {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
            #if DEBUG
            print("⚠️ [CuyPay] Biometría no disponible; desbloqueo permitido solo en DEBUG.")
            return true
            #else
            return false
            #endif
        }
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
        } catch {
            return false
        }
    }

    /// Resultado de pedir autenticación del dueño del dispositivo (biometría o código).
    enum DeviceOwnerAuthResult: Sendable {
        case passed
        /// El usuario canceló o falló la autenticación.
        case failed
        /// El iPhone no puede evaluar la política (sin código/biometría configurados): NO se aprueba.
        case unavailable
    }

    static let passcodeRequiredMessage = "Configura un código de desbloqueo en tu iPhone para continuar."

    /// Autenticación para mover dinero o cambiar de cuenta (Face ID / Touch ID o código del dispositivo).
    /// Fail-closed: si el dispositivo no puede evaluar la política devuelve `.unavailable`
    /// (solo en DEBUG, p. ej. simulador sin código, se permite continuar).
    static func authenticateDeviceOwner(reason: String) async -> DeviceOwnerAuthResult {
        let context = LAContext()
        var authError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &authError) else {
            #if DEBUG
            print("⚠️ [CuyPay] Código/biometría no disponible; autorización permitida solo en DEBUG.")
            return .passed
            #else
            return .unavailable
            #endif
        }
        do {
            let ok = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
            return ok ? .passed : .failed
        } catch {
            return .failed
        }
    }
}
