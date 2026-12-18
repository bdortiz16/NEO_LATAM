import Foundation

/// Formato de tasas de cambio (no son dinero; usan `Decimal`).
enum RateFormatter {
    private static let locale = Locale(identifier: "es_CO")

    /// COP por 1 BRL, ej. `763,36`.
    static func copPerBRL(_ inverseRate: Decimal) -> String {
        inverseRate.formatted(.number.precision(.fractionLength(2)).locale(locale))
    }

    /// BRL por 1 COP, ej. `0,0013003`.
    static func brlPerCOP(_ rate: Decimal) -> String {
        rate.formatted(.number.precision(.fractionLength(4...7)).locale(locale))
    }

    /// Texto tipo web: `1 BRL = $ 763,36` (asume tasa en formato COP → BRL, es decir BRL por 1 COP).
    static func headline(rate: Decimal) -> String {
        guard rate > 0 else { return "—" }
        let copPerUnit = rate < 1 ? (1 / rate) : rate
        return "1 BRL = $ " + copPerBRL(copPerUnit)
    }

    /// Tasa aplicada para cualquier par de conversión en comprobantes (BRL→COP, PEN→COP, COP→BRL, etc.).
    static func headline(conversion conv: ConversionDetail) -> String {
        let rate = conv.rate
        if conv.fromCurrency == .cop, conv.toCurrency == .brl {
            guard rate > 0 else { return "—" }
            let copPer = rate < 1 ? (1 / rate) : rate
            return "1 BRL = $ " + copPerBRL(copPer) + " COP"
        }
        if conv.toCurrency == .cop {
            let copPer: Decimal
            if rate >= 1 {
                copPer = rate
            } else if rate > 0 {
                copPer = 1 / rate
            } else if conv.fromAmountMinor > 0 {
                copPer = Decimal(conv.toAmountMinor) / Decimal(conv.fromAmountMinor)
            } else {
                return "—"
            }
            return "1 \(conv.fromCurrency.code) = $ " + copPerBRL(copPer) + " COP"
        }
        guard rate > 0 else { return "—" }
        return "1 \(conv.fromCurrency.code) = \(copPerBRL(rate)) \(conv.toCurrency.code)"
    }

    /// Para gráficas (solo visualización).
    static func double(_ value: Decimal) -> Double {
        NSDecimalNumber(decimal: value).doubleValue
    }

    /// Variación porcentual entre dos tasas, ej. `+1,2 %`.
    static func change(from old: Decimal, to new: Decimal) -> String? {
        guard old != 0 else { return nil }
        let pct = (new - old) / old * 100
        let formatted = pct.formatted(.number.precision(.fractionLength(1)).sign(strategy: .always()).locale(locale))
        return formatted + " %"
    }
}
