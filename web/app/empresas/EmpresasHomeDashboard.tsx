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

  // Buckets reales para los 3 modos de gráfica (12 intervalos)
  const buckets = useMemo(() => {
    const count = 12;
    const arr = Array.from({ length: count }, (_, i) => ({
      idx: i,
      label: range === "today" ? `${String(i * 2).padStart(2, "0")}h` : `${i + 1}`,
      inMinor: 0,
      outMinor: 0,
      txCount: 0,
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
      const ratio = Number.isFinite(ts) ? Math.max(0, Math.min(0.999, (ts - start) / spanMs)) : 0.9;
      const bIdx = Math.floor(ratio * count);
      const val = Number(p.amountMinor) || 0;
      arr[bIdx].txCount += 1;
      if (p.direction === "out") arr[bIdx].outMinor += val;
      else arr[bIdx].inMinor += val;
    }
    return arr;
  }, [filteredByRange, range, nowTs]);

  const maxBucketVal = useMemo(() => {
    const m = Math.max(...buckets.map((b) => Math.max(b.inMinor, b.outMinor, b.txCount * 100)), 1);
    return m;
  }, [buckets]);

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

      {/* Tarjeta principal de actividad con switcher de 3 modos de gráfica (Puntos / Ondas / Barras) */}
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
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 800, fontSize: 15, color: "#0f172a" }}>Actividad en COP</span>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: "#2554f5", display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 7, height: 7, borderRadius: 99, background: "#2554f5", display: "inline-block" }} />
              ENTRADAS
            </span>
            <span style={{ fontSize: 11.5, fontWeight: 700, color: "#64748b", display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 7, height: 7, borderRadius: 99, background: "#cbd5e1", display: "inline-block" }} />
              SALIDAS
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {/* Switcher 3 modos (Puntos · Ondas · Barras) */}
            <div style={{ display: "inline-flex", background: "#f1f4f9", padding: 3, borderRadius: 12, gap: 2 }}>
              {(
                [
                  ["dots", "Puntos"],
                  ["waves", "Ondas"],
                  ["bars", "Barras"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setChartMode(mode)}
                  style={{
                    border: 0,
                    padding: "5px 11px",
                    borderRadius: 9,
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: "pointer",
                    background: chartMode === mode ? "#ffffff" : "transparent",
                    color: chartMode === mode ? "#2554f5" : "#64748b",
                    boxShadow: chartMode === mode ? "0 1px 4px rgba(15,23,42,0.08)" : "none",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(190px, 240px) minmax(0, 1fr)", gap: 24, alignItems: "end" }}>
          {/* Métrica grande izquierda */}
          <div style={{ display: "grid", gap: 14 }}>
            <div>
              <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: "-0.04em", color: "#0f172a", lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>
                {filteredByRange.length}
              </div>
              <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 6 }}>
                movimientos en {range === "today" ? "las últimas 24h" : range === "7d" ? "los últimos 7 días" : "los últimos 30 días"}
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
                <span style={{ color: "#64748b" }}>Cuentas activas</span>
                <strong>{activeAccountsCount}</strong>
              </div>
            </div>
          </div>

          {/* Gráfica derecha en 3 modos */}
          <div style={{ minHeight: 170, display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
            {chartMode === "dots" ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(12, 1fr)", gap: 8, alignItems: "end", height: 150, paddingBottom: 8 }}>
                {buckets.map((b) => {
                  const dotsCount = Math.max(1, Math.min(8, Math.round((Math.max(b.inMinor, b.outMinor) / maxBucketVal) * 8)));
                  const hasData = b.txCount > 0;
                  return (
                    <div key={b.idx} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5 }}>
                      <div style={{ display: "flex", flexDirection: "column-reverse", gap: 4, minHeight: 118, justifyContent: "flex-start" }}>
                        {Array.from({ length: hasData ? dotsCount : 1 }).map((_, di) => (
                          <span
                            key={di}
                            style={{
                              width: hasData ? 8 : 6,
                              height: hasData ? 8 : 6,
                              borderRadius: 99,
                              background: hasData ? (di === dotsCount - 1 ? "#143086" : "#2554f5") : "#dbe3f0",
                              display: "block",
                            }}
                          />
                        ))}
                      </div>
                      <span style={{ fontSize: 10.5, color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>{b.label}</span>
                    </div>
                  );
                })}
              </div>
            ) : chartMode === "bars" ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(12, 1fr)", gap: 10, alignItems: "end", height: 150, paddingBottom: 8 }}>
                {buckets.map((b) => {
                  const pct = b.txCount > 0 ? Math.max(14, Math.round((Math.max(b.inMinor, b.outMinor) / maxBucketVal) * 100)) : 8;
                  return (
                    <div key={b.idx} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, height: "100%", justifyContent: "flex-end" }}>
                      <div
                        title={`${b.txCount} mov · ${formatCop(b.inMinor)}`}
                        style={{
                          width: "100%",
                          maxWidth: 24,
                          height: `${pct}%`,
                          borderRadius: "7px 7px 3px 3px",
                          background: b.txCount > 0 ? "linear-gradient(180deg, #2554f5 0%, #6385ff 100%)" : "#e8edf5",
                          boxShadow: b.txCount > 0 ? "0 4px 10px rgba(37, 84, 245, 0.22)" : "none",
                        }}
                      />
                      <span style={{ fontSize: 10.5, color: "#94a3b8", fontVariantNumeric: "tabular-nums" }}>{b.label}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <svg viewBox="0 0 600 150" style={{ width: "100%", height: 150, overflow: "visible" }}>
                {[30, 75, 120].map((y) => (
                  <line key={y} x1="0" y1={y} x2="600" y2={y} stroke="#edf1f7" strokeDasharray="4 4" />
                ))}
                <polyline
                  fill="none"
                  stroke="#2554f5"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={buckets
                    .map((b, i) => {
                      const x = (i / (buckets.length - 1)) * 580 + 10;
                      const y = 132 - (b.inMinor / maxBucketVal) * 105;
                      return `${x},${y}`;
                    })
                    .join(" ")}
                />
                <polyline
                  fill="none"
                  stroke="#94a3b8"
                  strokeWidth="2"
                  strokeDasharray="5 5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={buckets
                    .map((b, i) => {
                      const x = (i / (buckets.length - 1)) * 580 + 10;
                      const y = 132 - (b.outMinor / maxBucketVal) * 105;
                      return `${x},${y}`;
                    })
                    .join(" ")}
                />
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
