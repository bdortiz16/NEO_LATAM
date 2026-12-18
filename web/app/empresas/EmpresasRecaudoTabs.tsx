"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  empresasApi,
  formatCop,
  type BusinessCollectionItem,
  type BusinessCollectorItem,
  type BusinessDispersionsPayload,
} from "@/lib/empresas/api";
import s from "./empresas.module.css";

function flag(code: string) {
  if (code === "BR") return "🇧🇷";
  if (code === "PE") return "🇵🇪";
  if (code === "CL") return "🇨🇱";
  if (code === "MX") return "🇲🇽";
  return "🇨🇴";
}

function countryName(code: string) {
  if (code === "BR") return "Brasil";
  if (code === "PE") return "Perú";
  if (code === "CL") return "Chile";
  if (code === "MX") return "México";
  return "Colombia";
}

function countryRail(code: string) {
  if (code === "BR") return "PIX · Foxbit";
  if (code === "PE") return "Yape / Plin · Culqi";
  if (code === "CL") return "Chile";
  if (code === "MX") return "SPEI · México";
  return "Bre-B";
}

function formatOrig(minor: number, currency: string) {
  const sym = currency === "BRL" ? "R$" : currency === "PEN" ? "S/" : currency;
  return `${sym} ${(minor / 100).toFixed(2)}`;
}

function shortCollectorId(userId: string) {
  const tail = userId.replace(/[^a-zA-Z0-9]/g, "").slice(-5).toUpperCase();
  return `#REC-${tail || "00001"}`;
}

function initialsOf(firstName: string, lastName: string) {
  const a = (firstName.trim()[0] ?? "").toUpperCase();
  const b = (lastName.trim()[0] ?? "").toUpperCase();
  return `${a}${b}` || "RC";
}

function formatShortDate(iso?: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("es-CO", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function CollectorAvatar({
  photoUrl,
  firstName,
  lastName,
  size = 38,
  ring = false,
}: {
  photoUrl?: string | null;
  firstName: string;
  lastName: string;
  size?: number;
  ring?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const showImg = Boolean(photoUrl && !imgFailed);
  return (
    <div
      style={{
        width: size,
        height: size,
        minWidth: size,
        borderRadius: "50%",
        overflow: "hidden",
        background: showImg ? "#f1f5f9" : "linear-gradient(135deg, #0033A0 0%, #001C55 100%)",
        color: "#ffffff",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: Math.max(11, Math.round(size * 0.34)),
        fontWeight: 700,
        letterSpacing: "0.02em",
        border: ring ? "2px solid #ffffff" : "1px solid rgba(15, 23, 42, 0.08)",
        boxShadow: ring ? "0 2px 6px rgba(15, 23, 42, 0.14)" : "none",
      }}
      title={showImg ? `${firstName} ${lastName} · Foto verificada por Sumsub` : `${firstName} ${lastName}`}
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={photoUrl!}
          alt={`${firstName} ${lastName}`}
          onError={() => setImgFailed(true)}
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />
      ) : (
        initialsOf(firstName, lastName)
      )}
    </div>
  );
}

function statusPillStyle(linkStatus: string): { label: string; bg: string; fg: string } {
  if (linkStatus === "approved") {
    return { label: "Activo", bg: "#DCFCE7", fg: "#166534" };
  }
  if (linkStatus === "blocked") {
    return { label: "Bloqueado", bg: "#FEE2E2", fg: "#B91C1C" };
  }
  return { label: "Pendiente", bg: "#E0E7FF", fg: "#0033A0" };
}

function kycPillStyle(kycStatus: string): { label: string; bg: string; fg: string } {
  if (kycStatus === "approved") {
    return { label: "KYC Sumsub · Verificado", bg: "#ECFDF5", fg: "#047857" };
  }
  if (kycStatus === "rejected") {
    return { label: "KYC Rechazado", bg: "#FEF2F2", fg: "#B91C1C" };
  }
  if (kycStatus === "pending") {
    return { label: "KYC en revisión", bg: "#FEF3C7", fg: "#B45309" };
  }
  return { label: "KYC sin iniciar", bg: "#F1F5F9", fg: "#475569" };
}

/** Bloque gris animado (shimmer) para los estados de carga. */
function Sk({
  w = "100%",
  h = 14,
  r = 8,
  style,
}: {
  w?: number | string;
  h?: number;
  r?: number | string;
  style?: React.CSSProperties;
}) {
  return <div className={s.skel} style={{ width: w, height: h, borderRadius: r, flexShrink: 0, ...style }} />;
}

const skelCard: React.CSSProperties = {
  background: "#ffffff",
  border: "1px solid #e8edf5",
  borderRadius: 18,
  padding: 16,
};

/** Esqueleto de la pantalla Recaudadores mientras llegan los datos del servidor. */
function RecaudadoresSkeleton() {
  return (
    <div aria-busy="true" aria-label="Cargando recaudadores" style={{ display: "grid", gap: 18 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 14 }}>
        <div style={{ display: "grid", gap: 10 }}>
          <Sk w={210} h={30} r={10} />
          <Sk w={340} h={14} />
        </div>
        <div style={{ display: "flex", gap: 10 }}>
          <Sk w={104} h={38} r={12} />
          <Sk w={176} h={40} r={14} />
        </div>
      </div>

      <div style={{ display: "flex", gap: 22, borderBottom: "1px solid #e8edf5", paddingBottom: 12 }}>
        {[64, 78, 92, 96].map((w, i) => (
          <Sk key={i} w={w} h={16} />
        ))}
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Sk w={300} h={42} r={12} />
        <Sk w={130} h={42} r={12} />
        <Sk w={130} h={42} r={12} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(260px, 380px)", gap: 18, alignItems: "start" }}>
        <div style={{ ...skelCard, display: "grid", gap: 4 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 14,
                padding: "12px 6px",
                borderTop: i === 0 ? "none" : "1px solid #f1f4f9",
              }}
            >
              <Sk w={44} h={14} />
              <Sk w={38} h={38} r="50%" />
              <div style={{ display: "grid", gap: 7, flex: 1 }}>
                <Sk w="46%" h={13} />
                <Sk w="64%" h={11} />
              </div>
              <Sk w={56} h={13} />
              <Sk w={70} h={13} />
              <Sk w={64} h={24} r={999} />
            </div>
          ))}
        </div>

        <div style={{ ...skelCard, display: "grid", gap: 14 }}>
          <Sk w="40%" h={18} />
          <Sk w="55%" h={12} />
          <div style={{ display: "flex", gap: 8 }}>
            <Sk w={64} h={26} r={999} />
            <Sk w={96} h={26} r={999} />
          </div>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <Sk w="52%" h={13} />
              <Sk w="24%" h={12} />
            </div>
          ))}
          <Sk w="100%" h={44} r={14} />
        </div>
      </div>
    </div>
  );
}

export function RecaudadoresPanel({ onChanged }: { onChanged: () => void }) {
  const [companyCode, setCompanyCode] = useState<string>("");
  const [collectors, setCollectors] = useState<BusinessCollectorItem[]>([]);
  const [collections, setCollections] = useState<BusinessCollectionItem[]>([]);
  const [totalCopMinor, setTotalCopMinor] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);

  const [statusTab, setStatusTab] = useState<"all" | "approved" | "pending" | "blocked">("all");
  const [countryFilter, setCountryFilter] = useState("all");
  const [kycFilter, setKycFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [photoUrls, setPhotoUrls] = useState<Record<string, string | null>>({});
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Edición rápida de límites en el panel derecho
  const [editingLimits, setEditingLimits] = useState(false);
  const [limitPerColInput, setLimitPerColInput] = useState("");
  const [limitDailyInput, setLimitDailyInput] = useState("");

  const load = useCallback(async () => {
    try {
      const [cc, cols, hist] = await Promise.all([
        empresasApi.companyCode(),
        empresasApi.collectors(),
        empresasApi.collections(),
      ]);
      setCompanyCode(cc.companyCode);
      setCollectors(cols.collectors);
      setCollections(hist.collections);
      setTotalCopMinor(hist.totalCopMinor);
      setPendingCount(hist.pendingSettlementCount);
      setSelectedId((prev) => {
        if (prev && cols.collectors.some((c) => c.userId === prev)) return prev;
        return cols.collectors[0]?.userId ?? null;
      });
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error cargando recaudadores");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  // Carga autenticada de fotos selfie / prueba de vida desde Sumsub
  useEffect(() => {
    let cancelled = false;
    const toFetch = collectors.filter((c) => !(c.userId in photoUrls));
    if (toFetch.length === 0) return;

    void (async () => {
      const entries = await Promise.all(
        toFetch.map(async (c) => {
          const url = await empresasApi.collectorPhotoBlobUrl(c.userId);
          return [c.userId, url] as const;
        }),
      );
      if (cancelled) {
        for (const [, url] of entries) {
          if (url) URL.revokeObjectURL(url);
        }
        return;
      }
      setPhotoUrls((prev) => {
        const next = { ...prev };
        for (const [id, url] of entries) next[id] = url;
        return next;
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [collectors, photoUrls]);

  // Estadísticas por recaudador
  const statsByCollector = useMemo(() => {
    const map = new Map<string, { count: number; copMinor: number; items: BusinessCollectionItem[] }>();
    for (const col of collections) {
      const key = col.collectorUserId || col.collectorName;
      const cur = map.get(key) ?? { count: 0, copMinor: 0, items: [] };
      cur.count += 1;
      if (col.status === "paid") cur.copMinor += col.copAmountMinor;
      cur.items.push(col);
      map.set(key, cur);
    }
    return map;
  }, [collections]);

  const getCollectorStats = useCallback(
    (c: BusinessCollectorItem) => {
      const byId = statsByCollector.get(c.userId);
      if (byId) return byId;
      const fullName = `${c.firstName} ${c.lastName}`.trim();
      return statsByCollector.get(fullName) ?? { count: 0, copMinor: 0, items: [] };
    },
    [statsByCollector],
  );

  const counts = useMemo(() => {
    let approved = 0;
    let pending = 0;
    let blocked = 0;
    for (const c of collectors) {
      if (c.linkStatus === "approved") approved += 1;
      else if (c.linkStatus === "blocked") blocked += 1;
      else pending += 1;
    }
    return { all: collectors.length, approved, pending, blocked };
  }, [collectors]);

  const uniqueCountries = useMemo(() => {
    const set = new Set(collectors.map((c) => c.country));
    return set.size;
  }, [collectors]);

  const filteredCollectors = useMemo(() => {
    const q = query.trim().toLowerCase();
    return collectors.filter((c) => {
      if (statusTab === "approved" && c.linkStatus !== "approved") return false;
      if (statusTab === "blocked" && c.linkStatus !== "blocked") return false;
      if (statusTab === "pending" && (c.linkStatus === "approved" || c.linkStatus === "blocked")) return false;
      if (countryFilter !== "all" && c.country !== countryFilter) return false;
      if (kycFilter !== "all" && c.kycStatus !== kycFilter) return false;
      if (q) {
        const hay = `${c.firstName} ${c.lastName} ${c.email} ${c.companyLegalName ?? ""} ${shortCollectorId(c.userId)} ${countryName(c.country)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [collectors, statusTab, countryFilter, kycFilter, query]);

  const selected = useMemo(
    () => collectors.find((c) => c.userId === selectedId) ?? null,
    [collectors, selectedId],
  );

  const selectedStats = selected ? getCollectorStats(selected) : { count: 0, copMinor: 0, items: [] };

  const openLimitsEditor = (c: BusinessCollectorItem) => {
    setLimitPerColInput(c.limitPerCollectionMinor != null ? String(Math.round(c.limitPerCollectionMinor / 100)) : "");
    setLimitDailyInput(c.limitDailyMinor != null ? String(Math.round(c.limitDailyMinor / 100)) : "");
    setEditingLimits(true);
  };

  const saveLimits = async (c: BusinessCollectorItem) => {
    setBusyId(c.userId);
    try {
      const perColNum = limitPerColInput.trim() ? Math.round(Number(limitPerColInput.replace(/\D/g, "")) * 100) : null;
      const dailyNum = limitDailyInput.trim() ? Math.round(Number(limitDailyInput.replace(/\D/g, "")) * 100) : null;
      await empresasApi.updateCollectorLimits(c.userId, {
        limitPerCollectionMinor: perColNum && perColNum > 0 ? perColNum : null,
        limitDailyMinor: dailyNum && dailyNum > 0 ? dailyNum : null,
      });
      setEditingLimits(false);
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudieron actualizar los límites");
    } finally {
      setBusyId(null);
    }
  };

  const approve = async (c: BusinessCollectorItem) => {
    setBusyId(c.userId);
    try {
      await empresasApi.approveCollector(c.userId);
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error aprobando recaudador");
    } finally {
      setBusyId(null);
    }
  };

  const block = async (c: BusinessCollectorItem) => {
    const reason = prompt(`Motivo del bloqueo para ${c.firstName} ${c.lastName} (opcional):`) ?? undefined;
    setBusyId(c.userId);
    try {
      await empresasApi.blockCollector(c.userId, reason);
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error bloqueando recaudador");
    } finally {
      setBusyId(null);
    }
  };

  const retryCol = async (id: string) => {
    setBusyId(id);
    try {
      await empresasApi.retryCollection(id);
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error reintentando liquidación");
    } finally {
      setBusyId(null);
    }
  };

  const downloadCsv = () => {
    const header = "id,fecha,recaudador,pais,moneda_origen,monto_origen,tasa,monto_cop,estado,proveedor,pagador,documento_pagador,banco_ispb,end_to_end_id,transaction_hash,referencia";
    const rows = collections.map((c) =>
      [
        c.id,
        c.createdAt,
        `"${c.collectorName.replace(/"/g, '""')}"`,
        c.country,
        c.originalCurrency,
        (c.originalAmountMinor / 100).toFixed(2),
        c.appliedRate.toFixed(4),
        (c.copAmountMinor / 100).toFixed(2),
        c.status,
        c.provider,
        `"${(c.payerName ?? "").replace(/"/g, '""')}"`,
        c.payerDocument ?? "",
        c.payerBankIspb ?? "",
        c.endToEndId ?? "",
        c.transactionHash ?? "",
        c.endToEndId ?? c.depositSn ?? "",
      ].join(","),
    );
    const blob = new Blob([[header, ...rows].join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `neo-empresas-recaudos-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <RecaudadoresSkeleton />;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {err ? <div className={s.errBox}>{err}</div> : null}

      {/* Header superior estilo limpio Neo */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 28, fontWeight: 800, color: "#0f172a", letterSpacing: "-0.025em" }}>
            Recaudadores
          </h2>
          <p style={{ margin: "4px 0 0", fontSize: 14, color: "#64748b" }}>
            {collectors.length} recaudadores vinculados en {uniqueCountries || 0} {uniqueCountries === 1 ? "país" : "países"} ·{" "}
            <strong style={{ color: "#0033A0" }}>{formatCop(totalCopMinor)}</strong> acreditados en COP
            {pendingCount > 0 ? (
              <span style={{ color: "#d97706", fontWeight: 600 }}> · {pendingCount} pend. liquidación</span>
            ) : null}
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {/* Pila de fotos Sumsub de recaudadores activos */}
          {collectors.length > 0 ? (
            <div style={{ display: "flex", alignItems: "center", marginRight: 4 }}>
              {collectors.slice(0, 3).map((c, idx) => (
                <div key={c.userId} style={{ marginLeft: idx === 0 ? 0 : -10, zIndex: 3 - idx }}>
                  <CollectorAvatar photoUrl={photoUrls[c.userId]} firstName={c.firstName} lastName={c.lastName} size={32} ring />
                </div>
              ))}
              {collectors.length > 3 ? (
                <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 700, color: "#475569" }}>
                  +{collectors.length - 3}
                </span>
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            onClick={downloadCsv}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              padding: "9px 15px",
              borderRadius: 12,
              border: "1px solid #e2e8f0",
              background: "#ffffff",
              color: "#0f172a",
              fontWeight: 600,
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Exportar
          </button>

          <button
            type="button"
            onClick={() => {
              if (!companyCode) return;
              void navigator.clipboard.writeText(companyCode);
              setCopied(true);
              setTimeout(() => setCopied(false), 2200);
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              padding: "9px 15px",
              borderRadius: 12,
              border: "none",
              background: "#0033A0",
              color: "#ffffff",
              fontWeight: 700,
              fontSize: 13,
              cursor: "pointer",
              boxShadow: "0 4px 12px rgba(0, 51, 160, 0.22)",
            }}
            title="Copiar código fijo de empresa para vincular recaudadores"
          >
            <span style={{ opacity: 0.85, fontWeight: 500 }}>{copied ? "¡Copiado!" : "Código:"}</span>
            <span style={{ fontFamily: "monospace", letterSpacing: "0.04em" }}>{companyCode || "—"}</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.85 }}>
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        </div>
      </div>

      {/* Pestañas de estado con contadores */}
      <div style={{ display: "flex", gap: 22, borderBottom: "1px solid #e2e8f0", overflowX: "auto" }}>
        {(
          [
            { id: "all", label: "Todos", count: counts.all },
            { id: "approved", label: "Activos", count: counts.approved },
            { id: "pending", label: "Pendientes", count: counts.pending },
            { id: "blocked", label: "Bloqueados", count: counts.blocked },
          ] as const
        ).map((tab) => {
          const active = statusTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusTab(tab.id)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 7,
                padding: "10px 2px 12px",
                border: "none",
                borderBottom: active ? "2px solid #0033A0" : "2px solid transparent",
                background: "transparent",
                color: active ? "#0f172a" : "#64748b",
                fontWeight: active ? 700 : 500,
                fontSize: 13.5,
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              <span>{tab.label}</span>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: active ? "#0033A0" : "#94a3b8",
                }}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Barra de búsqueda y filtros */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", flex: "1 1 420px" }}>
          <div className={s.searchBox} style={{ flex: "1 1 240px", maxWidth: 320 }}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              placeholder="Buscar por nombre, correo o ID..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <select
            value={countryFilter}
            onChange={(e) => setCountryFilter(e.target.value)}
            className={s.input}
            style={{ width: "auto", minWidth: 145, padding: "9px 12px", fontSize: 13, borderRadius: 12 }}
          >
            <option value="all">País: Todos</option>
            <option value="BR">🇧🇷 Brasil</option>
            <option value="PE">🇵🇪 Perú</option>
            <option value="CL">🇨🇱 Chile</option>
            <option value="MX">🇲🇽 México</option>
          </select>

          <select
            value={kycFilter}
            onChange={(e) => setKycFilter(e.target.value)}
            className={s.input}
            style={{ width: "auto", minWidth: 150, padding: "9px 12px", fontSize: 13, borderRadius: 12 }}
          >
            <option value="all">KYC: Todos</option>
            <option value="approved">KYC Verificado</option>
            <option value="pending">KYC en revisión</option>
            <option value="not_started">KYC sin iniciar</option>
          </select>
        </div>

        <div style={{ fontSize: 12.5, color: "#64748b", fontWeight: 500 }}>
          Mostrando {filteredCollectors.length} de {collectors.length}
        </div>
      </div>

      {/* Split Master-Detail: Tabla a la izquierda + Drawer de detalle a la derecha */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: selected ? "minmax(0, 1fr) minmax(320px, 375px)" : "minmax(0, 1fr)",
          gap: 18,
          alignItems: "start",
        }}
      >
        {/* Tabla principal */}
        <div
          style={{
            background: "#ffffff",
            borderRadius: 18,
            border: "1px solid #e2e8f0",
            boxShadow: "0 2px 10px rgba(15, 23, 42, 0.03)",
            overflow: "hidden",
          }}
        >
          {filteredCollectors.length === 0 ? (
            <div style={{ padding: "44px 24px", textAlign: "center" }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#0f172a", marginBottom: 6 }}>
                {collectors.length === 0 ? "Aún no tienes recaudadores vinculados" : "Sin coincidencias para estos filtros"}
              </div>
              <p style={{ margin: 0, fontSize: 13.5, color: "#64748b" }}>
                {collectors.length === 0
                  ? `Comparte tu código ${companyCode || ""} para que tus recaudadores en Brasil o Perú se vinculen desde la app Neo iOS.`
                  : "Prueba limpiando el buscador o cambiando los filtros de país y estado."}
              </p>
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13.5 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid #f1f5f9", color: "#64748b", fontSize: 12, fontWeight: 600 }}>
                    <th style={{ padding: "14px 16px" }}>ID</th>
                    <th style={{ padding: "14px 12px" }}>Recaudador</th>
                    <th style={{ padding: "14px 12px" }}>País</th>
                    <th style={{ padding: "14px 12px", textAlign: "center" }}>Cobros</th>
                    <th style={{ padding: "14px 12px", textAlign: "right" }}>Total COP</th>
                    <th style={{ padding: "14px 16px" }}>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCollectors.map((c) => {
                    const isSelected = selected?.userId === c.userId;
                    const st = statusPillStyle(c.linkStatus);
                    const stats = getCollectorStats(c);
                    return (
                      <tr
                        key={c.userId}
                        onClick={() => {
                          setSelectedId(c.userId);
                          setEditingLimits(false);
                        }}
                        style={{
                          borderBottom: "1px solid #f1f5f9",
                          background: isSelected ? "#F0F5FF" : "#ffffff",
                          cursor: "pointer",
                          transition: "background 120ms ease",
                        }}
                      >
                        <td style={{ padding: "13px 16px", fontFamily: "monospace", fontSize: 12.5, color: "#64748b", whiteSpace: "nowrap" }}>
                          {shortCollectorId(c.userId)}
                        </td>
                        <td style={{ padding: "13px 12px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
                            <CollectorAvatar
                              photoUrl={photoUrls[c.userId]}
                              firstName={c.firstName}
                              lastName={c.lastName}
                              size={36}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, color: "#0f172a", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {c.firstName} {c.lastName}
                              </div>
                              <div style={{ fontSize: 12, color: "#64748b", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 210 }}>
                                {c.entityType === "company" && c.companyLegalName ? c.companyLegalName : c.email}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td style={{ padding: "13px 12px", whiteSpace: "nowrap", color: "#334155", fontWeight: 500 }}>
                          {flag(c.country)} {countryName(c.country)}
                        </td>
                        <td style={{ padding: "13px 12px", textAlign: "center", fontWeight: 600, color: "#334155" }}>
                          {stats.count}
                        </td>
                        <td style={{ padding: "13px 12px", textAlign: "right", fontWeight: 700, color: "#0f172a", whiteSpace: "nowrap" }}>
                          {formatCop(stats.copMinor)}
                        </td>
                        <td style={{ padding: "13px 16px", whiteSpace: "nowrap" }}>
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              padding: "4px 10px",
                              borderRadius: 999,
                              fontSize: 12,
                              fontWeight: 600,
                              background: st.bg,
                              color: st.fg,
                            }}
                          >
                            {st.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Panel derecho de detalle del recaudador seleccionado */}
        {selected ? (
          <aside
            style={{
              background: "#ffffff",
              borderRadius: 20,
              border: "1px solid #e2e8f0",
              boxShadow: "0 4px 20px rgba(15, 23, 42, 0.05)",
              padding: 20,
              display: "grid",
              gap: 18,
            }}
          >
            {/* Cabecera del panel */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, fontFamily: "monospace", color: "#0f172a" }}>
                  {shortCollectorId(selected.userId)}
                </div>
                <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 2 }}>
                  {flag(selected.country)} {countryName(selected.country)} · {countryRail(selected.country)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Cerrar detalle"
                style={{
                  border: "none",
                  background: "#f8fafc",
                  color: "#64748b",
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  cursor: "pointer",
                  fontSize: 16,
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>

            {/* Pills de estado */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {(() => {
                const st = statusPillStyle(selected.linkStatus);
                const kyc = kycPillStyle(selected.kycStatus);
                return (
                  <>
                    <span style={{ padding: "4px 10px", borderRadius: 999, fontSize: 12, fontWeight: 600, background: st.bg, color: st.fg }}>
                      {st.label}
                    </span>
                    <span style={{ padding: "4px 10px", borderRadius: 999, fontSize: 12, fontWeight: 600, background: kyc.bg, color: kyc.fg }}>
                      {kyc.label}
                    </span>
                  </>
                );
              })()}
            </div>

            {/* Timeline vertical de verificación y vinculación */}
            <div style={{ display: "grid", gap: 0, paddingLeft: 2 }}>
              {[
                {
                  label: "Cuenta creada en Neo",
                  done: true,
                  time: formatShortDate(selected.createdAt),
                },
                {
                  label: "Prueba de vida y KYC (Sumsub)",
                  done: selected.kycStatus === "approved" || selected.sumsubStatus === "approved",
                  time: selected.kycStatus === "approved" ? "Verificado" : "Pendiente",
                },
                {
                  label: "Vinculado con código empresa",
                  done: true,
                  time: formatShortDate(selected.linkedAt ?? selected.createdAt),
                },
                {
                  label: selected.linkStatus === "blocked" ? "Bloqueado por empresa" : "Habilitado para cobrar",
                  done: selected.linkStatus === "approved",
                  time:
                    selected.linkStatus === "approved"
                      ? formatShortDate(selected.approvedAt)
                      : selected.linkStatus === "blocked"
                        ? formatShortDate(selected.blockedAt)
                        : "Por aprobar",
                },
              ].map((step, idx, arr) => (
                <div key={step.label} style={{ display: "flex", alignItems: "flex-start", gap: 12, position: "relative", paddingBottom: idx < arr.length - 1 ? 14 : 0 }}>
                  {idx < arr.length - 1 ? (
                    <div
                      style={{
                        position: "absolute",
                        left: 4.5,
                        top: 12,
                        bottom: 0,
                        width: 1.5,
                        background: step.done ? "#0033A0" : "#e2e8f0",
                      }}
                    />
                  ) : null}
                  <div
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: "50%",
                      marginTop: 4,
                      background: step.done ? "#0033A0" : "#ffffff",
                      border: step.done ? "2px solid #0033A0" : "2px solid #cbd5e1",
                      flexShrink: 0,
                      zIndex: 1,
                    }}
                  />
                  <div style={{ flex: 1, display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12.5 }}>
                    <span style={{ fontWeight: step.done ? 600 : 500, color: step.done ? "#0f172a" : "#94a3b8" }}>
                      {step.label}
                    </span>
                    <span style={{ color: "#94a3b8", fontSize: 11.5, whiteSpace: "nowrap" }}>{step.time}</span>
                  </div>
                </div>
              ))}
            </div>

            {/* Cobros recientes de este recaudador */}
            <div style={{ borderTop: "1px solid #f1f5f9", paddingTop: 14, display: "grid", gap: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", color: "#94a3b8", textTransform: "uppercase" }}>
                COBROS · {selectedStats.count}
              </div>
              {selectedStats.items.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "#94a3b8" }}>Sin cobros registrados todavía.</div>
              ) : (
                <div style={{ display: "grid", gap: 10, maxHeight: 200, overflowY: "auto" }}>
                  {selectedStats.items.slice(0, 6).map((item) => (
                    <div key={item.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                        <div
                          style={{
                            width: 34,
                            height: 34,
                            borderRadius: 10,
                            background: "#f1f5f9",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 16,
                            flexShrink: 0,
                          }}
                        >
                          {flag(item.country)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 600, color: "#0f172a" }}>
                            {formatOrig(item.originalAmountMinor, item.originalCurrency)}
                            {item.payerName ? ` · ${item.payerName}` : ""}
                          </div>
                          <div style={{ fontSize: 11.5, color: "#64748b" }}>
                            Tasa {item.appliedRate.toFixed(2)} · {item.status}
                            {item.payerDocument ? ` · Doc ${item.payerDocument}` : ""}
                          </div>
                          {item.endToEndId ? (
                            <div style={{ fontSize: 10.5, color: "#94a3b8", fontFamily: "monospace" }} title={item.endToEndId}>
                              E2E: {item.endToEndId.length > 24 ? `${item.endToEndId.slice(0, 22)}…` : item.endToEndId}
                            </div>
                          ) : null}
                        </div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: "#0f172a" }}>{formatCop(item.copAmountMinor)}</div>
                        {item.status === "pending_settlement" ? (
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => retryCol(item.id)}
                            style={{
                              marginTop: 2,
                              border: "none",
                              background: "transparent",
                              color: "#0033A0",
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: "pointer",
                              padding: 0,
                            }}
                          >
                            Reintentar
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Resumen financiero y límites */}
            <div style={{ borderTop: "1px solid #f1f5f9", paddingTop: 14, display: "grid", gap: 7, fontSize: 13 }}>
              <div style={{ display: "flex", justifyContent: "space-between", color: "#64748b" }}>
                <span>Límite por cobro</span>
                <span style={{ color: "#0f172a", fontWeight: 600 }}>
                  {selected.limitPerCollectionMinor != null ? formatCop(selected.limitPerCollectionMinor) : "Sin límite"}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "#64748b" }}>
                <span>Límite diario</span>
                <span style={{ color: "#0f172a", fontWeight: 600 }}>
                  {selected.limitDailyMinor != null ? formatCop(selected.limitDailyMinor) : "Sin límite"}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", paddingTop: 6, borderTop: "1px dashed #e2e8f0", fontWeight: 800, fontSize: 14, color: "#0f172a" }}>
                <span>Total acreditado</span>
                <span style={{ color: "#0033A0" }}>{formatCop(selectedStats.copMinor)}</span>
              </div>

              {editingLimits ? (
                <div style={{ marginTop: 8, padding: 12, borderRadius: 12, background: "#f8fafc", border: "1px solid #e2e8f0", display: "grid", gap: 8 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: "#0f172a" }}>Configurar límites (COP)</div>
                  <input
                    className={s.input}
                    type="text"
                    inputMode="numeric"
                    placeholder="Límite por cobro (vacío = sin límite)"
                    value={limitPerColInput}
                    onChange={(e) => setLimitPerColInput(e.target.value)}
                    style={{ fontSize: 12.5, padding: "8px 10px" }}
                  />
                  <input
                    className={s.input}
                    type="text"
                    inputMode="numeric"
                    placeholder="Límite diario (vacío = sin límite)"
                    value={limitDailyInput}
                    onChange={(e) => setLimitDailyInput(e.target.value)}
                    style={{ fontSize: 12.5, padding: "8px 10px" }}
                  />
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className={s.btnGhost}
                      style={{ flex: 1, fontSize: 12.5, padding: "8px 10px" }}
                      onClick={() => setEditingLimits(false)}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      className={s.btnPrimary}
                      disabled={busyId === selected.userId}
                      style={{ flex: 1, fontSize: 12.5, padding: "8px 10px" }}
                      onClick={() => saveLimits(selected)}
                    >
                      Guardar
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Tarjeta de identidad con foto de prueba de vida Sumsub */}
            <div style={{ borderTop: "1px solid #f1f5f9", paddingTop: 14, display: "grid", gap: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", color: "#94a3b8", textTransform: "uppercase" }}>
                IDENTIDAD VERIFICADA · SUMSUB
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <CollectorAvatar
                  photoUrl={photoUrls[selected.userId]}
                  firstName={selected.firstName}
                  lastName={selected.lastName}
                  size={44}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#0f172a" }}>
                    {selected.firstName} {selected.lastName}
                  </div>
                  <div style={{ fontSize: 12, color: "#64748b", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {selected.email}
                  </div>
                  {selected.phone ? (
                    <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{selected.phone}</div>
                  ) : null}
                </div>
              </div>
              {selected.blockReason ? (
                <div style={{ fontSize: 12, color: "#b91c1c", background: "#fef2f2", padding: "8px 10px", borderRadius: 10 }}>
                  Motivo bloqueo: {selected.blockReason}
                </div>
              ) : null}
            </div>

            {/* Botones de acción inferiores (par estilo referencia en colores Neo) */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, paddingTop: 4 }}>
              <button
                type="button"
                onClick={() => openLimitsEditor(selected)}
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  border: "1px solid #e2e8f0",
                  background: "#ffffff",
                  color: "#0f172a",
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                Límites
              </button>

              {selected.linkStatus !== "approved" ? (
                <button
                  type="button"
                  disabled={busyId === selected.userId}
                  onClick={() => approve(selected)}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: "none",
                    background: "#0033A0",
                    color: "#ffffff",
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  Aprobar
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyId === selected.userId}
                  onClick={() => block(selected)}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: "none",
                    background: "#0f172a",
                    color: "#ffffff",
                    fontWeight: 700,
                    fontSize: 13,
                    cursor: "pointer",
                  }}
                >
                  Bloquear
                </button>
              )}
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Parseo estricto de monto COP → centavos (enteros). Acepta "250000", "250.000", "1.250.000,50", "250000,5"
 * y "250000.50" (un solo punto con 1-2 decimales). "1.000" = mil (NUNCA 1). Rechaza notación científica,
 * signos y cualquier carácter no numérico. Devuelve null si es inválido.
 */
function parseCopToMinor(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  let intPart: string;
  let decPart = "";
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t)) {
    const [i, d] = t.split(",");
    intPart = i.replace(/\./g, "");
    decPart = d ?? "";
  } else if (/^\d+(,\d{1,2})?$/.test(t)) {
    const [i, d] = t.split(",");
    intPart = i;
    decPart = d ?? "";
  } else if (/^\d+\.\d{1,2}$/.test(t)) {
    const [i, d] = t.split(".");
    intPart = i;
    decPart = d;
  } else {
    return null;
  }
  const minor = Number(intPart) * 100 + Number(decPart.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  return minor;
}

export function DispersionesCopPanel({ availableMinor, onChanged }: { availableMinor: string; onChanged: () => void }) {
  const [payload, setPayload] = useState<BusinessDispersionsPayload | null>(null);
  const [holderName, setHolderName] = useState("");
  const [destinationAccount, setDestinationAccount] = useState("");
  const [amountCop, setAmountCop] = useState("");
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  // Guard síncrono anti doble clic + clave de idempotencia estable por intento (se reutiliza en reintentos).
  const inFlight = useRef(false);
  const idemRef = useRef<{ fp: string; key: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setPayload(await empresasApi.dispersions());
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error cargando dispersiones");
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlight.current) return;
    const amountCopMinor = parseCopToMinor(amountCop);
    if (amountCopMinor === null) {
      setErr("Monto inválido. Usa solo números (ej. 250000 o 250.000,50).");
      return;
    }
    const availableNum = Number(availableMinor);
    if (Number.isFinite(availableNum) && amountCopMinor > availableNum) {
      setErr(`Saldo insuficiente. Disponible: ${formatCop(availableMinor)}.`);
      return;
    }
    const holder = holderName.trim();
    const account = destinationAccount.trim();
    const fp = `${amountCopMinor}|${account}|${holder}`;
    if (!idemRef.current || idemRef.current.fp !== fp) {
      idemRef.current = { fp, key: `web_disp_${crypto.randomUUID()}` };
    }
    const idempotencyKey = idemRef.current.key;
    inFlight.current = true;
    setSubmitting(true);
    setErr(null);
    setOkMsg(null);
    try {
      const res = await empresasApi.createDispersion({
        destinationHolderName: holder,
        destinationAccount: account,
        amountCopMinor,
        reference: reference.trim() || undefined,
        idempotencyKey,
      });
      if (res.status === "failed") {
        setErr(res.failureReason ?? "La dispersión falló");
      } else {
        setOkMsg(`Dispersión enviada (${res.status}) · Ref ${res.providerReference ?? res.id}`);
        setHolderName("");
        setDestinationAccount("");
        setAmountCop("");
        setReference("");
      }
      idemRef.current = null; // éxito (o rechazo definitivo): próxima dispersión usa clave nueva
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo ejecutar la dispersión");
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  const configured = Boolean(payload?.dispersorConfigured);

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Banner de estado del nuevo dispersor COP (aislado de Mono) */}
      <div
        className={s.card}
        style={{
          borderLeft: `4px solid ${configured ? "#0f766e" : "#f59e0b"}`,
          background: configured ? "#f0fdfa" : "#fffbeb",
        }}
      >
        <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
          {configured
            ? `Dispersor COP Empresarial activo: ${payload?.dispersorProvider}`
            : "Dispersor COP Empresarial pendiente de configuración"}
        </div>
        <div style={{ fontSize: 13, color: "#475569" }}>
          {configured
            ? "Todas las dispersiones desde esta pantalla salen directamente por el dispersor COP empresarial configurado (separado de Mono)."
            : "Esta pantalla está lista para el nuevo proveedor dispersor en COP (no utiliza Mono). En cuanto definas el proveedor y configuremos sus llaves en el backend, se habilitará el envío automáticamente sin cambiar el diseño."}
        </div>
      </div>

      {err ? <div className={s.errBox}>{err}</div> : null}
      {okMsg ? (
        <div style={{ padding: 12, borderRadius: 12, background: "#ecfdf5", color: "#065f46", fontWeight: 600, fontSize: 14 }}>
          {okMsg}
        </div>
      ) : null}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 18 }}>
        <form className={s.card} onSubmit={submit} style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0, fontSize: 16 }}>Nueva dispersión COP</h3>
            <span style={{ fontSize: 12, color: "#64748b" }}>Disponible: {formatCop(availableMinor)}</span>
          </div>

          <input
            placeholder="Nombre del destinatario"
            value={holderName}
            onChange={(e) => setHolderName(e.target.value)}
            required
            style={{ padding: "11px 12px", borderRadius: 10, border: "1px solid #cbd5e1" }}
          />
          <input
            placeholder="Cuenta bancaria / llave destino"
            value={destinationAccount}
            onChange={(e) => setDestinationAccount(e.target.value)}
            required
            style={{ padding: "11px 12px", borderRadius: 10, border: "1px solid #cbd5e1" }}
          />
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Monto en COP (ej. 250000)"
            value={amountCop}
            onChange={(e) => setAmountCop(e.target.value)}
            required
            style={{ padding: "11px 12px", borderRadius: 10, border: "1px solid #cbd5e1" }}
          />
          <input
            placeholder="Referencia (opcional)"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            style={{ padding: "11px 12px", borderRadius: 10, border: "1px solid #cbd5e1" }}
          />

          <button type="submit" className={s.btnPrimary} disabled={!configured || submitting}>
            {submitting ? "Enviando..." : configured ? "Ejecutar dispersión COP" : "Esperando proveedor dispersor COP"}
          </button>
        </form>

        <div className={s.card}>
          <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>
            Dispersiones COP recientes ({payload?.items.length ?? 0})
          </h3>
          {!payload || payload.items.length === 0 ? (
            <p style={{ color: "#64748b", margin: 0, fontSize: 14 }}>Aún no hay dispersiones registradas.</p>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {payload.items.map((item) => (
                <div
                  key={item.id}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    padding: 12,
                    borderRadius: 12,
                    background: "#f8fafc",
                    border: "1px solid #e2e8f0",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{item.destinationHolderName}</div>
                    <div style={{ fontSize: 12, color: "#64748b" }}>
                      {item.destinationAccount} · {item.provider} · {new Date(item.createdAt).toLocaleString("es-CO")}
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontWeight: 800, color: "#dc2626" }}>-{formatCop(item.amountMinor)}</div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: item.status === "completed" ? "#0f766e" : "#d97706" }}>
                      {item.status.toUpperCase()}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Modal al pulsar "Enviar": elige desde qué bolsillo enviar (Cuenta Bre-B blanca o Recaudo LATAM azul). */
export function SendPocketPickerModal({
  monoAvailableMinor,
  recaudoAvailableMinor,
  onSelectBreb,
  onSelectRecaudo,
  onClose,
}: {
  monoAvailableMinor: string;
  recaudoAvailableMinor: string;
  onSelectBreb: () => void;
  onSelectRecaudo: () => void;
  onClose: () => void;
}) {
  return (
    <div
      className={s.modalOverlay}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Seleccionar bolsillo para enviar"
    >
      <div
        className={s.modalCard}
        style={{ maxWidth: 520, width: "100%", padding: 24 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 16 }}>
          <div>
            <div style={{ fontSize: 19, fontWeight: 800, color: "#0f172a" }}>¿Desde qué bolsillo deseas enviar?</div>
            <div className={s.muted} style={{ fontSize: 13, marginTop: 4 }}>
              Tus dos bolsillos operan por separado: elige Cuenta Bre-B (Mono) o Recaudo LATAM (Dispersor).
            </div>
          </div>
          <button type="button" className={s.btnGhost} style={{ padding: "6px 10px" }} onClick={onClose}>
            ✕
          </button>
        </div>

        <div style={{ display: "grid", gap: 12 }}>
          <button
            type="button"
            onClick={onSelectBreb}
            style={{
              textAlign: "left",
              padding: 18,
              borderRadius: 18,
              background: "#ffffff",
              border: "1.5px solid #e2e8f0",
              cursor: "pointer",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 14,
              boxShadow: "0 6px 20px rgba(15, 23, 42, 0.05)",
            }}
          >
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: 15, color: "#0f172a" }}>Cuenta Bre-B</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#1d4ed8", background: "#eff6ff", padding: "3px 8px", borderRadius: 999 }}>
                  Operativa · Mono
                </span>
              </div>
              <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 4 }}>
                Envíos por llave Bre-B y pagos locales en Colombia
              </div>
              <div style={{ fontSize: 14, fontWeight: 800, color: "#1d4ed8", marginTop: 8 }}>
                Disponible: {formatCop(monoAvailableMinor)}
              </div>
            </div>
            <span style={{ fontSize: 18, color: "#94a3b8", fontWeight: 700 }}>→</span>
          </button>

          <button
            type="button"
            onClick={onSelectRecaudo}
            style={{
              textAlign: "left",
              padding: 18,
              borderRadius: 18,
              background: "linear-gradient(135deg, #2554f5 0%, #143086 100%)",
              border: "1.5px solid #1d4ed8",
              cursor: "pointer",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 14,
              color: "#ffffff",
              boxShadow: "0 10px 24px rgba(37, 84, 245, 0.24)",
            }}
          >
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 800, fontSize: 15, color: "#ffffff" }}>Recaudo LATAM</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: "#ffffff", background: "rgba(255,255,255,0.18)", padding: "3px 8px", borderRadius: 999 }}>
                  Swaps · Dispersor
                </span>
              </div>
              <div style={{ fontSize: 12.5, color: "rgba(255,255,255,0.86)", marginTop: 4 }}>
                Dispersión en COP de fondos convertidos de recaudadores
              </div>
              <div style={{ fontSize: 14, fontWeight: 800, color: "#ffffff", marginTop: 8 }}>
                Disponible: {formatCop(recaudoAvailableMinor)}
              </div>
            </div>
            <span style={{ fontSize: 18, color: "rgba(255,255,255,0.85)", fontWeight: 700 }}>→</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pestaña de Beneficiarios inscritos de la Empresa (diseño tabla + modal de inscripción, sin columna Estado, colores Neo). */
export function BeneficiariosPanel({
  onSelectForSend,
}: {
  onSelectForSend?: (beneficiary: {
    id: string;
    holderName: string;
    documentType: "CC" | "CE" | "NIT" | "PA";
    documentNumber: string;
    destinationType: "breb" | "bank_account";
    bankName: string;
    accountType: "breb_key" | "savings" | "checking";
    accountNumberOrKey: string;
    alias: string | null;
    createdAt: string;
  }) => void;
}) {
  const [items, setItems] = useState<Array<{
    id: string;
    holderName: string;
    documentType: "CC" | "CE" | "NIT" | "PA";
    documentNumber: string;
    destinationType: "breb" | "bank_account";
    bankName: string;
    accountType: "breb_key" | "savings" | "checking";
    accountNumberOrKey: string;
    alias: string | null;
    createdAt: string;
  }>>([]);
  const [search, setSearch] = useState("");
  const [railFilter, setRailFilter] = useState<"all" | "breb" | "bank_account">("all");
  const [showEnrollModal, setShowEnrollModal] = useState(false);

  const [holderType, setHolderType] = useState<"person" | "company">("person");
  const [brebKeyKind, setBrebKeyKind] = useState<"phone" | "doc" | "email" | "alpha">("phone");
  const [resolvingKey, setResolvingKey] = useState(false);
  const [holderName, setHolderName] = useState("");
  const [documentType, setDocumentType] = useState<"CC" | "CE" | "NIT" | "PA">("CC");
  const [documentNumber, setDocumentNumber] = useState("");
  const [destinationType, setDestinationType] = useState<"breb" | "bank_account">("breb");
  const [bankName, setBankName] = useState("");
  const [accountType, setAccountType] = useState<"breb_key" | "savings" | "checking">("breb_key");
  const [accountNumberOrKey, setAccountNumberOrKey] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const COLOMBIA_BANKS = [
    "Bancolombia",
    "Davivienda",
    "Banco de Bogotá",
    "BBVA Colombia",
    "Banco de Occidente",
    "Banco Popular",
    "Banco AV Villas",
    "Scotiabank Colpatria",
    "Itaú",
    "Banco Caja Social",
    "Banco Agrario",
    "Banco Falabella",
    "Banco Pichincha",
    "Nequi",
    "Daviplata",
    "Lulo Bank",
    "Nu Colombia",
    "RappiPay",
    "Dale!",
  ];

  const load = useCallback(async () => {
    try {
      const res = await empresasApi.beneficiaries();
      setItems(res.items);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error cargando beneficiarios");
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const handleResolveBrebKey = async (rawKey: string) => {
    const clean = rawKey.trim();
    if (destinationType !== "breb" || clean.length < 4) return;
    // Si la llave ES la cédula, el número de documento se completa solo (aunque la consulta falle).
    if (brebKeyKind === "doc") {
      const digits = clean.replace(/\D/g, "");
      if (digits.length >= 5) setDocumentNumber(digits);
    }
    setResolvingKey(true);
    try {
      const resolved = await empresasApi.resolveBreb(clean);
      if (resolved.holderName) setHolderName(resolved.holderName);
      if (resolved.bankName) setBankName(resolved.bankName);
      // Documento del titular que devuelve Bre-B (solo si viene completo, sin enmascarar).
      if (resolved.documentNumber && /^\d{5,}$/.test(resolved.documentNumber)) {
        setDocumentNumber(resolved.documentNumber);
        const dt = (resolved.documentType ?? "").toUpperCase();
        if (dt === "CC" || dt === "CE" || dt === "NIT" || dt === "PA") setDocumentType(dt);
      }
    } catch {
      // Si no resuelve automáticamente, el usuario puede escribir nombre y banco manualmente
    } finally {
      setResolvingKey(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErr(null);
    setOkMsg(null);
    try {
      const extraMeta = [city.trim(), address.trim()].filter(Boolean).join(" · ");
      await empresasApi.createBeneficiary({
        holderName: holderName.trim(),
        documentType,
        documentNumber: documentNumber.trim(),
        destinationType,
        bankName: bankName.trim() || (destinationType === "breb" ? "Bre-B Colombia" : "Bancolombia"),
        accountType: destinationType === "breb" ? "breb_key" : accountType === "breb_key" ? "savings" : accountType,
        accountNumberOrKey: accountNumberOrKey.trim(),
        alias: extraMeta || undefined,
      });
      setHolderName("");
      setDocumentNumber("");
      setAccountNumberOrKey("");
      setBankName("");
      setCity("");
      setAddress("");
      setShowEnrollModal(false);
      setOkMsg("Beneficiario inscrito correctamente.");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo inscribir el beneficiario");
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (id: string) => {
    setErr(null);
    try {
      await empresasApi.deleteBeneficiary(id);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo eliminar el beneficiario");
    }
  };

  const brebCount = items.filter((i) => i.destinationType === "breb").length;
  const bankCount = items.filter((i) => i.destinationType === "bank_account").length;

  const filtered = items.filter((item) => {
    if (railFilter !== "all" && item.destinationType !== railFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.holderName.toLowerCase().includes(q) ||
      item.bankName.toLowerCase().includes(q) ||
      item.accountNumberOrKey.toLowerCase().includes(q) ||
      item.documentNumber.toLowerCase().includes(q)
    );
  });

  const initials = (name: string) => {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "NE";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  };

  const brebKeyLabel =
    brebKeyKind === "phone"
      ? "LLAVE BRE-B (CELULAR)"
      : brebKeyKind === "doc"
        ? "LLAVE BRE-B (CÉDULA)"
        : brebKeyKind === "email"
          ? "LLAVE BRE-B (CORREO)"
          : "LLAVE BRE-B (ALFANUMÉRICA)";

  const brebKeyPlaceholder =
    brebKeyKind === "phone"
      ? "+57 300 1234567"
      : brebKeyKind === "doc"
        ? "1020304050"
        : brebKeyKind === "email"
          ? "nombre@correo.com"
          : "@llave";

  const fieldLabelStyle: React.CSSProperties = {
    fontSize: 10.5,
    fontWeight: 800,
    letterSpacing: "0.07em",
    color: "#64748b",
    textTransform: "uppercase",
    marginBottom: 5,
    display: "block",
  };

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Cabecera estilo referencia en colores Neo */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800, color: "#0f172a", letterSpacing: "-0.02em" }}>Beneficiarios</h1>
          <div style={{ fontSize: 13.5, color: "#64748b", marginTop: 4 }}>
            Cuentas inscritas en Colombia para transferencias Bre-B y dispersiones ACH.
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowEnrollModal(true)}
          style={{
            border: 0,
            borderRadius: 999,
            padding: "10px 18px",
            fontSize: 13.5,
            fontWeight: 800,
            background: "#2554f5",
            color: "#ffffff",
            cursor: "pointer",
            boxShadow: "0 6px 18px rgba(37, 84, 245, 0.25)",
          }}
        >
          + Inscribir beneficiario
        </button>
      </div>

      {err ? <div className={s.error}>{err}</div> : null}
      {okMsg ? <div className={s.notice}>{okMsg}</div> : null}

      {/* Buscador limpio con lupa + Filtros pill */}
      <div style={{ display: "grid", gap: 12 }}>
        <div className={s.searchBox} style={{ maxWidth: 460 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2.2" aria-hidden style={{ flexShrink: 0 }}>
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            placeholder="Buscar por nombre, banco, cuenta o documento..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {(
            [
              ["all", `Todos · ${items.length}`],
              ["breb", `Bre-B · ${brebCount}`],
              ["bank_account", `ACH · ${bankCount}`],
            ] as const
          ).map(([fid, label]) => (
            <button
              key={fid}
              type="button"
              onClick={() => setRailFilter(fid)}
              style={{
                border: railFilter === fid ? "1.5px solid #2554f5" : "1px solid #e2e8f0",
                background: railFilter === fid ? "#eef2ff" : "#ffffff",
                color: railFilter === fid ? "#2554f5" : "#475569",
                borderRadius: 999,
                padding: "6px 14px",
                fontSize: 12.5,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Tabla limpia sin columna Estado */}
      <div
        style={{
          background: "#ffffff",
          border: "1px solid #e5e8f0",
          borderRadius: 22,
          overflow: "hidden",
          boxShadow: "0 8px 26px rgba(15, 23, 42, 0.04)",
        }}
      >
        {filtered.length === 0 ? (
          <div style={{ padding: "36px 20px", textAlign: "center", color: "#64748b", fontSize: 14 }}>
            {items.length === 0
              ? "Aún no tienes beneficiarios inscritos. Haz clic en «+ Inscribir beneficiario» para registrar tu primer destinatario."
              : "No encontramos beneficiarios que coincidan con tu búsqueda."}
          </div>
        ) : (
          <table className={s.table} style={{ margin: 0 }}>
            <thead>
              <tr>
                <th>BENEFICIARIO</th>
                <th>PAÍS Y RIEL</th>
                <th>BANCO Y CUENTA</th>
                <th className={s.right}>ACCIONES</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => (
                <tr key={item.id}>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <span
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 99,
                          background: "#eef2ff",
                          color: "#2554f5",
                          fontWeight: 800,
                          fontSize: 12.5,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        {initials(item.holderName)}
                      </span>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 14, color: "#0f172a" }}>{item.holderName}</div>
                        <div style={{ fontSize: 12, color: "#64748b" }}>
                          {item.documentType} {item.documentNumber}
                          {item.alias ? ` · ${item.alias}` : ""}
                          {" · Inscrito el "}
                          {new Date(item.createdAt).toLocaleDateString("es-CO", { day: "numeric", month: "short" })}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ fontSize: 18 }}>🇨🇴</span>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>Colombia</div>
                        <div style={{ fontSize: 12, color: "#64748b" }}>
                          {item.destinationType === "breb" ? "Bre-B · Llave" : "ACH · Cuenta bancaria"}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>{item.bankName}</div>
                    <div style={{ fontSize: 12, color: "#64748b", fontVariantNumeric: "tabular-nums" }}>
                      {item.destinationType === "breb"
                        ? `Llave ${item.accountNumberOrKey} · COP`
                        : `${item.accountType === "checking" ? "Corriente" : "Ahorros"} ${item.accountNumberOrKey} · COP`}
                    </div>
                  </td>
                  <td className={s.right}>
                    <div style={{ display: "inline-flex", gap: 8 }}>
                      {onSelectForSend ? (
                        <button
                          type="button"
                          onClick={() => onSelectForSend(item)}
                          style={{
                            border: 0,
                            borderRadius: 10,
                            padding: "7px 14px",
                            fontSize: 12.5,
                            fontWeight: 700,
                            background: "#eef2ff",
                            color: "#2554f5",
                            cursor: "pointer",
                          }}
                        >
                          Enviar
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={s.btnGhost}
                        style={{ padding: "7px 10px", fontSize: 12.5, color: "#e11d48", borderRadius: 10 }}
                        onClick={() => void remove(item.id)}
                      >
                        Eliminar
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Modal de inscripción de beneficiario (Bre-B y ACH idéntico a la referencia en colores Neo) */}
      {showEnrollModal ? (
        <div
          className={s.modalOverlay}
          onClick={() => setShowEnrollModal(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Inscribir beneficiario"
          style={{ backdropFilter: "blur(4px)" }}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={submit}
            style={{
              maxWidth: 520,
              width: "100%",
              background: "#ffffff",
              borderRadius: 24,
              border: "1px solid #e4e7ef",
              boxShadow: "0 24px 60px rgba(15, 29, 69, 0.18)",
              padding: 24,
              display: "grid",
              gap: 14,
              maxHeight: "90vh",
              overflowY: "auto",
            }}
          >
            {/* Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 19, color: "#0f172a" }}>Inscribir beneficiario</div>
                <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 3 }}>🇨🇴 Colombia · Pesos colombianos (COP)</div>
              </div>
              <button
                type="button"
                onClick={() => setShowEnrollModal(false)}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 10,
                  border: "1px solid #e2e8f0",
                  background: "#f8fafc",
                  color: "#475569",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>

            <div style={{ height: 3, borderRadius: 99, background: "#2554f5" }} />

            {/* Selector Persona / Empresa */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", background: "#f1f4f9", padding: 4, borderRadius: 12, gap: 4 }}>
              {(
                [
                  ["person", "Persona"],
                  ["company", "Empresa"],
                ] as const
              ).map(([ht, label]) => (
                <button
                  key={ht}
                  type="button"
                  onClick={() => {
                    setHolderType(ht);
                    setDocumentType(ht === "company" ? "NIT" : "CC");
                  }}
                  style={{
                    border: 0,
                    padding: "8px 12px",
                    borderRadius: 9,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: "pointer",
                    background: holderType === ht ? "#ffffff" : "transparent",
                    color: holderType === ht ? "#0f172a" : "#64748b",
                    boxShadow: holderType === ht ? "0 2px 6px rgba(15,23,42,0.08)" : "none",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Riel de envío: Bre-B vs ACH */}
            <div>
              <span style={fieldLabelStyle}>Riel de envío</span>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <button
                  type="button"
                  onClick={() => {
                    setDestinationType("breb");
                    setAccountType("breb_key");
                  }}
                  style={{
                    textAlign: "left",
                    padding: "12px 14px",
                    borderRadius: 14,
                    background: destinationType === "breb" ? "#f5f8ff" : "#ffffff",
                    border: destinationType === "breb" ? "1.8px solid #2554f5" : "1.5px solid #e2e8f0",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span style={{ fontWeight: 800, fontSize: 14, color: "#0f172a" }}>Bre-B</span>
                    <span style={{ fontSize: 9.5, fontWeight: 800, color: "#0f7a3d", background: "#ecfdf5", padding: "2px 6px", borderRadius: 999 }}>
                      SEGUNDOS
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 3 }}>Por llave · 24/7</div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDestinationType("bank_account");
                    setAccountType("savings");
                  }}
                  style={{
                    textAlign: "left",
                    padding: "12px 14px",
                    borderRadius: 14,
                    background: destinationType === "bank_account" ? "#f5f8ff" : "#ffffff",
                    border: destinationType === "bank_account" ? "1.8px solid #2554f5" : "1.5px solid #e2e8f0",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ fontWeight: 800, fontSize: 14, color: "#0f172a" }}>ACH</div>
                  <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 3 }}>Cuenta bancaria · L-V</div>
                </button>
              </div>
            </div>

            {destinationType === "breb" ? (
              <>
                {/* Tipo de llave Bre-B */}
                <div>
                  <span style={fieldLabelStyle}>Tipo de llave Bre-B</span>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {(
                      [
                        ["phone", "Celular"],
                        ["doc", "Cédula"],
                        ["email", "Correo"],
                        ["alpha", "Llave alfanumérica"],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setBrebKeyKind(k)}
                        style={{
                          border: brebKeyKind === k ? "1.5px solid #2554f5" : "1px solid #e2e8f0",
                          background: brebKeyKind === k ? "#eef2ff" : "#ffffff",
                          color: brebKeyKind === k ? "#2554f5" : "#475569",
                          borderRadius: 999,
                          padding: "5px 12px",
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span style={fieldLabelStyle}>
                    {brebKeyLabel} {resolvingKey ? "· Consultando…" : ""}
                  </span>
                  <input
                    className={s.input}
                    placeholder={brebKeyPlaceholder}
                    value={accountNumberOrKey}
                    onChange={(e) => setAccountNumberOrKey(e.target.value)}
                    onBlur={(e) => void handleResolveBrebKey(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <span style={fieldLabelStyle}>{holderType === "company" ? "Razón social" : "Nombre completo"}</span>
                  <input
                    className={s.input}
                    placeholder="Se autollenará con la llave (o escríbelo)"
                    value={holderName}
                    onChange={(e) => setHolderName(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <span style={fieldLabelStyle}>Banco</span>
                  <input
                    className={s.input}
                    placeholder="Se autollena con la llave (o escríbelo)"
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                    required
                  />
                </div>
              </>
            ) : (
              <>
                <div>
                  <span style={fieldLabelStyle}>{holderType === "company" ? "Razón social" : "Nombre completo"}</span>
                  <input
                    className={s.input}
                    placeholder={holderType === "company" ? "Ej. Distribuidora Nacional S.A.S." : "Ej. Carlos Rodríguez"}
                    value={holderName}
                    onChange={(e) => setHolderName(e.target.value)}
                    required
                  />
                </div>
              </>
            )}

            {/* Tipo de documento + Número de documento */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <span style={fieldLabelStyle}>Tipo de documento</span>
                <select
                  className={s.input}
                  value={documentType}
                  onChange={(e) => setDocumentType(e.target.value as "CC" | "CE" | "NIT" | "PA")}
                >
                  <option value="CC">Cédula de ciudadanía</option>
                  <option value="NIT">NIT</option>
                  <option value="CE">Cédula de extranjería</option>
                  <option value="PA">Pasaporte</option>
                </select>
              </div>
              <div>
                <span style={fieldLabelStyle}>Número de documento</span>
                <input
                  className={s.input}
                  placeholder="Sin puntos ni guiones"
                  value={documentNumber}
                  onChange={(e) => setDocumentNumber(e.target.value)}
                  required
                />
              </div>
            </div>

            {destinationType === "bank_account" ? (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div>
                    <span style={fieldLabelStyle}>Banco destino</span>
                    <select
                      className={s.input}
                      value={bankName}
                      onChange={(e) => setBankName(e.target.value)}
                      required
                    >
                      <option value="">Selecciona…</option>
                      {COLOMBIA_BANKS.map((bName) => (
                        <option key={bName} value={bName}>
                          {bName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <span style={fieldLabelStyle}>Tipo de cuenta</span>
                    <select
                      className={s.input}
                      value={accountType === "breb_key" ? "savings" : accountType}
                      onChange={(e) => setAccountType(e.target.value as "savings" | "checking")}
                    >
                      <option value="savings">Ahorros</option>
                      <option value="checking">Corriente</option>
                    </select>
                  </div>
                </div>

                <div>
                  <span style={fieldLabelStyle}>Número de cuenta</span>
                  <input
                    className={s.input}
                    placeholder="Solo dígitos de la cuenta"
                    value={accountNumberOrKey}
                    onChange={(e) => setAccountNumberOrKey(e.target.value)}
                    required
                  />
                </div>
              </>
            ) : null}

            {/* Ciudad + Dirección (Opcionales) */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <span style={fieldLabelStyle}>Ciudad (Opcional)</span>
                <input
                  className={s.input}
                  placeholder="Ej. Bogotá, Medellín…"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                />
              </div>
              <div>
                <span style={fieldLabelStyle}>Dirección (Opcional)</span>
                <input
                  className={s.input}
                  placeholder="Calle 10 # 20-30"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: 10, marginTop: 6 }}>
              <button type="button" className={s.btnGhost} style={{ padding: "11px 16px", borderRadius: 14 }} onClick={() => setShowEnrollModal(false)}>
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "11px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: "#2554f5",
                  color: "#ffffff",
                  cursor: submitting ? "wait" : "pointer",
                  boxShadow: "0 6px 16px rgba(37, 84, 245, 0.24)",
                }}
              >
                {submitting ? "Inscribiendo…" : "Inscribir beneficiario"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
