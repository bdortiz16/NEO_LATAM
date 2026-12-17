import Charts
import SwiftUI

// MARK: - Superficie de tarjeta blanca Neo

/// Modificador de superficie limpia estilo Neo: blanco puro en claro / tinta elevada en oscuro con sombra sutil.
private struct NeoSurfaceModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    var cornerRadius: CGFloat

    func body(content: Content) -> some View {
        content
            .background(
                colorScheme == .dark ? Theme.inkSurface : Color.white,
                in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        colorScheme == .dark ? Color.white.opacity(0.08) : Theme.inkDeepSolid.opacity(0.04),
                        lineWidth: 1
                    )
            )
            .shadow(
                color: Theme.inkDeepSolid.opacity(colorScheme == .dark ? 0.34 : 0.06),
                radius: 18,
                x: 0,
                y: 8
            )
    }
}

extension View {
    func neoSurface(cornerRadius: CGFloat = Theme.cardRadius) -> some View {
        modifier(NeoSurfaceModifier(cornerRadius: cornerRadius))
    }
}

// MARK: - Selector de bolsillo

/// Pastilla limpia "🇨🇴 COP" (se expande si hay más de una moneda disponible).
struct PocketSwitcher: View {
    @Binding var selection: Currency
    var availableCurrencies: [Currency] = Currency.allCases
    @Environment(\.colorScheme) private var colorScheme
    @State private var isExpanded = false
    @Namespace private var glassNamespace

    var body: some View {
        if availableCurrencies.count <= 1 {
            pill(selection, showsChevron: false)
                .background(
                    colorScheme == .dark ? Theme.inkSurface : Color.white,
                    in: Capsule()
                )
                .shadow(color: Theme.inkDeepSolid.opacity(colorScheme == .dark ? 0.30 : 0.06), radius: 10, x: 0, y: 4)
        } else {
            GlassEffectContainer(spacing: 10) {
                HStack(spacing: 10) {
                    if isExpanded {
                        ForEach(availableCurrencies) { currency in
                            Button {
                                withAnimation(.bouncy(duration: 0.45)) {
                                    selection = currency
                                    isExpanded = false
                                }
                            } label: {
                                pill(currency, showsChevron: false)
                            }
                            .buttonStyle(.plain)
                            .background(
                                currency == selection
                                    ? Theme.blueSolid.opacity(colorScheme == .dark ? 0.35 : 0.12)
                                    : (colorScheme == .dark ? Theme.inkSurface : Color.white),
                                in: Capsule()
                            )
                            .shadow(color: Theme.inkDeepSolid.opacity(0.06), radius: 8, x: 0, y: 3)
                            .glassEffectID(currency, in: glassNamespace)
                            .accessibilityAddTraits(currency == selection ? .isSelected : [])
                        }
                    } else {
                        Button {
                            withAnimation(.bouncy(duration: 0.45)) { isExpanded = true }
                        } label: {
                            pill(selection, showsChevron: true)
                        }
                        .buttonStyle(.plain)
                        .background(
                            colorScheme == .dark ? Theme.inkSurface : Color.white,
                            in: Capsule()
                        )
                        .shadow(color: Theme.inkDeepSolid.opacity(colorScheme == .dark ? 0.30 : 0.06), radius: 10, x: 0, y: 4)
                        .glassEffectID(selection, in: glassNamespace)
                        .accessibilityLabel(Text("Bolsillo \(selection.code). Toca para cambiar"))
                    }
                }
            }
            .sensoryFeedback(.selection, trigger: selection)
            .sensoryFeedback(.impact(weight: .light), trigger: isExpanded)
        }
    }

    private func pill(_ currency: Currency, showsChevron: Bool) -> some View {
        HStack(spacing: 7) {
            Text(verbatim: currency.flag)
                .font(.system(size: 15))
            Text(verbatim: currency.code)
                .font(Theme.font(14, weight: .bold, relativeTo: .subheadline))
                .foregroundStyle(Theme.ink)
            if showsChevron {
                Image(systemName: "chevron.down")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 8)
        .contentShape(.capsule)
    }
}

// MARK: - Saldo principal

struct BalanceHeader: View {
    let wallet: Wallet?
    let currency: Currency
    @Binding var hideAmounts: Bool

    private var available: Money { wallet?.available ?? .zero(currency) }

    var body: some View {
        VStack(spacing: 6) {
            Text("Saldo disponible")
                .font(Theme.font(14.5, weight: .medium, relativeTo: .subheadline))
                .foregroundStyle(.secondary)

            HStack(alignment: .center, spacing: 10) {
                amountText
                Button {
                    withAnimation(.snappy) { hideAmounts.toggle() }
                } label: {
                    Image(systemName: hideAmounts ? "eye.slash" : "eye")
                        .font(.system(size: 18, weight: .medium))
                        .foregroundStyle(.secondary)
                        .contentTransition(.symbolEffect(.replace))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(hideAmounts ? Text("Mostrar saldo") : Text("Ocultar saldo"))
            }

            if let wallet, wallet.heldMinor > 0, !hideAmounts {
                Text("Retenido: \(wallet.held.formatted())")
                    .font(Theme.font(12, weight: .medium, relativeTo: .caption))
                    .foregroundStyle(.secondary)
            }
        }
        .sensoryFeedback(.selection, trigger: hideAmounts)
    }

    @ViewBuilder
    private var amountText: some View {
        if hideAmounts {
            Text(verbatim: available.maskedString)
                .font(Theme.font(42, weight: .extrabold, relativeTo: .largeTitle))
                .tracking(-1.0)
                .foregroundStyle(Theme.ink)
                .accessibilityLabel(Text("Saldo oculto"))
        } else {
            let showFraction = currency.alwaysShowsFraction || available.fractionMagnitude != 0
            let fraction = available.fractionMagnitude
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(verbatim: available.formatted(includeSymbol: true).components(separatedBy: ",").first ?? "")
                    .foregroundStyle(Theme.ink)
                if showFraction {
                    Text(verbatim: "," + (fraction < 10 ? "0\(fraction)" : "\(fraction)"))
                        .foregroundStyle(.secondary)
                }
            }
            .font(Theme.font(42, weight: .extrabold, relativeTo: .largeTitle))
            .tracking(-1.0)
            .monospacedDigit()
            .minimumScaleFactor(0.55)
            .lineLimit(1)
            .contentTransition(.numericText())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: available.formatted()))
        }
    }
}

// MARK: - Tarjeta Neo principal (ancho completo con tarjeta vertical + acciones rápidas)

struct NeoCardHomeCard: View {
    let card: CardItem?
    var hideAmounts: Bool = false
    let isLoading: Bool
    let onOpenCard: () -> Void
    let onFund: () -> Void
    let onWithdraw: () -> Void

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(spacing: 0) {
            // Mitad superior: tarjeta vertical Neo + saldo del bolsillo
            Button(action: onOpenCard) {
                HStack(alignment: .center, spacing: 18) {
                    verticalMiniCard

                    if isLoading {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Tarjeta")
                                .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                                .foregroundStyle(Theme.ink)
                            ProgressView()
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    } else if let card {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 6) {
                                Text("Tarjeta")
                                    .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                                    .foregroundStyle(Theme.ink)
                                if card.status == .frozen {
                                    Text("Bloqueada")
                                        .font(Theme.font(10, weight: .bold, relativeTo: .caption2))
                                        .foregroundStyle(Theme.orange)
                                        .padding(.horizontal, 7)
                                        .padding(.vertical, 2)
                                        .background(Theme.orange.opacity(0.14), in: Capsule())
                                }
                            }

                            Text("Bolsillo disponible")
                                .font(Theme.font(13, weight: .medium, relativeTo: .footnote))
                                .foregroundStyle(.secondary)

                            Text(verbatim: hideAmounts ? card.pocketBalance.maskedString : card.pocketBalance.formatted())
                                .font(Theme.font(24, weight: .extrabold, relativeTo: .title2))
                                .tracking(-0.5)
                                .monospacedDigit()
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                                .minimumScaleFactor(0.72)
                                .padding(.top, 2)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Tarjeta Neo")
                                .font(Theme.font(16, weight: .bold, relativeTo: .headline))
                                .foregroundStyle(Theme.ink)
                            Text("Pide tu tarjeta virtual gratis con bolsillo independiente.")
                                .font(Theme.font(13, weight: .regular, relativeTo: .footnote))
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.leading)
                                .lineLimit(2)
                            Text("Solicitar tarjeta")
                                .font(Theme.font(13, weight: .bold, relativeTo: .footnote))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Theme.blueSolid, in: Capsule())
                                .padding(.top, 4)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 18)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            // Mitad inferior: 3 acciones directas (Recargar · Retirar · Administrar)
            if card != nil && !isLoading {
                Rectangle()
                    .fill(colorScheme == .dark ? Color.white.opacity(0.08) : Theme.inkDeepSolid.opacity(0.06))
                    .frame(height: 1)
                    .padding(.horizontal, 18)

                HStack(spacing: 0) {
                    cardActionButton(title: "Recargar", systemImage: "plus", action: onFund)
                    cardActionButton(title: "Retirar", systemImage: "minus", action: onWithdraw)
                    cardActionButton(title: "Administrar", systemImage: "slider.horizontal.3", action: onOpenCard)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 14)
            }
        }
        .neoSurface(cornerRadius: Theme.cardRadius)
        .accessibilityElement(children: .contain)
    }

    private var verticalMiniCard: some View {
        let isFrozen = card?.status == .frozen
        let maskedPan = card?.maskedPan ?? "•••• ••••"

        return VStack(alignment: .leading, spacing: 0) {
            NeoLogo(
                size: 13,
                color: .white,
                leftMarkColor: .white,
                rightMarkColor: Theme.orangeSolid
            )

            Spacer(minLength: 0)

            Text(verbatim: maskedPan)
                .font(Theme.fixedMono(11.5, weight: .semibold))
                .foregroundStyle(.white.opacity(0.88))
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 12)
        .frame(width: 96, height: 134, alignment: .leading)
        .background(
            LinearGradient(
                colors: isFrozen
                    ? [Theme.inkDeepSolid.opacity(0.9), Color(red: 56 / 255, green: 65 / 255, blue: 104 / 255)]
                    : [Theme.inkDeepSolid, Color(red: 19 / 255, green: 29 / 255, blue: 108 / 255), Theme.blueSolid],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            ),
            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(.white.opacity(0.14), lineWidth: 0.8)
        )
        .shadow(color: Theme.blueSolid.opacity(0.22), radius: 10, x: 0, y: 5)
    }

    private func cardActionButton(
        title: LocalizedStringKey,
        systemImage: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: systemImage)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(Theme.blue)
                    .frame(width: 44, height: 44)
                    .background(
                        colorScheme == .dark
                            ? Theme.blueSolid.opacity(0.18)
                            : Color(red: 245 / 255, green: 247 / 255, blue: 254 / 255),
                        in: Circle()
                    )
                    .overlay(
                        Circle()
                            .strokeBorder(
                                colorScheme == .dark ? Color.white.opacity(0.08) : Theme.inkDeepSolid.opacity(0.05),
                                lineWidth: 0.8
                            )
                    )

                Text(title)
                    .font(Theme.font(12.5, weight: .semibold, relativeTo: .caption))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Tarjeta de tasa (gráfica 30 días, reutilizable)

struct RateChartCard: View {
    let rate: FxRate?
    var isLoading: Bool = false
    var onTap: (() -> Void)? = nil

    private struct Bar: Identifiable {
        let id: Date
        let value: Double
        let isCurrent: Bool
    }

    private var bars: [Bar] {
        guard let history = rate?.history, !history.isEmpty else { return [] }
        let sorted = history.sorted { $0.date < $1.date }
        return sorted.enumerated().map { index, point in
            let inverse = point.rate > 0 ? RateFormatter.double(1 / point.rate) : 0
            return Bar(id: point.date, value: inverse, isCurrent: index == sorted.count - 1)
        }
    }

    var body: some View {
        Group {
            if let onTap, rate != nil {
                Button(action: onTap) {
                    cardContent
                }
                .buttonStyle(.plain)
                .neoSurface(cornerRadius: Theme.cardRadius)
            } else {
                cardContent
                    .neoSurface(cornerRadius: Theme.cardRadius)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("Tasa de cambio"))
        .accessibilityValue(Text(verbatim: rate.map { RateFormatter.headline(rate: $0.rate) } ?? ""))
    }

    private var cardContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Tasa COP→BRL")
                    .font(Theme.font(15, weight: .bold, relativeTo: .subheadline))
                Spacer()
                if onTap != nil && rate != nil {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.secondary)
                }
            }

            if let rate {
                VStack(alignment: .center, spacing: 2) {
                    Text(verbatim: "$ " + RateFormatter.copPerBRL(rate.inverseRate))
                        .font(Theme.font(20, weight: .bold, relativeTo: .title3))
                        .monospacedDigit()
                    Text("por 1 BRL")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)

                chart
                    .frame(height: 64)

                HStack {
                    Text("30 días")
                    Spacer()
                    if let first = rate.history.min(by: { $0.date < $1.date }), let change = RateFormatter.change(from: 1 / first.rate, to: rate.inverseRate) {
                        Text(verbatim: change)
                            .fontWeight(.semibold)
                    }
                }
                .font(.caption2)
                .foregroundStyle(.secondary)
            } else if isLoading {
                ProgressView()
                    .frame(maxWidth: .infinity, minHeight: 110)
            } else {
                VStack(spacing: 6) {
                    Image(systemName: "globe.americas.fill")
                        .font(.title2)
                        .foregroundStyle(Theme.blue.opacity(0.75))
                    Text("Corredor COP")
                        .font(.caption.weight(.semibold))
                    Text("Conversión BRL no activa")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity, minHeight: 110)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 190, alignment: .top)
        .contentShape(.rect(cornerRadius: Theme.cardRadius))
    }

    private var chart: some View {
        let values = bars.map(\.value)
        let minValue = (values.min() ?? 0) * 0.995
        let maxValue = (values.max() ?? 1) * 1.002
        return Chart(bars) { bar in
            BarMark(
                x: .value("Día", bar.id, unit: .day),
                yStart: .value("Mínimo", minValue),
                yEnd: .value("Tasa", bar.value),
                width: .ratio(0.55)
            )
            .foregroundStyle(bar.isCurrent ? AnyShapeStyle(Theme.orange) : AnyShapeStyle(Theme.blue.opacity(0.28)))
            .cornerRadius(3)
        }
        .chartYScale(domain: minValue...maxValue)
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
    }
}

// MARK: - Beneficiarios (acciones rápidas, reutilizable)

struct BeneficiariesQuickCard: View {
    let beneficiaries: [Beneficiary]
    let onSelect: (Beneficiary) -> Void
    let onAdd: () -> Void
    var onSeeAll: (() -> Void)? = nil

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 3)

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Beneficiarios")
                    .font(Theme.font(15, weight: .bold, relativeTo: .subheadline))
                Spacer()
                if let onSeeAll {
                    Button(action: onSeeAll) {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Ver todos los beneficiarios"))
                }
            }

            LazyVGrid(columns: columns, spacing: 10) {
                ForEach(beneficiaries.prefix(5)) { beneficiary in
                    Button {
                        onSelect(beneficiary)
                    } label: {
                        VStack(spacing: 4) {
                            AvatarView(initials: beneficiary.initials, size: 40, seed: beneficiary.id)
                            Text(verbatim: beneficiary.displayName.components(separatedBy: " ").first ?? beneficiary.displayName)
                                .font(.caption2)
                                .lineLimit(1)
                                .foregroundStyle(.primary)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Enviar a \(beneficiary.displayName)"))
                }

                Button(action: onAdd) {
                    VStack(spacing: 4) {
                        Image(systemName: "plus")
                            .font(.headline)
                            .foregroundStyle(.white)
                            .frame(width: 40, height: 40)
                            .background(Theme.inkDeepSolid, in: .circle)
                        Text("Agregar")
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                            .foregroundStyle(.primary)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Agregar beneficiario"))
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 190, alignment: .top)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }
}

// MARK: - Fila de transacción

struct TransactionRow: View {
    let transaction: WalletTransaction
    /// Bolsillo desde el que se mira (una conversión COP→BRL es ingreso en BRL).
    let pocket: Currency
    let hideAmounts: Bool

    @Environment(\.colorScheme) private var colorScheme

    private var isIncomingConversion: Bool {
        transaction.type == .conversion && transaction.conversion?.toCurrency == pocket && transaction.currency != pocket
    }

    private var displayedAmount: Money {
        if isIncomingConversion, let conversion = transaction.conversion {
            return conversion.toAmount
        }
        return transaction.signedAmount
    }

    private var isIncoming: Bool { isIncomingConversion || transaction.direction == .in }
    private var isCancelledStyle: Bool { transaction.status == .failed || transaction.status == .reversed }

    private var iconStyle: (name: String, fg: Color, bg: Color) {
        let blueTint = colorScheme == .dark ? Theme.blueSolid.opacity(0.24) : Theme.blueSolid.opacity(0.10)
        let inkTint = colorScheme == .dark ? Color.white.opacity(0.10) : Theme.inkDeepSolid.opacity(0.06)

        switch transaction.type {
        case .deposit:
            return ("arrow.down.left", Theme.blue, blueTint)
        case .transfer:
            return ("arrow.up.right", Theme.ink, inkTint)
        case .conversion:
            return ("arrow.left.arrow.right", Theme.blue, blueTint)
        case .cardPocket:
            return isIncoming
                ? ("arrow.uturn.backward", Theme.blue, blueTint)
                : ("creditcard", Theme.ink, inkTint)
        case .cardPurchase:
            return ("bag", Theme.ink, inkTint)
        case .savings:
            return isIncoming
                ? ("arrow.down.left", Theme.blue, blueTint)
                : ("lock.rotation", Theme.ink, inkTint)
        case .loan:
            return isIncoming
                ? ("banknote", Theme.blue, blueTint)
                : ("checkmark.seal", Theme.ink, inkTint)
        case .unknown:
            return ("circle.dashed", Color.secondary, inkTint)
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: iconStyle.name)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(iconStyle.fg)
                .frame(width: 40, height: 40)
                .background(iconStyle.bg, in: Circle())

            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: transaction.title)
                    .font(Theme.font(15, weight: .bold, relativeTo: .body))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.86)
                HStack(spacing: 4) {
                    if let subtitle = transaction.subtitle, !subtitle.isEmpty {
                        Text(verbatim: subtitle)
                            .lineLimit(1)
                            .minimumScaleFactor(0.82)
                        Text(verbatim: "·")
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    Text(transaction.createdAt, format: .dateTime.hour().minute())
                        .fixedSize(horizontal: true, vertical: false)
                }
                .font(Theme.font(12.5, weight: .medium, relativeTo: .caption))
                .foregroundStyle(.secondary)
            }

            Spacer(minLength: 6)

            VStack(alignment: .trailing, spacing: 3) {
                Text(verbatim: hideAmounts ? "••••" : displayedAmount.formatted(sign: isIncoming ? .always : .automatic))
                    .font(Theme.font(15, weight: .bold, relativeTo: .body))
                    .monospacedDigit()
                    .foregroundStyle(isCancelledStyle ? Color.secondary : (isIncoming ? Theme.blue : Theme.ink))
                    .strikethrough(isCancelledStyle, color: Color.secondary)
                statusLabel
            }
            .fixedSize(horizontal: true, vertical: false)
            .layoutPriority(1)
        }
        .padding(.vertical, 7)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var statusLabel: some View {
        switch transaction.status {
        case .completed:
            Text(transactionKind)
                .font(Theme.font(11.5, weight: .semibold, relativeTo: .caption2))
                .foregroundStyle(isIncoming ? Theme.blue : .secondary)
        case .pending:
            Text("Pendiente")
                .font(Theme.font(11.5, weight: .semibold, relativeTo: .caption2))
                .foregroundStyle(Theme.orange)
        case .failed:
            Text("Fallido")
                .font(Theme.font(11.5, weight: .semibold, relativeTo: .caption2))
                .foregroundStyle(Theme.negative)
        case .reversed:
            Text("Reversado")
                .font(Theme.font(11.5, weight: .semibold, relativeTo: .caption2))
                .foregroundStyle(Theme.negative)
        case .unknown:
            EmptyView()
        }
    }

    private var transactionKind: LocalizedStringKey {
        switch transaction.type {
        case .deposit: "Recibido"
        case .transfer: "Envío Bre-B"
        case .conversion: "Conversión"
        case .cardPocket: isIncoming ? "Desde tarjeta" : "A tarjeta"
        case .cardPurchase: "Compra tarjeta"
        case .savings: isIncoming ? "Reintegro ahorro" : "Bolsillo de ahorro"
        case .loan: isIncoming ? "Desembolso crédito" : "Pago crédito"
        case .unknown: "Movimiento"
        }
    }
}

// MARK: - Tarjeta de saldo estilo Neo (saldo grande + acciones circulares)

struct NeoBalanceCard: View {
    let wallet: Wallet?
    let currency: Currency
    @Binding var hideAmounts: Bool
    let onSend: () -> Void
    let onReceive: () -> Void
    let onMore: () -> Void

    private var available: Money { wallet?.available ?? .zero(currency) }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .center) {
                Text("Saldo total")
                    .font(Theme.font(14, weight: .semibold, relativeTo: .subheadline))
                    .foregroundStyle(.secondary)
                Spacer()
                NeoDarkPill(text: "\(currency.flag) \(currency.code)")
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: 10) {
                    amountText
                    Button {
                        withAnimation(.snappy) { hideAmounts.toggle() }
                    } label: {
                        Image(systemName: hideAmounts ? "eye.slash" : "eye")
                            .font(.system(size: 17, weight: .medium))
                            .foregroundStyle(.secondary)
                            .contentTransition(.symbolEffect(.replace))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(hideAmounts ? Text("Mostrar saldo") : Text("Ocultar saldo"))
                }
                if let wallet, wallet.heldMinor > 0, !hideAmounts {
                    Text("Retenido: \(wallet.held.formatted())")
                        .font(Theme.font(12, weight: .medium, relativeTo: .caption))
                        .foregroundStyle(.secondary)
                }
            }

            HStack(spacing: 12) {
                NeoRoundAction(title: "Enviar", systemImage: "arrow.up", action: onSend)
                NeoRoundAction(title: "Recibir", systemImage: "arrow.down", action: onReceive)
                NeoRoundAction(title: "Más", systemImage: "plus", action: onMore)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
        .sensoryFeedback(.selection, trigger: hideAmounts)
    }

    @ViewBuilder
    private var amountText: some View {
        if hideAmounts {
            Text(verbatim: available.maskedString)
                .font(Theme.font(40, weight: .extrabold, relativeTo: .largeTitle))
                .tracking(-1.0)
                .foregroundStyle(Theme.ink)
                .accessibilityLabel(Text("Saldo oculto"))
        } else {
            let showFraction = currency.alwaysShowsFraction || available.fractionMagnitude != 0
            let fraction = available.fractionMagnitude
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(verbatim: available.formatted(includeSymbol: true).components(separatedBy: ",").first ?? "")
                    .foregroundStyle(Theme.ink)
                if showFraction {
                    Text(verbatim: "," + (fraction < 10 ? "0\(fraction)" : "\(fraction)"))
                        .foregroundStyle(.secondary)
                }
            }
            .font(Theme.font(40, weight: .extrabold, relativeTo: .largeTitle))
            .tracking(-1.0)
            .monospacedDigit()
            .minimumScaleFactor(0.55)
            .lineLimit(1)
            .contentTransition(.numericText())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: available.formatted()))
        }
    }
}

// MARK: - Envío rápido (avatares de beneficiarios)

struct NeoQuickSendCard: View {
    let beneficiaries: [Beneficiary]
    let onSelect: (Beneficiary) -> Void
    let onAdd: () -> Void
    let onSeeAll: () -> Void

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Envío rápido")
                    .font(Theme.font(17, weight: .extrabold, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                Spacer()
                Button(action: onSeeAll) {
                    HStack(spacing: 5) {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 11, weight: .bold))
                        Text("Buscar")
                            .font(Theme.font(12.5, weight: .bold, relativeTo: .footnote))
                    }
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(
                        colorScheme == .dark ? Color.white.opacity(0.08) : Color(red: 245 / 255, green: 246 / 255, blue: 250 / 255),
                        in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Ver todos los beneficiarios"))
            }

            ScrollView(.horizontal) {
                HStack(spacing: 16) {
                    Button(action: onAdd) {
                        VStack(spacing: 6) {
                            Image(systemName: "plus")
                                .font(.system(size: 18, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 54, height: 54)
                                .background(Theme.inkDeepSolid, in: .circle)
                            Text("Nuevo")
                                .font(Theme.font(12, weight: .medium, relativeTo: .caption))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text("Agregar beneficiario"))

                    ForEach(beneficiaries.prefix(8)) { beneficiary in
                        Button {
                            onSelect(beneficiary)
                        } label: {
                            VStack(spacing: 6) {
                                AvatarView(initials: beneficiary.initials, size: 54, seed: beneficiary.id)
                                Text(verbatim: beneficiary.displayName.components(separatedBy: " ").first ?? beneficiary.displayName)
                                    .font(Theme.font(12, weight: .medium, relativeTo: .caption))
                                    .foregroundStyle(Theme.ink)
                                    .lineLimit(1)
                                    .frame(maxWidth: 62)
                            }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text("Enviar a \(beneficiary.displayName)"))
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollIndicators(.hidden)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoSurface(cornerRadius: Theme.cardRadius)
    }
}

// MARK: - Banner KYC

struct KYCBanner: View {
    let status: KYCStatus
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: status == .pending ? "hourglass" : "person.badge.shield.checkmark.fill")
                    .font(.title2)
                    .foregroundStyle(Theme.blue)
                VStack(alignment: .leading, spacing: 2) {
                    Text(status == .pending ? LocalizedStringKey("Verificación en revisión") : LocalizedStringKey("Verifica tu identidad"))
                        .font(Theme.font(14, weight: .bold, relativeTo: .subheadline))
                        .foregroundStyle(Theme.ink)
                    Text(status == .pending ? LocalizedStringKey("Te avisaremos cuando esté lista.") : LocalizedStringKey("Actívala para enviar, convertir y crear tu llave Bre-B."))
                        .font(Theme.font(12, weight: .regular, relativeTo: .caption))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(.secondary)
            }
            .padding(14)
            .contentShape(.rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
        .neoSurface(cornerRadius: 22)
    }
}
