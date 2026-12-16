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
