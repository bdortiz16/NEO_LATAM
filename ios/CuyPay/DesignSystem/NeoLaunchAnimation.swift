import SwiftUI

// MARK: - Fases de la coreografía de lanzamiento Neo

enum NeoLaunchPhase: Int, Comparable {
    /// Lienzo inicial `#0B1238` idéntico a `UILaunchScreen` (`BrandOnyx`) para evitar cualquier parpadeo.
    case initial = 0
    /// Los dos semicírculos Neo (azul eléctrico + naranja coral) convergen en el centro con halo luminoso.
    case orbAssembled = 1
    /// El wordmark `neo` se despliega limpiamente al lado del isotipo en el centro.
    case wordmarkRevealed = 2
    /// El lienzo completo se repliega en ondas orbitales Neo hacia la cabecera mientras el logo sube a la esquina superior izquierda y emerge la hoja blanca curva.
    case headerSettled = 3
    /// Entran el saludo editorial, la insignia de dispositivo y los controles de acceso con ligero escalonamiento.
    case contentVisible = 4

    static func < (lhs: NeoLaunchPhase, rhs: NeoLaunchPhase) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

// MARK: - Isotipo Neo animado (convergencia de semicírculos + pulso luminoso)

/// Isotipo oficial **neo** con animación de ensamblaje propio:
/// el semicírculo azul eléctrico y el semicírculo naranja coral entran en diagonal opuesta
/// y encajan en la geometría oficial con un destello radial sutil.
struct NeoAnimatedIsotype: View {
    let assembled: Bool
    let pulseExpanded: Bool
    var size: CGFloat = 34

    private var leftGradient: LinearGradient {
        LinearGradient(
            colors: [
                Color(red: 92 / 255, green: 112 / 255, blue: 1.0),
                Theme.blueSolid
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    private var rightGradient: LinearGradient {
        LinearGradient(
            colors: [
                Color(red: 1.0, green: 136 / 255, blue: 94 / 255),
                Theme.orangeSolid
            ],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    var body: some View {
        ZStack {
            // Anillo de luz sutil que se expande al encajar los dos semicírculos
            Circle()
                .strokeBorder(
                    LinearGradient(
                        colors: [
                            Color(red: 120 / 255, green: 140 / 255, blue: 1.0).opacity(0.65),
                            Theme.orangeSolid.opacity(0.55)
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 2
                )
                .frame(width: size * 1.1, height: size * 1.1)
                .scaleEffect(pulseExpanded ? 2.35 : 0.68)
                .opacity(assembled && !pulseExpanded ? 0.65 : 0)

            NeoLeftSemicircle()
                .fill(leftGradient)
                .offset(x: assembled ? 0 : -size * 0.62, y: assembled ? 0 : -size * 0.42)
                .rotationEffect(.degrees(assembled ? 0 : -24))
                .scaleEffect(assembled ? 1 : 0.66)
                .opacity(assembled ? 1 : 0)
                .shadow(color: Theme.blueSolid.opacity(assembled ? 0.45 : 0), radius: size * 0.28, x: -2, y: 2)

            NeoRightSemicircle()
                .fill(rightGradient)
                .offset(x: assembled ? 0 : size * 0.62, y: assembled ? 0 : size * 0.42)
                .rotationEffect(.degrees(assembled ? 0 : 24))
                .scaleEffect(assembled ? 1 : 0.66)
                .opacity(assembled ? 1 : 0)
                .shadow(color: Theme.orangeSolid.opacity(assembled ? 0.40 : 0), radius: size * 0.28, x: 2, y: 2)
        }
        .frame(width: size, height: size)
        .aspectRatio(1, contentMode: .fit)
    }
}

// MARK: - Geometría de ondas orbitales Neo (propia de marca)

/// Onda escultórica de horizonte para las capas de color de la cabecera Neo.
private struct NeoHorizonWaveShape: Shape {
    var leftStart: CGFloat
    var control1X: CGFloat
    var control1Y: CGFloat
    var control2X: CGFloat
    var control2Y: CGFloat
    var rightEnd: CGFloat

    var animatableData: AnimatablePair<
        AnimatablePair<CGFloat, CGFloat>,
        AnimatablePair<AnimatablePair<CGFloat, CGFloat>, AnimatablePair<CGFloat, CGFloat>>
    > {
        get {
            AnimatablePair(
                AnimatablePair(leftStart, rightEnd),
                AnimatablePair(
                    AnimatablePair(control1X, control1Y),
                    AnimatablePair(control2X, control2Y)
                )
            )
        }
        set {
            leftStart = newValue.first.first
            rightEnd = newValue.first.second
            control1X = newValue.second.first.first
            control1Y = newValue.second.first.second
            control2X = newValue.second.second.first
            control2Y = newValue.second.second.second
        }
    }

    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 0, y: rect.height * leftStart))
        p.addCurve(
            to: CGPoint(x: rect.width, y: rect.height * rightEnd),
            control1: CGPoint(x: rect.width * control1X, y: rect.height * control1Y),
            control2: CGPoint(x: rect.width * control2X, y: rect.height * control2Y)
        )
        p.addLine(to: CGPoint(x: rect.width, y: rect.height))
        p.addLine(to: CGPoint(x: 0, y: rect.height))
        p.closeSubpath()
        return p
    }
}

/// Borde superior curvo asimétrico de la hoja blanca que emerge desde abajo.
private struct NeoCurvedSheetTopShape: Shape {
    /// Altura de la cresta de la curva en puntos.
    var waveDepth: CGFloat = 28

    var animatableData: CGFloat {
        get { waveDepth }
        set { waveDepth = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let d = min(waveDepth, rect.height * 0.25)
        var p = Path()
        p.move(to: CGPoint(x: 0, y: d * 0.92))
        p.addCurve(
            to: CGPoint(x: rect.width, y: d * 0.14),
            control1: CGPoint(x: rect.width * 0.32, y: d * 1.18),
            control2: CGPoint(x: rect.width * 0.68, y: -d * 0.22)
        )
        p.addLine(to: CGPoint(x: rect.width, y: rect.height))
        p.addLine(to: CGPoint(x: 0, y: rect.height))
        p.closeSubpath()
        return p
    }
}

/// Fondo escultórico animado con la paleta oficial Neo:
/// Tinta profunda `#0B1238`, Azul eléctrico `#2B3BFF`, Azul luminoso `#6C80FF` y destello Coral `#FF6A3D`.
private struct NeoKineticWaveBackdrop: View {
    let phase: NeoLaunchPhase

    private var isSettled: Bool { phase >= .headerSettled }
    private var isGlowing: Bool { phase >= .orbAssembled }

    var body: some View {
        ZStack {
            // Base profunda continua con BrandOnyx (#0B1238)
            LinearGradient(
                colors: [
                    Color(red: 9 / 255, green: 14 / 255, blue: 44 / 255),
                    Theme.inkDeepSolid,
                    Color(red: 20 / 255, green: 34 / 255, blue: 122 / 255)
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )

            GeometryReader { geo in
                let w = geo.size.width
                let h = geo.size.height

                ZStack {
                    // Resplandor ambiental azul eléctrico (esquina superior derecha)
                    Circle()
                        .fill(
                            RadialGradient(
                                colors: [
                                    Theme.blueSolid.opacity(isSettled ? 0.58 : (isGlowing ? 0.44 : 0.0)),
                                    Color.clear
                                ],
                                center: .center,
                                startRadius: 10,
                                endRadius: w * 0.65
                            )
                        )
                        .frame(width: w * 1.25, height: w * 1.25)
                        .offset(
                            x: isSettled ? w * 0.30 : -w * 0.18,
                            y: isSettled ? -h * 0.28 : -h * 0.16
                        )

                    // Aura cálida naranja coral Neo (contrapunto luminoso)
                    Circle()
                        .fill(
                            RadialGradient(
                                colors: [
                                    Theme.orangeSolid.opacity(isSettled ? 0.34 : (isGlowing ? 0.22 : 0.0)),
                                    Color.clear
                                ],
                                center: .center,
                                startRadius: 6,
                                endRadius: w * 0.48
                            )
                        )
                        .frame(width: w * 0.92, height: w * 0.92)
                        .offset(
                            x: isSettled ? w * 0.44 : w * 0.26,
                            y: isSettled ? h * 0.14 : h * 0.22
                        )

                    // Anillo orbital sutil (firma geométrica de los semicírculos Neo)
                    Circle()
                        .strokeBorder(
                            LinearGradient(
                                colors: [
                                    Color.white.opacity(0.14),
                                    Theme.orangeSolid.opacity(0.16),
                                    Color.clear
                                ],
                                startPoint: .topTrailing,
                                endPoint: .bottomLeading
                            ),
                            lineWidth: 1.25
                        )
                        .frame(width: w * 0.74, height: w * 0.74)
                        .offset(
                            x: isSettled ? w * 0.34 : w * 0.55,
                            y: isSettled ? -h * 0.22 : -h * 0.30
                        )
                        .opacity(isSettled ? 1 : 0)

                    // Capa 1: Onda azul eléctrico Neo
                    NeoHorizonWaveShape(
                        leftStart: isSettled ? 0.44 : 0.74,
                        control1X: 0.28,
                        control1Y: isSettled ? 0.14 : 0.58,
                        control2X: 0.72,
                        control2Y: isSettled ? 0.66 : 0.88,
                        rightEnd: isSettled ? 0.16 : 0.56
                    )
                    .fill(
                        LinearGradient(
                            colors: [
                                Theme.blueSolid.opacity(0.72),
                                Color(red: 30 / 255, green: 48 / 255, blue: 185 / 255).opacity(0.35)
                            ],
                            startPoint: .topTrailing,
                            endPoint: .bottomLeading
                        )
                    )
                    .opacity(isSettled ? 1 : (isGlowing ? 0.24 : 0))

                    // Capa 2: Cinta azul cielo luminoso
                    NeoHorizonWaveShape(
                        leftStart: isSettled ? 0.60 : 0.86,
                        control1X: 0.34,
                        control1Y: isSettled ? 0.30 : 0.74,
                        control2X: 0.74,
                        control2Y: isSettled ? 0.72 : 0.96,
                        rightEnd: isSettled ? 0.28 : 0.68
                    )
                    .fill(
                        LinearGradient(
                            colors: [
                                Color(red: 112 / 255, green: 132 / 255, blue: 1.0).opacity(0.46),
                                Theme.blueSolid.opacity(0.18)
                            ],
                            startPoint: .topTrailing,
                            endPoint: .bottomLeading
                        )
                    )
                    .opacity(isSettled ? 1 : 0)

                    // Capa 3: Destello coral Neo (acento de marca sobre el horizonte derecho)
                    NeoHorizonWaveShape(
                        leftStart: isSettled ? 0.74 : 0.95,
                        control1X: 0.36,
                        control1Y: isSettled ? 0.68 : 0.88,
                        control2X: 0.76,
                        control2Y: isSettled ? 0.40 : 0.86,
                        rightEnd: isSettled ? 0.46 : 0.80
                    )
                    .fill(
                        LinearGradient(
                            colors: [
                                Theme.orangeSolid.opacity(0.78),
                                Color(red: 1.0, green: 146 / 255, blue: 102 / 255).opacity(0.30),
                                Color.clear
                            ],
                            startPoint: .trailing,
                            endPoint: .leading
                        )
                    )
                    .opacity(isSettled ? 0.92 : 0)

                    // Capa 4: Sombra tinta profunda en el tercio inferior para máxima legibilidad del saludo blanco
                    NeoHorizonWaveShape(
                        leftStart: isSettled ? 0.56 : 0.98,
                        control1X: 0.35,
                        control1Y: isSettled ? 0.66 : 0.96,
                        control2X: 0.72,
                        control2Y: isSettled ? 0.44 : 0.94,
                        rightEnd: isSettled ? 0.58 : 0.94
                    )
                    .fill(
                        LinearGradient(
                            colors: [
                                Theme.inkDeepSolid.opacity(0.92),
                                Color(red: 14 / 255, green: 22 / 255, blue: 74 / 255).opacity(0.86)
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .opacity(isSettled ? 1 : 0)
                }
                .frame(width: w, height: h)
                .clipped()
            }
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Contenedor animado unificado para Login y Bienvenida

/// Contenedor de lanzamiento y bienvenida oficial **neo**:
/// reproduce en una sola jerarquía continua (sin cortes) la coreografía de apertura
/// (ensamblaje del isotipo bicolor → despliegue del wordmark `neo` → transición fluida a cabecera
/// escultórica con ondas Neo y hoja blanca curva) respetando el 100% de los flujos de acceso actuales.
struct NeoLaunchAuthScaffold<TrailingBadge: View, SheetContent: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    let playIntro: Bool
    var onIntroFinished: (() -> Void)? = nil
    let headerTitle: String
    let headerSubtitle: String
    /// Altura visible de la cabecera oscura debajo del área segura superior.
    var headerHeight: CGFloat = 176
    /// Si hay un sheet o navegación empujada encima, cede el control de `preferredColorScheme`.
    var isOverlayPresented: Bool = false
    @ViewBuilder let trailingBadge: () -> TrailingBadge
    @ViewBuilder let sheetContent: () -> SheetContent

    @State private var phase: NeoLaunchPhase
    @State private var pulseExpanded = false
    @State private var didStartSequence = false

    init(
        playIntro: Bool,
        onIntroFinished: (() -> Void)? = nil,
        headerTitle: String,
        headerSubtitle: String,
        headerHeight: CGFloat = 176,
        isOverlayPresented: Bool = false,
        @ViewBuilder trailingBadge: @escaping () -> TrailingBadge,
        @ViewBuilder sheetContent: @escaping () -> SheetContent
    ) {
        self.playIntro = playIntro
        self.onIntroFinished = onIntroFinished
        self.headerTitle = headerTitle
        self.headerSubtitle = headerSubtitle
        self.headerHeight = headerHeight
        self.isOverlayPresented = isOverlayPresented
        self.trailingBadge = trailingBadge
        self.sheetContent = sheetContent
        self._phase = State(initialValue: playIntro ? .initial : .headerSettled)
        self._pulseExpanded = State(initialValue: !playIntro)
    }

    private var isHeaderSettled: Bool { phase >= .headerSettled }
    private var isContentVisible: Bool { phase >= .contentVisible }
    private var showWordmark: Bool { phase >= .wordmarkRevealed }
    private var isOrbAssembled: Bool { phase >= .orbAssembled }

    var body: some View {
        GeometryReader { proxy in
            let safeTop = proxy.safeAreaInsets.top
            let safeBottom = proxy.safeAreaInsets.bottom
            let totalHeight = proxy.size.height + safeTop + safeBottom
            let waveOverlap: CGFloat = 28
            let settledHeaderTotal = safeTop + headerHeight
            let settledSheetTopY = max(safeTop + 128, settledHeaderTotal - waveOverlap)
            let settledSheetHeight = max(260, totalHeight - settledSheetTopY)
            let currentSheetOffsetY = isHeaderSettled ? (settledSheetTopY - safeTop) : (proxy.size.height + safeBottom + 36)

            ZStack(alignment: .top) {
                // 1) Cabecera cinética Neo (parte en pantalla completa y se repliega en la cabecera superior)
                NeoKineticWaveBackdrop(phase: phase)
                    .frame(
                        width: proxy.size.width,
                        height: isHeaderSettled ? settledHeaderTotal + 48 : totalHeight
                    )
                    .clipped()
                    .offset(y: -safeTop)

                // 2) Hoja blanca curva con altura constante (solo anima offset Y para 120fps sin saltos de layout)
                ZStack(alignment: .top) {
                    NeoCurvedSheetTopShape(waveDepth: isHeaderSettled ? 28 : 52)
                        .fill(
                            LinearGradient(
                                colors: [
                                    Color.white,
                                    Color(red: 246 / 255, green: 248 / 255, blue: 254 / 255)
                                ],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                        // Faldón inferior extra (+44 pt) para que el rebote elástico nunca muestre fondo oscuro abajo
                        .frame(width: proxy.size.width, height: settledSheetHeight + 44)
                        .shadow(color: Theme.inkDeepSolid.opacity(0.24), radius: 22, y: -6)

                    // Contenido real de Login / Bienvenida (siempre legible en modo claro sobre la hoja blanca)
                    VStack(spacing: 0) {
                        sheetContent()
                    }
                    .padding(.top, 26)
                    .padding(.bottom, max(safeBottom + 6, 16))
                    .frame(width: proxy.size.width, height: settledSheetHeight, alignment: .top)
                    .opacity(isContentVisible ? 1 : 0)
                    .offset(y: isContentVisible ? 0 : 22)
                    .environment(\.colorScheme, .light)
                }
                .frame(width: proxy.size.width, height: settledSheetHeight, alignment: .top)
                .offset(y: currentSheetOffsetY)

                // 3) Insignia superior derecha y titular editorial dentro de la cabecera oscura
                VStack(alignment: .leading, spacing: 0) {
                    HStack {
                        Spacer(minLength: 0)
                        trailingBadge()
                            .opacity(isContentVisible ? 1 : 0)
                            .offset(y: isContentVisible ? 0 : -6)
                    }
                    .frame(height: 36)
                    .padding(.top, 10)

                    Spacer(minLength: 0)

                    VStack(alignment: .leading, spacing: 5) {
                        Text(verbatim: headerTitle)
                            .font(Theme.font(26, weight: .extrabold, relativeTo: .title))
                            .foregroundStyle(.white)
                            .lineLimit(2)
                            .minimumScaleFactor(0.84)

                        Text(verbatim: headerSubtitle)
                            .font(Theme.font(13.5, weight: .medium, relativeTo: .subheadline))
                            .foregroundStyle(.white.opacity(0.78))
                            .lineLimit(2)
                    }
                    .opacity(isContentVisible ? 1 : 0)
                    .offset(y: isContentVisible ? 0 : 14)
                    .padding(.bottom, waveOverlap + 12)
                }
                .padding(.horizontal, 22)
                .frame(width: proxy.size.width, height: headerHeight, alignment: .topLeading)

                // 4) Logo animado `neo`: nace en el centro absoluto y se desliza con ancla constante a la esquina superior izquierda
                HStack(spacing: showWordmark ? 9 : 0) {
                    NeoAnimatedIsotype(
                        assembled: isOrbAssembled,
                        pulseExpanded: pulseExpanded,
                        size: 30
                    )

                    if showWordmark {
                        Text(verbatim: "neo")
                            .font(Theme.fixedFont(29, weight: .extrabold))
                            .tracking(-0.8)
                            .foregroundStyle(.white)
                            .transition(
                                .asymmetric(
                                    insertion: .move(edge: .leading).combined(with: .opacity),
                                    removal: .opacity
                                )
                            )
                    }
                }
                .scaleEffect(isHeaderSettled ? 0.92 : 1.48, anchor: .center)
                .padding(.top, isHeaderSettled ? 12 : 0)
                .padding(.leading, isHeaderSettled ? 18 : 0)
                .frame(
                    maxWidth: .infinity,
                    maxHeight: .infinity,
                    alignment: isHeaderSettled ? .topLeading : .center
                )
                .allowsHitTesting(false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(verbatim: "Neo"))
            }
        }
        .preferredColorScheme(isOverlayPresented ? nil : .dark)
        .task {
            await runLaunchChoreographyIfNeeded()
        }
    }

    @MainActor
    private func runLaunchChoreographyIfNeeded() async {
        guard !didStartSequence else { return }
        didStartSequence = true

        if !playIntro || reduceMotion {
            phase = .headerSettled
            pulseExpanded = true
            try? await Task.sleep(for: .milliseconds(40))
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.28)) {
                phase = .contentVisible
            }
            onIntroFinished?()
            return
        }

        // Beat 1: Convergencia de los semicírculos Neo en el centro
        try? await Task.sleep(for: .milliseconds(70))
        guard !Task.isCancelled else { return }
        withAnimation(.spring(response: 0.56, dampingFraction: 0.72)) {
            phase = .orbAssembled
        }
        withAnimation(.easeOut(duration: 0.68).delay(0.12)) {
            pulseExpanded = true
        }

        // Beat 2: Despliegue del wordmark `neo`
        try? await Task.sleep(for: .milliseconds(430))
        guard !Task.isCancelled else { return }
        withAnimation(.spring(response: 0.50, dampingFraction: 0.82)) {
            phase = .wordmarkRevealed
        }

        // Beat 3: Repliegue de la pantalla hacia la cabecera Neo + ascenso de la hoja blanca curva + vuelo del logo
        try? await Task.sleep(for: .milliseconds(520))
        guard !Task.isCancelled else { return }
        withAnimation(.spring(response: 0.80, dampingFraction: 0.86)) {
            phase = .headerSettled
        }

        // Beat 4: Entrada del saludo, insignia y lista de cuentas / botones
        try? await Task.sleep(for: .milliseconds(220))
        guard !Task.isCancelled else { return }
        withAnimation(.spring(response: 0.58, dampingFraction: 0.88)) {
            phase = .contentVisible
        }

        try? await Task.sleep(for: .milliseconds(280))
        guard !Task.isCancelled else { return }
        onIntroFinished?()
    }
}

#Preview("Lanzamiento Neo") {
    NeoLaunchAuthScaffold(
        playIntro: true,
        headerTitle: "Bienvenido de nuevo",
        headerSubtitle: "Elige tu cuenta para ingresar con Face ID."
    ) {
        Label("Dispositivo verificado", systemImage: "checkmark.shield.fill")
            .font(Theme.font(12, weight: .semibold, relativeTo: .caption))
            .foregroundStyle(.white)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(.white.opacity(0.14), in: .capsule)
    } sheetContent: {
        VStack(spacing: 16) {
            Text("Contenido de acceso Neo")
                .font(.headline)
                .foregroundStyle(Theme.ink)
            Spacer()
        }
        .padding(22)
    }
}
