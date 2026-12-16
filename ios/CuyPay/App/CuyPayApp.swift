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
        _ = error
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

    var body: some View {
        ZStack {
            switch app.route {
            case .launching:
                SplashView()
            case .onboarding:
                OnboardingFlowView()
                    .transition(.opacity)
            case .login:
                LoginView()
                    .transition(.opacity)
            case .main:
                if app.user?.isCollector == true {
                    CollectorHomeView()
                        .transition(.opacity)
                } else if app.user?.isBusiness == true {
                    BusinessHomeView()
                        .transition(.opacity)
                } else {
                    HomeView()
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
    var body: some View {
        ZStack {
            BrandBackground()
            NeoLogo(size: 34)
        }
    }
}

/// Cubierta de privacidad cuando la app pasa a segundo plano (oculta saldos en el selector de apps).
struct PrivacyCoverView: View {
    var body: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
            BrandBackground()
                .opacity(0.88)

            Circle()
                .fill(
                    RadialGradient(
                        colors: [Theme.blue.opacity(0.14), .clear],
                        center: .center,
                        startRadius: 10,
                        endRadius: 220
                    )
                )
                .frame(width: 420, height: 420)
                .offset(y: -40)

            VStack(spacing: 24) {
                NeoLogo(size: 38)

                ZStack {
                    Circle()
                        .fill(
                            LinearGradient(
                                colors: [Theme.blue.opacity(0.14), Theme.blue.opacity(0.05)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: 58, height: 58)
                        .overlay(
                            Circle()
                                .strokeBorder(Theme.blue.opacity(0.18), lineWidth: 1)
                        )
                        .shadow(color: Theme.blue.opacity(0.10), radius: 14, y: 6)

                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 24, weight: .semibold))
                        .symbolRenderingMode(.hierarchical)
                        .foregroundStyle(Theme.blue)
                }

                HStack(spacing: 6) {
                    Circle()
                        .fill(Theme.spruce)
                        .frame(width: 6, height: 6)
                    Text("Cuenta protegida")
                        .font(Theme.font(13, weight: .semibold, relativeTo: .footnote))
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(.white.opacity(0.85), in: Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(Theme.inkDeepSolid.opacity(0.06), lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.04), radius: 8, y: 3)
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
            Rectangle().fill(.regularMaterial).ignoresSafeArea()
            VStack(spacing: 28) {
                Spacer()
                NeoLogo(size: 30)
                Image(systemName: "faceid")
                    .font(.system(size: 64, weight: .light))
                    .foregroundStyle(Theme.blue)
                    .symbolEffect(.pulse, options: .repeating)
                Text("Neo está bloqueado")
                    .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                Text("Por tu seguridad, confirma que eres tú para continuar.")
                    .font(Theme.font(15, weight: .regular, relativeTo: .subheadline))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                Spacer()
                VStack(spacing: 12) {
                    PrimaryButton(title: "Desbloquear con Face ID", systemImage: "faceid") {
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

                    Button("Cerrar sesión") {
                        Task { await app.logout() }
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.secondary)
                }
            }
            .padding(24)
        }
        .sheet(isPresented: $showPasswordLogin) {
            PasswordLoginSheet()
        }
    }
}

#Preview("Bloqueo") {
    LockView()
        .environment(AppModel.preview())
}
