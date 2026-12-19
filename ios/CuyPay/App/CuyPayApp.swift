import SwiftUI
import UIKit

@MainActor
final class CuyPayAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        Theme.configureAppearance()
        DepositNotificationManager.shared.configure()
        DepositNotificationManager.shared.registerIfAuthorized()
        AppModel.registerBackgroundRefreshIfNeeded()
        return true
    }

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        DepositNotificationManager.shared.handleDeviceToken(deviceToken)
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: any Error
    ) {
        DepositNotificationManager.shared.handleRegistrationFailure(error)
    }

    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        DepositNotificationManager.shared.recordRemotePush(userInfo: userInfo)
        await AppModel.handleRemotePushRefresh()
        return .newData
    }
}

@main
struct CuyPayApp: App {
    @UIApplicationDelegateAdaptor(CuyPayAppDelegate.self) private var appDelegate
    @State private var model = AppModel.live()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .appEnvironment(model)
                .tint(Theme.blue)
                .environment(\.font, Theme.bodyFont)
                .onChange(of: scenePhase) { _, newPhase in
                    model.handleScenePhase(newPhase)
                }
        }
    }
}

extension View {
    /// Inyecta `AppModel` y su `WalletStore` en el entorno (app y previews).
    @MainActor
    func appEnvironment(_ model: AppModel) -> some View {
        environment(model)
            .environment(model.store)
    }
}

/// Raíz: decide entre onboarding, login y la app; aplica la cubierta de privacidad y el bloqueo.
struct RootView: View {
    @Environment(AppModel.self) private var app
    @State private var shouldPlayLaunchIntro = true

    var body: some View {
        ZStack {
            switch app.route {
            case .launching:
                SplashView(showLogo: false)
            case .onboarding:
                OnboardingFlowView(
                    playLaunchIntro: shouldPlayLaunchIntro,
                    onLaunchIntroFinished: { shouldPlayLaunchIntro = false }
                )
                .transition(.opacity)
            case .login:
                LoginView(
                    playLaunchIntro: shouldPlayLaunchIntro,
                    onLaunchIntroFinished: { shouldPlayLaunchIntro = false }
                )
                .transition(.opacity)
            case .main:
                if let user = app.user {
                    if user.isCollector {
                        CollectorHomeView()
                            .transition(.opacity)
                    } else if user.isBusiness {
                        BusinessHomeView()
                            .transition(.opacity)
                    } else {
                        HomeView()
                            .transition(.opacity)
                    }
                } else {
                    SplashView(showLogo: true)
                        .transition(.opacity)
                }
            }

            if app.isLocked && app.route == .main {
                LockView()
                    .transition(.opacity)
                    .zIndex(2)
            }

            if app.isPrivacyCoverVisible {
                PrivacyCoverView()
                    .transition(.opacity)
                    .zIndex(3)
            }
        }
        .task { await app.bootstrap() }
    }
}

struct SplashView: View {
    var showLogo: Bool = true

    var body: some View {
        ZStack {
            Theme.inkDeepSolid.ignoresSafeArea()
            if showLogo {
                NeoLogo(size: 32, color: .white)
            }
        }
        .preferredColorScheme(.dark)
    }
}

/// Fondo claro y limpio compartido por la cubierta de privacidad y el bloqueo.
private struct NeoLockBackdrop: View {
    var body: some View {
        // El resplandor va en `overlay` para que NO amplíe el ancho del contenedor
        // (antes un círculo de 520 pt hacía que el botón se saliera de la pantalla).
        LinearGradient(
            colors: [Color.white, Color(red: 233 / 255, green: 237 / 255, blue: 252 / 255)],
            startPoint: .top,
            endPoint: .bottom
        )
        .overlay {
            Circle()
                .fill(RadialGradient(colors: [Theme.blueSolid.opacity(0.10), .clear], center: .center, startRadius: 10, endRadius: 260))
                .frame(width: 520, height: 520)
                .offset(y: -30)
        }
        .clipped()
        .ignoresSafeArea()
    }
}

/// Cubierta de privacidad cuando la app pasa a segundo plano (oculta saldos en el selector de apps).
struct PrivacyCoverView: View {
    var body: some View {
        ZStack {
            NeoLockBackdrop()

            VStack(spacing: 18) {
                NeoLogo(size: 34)
                NeoLockOrb(isUnlocked: false, size: 120, idleAnimation: false)

                HStack(spacing: 7) {
                    Image(systemName: "checkmark.shield.fill")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(Theme.blueSolid)
                    Text("Cuenta protegida")
                        .font(Theme.font(13, weight: .semibold, relativeTo: .footnote))
                        .foregroundStyle(Theme.inkDeepSolid.opacity(0.7))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(.white, in: Capsule())
                .shadow(color: Theme.inkDeepSolid.opacity(0.08), radius: 10, y: 4)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

/// Bloqueo tras más de 2 minutos en segundo plano.
struct LockView: View {
    @Environment(AppModel.self) private var app
    @State private var showPasswordLogin = false

    var body: some View {
        ZStack {
            NeoLockBackdrop()
            VStack(spacing: 22) {
                Spacer()
                NeoLogo(size: 30)

                NeoLockOrb(isUnlocked: app.isUnlocking, size: 160)

                VStack(spacing: 8) {
                    Text(LocalizedStringKey(app.isUnlocking ? "¡Bienvenido de nuevo!" : "Neo está bloqueado"))
                        .font(Theme.font(22, weight: .extrabold, relativeTo: .title2))
                        .foregroundStyle(Theme.ink)
                        .contentTransition(.opacity)
                    Text(LocalizedStringKey(app.isUnlocking
                         ? "Cuenta desbloqueada"
                         : "Por tu seguridad, confirma que eres tú para continuar."))
                        .font(Theme.font(15, weight: .regular, relativeTo: .subheadline))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .contentTransition(.opacity)
                }
                .animation(.easeInOut(duration: 0.25), value: app.isUnlocking)

                Spacer()
                VStack(spacing: 12) {
                    PrimaryButton(
                        title: "Desbloquear con Face ID",
                        systemImage: "faceid",
                        isEnabled: !app.isUnlocking
                    ) {
                        Task { await app.unlock() }
                    }

                    Button {
                        showPasswordLogin = true
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "key.horizontal")
                            Text("Ingresar con contraseña")
                        }
                        .font(Theme.font(15, weight: .semibold, relativeTo: .subheadline))
                        .foregroundStyle(Theme.blue)
                        .padding(.vertical, 6)
                    }
                    .disabled(app.isUnlocking)

                    Button("Cerrar sesión") {
                        Task { await app.logout() }
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                    .disabled(app.isUnlocking)
                }
            }
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .sensoryFeedback(.success, trigger: app.isUnlocking) { _, new in new }
        .sheet(isPresented: $showPasswordLogin) {
            if app.user?.isBusiness == true || app.user?.isCollector == true {
                AccountLoginSelectorSheet()
            } else {
                PasswordLoginSheet()
            }
        }
    }
}

#Preview("Bloqueo") {
    LockView()
        .environment(AppModel.preview())
}
