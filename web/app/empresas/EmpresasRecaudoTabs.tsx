"use client";

import { useCallback, useEffect, useState } from "react";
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

function formatOrig(minor: number, currency: string) {
  const sym = currency === "BRL" ? "R$" : currency === "PEN" ? "S/" : currency;
  return `${sym} ${(minor / 100).toFixed(2)}`;
}

export function RecaudadoresPanel({ onChanged }: { onChanged: () => void }) {
  const [companyCode, setCompanyCode] = useState<string>("");
  const [collectors, setCollectors] = useState<BusinessCollectorItem[]>([]);
  const [collections, setCollections] = useState<BusinessCollectionItem[]>([]);
  const [totalCopMinor, setTotalCopMinor] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [countryFilter, setCountryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [copied, setCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [cc, cols, hist] = await Promise.all([
        empresasApi.companyCode(),
        empresasApi.collectors(),
        empresasApi.collections({ country: countryFilter, status: statusFilter }),
      ]);
      setCompanyCode(cc.companyCode);
      setCollectors(cols.collectors);
      setCollections(hist.collections);
      setTotalCopMinor(hist.totalCopMinor);
      setPendingCount(hist.pendingSettlementCount);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error cargando recaudadores");
    }
  }, [countryFilter, statusFilter]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const regenerateCode = async () => {
    if (!confirm("¿Regenerar el código de empresa? El código anterior dejará de servir para nuevos recaudadores.")) return;
    try {
      const res = await empresasApi.regenerateCompanyCode();
      setCompanyCode(res.companyCode);
      setCopied(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo regenerar el código");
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
    const header = "id,fecha,recaudador,pais,moneda_origen,monto_origen,tasa,monto_cop,estado,proveedor,referencia";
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

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {err ? <div className={s.errBox}>{err}</div> : null}

      {/* Código de Empresa + KPIs */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
        <div className={s.card}>
          <div style={{ fontSize: 12, color: "#64748b", fontWeight: 600 }}>Código de Empresa (1 recaudador = 1 empresa)</div>
          <div style={{ fontSize: 28, fontWeight: 800, fontFamily: "monospace", color: "#1d4ed8", margin: "8px 0" }}>
            {companyCode || "—"}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className={s.btnPrimary}
              onClick={() => {
                void navigator.clipboard.writeText(companyCode);
                setCopied(true);
              }}
            >
              {copied ? "¡Copiado!" : "Copiar código"}
            </button>
            <button type="button" className={s.btnGhost} onClick={regenerateCode}>
              Regenerar
            </button>
          </div>
        </div>

        <div className={s.card}>
          <div style={{ fontSize: 12, color: "#64748b", fontWeight: 600 }}>Total recaudado acreditado en COP</div>
          <div style={{ fontSize: 28, fontWeight: 800, color: "#0f766e", margin: "8px 0" }}>{formatCop(totalCopMinor)}</div>
          <div style={{ fontSize: 13, color: "#64748b" }}>
            {collectors.filter((c) => c.linkStatus === "approved").length} recaudadores activos ·{" "}
            {pendingCount > 0 ? <strong style={{ color: "#d97706" }}>{pendingCount} pend. liquidación</strong> : "Sin fallos pendientes"}
          </div>
        </div>
      </div>

      {/* Lista de Recaudadores */}
      <div className={s.card}>
        <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>Recaudadores vinculados ({collectors.length})</h3>
        {collectors.length === 0 ? (
          <p style={{ color: "#64748b", margin: 0, fontSize: 14 }}>
            Comparte tu Código de Empresa para que tus recaudadores en Brasil o Perú se vinculen desde la app iOS.
          </p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #e2e8f0", color: "#64748b", fontSize: 12 }}>
                  <th style={{ padding: "8px 6px" }}>Recaudador</th>
                  <th style={{ padding: "8px 6px" }}>País</th>
                  <th style={{ padding: "8px 6px" }}>KYC Foxbit</th>
                  <th style={{ padding: "8px 6px" }}>Estado</th>
                  <th style={{ padding: "8px 6px" }}>Acciones</th>
                </tr>
              </thead>
              <tbody>
                {collectors.map((c) => (
                  <tr key={c.userId} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: "10px 6px" }}>
                      <strong>
                        {c.firstName} {c.lastName}
                      </strong>
                      <div style={{ fontSize: 12, color: "#64748b" }}>{c.email}</div>
                    </td>
                    <td style={{ padding: "10px 6px" }}>
                      {flag(c.country)} {c.country}
                    </td>
                    <td style={{ padding: "10px 6px" }}>{c.kycStatus}</td>
                    <td style={{ padding: "10px 6px" }}>{c.linkStatus}</td>
                    <td style={{ padding: "10px 6px", display: "flex", gap: 8 }}>
                      {c.linkStatus !== "approved" ? (
                        <button type="button" className={s.btnPrimary} disabled={busyId === c.userId} onClick={() => approve(c)}>
                          Aprobar
                        </button>
                      ) : null}
                      {c.linkStatus !== "blocked" ? (
                        <button type="button" className={s.btnGhost} disabled={busyId === c.userId} onClick={() => block(c)}>
                          Bloquear
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Tabla de cobros recibidos + Exportar CSV */}
      <div className={s.card}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10, marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>Cobros de recaudadores ({collections.length})</h3>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <select value={countryFilter} onChange={(e) => setCountryFilter(e.target.value)} style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #cbd5e1" }}>
              <option value="all">Todos los países</option>
              <option value="BR">🇧🇷 Brasil</option>
              <option value="PE">🇵🇪 Perú</option>
              <option value="CL">🇨🇱 Chile</option>
              <option value="MX">🇲🇽 México</option>
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #cbd5e1" }}>
              <option value="all">Todos los estados</option>
              <option value="paid">Pagados</option>
              <option value="pending_settlement">Pendiente liquidación</option>
              <option value="pending">Pendientes</option>
              <option value="expired">Vencidos</option>
            </select>
            <button type="button" className={s.btnGhost} onClick={downloadCsv}>
              Descargar CSV
            </button>
          </div>
        </div>

        {collections.length === 0 ? (
          <p style={{ color: "#64748b", margin: 0, fontSize: 14 }}>No hay cobros para los filtros seleccionados.</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "1px solid #e2e8f0", color: "#64748b", fontSize: 12 }}>
                  <th style={{ padding: "8px 6px" }}>Fecha</th>
                  <th style={{ padding: "8px 6px" }}>Recaudador</th>
                  <th style={{ padding: "8px 6px" }}>Origen</th>
                  <th style={{ padding: "8px 6px" }}>Tasa</th>
                  <th style={{ padding: "8px 6px" }}>COP Acreditado</th>
                  <th style={{ padding: "8px 6px" }}>Estado / Ref</th>
                </tr>
              </thead>
              <tbody>
                {collections.map((c) => (
                  <tr key={c.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: "10px 6px" }}>{new Date(c.createdAt).toLocaleString("es-CO")}</td>
                    <td style={{ padding: "10px 6px" }}>
                      {flag(c.country)} {c.collectorName}
                    </td>
                    <td style={{ padding: "10px 6px" }}>{formatOrig(c.originalAmountMinor, c.originalCurrency)}</td>
                    <td style={{ padding: "10px 6px" }}>{c.appliedRate.toFixed(2)}</td>
                    <td style={{ padding: "10px 6px", fontWeight: 700, color: "#0f766e" }}>{formatCop(c.copAmountMinor)}</td>
                    <td style={{ padding: "10px 6px" }}>
                      <div>{c.status}</div>
                      {c.endToEndId ? <div style={{ fontSize: 11, color: "#64748b", fontFamily: "monospace" }}>{c.endToEndId}</div> : null}
                      {c.failureReason ? <div style={{ fontSize: 11, color: "#dc2626" }}>{c.failureReason}</div> : null}
                      {c.status === "pending_settlement" ? (
                        <button type="button" className={s.btnPrimary} style={{ marginTop: 4 }} disabled={busyId === c.id} onClick={() => retryCol(c.id)}>
                          Reintentar
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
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
    const amountCopMinor = Math.round(Number(amountCop.replace(",", ".")) * 100);
    if (!Number.isFinite(amountCopMinor) || amountCopMinor <= 0) return;
    setSubmitting(true);
    setErr(null);
    setOkMsg(null);
    try {
      const res = await empresasApi.createDispersion({
        destinationHolderName: holderName.trim(),
        destinationAccount: destinationAccount.trim(),
        amountCopMinor,
        reference: reference.trim() || undefined,
        idempotencyKey: `web_disp_${Date.now()}`,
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
      await load();
      onChanged();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo ejecutar la dispersión");
    } finally {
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
            type="number"
            min="1"
            step="0.01"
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
    setResolvingKey(true);
    try {
      const resolved = await empresasApi.resolveBreb(clean);
      if (resolved.holderName) setHolderName(resolved.holderName);
      if (resolved.bankName) setBankName(resolved.bankName);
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
