"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  empresasApi,
  formatCop,
  type BusinessCollectorItem,
  type Overview,
  type Payment,
} from "@/lib/empresas/api";
import s from "./empresas.module.css";

type RangeId = "today" | "7d" | "30d";
type ChartMode = "dots" | "waves" | "bars";
type FlowFilter = "all" | "in" | "out";

export function EmpresasHomeDashboard({
  data,
  payments,
  activeAccountsCount,
  activeCardsCount,
  onOpenKey,
  onOpenSendPicker,
  onGoCollectors,
  onGoBeneficiaries,
  onRefresh,
}: {
  data: Overview;
  payments: Payment[];
  activeAccountsCount: number;
  activeCardsCount: number;
  onOpenKey: () => void;
  onOpenSendPicker: () => void;
  onGoCollectors: () => void;
  onGoBeneficiaries: () => void;
  onRefresh: () => void;
}) {
  const [range, setRange] = useState<RangeId>("7d");
  const [chartMode, setChartMode] = useState<ChartMode>("dots");
  const [flowFilter, setFlowFilter] = useState<FlowFilter>("all");
  const [nowTs] = useState(() => Date.now());
  const [pendingCollectors, setPendingCollectors] = useState<BusinessCollectorItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    try {
      const res = await empresasApi.collectors();
      setPendingCollectors(res.collectors.filter((c) => c.linkStatus === "pending_approval"));
    } catch {
      setPendingCollectors([]);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void loadQueue();
    });
  }, [loadQueue]);

  // Filtrar movimientos según el rango seleccionado (Hoy / 7 días / 30 días)
  const filteredByRange = useMemo(() => {
    const cutoff =
      range === "today"
        ? nowTs - 24 * 3600 * 1000
        : range === "7d"
          ? nowTs - 7 * 24 * 3600 * 1000
          : nowTs - 30 * 24 * 3600 * 1000;
    return payments.filter((p) => {
      const ts = new Date(p.createdAt).getTime();
      return Number.isFinite(ts) ? ts >= cutoff : true;
    });
  }, [payments, range, nowTs]);

  // 24 intervalos (00..23h para Hoy, o 24 tramos para 7d/30d) + marca de posición actual "AHORA"
  const { slots, nowIdx, nowTimeLabel, laneSeries } = useMemo(() => {
    const count = 24;
    const d = new Date(nowTs);
    const currentHour = d.getHours();
    const hh = String(currentHour).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const labelNow = `AHORA ${hh}:${mm}`;
    const idxNow = range === "today" ? Math.max(4, Math.min(20, currentHour)) : 16;

    const arr = Array.from({ length: count }, (_, i) => ({
      idx: i,
      inMinor: 0,
      outMinor: 0,
      txCount: 0,
      flagged: false,
    }));

    const spanMs =
      range === "today"
        ? 24 * 3600 * 1000
        : range === "7d"
          ? 7 * 24 * 3600 * 1000
          : 30 * 24 * 3600 * 1000;
    const start = nowTs - spanMs;

    for (const p of filteredByRange) {
      const ts = new Date(p.createdAt).getTime();
      const ratio = Number.isFinite(ts) ? Math.max(0, Math.min(0.999, (ts - start) / spanMs)) : 0.65;
      const bIdx = Math.min(idxNow, Math.floor(ratio * (idxNow + 1)));
      const val = Number(p.amountMinor) || 0;
      arr[bIdx].txCount += 1;
      if (p.flagged) arr[bIdx].flagged = true;
      if (p.direction === "out") arr[bIdx].outMinor += val;
      else arr[bIdx].inMinor += val;
    }

    const maxVal = Math.max(...arr.map((b) => Math.max(b.inMinor, b.outMinor)), 1);

    // 4 carriles para el modo Ondas (Ridgeline plot)
    const lanes = [
      {
        name: "Recaudo LATAM",
        count: filteredByRange.filter((p) => p.direction !== "out").length,
        points: arr.map((b, i) => (b.inMinor > 0 ? Math.max(0.18, b.inMinor / maxVal) : i <= idxNow ? 0.04 : 0.04)),
      },
      {
        name: "Entradas Bre-B",
        count: filteredByRange.filter((p) => p.direction !== "out").length,
        points: arr.map((b) => (b.inMinor > 0 ? Math.max(0.22, (b.inMinor / maxVal) * 0.92) : 0.03)),
      },
      {
        name: "Envíos Bre-B",
        count: filteredByRange.filter((p) => p.direction === "out").length,
        points: arr.map((b) => (b.outMinor > 0 ? Math.max(0.2, b.outMinor / maxVal) : 0.03)),
      },
      {
        name: "Actividad total",
        count: filteredByRange.length,
        points: arr.map((b) => (b.txCount > 0 ? Math.max(0.2, (b.inMinor + b.outMinor) / (maxVal * 1.4)) : 0.03)),
      },
    ];

    return { slots: arr, nowIdx: idxNow, nowTimeLabel: labelNow, laneSeries: lanes };
  }, [filteredByRange, range, nowTs]);

  const maxSlotVal = useMemo(() => {
    return Math.max(...slots.map((b) => Math.max(b.inMinor + b.outMinor, b.txCount * 100)), 1);
  }, [slots]);

  const totalInMinor = useMemo(
    () => filteredByRange.filter((p) => p.direction !== "out").reduce((acc, p) => acc + Number(p.amountMinor), 0),
    [filteredByRange],
  );
  const totalOutMinor = useMemo(
    () => filteredByRange.filter((p) => p.direction === "out").reduce((acc, p) => acc + Number(p.amountMinor), 0),
    [filteredByRange],
  );

  const visiblePayments = useMemo(() => {
    return filteredByRange
      .filter((p) => {
        if (flowFilter === "in") return p.direction !== "out";
        if (flowFilter === "out") return p.direction === "out";
        return true;
      })
      .slice(0, 8);
  }, [filteredByRange, flowFilter]);

  const handleQuickApprove = async (userId: string) => {
    setBusyId(userId);
    try {
      await empresasApi.approveCollector(userId);
      await loadQueue();
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickBlock = async (userId: string) => {
    setBusyId(userId);
    try {
      await empresasApi.blockCollector(userId, "Rechazado desde cola de aprobaciones");
      await loadQueue();
      onRefresh();
    } finally {
      setBusyId(null);
    }
  };

  const todayLabel = new Intl.DateTimeFormat("es-CO", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  // Helper SVG: convierte serie de puntos en curva Bézier suave
  const buildSmoothPath = (pts: Array<{ x: number; y: number }>) => {
    if (pts.length === 0) return "";
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const cx = ((prev.x + curr.x) / 2).toFixed(1);
      d += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${curr.y.toFixed(1)}, ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
    }
    return d;
  };

  const nowXPercent = ((nowIdx + 0.5) / 24) * 100;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Cabecera estilo editorial (como la referencia, en colores Neo) */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 14 }}>
        <div>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.09em", color: "#64748b", textTransform: "uppercase" }}>
            NEO EMPRESAS / RESUMEN
          </div>
          <h1 style={{ margin: "4px 0 2px", fontSize: 28, fontWeight: 800, letterSpacing: "-0.025em", color: "#0f172a" }}>
            Resumen general
          </h1>
          <div style={{ fontSize: 13, color: "#64748b", textTransform: "capitalize" }}>{todayLabel}</div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {/* Selector Hoy / 7 días / 30 días */}
          <div
            style={{
              display: "inline-flex",
              background: "#e9edf5",
              padding: 4,
              borderRadius: 999,
              gap: 2,
            }}
          >
            {(
              [
                ["today", "Hoy"],
                ["7d", "7 días"],
                ["30d", "30 días"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setRange(id)}
                style={{
                  border: 0,
                  padding: "6px 13px",
                  borderRadius: 999,
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: "pointer",
                  background: range === id ? "#ffffff" : "transparent",
                  color: range === id ? "#0f172a" : "#64748b",
                  boxShadow: range === id ? "0 2px 8px rgba(15,23,42,0.08)" : "none",
                  transition: "all 0.15s ease",
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onOpenKey}
            className={s.btnGhost}
            style={{ borderRadius: 999, padding: "8px 15px", fontSize: 13 }}
          >
            {data.key ? "Ver llave Bre-B" : "Crear llave Bre-B"}
          </button>

          <button
            type="button"
            onClick={onOpenSendPicker}
            style={{
              border: 0,
              borderRadius: 999,
              padding: "9px 18px",
              fontSize: 13.5,
              fontWeight: 700,
              background: "#2554f5",
              color: "#ffffff",
              cursor: "pointer",
              boxShadow: "0 6px 18px rgba(37, 84, 245, 0.28)",
            }}
          >
            + Enviar
          </button>
        </div>
      </div>

      {/* Dos bolsillos independientes: Tarjeta Blanca (Cuenta Bre-B · Mono) y Tarjeta Azul (Recaudo LATAM · Swaps) */}
      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 16 }}>
        <div
          style={{
            background: "#ffffff",
            border: "1px solid #e5e8f0",
            borderRadius: 22,
            padding: 22,
            boxShadow: "0 8px 26px rgba(15, 23, 42, 0.04)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: "#0f172a" }}>Cuenta Bre-B</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: "#2554f5", background: "#eef2ff", padding: "3px 10px", borderRadius: 999 }}>
              Operativa · Mono
            </span>
          </div>
          <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.03em", color: "#0f172a", fontVariantNumeric: "tabular-nums" }}>
            {formatCop(data.balance.availableMinor)}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5, color: "#64748b" }}>
            <span>Llaves Bre-B ({activeAccountsCount}) · Tarjetas ({activeCardsCount})</span>
            {Number(data.balance.heldMinor) > 0 ? <span>Retenido: {formatCop(data.balance.heldMinor)}</span> : null}
          </div>
        </div>

        <div
          style={{
            background: "linear-gradient(135deg, #2554f5 0%, #143086 100%)",
            borderRadius: 22,
            padding: 22,
            color: "#ffffff",
            boxShadow: "0 14px 30px rgba(37, 84, 245, 0.24)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: "#ffffff" }}>Recaudo LATAM</span>
            <span style={{ fontSize: 11, fontWeight: 700, color: "#ffffff", background: "rgba(255,255,255,0.18)", padding: "3px 10px", borderRadius: 999 }}>
              Swaps · Dispersor
            </span>
          </div>
          <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: "-0.03em", color: "#ffffff", fontVariantNumeric: "tabular-nums" }}>
            {formatCop(data.recaudoBalance?.availableMinor ?? "0")}
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5, color: "rgba(255,255,255,0.85)" }}>
            <span>Cobros convertidos automáticamente a COP</span>
            <button
              type="button"
              onClick={onGoCollectors}
              style={{
                border: 0,
                background: "rgba(255,255,255,0.16)",
                color: "#ffffff",
                fontSize: 11.5,
                fontWeight: 700,
                padding: "4px 10px",
                borderRadius: 999,
                cursor: "pointer",
              }}
            >
              Recaudadores →
            </button>
          </div>
        </div>
      </section>

      {/* Tarjeta principal de actividad — réplica exacta de los 3 modos de gráfica en colores Neo */}
      <section
        style={{
          background: "#ffffff",
          border: "1px solid #e5e8f0",
          borderRadius: 24,
          padding: 22,
          boxShadow: "0 10px 30px rgba(15, 23, 42, 0.04)",
          display: "grid",
          gap: 16,
        }}
      >
        {/* Cabecera de la gráfica: leyenda + switcher de 3 iconos + botón punteado */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 800, fontSize: 15, color: "#0f172a" }}>Operaciones</span>
            <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.06em", color: "#0f1d45", display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, background: "#2554f5", display: "inline-block" }} />
              COMPLETADAS
            </span>
            <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.06em", color: "#64748b", display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, border: "1.5px solid #94a3b8", display: "inline-block" }} />
              PROYECTADAS
            </span>
            <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: "0.06em", color: "#e11d48", display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 6, height: 6, borderRadius: 99, background: "#e11d48", display: "inline-block" }} />
              ALERTAS
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {/* Switcher de 3 iconos exacto a la referencia */}
            <div
              style={{
                display: "inline-flex",
                background: "#eef1f6",
                padding: 4,
                borderRadius: 14,
                gap: 3,
              }}
            >
              <button
                type="button"
                title="Matriz de puntos"
                onClick={() => setChartMode("dots")}
                style={{
                  border: 0,
                  width: 34,
                  height: 28,
                  borderRadius: 10,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  background: chartMode === "dots" ? "#ffffff" : "transparent",
                  color: chartMode === "dots" ? "#2554f5" : "#64748b",
                  boxShadow: chartMode === "dots" ? "0 2px 6px rgba(15,23,42,0.10)" : "none",
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <circle cx="3" cy="12" r="1.4" />
                  <circle cx="7" cy="12" r="1.4" />
                  <circle cx="7" cy="8.5" r="1.4" />
                  <circle cx="11" cy="12" r="1.4" />
                  <circle cx="11" cy="8.5" r="1.4" />
                  <circle cx="11" cy="5" r="1.4" />
                </svg>
              </button>
              <button
                type="button"
                title="Ondas por canal"
                onClick={() => setChartMode("waves")}
                style={{
                  border: 0,
                  width: 34,
                  height: 28,
                  borderRadius: 10,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  background: chartMode === "waves" ? "#ffffff" : "transparent",
                  color: chartMode === "waves" ? "#2554f5" : "#64748b",
                  boxShadow: chartMode === "waves" ? "0 2px 6px rgba(15,23,42,0.10)" : "none",
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                  <path d="M2 5.5c2 0 2-2 4-2s2 2 4 2 2-2 4-2" />
                  <path d="M2 9c2 0 2-2 4-2s2 2 4 2 2-2 4-2" />
                  <path d="M2 12.5c2 0 2-2 4-2s2 2 4 2 2-2 4-2" />
                </svg>
              </button>
              <button
                type="button"
                title="Barras isométricas 3D"
                onClick={() => setChartMode("bars")}
                style={{
                  border: 0,
                  width: 34,
                  height: 28,
                  borderRadius: 10,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer",
                  background: chartMode === "bars" ? "#ffffff" : "transparent",
                  color: chartMode === "bars" ? "#2554f5" : "#64748b",
                  boxShadow: chartMode === "bars" ? "0 2px 6px rgba(15,23,42,0.10)" : "none",
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <rect x="2.5" y="9" width="2.6" height="4.5" rx="0.6" />
                  <rect x="6.7" y="4" width="2.6" height="9.5" rx="0.6" />
                  <rect x="10.9" y="6.8" width="2.6" height="6.7" rx="0.6" />
                </svg>
              </button>
            </div>

            <button
              type="button"
              onClick={onGoCollectors}
              style={{
                border: "1px dashed #cbd5e1",
                background: "#ffffff",
                color: "#334155",
                borderRadius: 999,
                padding: "6px 12px",
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Ver detalle →
            </button>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(180px, 220px) minmax(0, 1fr)", gap: 22, alignItems: "end" }}>
          {/* Métrica grande izquierda */}
          <div style={{ display: "grid", gap: 14 }}>
            <div>
              <div style={{ fontSize: 46, fontWeight: 800, letterSpacing: "-0.04em", color: "#0f172a", lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>
                {filteredByRange.length}
              </div>
              <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 6 }}>
                operaciones en {range === "today" ? "las últimas 24h" : range === "7d" ? "los últimos 7 días" : "los últimos 30 días"}
              </div>
            </div>

            <div style={{ borderTop: "1px solid #eef1f6", paddingTop: 12, display: "grid", gap: 8, fontSize: 12.5 }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748b" }}>Recibido</span>
                <strong style={{ color: "#0f7a3d", fontVariantNumeric: "tabular-nums" }}>{formatCop(totalInMinor)}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748b" }}>Enviado</span>
                <strong style={{ color: "#0f172a", fontVariantNumeric: "tabular-nums" }}>{formatCop(totalOutMinor)}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748b" }}>Cuentas Bre-B</span>
                <strong>{activeAccountsCount}</strong>
              </div>
            </div>
          </div>

          {/* Lienzo de la gráfica con indicador AHORA HH:MM y 3 modos SVG de precisión */}
          <div style={{ position: "relative", minHeight: 208, paddingTop: 28 }}>
            {/* Píldora flotante "● AHORA HH:MM" */}
            <div
              style={{
                position: "absolute",
                top: 0,
                left: `min(calc(${nowXPercent}% + 6px), calc(100% - 108px))`,
                background: "#0f1d45",
                color: "#ffffff",
                borderRadius: 999,
                padding: "3px 10px",
                fontSize: 10.5,
                fontWeight: 800,
                letterSpacing: "0.06em",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                zIndex: 3,
                boxShadow: "0 4px 12px rgba(15, 29, 69, 0.22)",
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 99, background: "#4ade80", boxShadow: "0 0 6px #4ade80" }} />
              {nowTimeLabel}
            </div>

            {chartMode === "dots" ? (
              <svg viewBox="0 0 680 176" style={{ width: "100%", height: 176, display: "block" }}>
                {/* Línea vertical AHORA */}
                <line
                  x1={(nowIdx + 0.5) * (680 / 24)}
                  y1={4}
                  x2={(nowIdx + 0.5) * (680 / 24)}
                  y2={152}
                  stroke="#0f1d45"
                  strokeWidth="1.2"
                  strokeDasharray="3 3"
                />
                <circle cx={(nowIdx + 0.5) * (680 / 24)} cy={152} r="3.5" fill="#ffffff" stroke="#4ade80" strokeWidth="2" />

                {slots.map((b, i) => {
                  const colW = 680 / 24;
                  const cx = i * colW + colW / 2;
                  const isFuture = i > nowIdx;
                  const total = b.inMinor + b.outMinor;
                  const dots = isFuture
                    ? (i % 5 === 0 ? 3 : i % 3 === 0 ? 2 : 1)
                    : total > 0
                      ? Math.max(2, Math.min(10, Math.round((total / maxSlotVal) * 10)))
                      : 1;

                  return (
                    <g key={i}>
                      {Array.from({ length: dots }).map((_, di) => {
                        const cy = 144 - di * 13;
                        const isTopPeak = !isFuture && b.flagged && di === dots - 1;
                        return (
                          <circle
                            key={di}
                            cx={cx}
                            cy={cy}
                            r={isFuture ? 3.2 : total > 0 ? 4.2 : 2.6}
                            fill={isFuture ? "none" : isTopPeak ? "#e11d48" : total > 0 ? (di === dots - 1 ? "#143086" : "#2554f5") : "#cbd5e1"}
                            stroke={isFuture ? "#cbd5e1" : "none"}
                            strokeWidth={isFuture ? 1.2 : 0}
                          />
                        );
                      })}
                      {i % 3 === 0 ? (
                        <text x={cx} y={170} textAnchor="middle" fontSize="10" fill="#94a3b8" fontFamily="monospace">
                          {String(i).padStart(2, "0")}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </svg>
            ) : chartMode === "waves" ? (
              <svg viewBox="0 0 680 176" style={{ width: "100%", height: 176, display: "block" }}>
                {/* 4 carriles horizontales apilados (Ridgeline plot) */}
                {laneSeries.map((lane, lIdx) => {
                  const baseY = 38 + lIdx * 36;
                  const startX = 96;
                  const plotW = 576;
                  const pastPts = lane.points.slice(0, nowIdx + 1).map((v, i) => ({
                    x: startX + (i / 23) * plotW,
                    y: baseY - v * 28,
                  }));
                  const futurePts = lane.points.slice(nowIdx).map((v, i) => ({
                    x: startX + ((nowIdx + i) / 23) * plotW,
                    y: baseY - v * 18,
                  }));
                  return (
                    <g key={lane.name}>
                      <text x="0" y={baseY - 4} fontSize="10.5" fontWeight="700" fill="#475569">
                        {lane.name}
                      </text>
                      <text x="0" y={baseY + 7} fontSize="9" fill="#94a3b8">
                        {lane.count} MOV
                      </text>
                      <line x1={startX} y1={baseY} x2={672} y2={baseY} stroke="#eef1f6" strokeWidth="1" />
                      <path
                        d={buildSmoothPath(pastPts)}
                        fill="none"
                        stroke={lIdx === 0 ? "#2554f5" : "#143086"}
                        strokeWidth={lIdx === 0 ? 2 : 1.5}
                        strokeLinecap="round"
                      />
                      <path
                        d={buildSmoothPath(futurePts)}
                        fill="none"
                        stroke="#cbd5e1"
                        strokeWidth="1.2"
                        strokeDasharray="3 3"
                      />
                    </g>
                  );
                })}

                {/* Línea vertical AHORA */}
                <line
                  x1={96 + (nowIdx / 23) * 576}
                  y1={4}
                  x2={96 + (nowIdx / 23) * 576}
                  y2={154}
                  stroke="#0f1d45"
                  strokeWidth="1.4"
                />
                <circle cx={96 + (nowIdx / 23) * 576} cy={154} r="3.5" fill="#ffffff" stroke="#4ade80" strokeWidth="2" />

                {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
                  <text key={h} x={96 + (h / 23) * 576} y={170} textAnchor="middle" fontSize="10" fill="#94a3b8" fontFamily="monospace">
                    {String(h).padStart(2, "0")}
                  </text>
                ))}
              </svg>
            ) : (
              /* Modo 3: Barras isométricas 3D en SVG (idénticas a la foto 2, en colores Neo) */
              <svg viewBox="0 0 680 176" style={{ width: "100%", height: 176, display: "block" }}>
                <line
                  x1={(nowIdx + 0.5) * (680 / 24)}
                  y1={4}
                  x2={(nowIdx + 0.5) * (680 / 24)}
                  y2={152}
                  stroke="#0f1d45"
                  strokeWidth="1.2"
                  strokeDasharray="3 3"
                />

                {slots.map((b, i) => {
                  const colW = 680 / 24;
                  const x = i * colW + 5;
                  const w = 13;
                  const dx = 6;
                  const dy = 5;
                  const isFuture = i > nowIdx;
                  const total = b.inMinor + b.outMinor;
                  const h = isFuture
                    ? (i % 5 === 0 ? 34 : i % 3 === 0 ? 18 : 8)
                    : total > 0
                      ? Math.max(16, Math.round((total / maxSlotVal) * 124))
                      : 8;
                  const y = 148 - h;
                  const topColor = b.flagged ? "#e11d48" : total > 0 ? "#2554f5" : "#e2e8f0";

                  return (
                    <g key={i}>
                      {isFuture ? (
                        <>
                          <rect x={x} y={y} width={w} height={h} fill="none" stroke="#cbd5e1" strokeWidth="0.9" strokeDasharray="2 2" />
                          <polygon
                            points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`}
                            fill="none"
                            stroke="#cbd5e1"
                            strokeWidth="0.9"
                            strokeDasharray="2 2"
                          />
                          <polygon
                            points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${148 - dy} ${x + w},148`}
                            fill="none"
                            stroke="#cbd5e1"
                            strokeWidth="0.9"
                            strokeDasharray="2 2"
                          />
                        </>
                      ) : (
                        <>
                          {/* Cara frontal blanca/azul suave */}
                          <rect x={x} y={y} width={w} height={h} fill={total > 0 ? "#f8faff" : "#f1f5f9"} stroke="#cbd5e1" strokeWidth="0.9" />
                          {/* Cara lateral derecha sombreada */}
                          <polygon
                            points={`${x + w},${y} ${x + w + dx},${y - dy} ${x + w + dx},${148 - dy} ${x + w},148`}
                            fill={total > 0 ? "#dbe6ff" : "#e2e8f0"}
                            stroke="#cbd5e1"
                            strokeWidth="0.8"
                          />
                          {/* Tapa superior en azul Neo (o coral si alerta) */}
                          <polygon
                            points={`${x},${y} ${x + dx},${y - dy} ${x + w + dx},${y - dy} ${x + w},${y}`}
                            fill={topColor}
                            stroke={total > 0 ? "#1d4ed8" : "#cbd5e1"}
                            strokeWidth="0.7"
                          />
                        </>
                      )}

                      {i % 3 === 0 ? (
                        <text x={x + w / 2} y={170} textAnchor="middle" fontSize="10" fill="#94a3b8" fontFamily="monospace">
                          {String(i).padStart(2, "0")}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </div>
      </section>

      {/* Fila inferior 2 columnas: Movimientos recientes (izquierda) + Requiere tu atención (derecha) */}
      <section style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.35fr) minmax(290px, 0.9fr)", gap: 18, alignItems: "start" }}>
        {/* Columna izquierda: Movimientos */}
        <div
          style={{
            background: "#ffffff",
            border: "1px solid #e5e8f0",
            borderRadius: 24,
            padding: 20,
            boxShadow: "0 8px 26px rgba(15, 23, 42, 0.04)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
            <div style={{ fontWeight: 800, fontSize: 15.5, color: "#0f172a" }}>Movimientos recientes</div>
            <div style={{ display: "inline-flex", background: "#f1f4f9", padding: 3, borderRadius: 999, gap: 2 }}>
              {(
                [
                  ["all", "Todos"],
                  ["in", "Entradas"],
                  ["out", "Salidas"],
                ] as const
              ).map(([fid, label]) => (
                <button
                  key={fid}
                  type="button"
                  onClick={() => setFlowFilter(fid)}
                  style={{
                    border: 0,
                    padding: "4px 10px",
                    borderRadius: 999,
                    fontSize: 11.5,
                    fontWeight: 700,
                    cursor: "pointer",
                    background: flowFilter === fid ? "#ffffff" : "transparent",
                    color: flowFilter === fid ? "#0f172a" : "#64748b",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {visiblePayments.length === 0 ? (
            <div className={s.muted} style={{ padding: "24px 0", textAlign: "center" }}>
              Sin movimientos en este periodo.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {visiblePayments.map((p) => {
                const isOut = p.direction === "out";
                return (
                  <div
                    key={p.id}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      padding: "11px 14px",
                      borderRadius: 14,
                      background: "#f8fafc",
                      border: "1px solid #eef1f6",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                      <span
                        style={{
                          width: 34,
                          height: 34,
                          borderRadius: 10,
                          background: isOut ? "#fff1f2" : "#eef2ff",
                          color: isOut ? "#e11d48" : "#2554f5",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontWeight: 800,
                          fontSize: 14,
                          flexShrink: 0,
                        }}
                      >
                        {isOut ? "↗" : "↙"}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {p.payerName}
                        </div>
                        {p.payerDocument || p.endToEndId ? (
                          <div style={{ fontSize: 11.5, color: "#475569", fontFamily: "monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {[p.payerDocument ? `Doc: ${p.payerDocument}` : null, p.endToEndId ? `ID: ${p.endToEndId}` : null].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}
                        <div style={{ fontSize: 12, color: "#64748b" }}>
                          {p.subtitle ? `${p.subtitle} · ` : ""}
                          {new Date(p.createdAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}
                        </div>
                      </div>
                    </div>
                    <div style={{ textAlign: "right", flexShrink: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 14, color: isOut ? "#e11d48" : "#0f7a3d", fontVariantNumeric: "tabular-nums" }}>
                        {isOut ? "−" : "+"}
                        {formatCop(p.amountMinor)}
                      </div>
                      <span
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: "#0f7a3d",
                          background: "#ecfdf5",
                          padding: "2px 7px",
                          borderRadius: 999,
                        }}
                      >
                        Completado
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Columna derecha: Cola "Requiere tu atención" (estilo tarjeta resaltada de la foto 5) */}
        <div
          style={{
            background: "#ffffff",
            border: "1px solid #e5e8f0",
            borderRadius: 24,
            padding: 20,
            boxShadow: "0 8px 26px rgba(15, 23, 42, 0.04)",
            display: "grid",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontWeight: 800, fontSize: 15.5, color: "#0f172a" }}>Requiere tu atención</span>
              <span
                style={{
                  minWidth: 22,
                  height: 22,
                  padding: "0 7px",
                  borderRadius: 999,
                  background: pendingCollectors.length > 0 ? "#2554f5" : "#ecfdf5",
                  color: pendingCollectors.length > 0 ? "#ffffff" : "#0f7a3d",
                  fontSize: 11.5,
                  fontWeight: 800,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {pendingCollectors.length}
              </span>
            </div>
            <button
              type="button"
              onClick={onGoCollectors}
              style={{ border: 0, background: "transparent", color: "#64748b", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
            >
              Ver cola →
            </button>
          </div>

          {pendingCollectors.length === 0 ? (
            <div
              style={{
                padding: 16,
                borderRadius: 16,
                background: "#f8fafc",
                border: "1px dashed #cbd5e1",
                display: "grid",
                gap: 10,
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>Todo al día ✓</div>
              <div style={{ fontSize: 12.5, color: "#64748b" }}>
                No tienes recaudadores pendientes de aprobación en este momento.
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
                <button type="button" className={s.btnGhost} style={{ fontSize: 12, padding: "7px 12px" }} onClick={onGoBeneficiaries}>
                  + Inscribir beneficiario
                </button>
                <button type="button" className={s.btnGhost} style={{ fontSize: 12, padding: "7px 12px" }} onClick={onOpenKey}>
                  Ver llave Bre-B
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {pendingCollectors.slice(0, 3).map((col, idx) => (
                <div
                  key={col.userId}
                  style={{
                    padding: 15,
                    borderRadius: 16,
                    background: idx === 0 ? "#ffffff" : "#f8fafc",
                    border: idx === 0 ? "2px solid #2554f5" : "1px solid #e2e8f0",
                    boxShadow: idx === 0 ? "0 8px 20px rgba(37, 84, 245, 0.14)" : "none",
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#64748b" }}>
                    <span style={{ fontWeight: 700 }}>SOLICITUD · {col.country}</span>
                    <span>KYC: {col.kycStatus}</span>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 14, color: "#0f172a" }}>
                    {col.firstName} {col.lastName}
                  </div>
                  <div style={{ fontSize: 12, color: "#64748b" }}>{col.email}</div>
                  <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                    <button
                      type="button"
                      disabled={busyId === col.userId}
                      onClick={() => void handleQuickApprove(col.userId)}
                      style={{
                        border: 0,
                        borderRadius: 999,
                        padding: "7px 16px",
                        fontSize: 12.5,
                        fontWeight: 700,
                        background: "#2554f5",
                        color: "#ffffff",
                        cursor: "pointer",
                      }}
                    >
                      {busyId === col.userId ? "Aprobando…" : "Aprobar"}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === col.userId}
                      onClick={() => void handleQuickBlock(col.userId)}
                      style={{
                        border: "1px solid #e2e8f0",
                        borderRadius: 999,
                        padding: "7px 14px",
                        fontSize: 12.5,
                        fontWeight: 700,
                        background: "#ffffff",
                        color: "#475569",
                        cursor: "pointer",
                      }}
                    >
                      Rechazar
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
