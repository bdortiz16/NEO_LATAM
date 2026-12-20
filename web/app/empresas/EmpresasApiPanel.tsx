"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  empresasApi,
  EmpresasApiError,
  formatCop,
  type BusinessApiCertificatePayload,
  type BusinessApiClientItem,
  type BusinessApiDeclarations,
  type BusinessApiQuestionnaire,
  type BusinessApiScope,
  type BusinessApiStatusPayload,
  type BusinessApiUseCase,
  type BusinessApiVolumeRange,
  type CodeChallenge,
  type Overview,
} from "@/lib/empresas/api";
import s from "./empresas.module.css";

const errMsg = (e: unknown) => (e instanceof EmpresasApiError || e instanceof Error ? e.message : "Ocurrió un error inesperado.");

function formatCopInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (!digits) return "";
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function parseCopInputMinor(formatted: string): number {
  const digits = formatted.replace(/\D/g, "");
  return digits ? Math.round(Number(digits) * 100) : 0;
}

function minorToCopInput(minorStr: string): string {
  const pesos = Math.floor(Number(minorStr || "0") / 100);
  return pesos > 0 ? formatCopInput(String(pesos)) : "";
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("es-CO", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const SCOPE_INFO: Record<BusinessApiScope, { label: string; short: string; desc: string; tone: string }> = {
  "breb:read": {
    label: "Consultar (breb:read)",
    short: "Consultar",
    desc: "Consultar saldo COP, llave principal, cobros, QRs, movimientos, estado de dispersiones y resolver llaves en el directorio Bre-B.",
    tone: s.pillInfo,
  },
  "breb:generate": {
    label: "Generar (breb:generate)",
    short: "Generar",
    desc: "Crear códigos QR oficiales Bre-B (fijos o de cobro único), crear cuentas/cobros Bre-B independientes y desactivar cobros.",
    tone: s.pillOk,
  },
  "breb:disperse": {
    label: "Dispersar (breb:disperse)",
    short: "Dispersar",
    desc: "Ejecutar dispersiones y pagos inmediatos salientes por Bre-B desde el saldo COP con Idempotency-Key y límites de seguridad.",
    tone: s.pillWarn,
  },
};

const USE_CASES: { id: BusinessApiUseCase; title: string; desc: string }[] = [
  { id: "collections_qr", title: "Generar QRs y cobros Bre-B", desc: "Cobros dinámicos en checkout, facturas o puntos de venta." },
  { id: "dispersions_payouts", title: "Dispersiones por Bre-B", desc: "Pagos inmediatos a proveedores, aliados, nómina o clientes." },
  { id: "erp_reconciliation", title: "Consulta y conciliación ERP", desc: "Sincronización de saldos, pagos entrantes y comprobantes." },
  { id: "marketplace_gateway", title: "Integración en plataforma propia", desc: "Automatización en software o comercio electrónico propio." },
];

const VOLUMES: { id: BusinessApiVolumeRange; label: string }[] = [
  { id: "under_50m", label: "Menos de $50.000.000 COP / mes" },
  { id: "50m_250m", label: "Entre $50.000.000 y $250.000.000 COP / mes" },
  { id: "250m_1000m", label: "Entre $250.000.000 y $1.000.000.000 COP / mes" },
  { id: "over_1000m", label: "Más de $1.000.000.000 COP / mes" },
];

const DECLARATIONS_LIST: { key: keyof BusinessApiDeclarations; title: string; text: string }[] = [
  {
    key: "acceptedTerms",
    title: "Contrato Marco API Bre-B (v1.0-2026)",
    text: "He leído íntegramente y acepto en nombre de la empresa el Contrato Marco de Habilitación, Acceso y Uso de la API Bre-B con XATECH SERVICES S.A.S. (Neo).",
  },
  {
    key: "acceptedCredentialCustody",
    title: "Custodia exclusiva de Client ID y Client Secret",
    text: "Asumo la custodia exclusiva e indelegable de las credenciales API, me obligo a no exponer el Client Secret en frontend/apps y acepto la responsabilidad sobre toda operación autenticada con ellas.",
  },
  {
    key: "acceptedBrebRules",
    title: "Reglamento e irreversibilidad Bre-B (BanRep DSP-465)",
    text: "Conozco y acepto la regulación de interoperabilidad Bre-B (Circular Reglamentaria Externa DSP-465 del Banco de la República), el uso de Idempotency-Key y la irreversibilidad de dispersiones liquidadas.",
  },
  {
    key: "acceptedComplianceSagrilaft",
    title: "Origen lícito de fondos y SAGRILAFT / SARLAFT",
    text: "Declaro bajo juramento el origen y destino lícito de los recursos operados por API y autorizo controles preventivos SAGRILAFT/SARLAFT y bloqueos ante alertas de cumplimiento.",
  },
  {
    key: "acceptedDataProcessing",
    title: "Habeas Data (Ley 1581/2012) y Firma Electrónica (Ley 527/1999)",
    text: "Confirmo que contamos con autorización de pagadores/beneficiarios conforme a la Ley 1581 de 2012 y reconozco pleno valor probatorio a esta firma electrónica con OTP, IP y hash SHA-256 (Ley 527 de 1999 y Decreto 2364 de 2012).",
  },
];

function CopyBtn({ value, label = "Copiar" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={s.btnGhost}
      style={{ padding: "5px 10px", fontSize: 12 }}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        } catch {
          /* ignore */
        }
      }}
    >
      {copied ? "Copiado ✓" : label}
    </button>
  );
}

/**
 * Panel exclusivo Web de Neo Empresas: API Bre-B (Generar · Consultar · Dispersar)
 * con proceso legal completo (cuestionario, contrato marco, firma electrónica OTP + SHA-256)
 * y gestión de credenciales OAuth 2.0 (Client ID + Client Secret scrypt).
 */
export function EmpresasApiPanel({
  business,
  onCountChange,
}: {
  business: Overview["business"];
  onCountChange?: (activeCount: number) => void;
}) {
  const [status, setStatus] = useState<BusinessApiStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<"credentials" | "docs" | "logs">("credentials");

  // Modales del panel activo
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<BusinessApiClientItem | null>(null);
  const [rotating, setRotating] = useState<BusinessApiClientItem | null>(null);
  const [revoking, setRevoking] = useState<BusinessApiClientItem | null>(null);
  const [revealed, setRevealed] = useState<{
    title: string;
    clientId: string;
    clientSecret: string;
    webhookSecret?: string | null;
  } | null>(null);
  const [certificate, setCertificate] = useState<BusinessApiCertificatePayload | null>(null);
  const [loadingCert, setLoadingCert] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await empresasApi.apiStatus();
      setStatus(res);
      setErr(null);
      onCountChange?.(res.clients.filter((c) => c.status === "active").length);
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function openCertificate() {
    setLoadingCert(true);
    setErr(null);
    try {
      setCertificate(await empresasApi.apiCertificate());
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setLoadingCert(false);
    }
  }

  async function togglePause(c: BusinessApiClientItem) {
    setBusyActionId(c.id);
    setErr(null);
    try {
      const next = c.status === "active" ? "paused" : "active";
      await empresasApi.apiUpdateClient(c.id, { status: next });
      setBanner(next === "paused" ? `Credencial «${c.name}» pausada. Sus tokens activos fueron invalidados.` : `Credencial «${c.name}» reactivada.`);
      await load();
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusyActionId(null);
    }
  }

  if (loading) {
    return (
      <div className={s.card}>
        <div className={s.muted}>Cargando consola de API Bre-B…</div>
      </div>
    );
  }

  if (err && !status) {
    return (
      <div className={s.card}>
        <div className={s.error}>{err}</div>
        <button type="button" className={s.btnGhost} style={{ marginTop: 12 }} onClick={() => void load()}>
          Reintentar
        </button>
      </div>
    );
  }

  if (!status) return null;

  if (status.businessStatus !== "approved") {
    return (
      <div className={s.card}>
        <h2>API Bre-B · Solo para empresas activas</h2>
        <p className={s.muted} style={{ marginTop: 6, lineHeight: 1.6 }}>
          Cuando aprobemos la verificación de <strong>{business.legalName}</strong> podrás aceptar los términos legales y generar tus credenciales
          <strong> Client ID</strong> y <strong>Client Secret</strong> para consumir los servicios Bre-B desde tus servidores.
        </p>
      </div>
    );
  }

  const hasCurrentAgreement = Boolean(status.agreement?.isCurrentVersion);
  const activeClients = status.clients.filter((c) => c.status === "active");
  const totalRequests = status.clients.reduce((acc, c) => acc + c.requestCount, 0);

  // Si aún no ha firmado la versión legal vigente, obligamos el wizard legal de 3 pasos.
  if (!hasCurrentAgreement) {
    return (
      <LegalOnboardingWizard
        business={business}
        termsVersion={status.termsVersion}
        onAccepted={async (cert) => {
          setCertificate(cert);
          setBanner(`Contrato legal ${cert.certificateNumber} firmado electrónicamente. Ya puedes crear tus credenciales API Bre-B.`);
          await load();
        }}
      />
    );
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Encabezado principal API Bre-B */}
      <div
        className={s.card}
        style={{
          background: "linear-gradient(135deg, #0b1238 0%, #142566 60%, #1c3599 100%)",
          color: "#ffffff",
          border: "none",
          padding: "24px 26px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16, flexWrap: "wrap" }}>
          <div style={{ maxWidth: 640 }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 11.5, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#93c5fd" }}>
              <span>Solo Web · OAuth 2.0 Client Credentials</span>
              <span>·</span>
              <span>Bre-B Colombia</span>
            </div>
            <h2 style={{ color: "#ffffff", fontSize: 22, margin: "8px 0 6px" }}>API Bre-B de Neo Empresas</h2>
            <p style={{ margin: 0, color: "rgba(255,255,255,0.82)", fontSize: 13.5, lineHeight: 1.55 }}>
              Conecta tu backend o ERP para <strong>generar</strong> QRs y cobros Bre-B, <strong>consultar</strong> saldos, movimientos y
              directorio en tiempo real, y <strong>dispersar</strong> fondos COP con idempotencia, lista blanca de IPs y límites por credencial.
            </p>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
              <code
                style={{
                  background: "rgba(255,255,255,0.12)",
                  color: "#ffffff",
                  padding: "6px 11px",
                  borderRadius: 9,
                  fontSize: 12.5,
                  border: "1px solid rgba(255,255,255,0.18)",
                }}
              >
                {status.baseUrl}
              </code>
              <CopyBtn value={status.baseUrl} label="Copiar URL base" />
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className={s.btnGhost}
              disabled={loadingCert}
              style={{ background: "rgba(255,255,255,0.12)", color: "#ffffff", borderColor: "rgba(255,255,255,0.28)" }}
              onClick={() => void openCertificate()}
            >
              {loadingCert ? "Cargando…" : "Ver contrato firmado"}
            </button>
            <button
              type="button"
              className={s.btn}
              style={{ background: "#ff6a3d", color: "#ffffff" }}
              onClick={() => {
                setErr(null);
                setShowCreate(true);
              }}
            >
              + Crear credencial API
            </button>
          </div>
        </div>
      </div>

      {banner ? (
        <div className={s.notice} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <span>{banner}</span>
          <button type="button" className={s.btnGhost} style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => setBanner(null)}>
            Cerrar
          </button>
        </div>
      ) : null}
      {err ? <div className={s.error}>{err}</div> : null}

      {/* KPIs */}
      <div className={s.kpiRow} style={{ marginBottom: 0 }}>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Credenciales activas</div>
          <div className={s.kpiVal}>{activeClients.length}</div>
          <div className={s.kpiSub}>Máx. 10 activas/pausadas</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Consumo API acumulado</div>
          <div className={s.kpiVal}>{totalRequests.toLocaleString("es-CO")}</div>
          <div className={s.kpiSub}>Peticiones autenticadas</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Certificado legal</div>
          <div className={s.kpiVal} style={{ fontSize: 15, marginTop: 10 }}>
            {status.agreement?.certificateNumber}
          </div>
          <div className={s.kpiSub}>v{status.agreement?.termsVersion} · SHA-256 verificado</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Seguridad activa</div>
          <div className={s.kpiVal} style={{ fontSize: 15, marginTop: 10 }}>
            OAuth 2.0 + scrypt
          </div>
          <div className={s.kpiSub}>Token {Math.round(status.tokenTtlSeconds / 60)} min · Revocación instantánea</div>
        </div>
      </div>

      {/* Sub-pestañas */}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {(
          [
            ["credentials", `Credenciales (${status.clients.length})`],
            ["docs", "Documentación e integración"],
            ["logs", `Auditoría de llamadas (${status.recentLogs.length})`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={subTab === id ? s.btn : s.btnGhost}
            style={{ padding: "9px 15px", fontSize: 13 }}
            onClick={() => setSubTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === "credentials" ? (
        <div className={s.card} style={{ display: "grid", gap: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2>Credenciales API (Client ID y Client Secret)</h2>
              <div className={s.muted}>
                Cada credencial usa un <strong>Client ID</strong> público y un <strong>Client Secret</strong> cifrado con hash irreversible
                (solo visible una vez al crear o rotar).
              </div>
            </div>
            <button type="button" className={s.btn} onClick={() => setShowCreate(true)}>
              + Nueva credencial
            </button>
          </div>

          {status.clients.length === 0 ? (
            <div
              style={{
                border: "1.5px dashed #cbd5e1",
                borderRadius: 14,
                padding: "32px 20px",
                textAlign: "center",
                background: "#f8fafc",
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 15, color: "#0f172a" }}>Aún no has creado ninguna credencial API</div>
              <p className={s.muted} style={{ maxWidth: 460, margin: "6px auto 16px" }}>
                Crea tu primer par <strong>Client ID / Client Secret</strong> definiendo los permisos exactos (consultar, generar y/o
                dispersar), límites diarios e IPs autorizadas.
              </p>
              <button type="button" className={s.btn} onClick={() => setShowCreate(true)}>
                Crear primera credencial API
              </button>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {status.clients.map((c) => {
                const statusPill =
                  c.status === "active"
                    ? { label: "Activa", cls: s.pillOk }
                    : c.status === "paused"
                      ? { label: "Pausada", cls: s.pillWarn }
                      : { label: "Revocada", cls: s.pillBad };
                const canDisperse = c.scopes.includes("breb:disperse");
                return (
                  <div
                    key={c.id}
                    style={{
                      border: "1px solid #e2e8f0",
                      borderRadius: 14,
                      padding: 16,
                      background: c.status === "revoked" ? "#f8fafc" : "#ffffff",
                      opacity: c.status === "revoked" ? 0.72 : 1,
                      display: "grid",
                      gap: 12,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong style={{ fontSize: 15.5, color: "#0f172a" }}>{c.name}</strong>
                          <span className={`${s.pill} ${statusPill.cls}`}>{statusPill.label}</span>
                          <span className={`${s.pill} ${s.pillInfo}`}>{c.environment === "live" ? "Producción" : "Sandbox"}</span>
                        </div>
                        <div className={s.muted} style={{ fontSize: 12, marginTop: 4 }}>
                          Creada el {fmtDateTime(c.createdAt)} · {c.requestCount.toLocaleString("es-CO")} peticiones
                          {c.lastUsedAt ? ` · Último uso: ${fmtDateTime(c.lastUsedAt)} (${c.lastUsedIp ?? "—"})` : " · Sin uso todavía"}
                        </div>
                      </div>
                      {c.status !== "revoked" ? (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button type="button" className={s.btnGhost} style={{ padding: "6px 11px", fontSize: 12.5 }} onClick={() => setEditing(c)}>
                            Configurar
                          </button>
                          <button
                            type="button"
                            className={s.btnGhost}
                            style={{ padding: "6px 11px", fontSize: 12.5 }}
                            disabled={busyActionId === c.id}
                            onClick={() => void togglePause(c)}
                          >
                            {c.status === "active" ? "Pausar" : "Reactivar"}
                          </button>
                          <button type="button" className={s.btnGhost} style={{ padding: "6px 11px", fontSize: 12.5 }} onClick={() => setRotating(c)}>
                            Rotar Secret
                          </button>
                          <button
                            type="button"
                            className={s.btnGhost}
                            style={{ padding: "6px 11px", fontSize: 12.5, color: "#be123c", borderColor: "#fecdd3" }}
                            onClick={() => setRevoking(c)}
                          >
                            Revocar
                          </button>
                        </div>
                      ) : c.revokedReason ? (
                        <div className={s.muted} style={{ fontSize: 12 }}>
                          Motivo: {c.revokedReason}
                        </div>
                      ) : null}
                    </div>

                    {/* Client ID & masked secret */}
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                        gap: 10,
                        background: "#f8f9fc",
                        border: "1px solid #e5e8f0",
                        borderRadius: 11,
                        padding: 12,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>Client ID</div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
                          <code style={{ fontSize: 13, fontWeight: 700, color: "#1e3a8a", wordBreak: "break-all" }}>{c.clientId}</code>
                          <CopyBtn value={c.clientId} />
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>Client Secret</div>
                        <div style={{ marginTop: 6, fontSize: 13, fontFamily: "var(--font-mono)", color: "#475569" }}>
                          {c.secretPrefix}••••••••••••••••••••••••
                        </div>
                      </div>
                    </div>

                    {/* Permisos, límites, IPs y webhook */}
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      {c.scopes.map((sc) => (
                        <span key={sc} className={`${s.pill} ${SCOPE_INFO[sc].tone}`}>
                          {SCOPE_INFO[sc].label}
                        </span>
                      ))}
                      <span className={s.pill} style={{ background: "#f1f5f9", color: "#334155" }}>
                        IPs: {c.allowedIps.length ? `${c.allowedIps.length} restringida(s)` : "Sin restricción"}
                      </span>
                      {c.webhookUrl ? (
                        <span className={s.pill} style={{ background: "#ecfdf5", color: "#047857" }}>
                          Webhook HTTPS activo
                        </span>
                      ) : null}
                    </div>

                    {canDisperse ? (
                      <div style={{ fontSize: 12.5, color: "#475569", display: "flex", gap: 16, flexWrap: "wrap" }}>
                        <span>
                          <strong>Tope por dispersión:</strong> {formatCop(c.maxDisbursementMinor)}
                        </span>
                        <span>
                          <strong>Límite diario:</strong> {formatCop(c.dailyDisbursementLimitMinor)}
                        </span>
                        <span>
                          <strong>Dispersado hoy (Bogotá):</strong> {formatCop(c.dailyDispersedMinor)}
                        </span>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : subTab === "docs" ? (
        <ApiDocsSection baseUrl={status.baseUrl} clients={status.clients} />
      ) : (
        <div className={s.card} style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
            <div>
              <h2>Auditoría de llamadas API</h2>
              <div className={s.muted}>Últimas 50 operaciones autenticadas o rechazadas sobre tus credenciales Bre-B.</div>
            </div>
            <button type="button" className={s.btnGhost} style={{ padding: "7px 12px", fontSize: 12.5 }} onClick={() => void load()}>
              Actualizar
            </button>
          </div>
          {status.recentLogs.length === 0 ? (
            <div className={s.muted} style={{ padding: "20px 0" }}>
              Todavía no hay llamadas registradas en la API.
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid #e5e8f0", color: "#64748b", fontSize: 12 }}>
                    <th style={{ padding: "8px 10px" }}>Fecha</th>
                    <th style={{ padding: "8px 10px" }}>Credencial</th>
                    <th style={{ padding: "8px 10px" }}>Operación</th>
                    <th style={{ padding: "8px 10px" }}>Estado</th>
                    <th style={{ padding: "8px 10px" }}>Monto</th>
                    <th style={{ padding: "8px 10px" }}>IP origen</th>
                  </tr>
                </thead>
                <tbody>
                  {status.recentLogs.map((l) => (
                    <tr key={l.id} style={{ borderBottom: "1px solid #f1f5f9" }}>
                      <td style={{ padding: "9px 10px", whiteSpace: "nowrap" }}>{fmtDateTime(l.createdAt)}</td>
                      <td style={{ padding: "9px 10px" }}>
                        <strong>{l.clientName}</strong>
                        <div style={{ fontSize: 11.5, color: "#64748b", fontFamily: "var(--font-mono)" }}>{l.clientId}</div>
                      </td>
                      <td style={{ padding: "9px 10px" }}>
                        <code style={{ fontSize: 12 }}>
                          {l.method} {l.path}
                        </code>
                        <div style={{ fontSize: 11.5, color: "#64748b" }}>
                          {l.action}
                          {l.referenceId ? ` · ${l.referenceId}` : ""}
                        </div>
                      </td>
                      <td style={{ padding: "9px 10px" }}>
                        <span className={`${s.pill} ${l.statusCode < 300 ? s.pillOk : l.statusCode < 500 ? s.pillWarn : s.pillBad}`}>
                          {l.statusCode}
                        </span>
                      </td>
                      <td style={{ padding: "9px 10px", whiteSpace: "nowrap" }}>{l.amountMinor ? formatCop(l.amountMinor) : "—"}</td>
                      <td style={{ padding: "9px 10px", fontFamily: "var(--font-mono)", fontSize: 12 }}>{l.ip}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Modales */}
      {showCreate ? (
        <CreateClientModal
          features={status.features}
          defaults={status.defaults}
          onClose={() => setShowCreate(false)}
          onCreated={async (res) => {
            setShowCreate(false);
            setRevealed({
              title: `Credencial «${res.client.name}» creada`,
              clientId: res.client.clientId,
              clientSecret: res.clientSecret,
              webhookSecret: res.webhookSecret,
            });
            await load();
          }}
        />
      ) : null}

      {editing ? (
        <EditClientModal
          client={editing}
          features={status.features}
          onClose={() => setEditing(null)}
          onSaved={async (res) => {
            setEditing(null);
            if (res.webhookSecret) {
              setRevealed({
                title: `Webhook Secret actualizado · ${res.client.name}`,
                clientId: res.client.clientId,
                clientSecret: "(sin cambios — conserva tu Client Secret actual)",
                webhookSecret: res.webhookSecret,
              });
            } else {
              setBanner(`Configuración de «${res.client.name}» guardada.`);
            }
            await load();
          }}
        />
      ) : null}

      {rotating ? (
        <RotateSecretModal
          client={rotating}
          onClose={() => setRotating(null)}
          onRotated={async (res) => {
            setRotating(null);
            setRevealed({
              title: `Client Secret rotado · ${res.client.name}`,
              clientId: res.client.clientId,
              clientSecret: res.clientSecret,
            });
            await load();
          }}
        />
      ) : null}

      {revoking ? (
        <RevokeClientModal
          client={revoking}
          onClose={() => setRevoking(null)}
          onRevoked={async () => {
            const name = revoking.name;
            setRevoking(null);
            setBanner(`Credencial «${name}» revocada permanentemente.`);
            await load();
          }}
        />
      ) : null}

      {revealed ? (
        <SecretRevealModal
          baseUrl={status.baseUrl}
          title={revealed.title}
          clientId={revealed.clientId}
          clientSecret={revealed.clientSecret}
          webhookSecret={revealed.webhookSecret}
          onClose={() => setRevealed(null)}
        />
      ) : null}

      {certificate ? <CertificateModal certificate={certificate} onClose={() => setCertificate(null)} /> : null}
    </div>
  );
}

// ───────────── Wizard Legal de 3 Pasos (Cuestionario + Contrato + Firma Electrónica OTP) ─────────────

function LegalOnboardingWizard({
  business,
  termsVersion,
  onAccepted,
}: {
  business: Overview["business"];
  termsVersion: string;
  onAccepted: (cert: BusinessApiCertificatePayload) => Promise<void>;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [signerName, setSignerName] = useState(business.representativeName || "");
  const [signerRole, setSignerRole] = useState("Representante Legal");
  const [signerDocType, setSignerDocType] = useState<"CC" | "CE" | "PA">("CC");
  const [signerDocNumber, setSignerDocNumber] = useState("");
  const [hasLegalAuthority, setHasLegalAuthority] = useState<"yes" | "no" | "">("");
  const [useCases, setUseCases] = useState<BusinessApiUseCase[]>(["collections_qr", "dispersions_payouts"]);
  const [secretStorageConfirmed, setSecretStorageConfirmed] = useState(false);
  const [estimatedMonthlyVolumeCop, setEstimatedMonthlyVolumeCop] = useState<BusinessApiVolumeRange>("50m_250m");
  const [securityEmail, setSecurityEmail] = useState(business.email || "");

  const [contractMd, setContractMd] = useState("");
  const [documentSha256, setDocumentSha256] = useState("");
  const [declarations, setDeclarations] = useState<BusinessApiDeclarations>({
    acceptedTerms: false,
    acceptedCredentialCustody: false,
    acceptedBrebRules: false,
    acceptedComplianceSagrilaft: false,
    acceptedDataProcessing: false,
  });

  const [otp, setOtp] = useState<CodeChallenge | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const questionnaire: BusinessApiQuestionnaire = {
    signerName: signerName.trim(),
    signerRole: signerRole.trim(),
    signerDocType,
    signerDocNumber: signerDocNumber.trim(),
    hasLegalAuthority: hasLegalAuthority === "yes",
    useCases,
    secretStorageConfirmed,
    estimatedMonthlyVolumeCop,
    securityEmail: securityEmail.trim(),
  };

  const allDeclarationsChecked = Object.values(declarations).every(Boolean);

  function toggleUseCase(uc: BusinessApiUseCase) {
    setUseCases((prev) => (prev.includes(uc) ? prev.filter((x) => x !== uc) : [...prev, uc]));
  }

  async function goToContract(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (hasLegalAuthority !== "yes") {
      setErr("Solo un representante legal o apoderado con facultades expresas puede habilitar la API Bre-B de la empresa.");
      return;
    }
    if (useCases.length === 0) {
      setErr("Selecciona al menos un caso de uso para tu integración API.");
      return;
    }
    if (!secretStorageConfirmed) {
      setErr("Debes confirmar el compromiso de custodia segura del Client Secret en backend.");
      return;
    }
    setBusy(true);
    try {
      const prev = await empresasApi.apiPreviewAgreement(questionnaire);
      setContractMd(prev.documentMarkdown);
      setDocumentSha256(prev.documentSha256);
      setStep(2);
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function sendSignOtp() {
    setErr(null);
    setBusy(true);
    try {
      setOtp(await empresasApi.apiAgreementOtp());
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function submitSignature(e: FormEvent) {
    e.preventDefault();
    if (!otp) return;
    setErr(null);
    setBusy(true);
    try {
      const cert = await empresasApi.apiAcceptAgreement({
        questionnaire,
        declarations,
        documentSha256,
        otpId: otp.otpId,
        code,
      });
      await onAccepted(cert);
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Banner introductorio */}
      <div
        className={s.card}
        style={{
          background: "linear-gradient(135deg, #0b1238 0%, #17348a 100%)",
          color: "#ffffff",
          border: "none",
        }}
      >
        <div style={{ fontSize: 11.5, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#93c5fd" }}>
          Habilitación Legal Obligatoria · Versión {termsVersion}
        </div>
        <h2 style={{ color: "#ffffff", fontSize: 21, margin: "6px 0" }}>Activa la API Bre-B de Neo Empresas</h2>
        <p style={{ margin: 0, color: "rgba(255,255,255,0.85)", fontSize: 13.5, lineHeight: 1.55, maxWidth: 740 }}>
          Antes de crear credenciales <strong>Client ID</strong> y <strong>Client Secret</strong> para <strong>generar</strong>,{" "}
          <strong>consultar</strong> y <strong>dispersar</strong> por Bre-B, debemos verificar tus facultades legales y suscribir
          electrónicamente el <strong>Contrato Marco API Bre-B</strong> (Ley 527 de 1999, Decreto 2364 de 2012, Circular DSP-465 del Banco de
          la República y Ley 1581 de 2012).
        </p>

        {/* Stepper */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10, marginTop: 18 }}>
          {[
            { n: 1, t: "1. Cuestionario legal y técnico" },
            { n: 2, t: "2. Contrato y declaraciones" },
            { n: 3, t: "3. Firma electrónica OTP" },
          ].map((item) => {
            const active = step === item.n;
            const done = step > item.n;
            return (
              <div
                key={item.n}
                style={{
                  padding: "10px 12px",
                  borderRadius: 11,
                  fontSize: 12.5,
                  fontWeight: 700,
                  background: active ? "#ffffff" : done ? "rgba(74,222,128,0.18)" : "rgba(255,255,255,0.1)",
                  color: active ? "#0b1238" : "#ffffff",
                  border: active ? "1px solid #ffffff" : "1px solid rgba(255,255,255,0.18)",
                }}
              >
                {done ? "✓ " : ""}
                {item.t}
              </div>
            );
          })}
        </div>
      </div>

      {err ? <div className={s.error}>{err}</div> : null}

      {step === 1 ? (
        <form className={s.card} style={{ display: "grid", gap: 18 }} onSubmit={goToContract}>
          <div>
            <h2>Paso 1 · Cuestionario de autorización, uso y custodia</h2>
            <div className={s.muted}>
              Esta información quedará incorporada en el contrato marco y en el certificado legal de <strong>{business.legalName}</strong> (NIT{" "}
              {business.nit}).
            </div>
          </div>

          <div className={s.row2}>
            <label className={s.field}>
              Nombre completo del firmante autorizado
              <input required value={signerName} onChange={(e) => setSignerName(e.target.value)} placeholder="Nombre y apellidos completos" />
            </label>
            <label className={s.field}>
              Cargo / Calidad legal
              <input required value={signerRole} onChange={(e) => setSignerRole(e.target.value)} placeholder="Representante Legal, Gerente, CTO" />
            </label>
          </div>

          <div className={s.row2}>
            <label className={s.field}>
              Tipo de documento del firmante
              <select value={signerDocType} onChange={(e) => setSignerDocType(e.target.value as "CC" | "CE" | "PA")}>
                <option value="CC">Cédula de Ciudadanía (CC)</option>
                <option value="CE">Cédula de Extranjería (CE)</option>
                <option value="PA">Pasaporte (PA)</option>
              </select>
            </label>
            <label className={s.field}>
              Número de documento del firmante
              <input required value={signerDocNumber} onChange={(e) => setSignerDocNumber(e.target.value)} placeholder="Sin puntos ni espacios" />
            </label>
          </div>

          <div className={s.row2}>
            <label className={s.field}>
              Correo técnico / alertas de seguridad API
              <input
                required
                type="email"
                value={securityEmail}
                onChange={(e) => setSecurityEmail(e.target.value)}
                placeholder="seguridad@tuempresa.com"
              />
            </label>
            <label className={s.field}>
              Volumen mensual estimado por API (COP)
              <select
                value={estimatedMonthlyVolumeCop}
                onChange={(e) => setEstimatedMonthlyVolumeCop(e.target.value as BusinessApiVolumeRange)}
              >
                {VOLUMES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Pregunta facultades */}
          <div style={{ display: "grid", gap: 8, padding: 14, borderRadius: 12, background: "#f8f9fc", border: "1px solid #e5e8f0" }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>
              ¿Cuentas con facultades legales o autorización expresa de la representación legal de {business.legalName} para habilitar la API y
              autorizar dispersiones automáticas de fondos?
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                className={hasLegalAuthority === "yes" ? s.btn : s.btnGhost}
                style={{ padding: "8px 14px", fontSize: 13 }}
                onClick={() => setHasLegalAuthority("yes")}
              >
                Sí, tengo facultades / autorización expresa
              </button>
              <button
                type="button"
                className={hasLegalAuthority === "no" ? s.btn : s.btnGhost}
                style={{
                  padding: "8px 14px",
                  fontSize: 13,
                  ...(hasLegalAuthority === "no" ? { background: "#be123c" } : {}),
                }}
                onClick={() => setHasLegalAuthority("no")}
              >
                No cuento con autorización
              </button>
            </div>
            {hasLegalAuthority === "no" ? (
              <div className={s.error} style={{ marginTop: 4 }}>
                Por regulación y seguridad financiera, esta habilitación debe realizarla el representante legal o un apoderado expresamente
                autorizado por la empresa.
              </div>
            ) : null}
          </div>

          {/* Casos de uso */}
          <div style={{ display: "grid", gap: 8 }}>
            <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>¿Qué servicios Bre-B vas a integrar por API?</div>
            <div className={s.row2}>
              {USE_CASES.map((uc) => {
                const checked = useCases.includes(uc.id);
                return (
                  <label
                    key={uc.id}
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "flex-start",
                      padding: 12,
                      borderRadius: 12,
                      border: checked ? "1.5px solid #2b3bff" : "1px solid #d8deea",
                      background: checked ? "#eef1ff" : "#ffffff",
                      cursor: "pointer",
                    }}
                  >
                    <input type="checkbox" checked={checked} onChange={() => toggleUseCase(uc.id)} style={{ marginTop: 3 }} />
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13, color: "#0f172a" }}>{uc.title}</div>
                      <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>{uc.desc}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Pregunta custodia */}
          <label
            style={{
              display: "flex",
              gap: 10,
              alignItems: "flex-start",
              padding: 14,
              borderRadius: 12,
              background: secretStorageConfirmed ? "#ecfdf5" : "#fff7ed",
              border: secretStorageConfirmed ? "1px solid #86efac" : "1px solid #fed7aa",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={secretStorageConfirmed}
              onChange={(e) => setSecretStorageConfirmed(e.target.checked)}
              style={{ marginTop: 3 }}
            />
            <div style={{ fontSize: 13, color: "#0f172a", lineHeight: 1.5 }}>
              <strong>Confirmación técnica de custodia segura:</strong> Confirmo que el <code>client_secret</code> se almacenará únicamente en
              servidores backend seguros o gestores de secretos (AWS Secrets Manager, Vault, variables de entorno privadas) y{" "}
              <strong>jamás</strong> en código frontend, navegadores, apps móviles ni repositorios públicos.
            </div>
          </label>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className={s.btn} disabled={busy || hasLegalAuthority !== "yes" || !secretStorageConfirmed}>
              {busy ? "Generando contrato legal…" : "Revisar Contrato Marco API Bre-B →"}
            </button>
          </div>
        </form>
      ) : step === 2 ? (
        <div className={s.card} style={{ display: "grid", gap: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2>Paso 2 · Lectura del Contrato Marco y Declaraciones Legales</h2>
              <div className={s.muted}>
                Revisa el texto completo generado para tu empresa y marca todas las casillas de aceptación obligatoria.
              </div>
            </div>
            <button type="button" className={s.btnGhost} onClick={() => setStep(1)}>
              ← Editar cuestionario
            </button>
          </div>

          <div style={{ fontSize: 12, color: "#475569", background: "#f1f5f9", padding: "8px 12px", borderRadius: 9 }}>
            <strong>Huella de integridad SHA-256 del documento:</strong>{" "}
            <code style={{ wordBreak: "break-all", fontSize: 11.5 }}>{documentSha256}</code>
          </div>

          <div
            style={{
              maxHeight: 380,
              overflowY: "auto",
              padding: "18px 20px",
              borderRadius: 12,
              border: "1px solid #cbd5e1",
              background: "#fafbfe",
              fontSize: 13.5,
              lineHeight: 1.65,
              color: "#1e293b",
              whiteSpace: "pre-wrap",
            }}
          >
            {contractMd}
          </div>

          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ fontWeight: 700, fontSize: 14, color: "#0f172a" }}>Declaraciones y aceptaciones legales obligatorias</div>
            {DECLARATIONS_LIST.map((d) => {
              const checked = declarations[d.key];
              return (
                <label
                  key={d.key}
                  style={{
                    display: "flex",
                    gap: 10,
                    alignItems: "flex-start",
                    padding: 12,
                    borderRadius: 11,
                    border: checked ? "1.5px solid #2b3bff" : "1px solid #d8deea",
                    background: checked ? "#eef1ff" : "#ffffff",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setDeclarations((prev) => ({ ...prev, [d.key]: e.target.checked }))}
                    style={{ marginTop: 3 }}
                  />
                  <div style={{ fontSize: 13, lineHeight: 1.5 }}>
                    <strong style={{ display: "block", color: "#0f172a" }}>{d.title}</strong>
                    <span style={{ color: "#334155" }}>{d.text}</span>
                  </div>
                </label>
              );
            })}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <button type="button" className={s.btnGhost} onClick={() => setStep(1)}>
              ← Volver
            </button>
            <button
              type="button"
              className={s.btn}
              disabled={!allDeclarationsChecked}
              onClick={() => {
                setErr(null);
                setStep(3);
              }}
            >
              Continuar a Firma Electrónica con OTP →
            </button>
          </div>
        </div>
      ) : (
        <form className={s.card} style={{ display: "grid", gap: 16 }} onSubmit={submitSignature}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div>
              <h2>Paso 3 · Firma Electrónica con Código OTP</h2>
              <div className={s.muted}>
                Conforme a la Ley 527 de 1999 y el Decreto 2364 de 2012, confirmaremos tu identidad enviando un código de 6 dígitos al correo
                corporativo registrado.
              </div>
            </div>
            <button type="button" className={s.btnGhost} onClick={() => setStep(2)}>
              ← Volver al contrato
            </button>
          </div>

          <div style={{ padding: 14, borderRadius: 12, background: "#f8f9fc", border: "1px solid #e5e8f0", fontSize: 13, display: "grid", gap: 6 }}>
            <div>
              <strong>Empresa:</strong> {business.legalName} (NIT {business.nit})
            </div>
            <div>
              <strong>Firmante:</strong> {questionnaire.signerName} · {questionnaire.signerRole} ({questionnaire.signerDocType}{" "}
              {questionnaire.signerDocNumber})
            </div>
            <div>
              <strong>Correo corporativo para OTP:</strong> {business.email}
            </div>
            <div>
              <strong>Huella SHA-256 del contrato:</strong> <code style={{ fontSize: 11.5, wordBreak: "break-all" }}>{documentSha256}</code>
            </div>
          </div>

          {!otp ? (
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <button type="button" className={s.btn} disabled={busy} onClick={() => void sendSignOtp()}>
                {busy ? "Enviando código…" : "Enviar código OTP al correo corporativo"}
              </button>
              <span className={s.muted} style={{ fontSize: 12.5 }}>
                Se enviará a {business.email}
              </span>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 14, maxWidth: 420 }}>
              <div className={s.notice}>
                Enviamos el código de firma electrónica de 6 dígitos a <strong>{otp.maskedEmail}</strong>.
              </div>
              <label className={s.field}>
                Código OTP de 6 dígitos
                <input
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  style={{ letterSpacing: "0.3em", fontSize: 20, textAlign: "center" }}
                />
              </label>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button type="submit" className={s.btn} disabled={busy || code.length !== 6}>
                  {busy ? "Firmando y guardando…" : "Firmar y guardar aceptación legal"}
                </button>
                <button type="button" className={s.btnGhost} disabled={busy} onClick={() => void sendSignOtp()}>
                  Reenviar código
                </button>
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  );
}

// ───────────── Modales de Gestión de Credenciales ─────────────

const MODAL_BACKDROP: React.CSSProperties = {
  position: "fixed",
  inset: 0,
  background: "rgba(11, 18, 56, 0.56)",
  backdropFilter: "blur(4px)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 16,
  zIndex: 100,
};

const MODAL_BOX: React.CSSProperties = {
  background: "#ffffff",
  borderRadius: 18,
  maxWidth: 620,
  width: "100%",
  maxHeight: "90vh",
  overflowY: "auto",
  padding: 24,
  boxShadow: "0 24px 60px rgba(11, 18, 56, 0.28)",
  display: "grid",
  gap: 16,
};

function CreateClientModal({
  features,
  defaults,
  onClose,
  onCreated,
}: {
  features: BusinessApiStatusPayload["features"];
  defaults: BusinessApiStatusPayload["defaults"];
  onClose: () => void;
  onCreated: (res: { client: BusinessApiClientItem; clientSecret: string; webhookSecret: string | null }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<BusinessApiScope[]>(() => {
    const initial: BusinessApiScope[] = ["breb:read"];
    if (features.receiveBreb) initial.push("breb:generate");
    return initial;
  });
  const [allowedIpsText, setAllowedIpsText] = useState("");
  const [maxOpCop, setMaxOpCop] = useState(minorToCopInput(defaults.maxDisbursementMinor));
  const [dailyCop, setDailyCop] = useState(minorToCopInput(defaults.dailyDisbursementLimitMinor));
  const [webhookUrl, setWebhookUrl] = useState("");
  const [otp, setOtp] = useState<CodeChallenge | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function toggleScope(sc: BusinessApiScope) {
    setScopes((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]));
  }

  async function requestOtp() {
    setErr(null);
    if (name.trim().length < 2) {
      setErr("Escribe un nombre para identificar la credencial (ej. Backend Producción).");
      return;
    }
    if (scopes.length === 0) {
      setErr("Selecciona al menos un permiso.");
      return;
    }
    setBusy(true);
    try {
      setOtp(await empresasApi.apiClientOtp());
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!otp) return;
    setErr(null);
    setBusy(true);
    try {
      const allowedIps = allowedIpsText
        .split(/[\s,;]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const res = await empresasApi.apiCreateClient({
        name: name.trim(),
        scopes,
        allowedIps,
        maxDisbursementMinor: parseCopInputMinor(maxOpCop) || null,
        dailyDisbursementLimitMinor: parseCopInputMinor(dailyCop) || null,
        webhookUrl: webhookUrl.trim() || null,
        otpId: otp.otpId,
        code,
      });
      await onCreated(res);
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={MODAL_BACKDROP} role="dialog" aria-modal="true" aria-label="Crear credencial API">
      <form style={MODAL_BOX} onSubmit={submit}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Crear credencial API Bre-B</h2>
          <button type="button" className={s.btnGhost} style={{ padding: "5px 10px" }} onClick={onClose}>
            ✕
          </button>
        </div>

        <label className={s.field}>
          Nombre de la credencial / integración
          <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej. ERP Contable · Producción" />
        </label>

        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#0f172a" }}>Permisos (Scopes · mínimo privilegio)</div>
          {(["breb:read", "breb:generate", "breb:disperse"] as BusinessApiScope[]).map((sc) => {
            const disabled = (sc === "breb:generate" && !features.receiveBreb) || (sc === "breb:disperse" && !features.sendBreb);
            const checked = scopes.includes(sc);
            return (
              <label
                key={sc}
                style={{
                  display: "flex",
                  gap: 10,
                  alignItems: "flex-start",
                  padding: 11,
                  borderRadius: 11,
                  border: checked ? "1.5px solid #2b3bff" : "1px solid #d8deea",
                  background: disabled ? "#f1f5f9" : checked ? "#eef1ff" : "#ffffff",
                  opacity: disabled ? 0.6 : 1,
                  cursor: disabled ? "not-allowed" : "pointer",
                }}
              >
                <input type="checkbox" disabled={disabled} checked={checked} onChange={() => toggleScope(sc)} style={{ marginTop: 3 }} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{SCOPE_INFO[sc].label}</div>
                  <div style={{ fontSize: 12, color: "#475569", marginTop: 2 }}>
                    {SCOPE_INFO[sc].desc}
                    {disabled ? " (Módulo desactivado por administración)" : ""}
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        {scopes.includes("breb:disperse") ? (
          <div className={s.row2}>
            <label className={s.field}>
              Tope máximo por dispersión (COP)
              <input value={maxOpCop} onChange={(e) => setMaxOpCop(formatCopInput(e.target.value))} placeholder="50.000.000" />
            </label>
            <label className={s.field}>
              Límite diario por credencial (COP)
              <input value={dailyCop} onChange={(e) => setDailyCop(formatCopInput(e.target.value))} placeholder="200.000.000" />
            </label>
          </div>
        ) : null}

        <label className={s.field}>
          Lista blanca de IPs o rangos CIDR (opcional, recomendado en producción)
          <input
            value={allowedIpsText}
            onChange={(e) => setAllowedIpsText(e.target.value)}
            placeholder="Ej. 200.10.20.30, 198.51.100.0/24 (vacío = cualquier IP)"
          />
        </label>

        <label className={s.field}>
          URL de Webhook HTTPS (opcional · eventos firmados HMAC-SHA256)
          <input
            type="url"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://api.tuempresa.com/webhooks/neo-breb"
          />
        </label>

        {err ? <div className={s.error}>{err}</div> : null}

        {!otp ? (
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <button type="button" className={s.btnGhost} onClick={onClose}>
              Cancelar
            </button>
            <button type="button" className={s.btn} disabled={busy} onClick={() => void requestOtp()}>
              {busy ? "Enviando código…" : "Autorizar con código OTP"}
            </button>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12, padding: 14, borderRadius: 12, background: "#eef1ff", border: "1px solid #c7d2fe" }}>
            <div style={{ fontSize: 13 }}>
              Ingresa el código de 6 dígitos enviado a <strong>{otp.maskedEmail}</strong> para generar el <strong>Client ID</strong> y{" "}
              <strong>Client Secret</strong>.
            </div>
            <input
              required
              className={s.input}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              placeholder="000000"
              style={{ letterSpacing: "0.3em", fontSize: 18, textAlign: "center", background: "#ffffff" }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className={s.btnGhost} onClick={onClose}>
                Cancelar
              </button>
              <button type="submit" className={s.btn} disabled={busy || code.length !== 6}>
                {busy ? "Creando credencial…" : "Confirmar y crear credencial"}
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

function EditClientModal({
  client,
  features,
  onClose,
  onSaved,
}: {
  client: BusinessApiClientItem;
  features: BusinessApiStatusPayload["features"];
  onClose: () => void;
  onSaved: (res: { client: BusinessApiClientItem; webhookSecret?: string }) => Promise<void>;
}) {
  const [name, setName] = useState(client.name);
  const [scopes, setScopes] = useState<BusinessApiScope[]>(client.scopes);
  const [allowedIpsText, setAllowedIpsText] = useState(client.allowedIps.join(", "));
  const [maxOpCop, setMaxOpCop] = useState(minorToCopInput(client.maxDisbursementMinor));
  const [dailyCop, setDailyCop] = useState(minorToCopInput(client.dailyDisbursementLimitMinor));
  const [webhookUrl, setWebhookUrl] = useState(client.webhookUrl ?? "");
  const [otp, setOtp] = useState<CodeChallenge | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const addingDisperse = scopes.includes("breb:disperse") && !client.scopes.includes("breb:disperse");
  const raisingLimits =
    parseCopInputMinor(maxOpCop) > Number(client.maxDisbursementMinor) ||
    parseCopInputMinor(dailyCop) > Number(client.dailyDisbursementLimitMinor);
  const needsOtp = addingDisperse || raisingLimits;

  function toggleScope(sc: BusinessApiScope) {
    setScopes((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]));
  }

  async function sendOtp() {
    setErr(null);
    setBusy(true);
    try {
      setOtp(await empresasApi.apiClientOtp());
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (needsOtp && (!otp || code.length !== 6)) {
      setErr("Confirma con el código OTP enviado al correo corporativo para activar dispersiones o aumentar límites.");
      return;
    }
    setBusy(true);
    try {
      const allowedIps = allowedIpsText
        .split(/[\s,;]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const res = await empresasApi.apiUpdateClient(client.id, {
        name: name.trim(),
        scopes,
        allowedIps,
        maxDisbursementMinor: parseCopInputMinor(maxOpCop) || null,
        dailyDisbursementLimitMinor: parseCopInputMinor(dailyCop) || null,
        webhookUrl: webhookUrl.trim() || null,
        ...(needsOtp && otp ? { otpId: otp.otpId, code } : {}),
      });
      await onSaved(res);
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={MODAL_BACKDROP} role="dialog" aria-modal="true" aria-label="Configurar credencial API">
      <form style={MODAL_BOX} onSubmit={submit}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>Configurar · {client.name}</h2>
          <button type="button" className={s.btnGhost} style={{ padding: "5px 10px" }} onClick={onClose}>
            ✕
          </button>
        </div>

        <label className={s.field}>
          Nombre
          <input required value={name} onChange={(e) => setName(e.target.value)} />
        </label>

        <div style={{ display: "grid", gap: 6 }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>Permisos</div>
          {(["breb:read", "breb:generate", "breb:disperse"] as BusinessApiScope[]).map((sc) => {
            const disabled = (sc === "breb:generate" && !features.receiveBreb) || (sc === "breb:disperse" && !features.sendBreb);
            return (
              <label key={sc} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
                <input type="checkbox" disabled={disabled} checked={scopes.includes(sc)} onChange={() => toggleScope(sc)} />
                <span>{SCOPE_INFO[sc].label}</span>
              </label>
            );
          })}
        </div>

        <div className={s.row2}>
          <label className={s.field}>
            Tope por dispersión (COP)
            <input value={maxOpCop} onChange={(e) => setMaxOpCop(formatCopInput(e.target.value))} />
          </label>
          <label className={s.field}>
            Límite diario (COP)
            <input value={dailyCop} onChange={(e) => setDailyCop(formatCopInput(e.target.value))} />
          </label>
        </div>

        <label className={s.field}>
          IPs / CIDR permitidos
          <input value={allowedIpsText} onChange={(e) => setAllowedIpsText(e.target.value)} placeholder="200.10.20.30, 198.51.100.0/24" />
        </label>

        <label className={s.field}>
          URL Webhook HTTPS (vacío para desactivar)
          <input type="url" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} placeholder="https://…" />
        </label>

        {needsOtp ? (
          <div style={{ display: "grid", gap: 10, padding: 12, borderRadius: 11, background: "#fff7ed", border: "1px solid #fed7aa" }}>
            <div style={{ fontSize: 12.5, color: "#9a3412" }}>
              Activar <strong>breb:disperse</strong> o aumentar límites requiere verificación con código OTP.
            </div>
            {!otp ? (
              <button type="button" className={s.btnGhost} disabled={busy} onClick={() => void sendOtp()}>
                {busy ? "Enviando…" : "Enviar código OTP al correo"}
              </button>
            ) : (
              <input
                className={s.input}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="Código 6 dígitos"
                inputMode="numeric"
              />
            )}
          </div>
        ) : null}

        {err ? <div className={s.error}>{err}</div> : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <button type="button" className={s.btnGhost} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className={s.btn} disabled={busy || (needsOtp && code.length !== 6)}>
            {busy ? "Guardando…" : "Guardar cambios"}
          </button>
        </div>
      </form>
    </div>
  );
}

function RotateSecretModal({
  client,
  onClose,
  onRotated,
}: {
  client: BusinessApiClientItem;
  onClose: () => void;
  onRotated: (res: { client: BusinessApiClientItem; clientSecret: string }) => Promise<void>;
}) {
  const [otp, setOtp] = useState<CodeChallenge | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function requestOtp() {
    setErr(null);
    setBusy(true);
    try {
      setOtp(await empresasApi.apiClientOtp());
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!otp) return;
    setErr(null);
    setBusy(true);
    try {
      const res = await empresasApi.apiRotateClient(client.id, { otpId: otp.otpId, code });
      await onRotated(res);
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={MODAL_BACKDROP} role="dialog" aria-modal="true" aria-label="Rotar Client Secret">
      <form style={MODAL_BOX} onSubmit={submit}>
        <h2 style={{ margin: 0 }}>Rotar Client Secret · {client.name}</h2>
        <div className={s.notice} style={{ background: "#fff7ed", borderColor: "#fed7aa", color: "#9a3412" }}>
          Al confirmar, el <strong>Client Secret anterior y todos los tokens Bearer activos quedarán invalidados de inmediato</strong>. Deberás
          actualizar la variable de entorno en tu backend.
        </div>
        {err ? <div className={s.error}>{err}</div> : null}
        {!otp ? (
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
            <button type="button" className={s.btnGhost} onClick={onClose}>
              Cancelar
            </button>
            <button type="button" className={s.btn} disabled={busy} onClick={() => void requestOtp()}>
              {busy ? "Enviando código…" : "Enviar código OTP"}
            </button>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            <div className={s.muted}>Código enviado a {otp.maskedEmail}.</div>
            <input
              required
              className={s.input}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              placeholder="000000"
              style={{ letterSpacing: "0.3em", fontSize: 18, textAlign: "center" }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className={s.btnGhost} onClick={onClose}>
                Cancelar
              </button>
              <button type="submit" className={s.btn} disabled={busy || code.length !== 6}>
                {busy ? "Rotando…" : "Confirmar rotación"}
              </button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
}

function RevokeClientModal({
  client,
  onClose,
  onRevoked,
}: {
  client: BusinessApiClientItem;
  onClose: () => void;
  onRevoked: () => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await empresasApi.apiRevokeClient(client.id, reason.trim() || undefined);
      await onRevoked();
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={MODAL_BACKDROP} role="dialog" aria-modal="true" aria-label="Revocar credencial API">
      <form style={MODAL_BOX} onSubmit={submit}>
        <h2 style={{ margin: 0, color: "#be123c" }}>Revocar credencial · {client.name}</h2>
        <p className={s.muted} style={{ margin: 0 }}>
          Esta acción es permanente: <code>{client.clientId}</code> y todos sus tokens activos dejarán de funcionar al instante.
        </p>
        <label className={s.field}>
          Motivo de revocación (opcional)
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej. Migración de servidor / rotación por seguridad" />
        </label>
        {err ? <div className={s.error}>{err}</div> : null}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <button type="button" className={s.btnGhost} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className={s.btn} style={{ background: "#be123c" }} disabled={busy}>
            {busy ? "Revocando…" : "Revocar definitivamente"}
          </button>
        </div>
      </form>
    </div>
  );
}

function SecretRevealModal({
  baseUrl,
  title,
  clientId,
  clientSecret,
  webhookSecret,
  onClose,
}: {
  baseUrl: string;
  title: string;
  clientId: string;
  clientSecret: string;
  webhookSecret?: string | null;
  onClose: () => void;
}) {
  const [savedConfirm, setSavedConfirm] = useState(false);
  const envBlock = [
    `NEO_API_BASE_URL=${baseUrl}`,
    `NEO_CLIENT_ID=${clientId}`,
    ...(clientSecret.startsWith("neo_sec_") ? [`NEO_CLIENT_SECRET=${clientSecret}`] : []),
    ...(webhookSecret ? [`NEO_WEBHOOK_SECRET=${webhookSecret}`] : []),
  ].join("\n");

  return (
    <div style={MODAL_BACKDROP} role="dialog" aria-modal="true" aria-label="Credenciales generadas">
      <div style={MODAL_BOX}>
        <h2 style={{ margin: 0 }}>{title}</h2>
        <div className={s.error} style={{ background: "#fff7ed", color: "#9a3412", borderColor: "#fdba74" }}>
          <strong>Guarda tu Client Secret ahora.</strong> Neo almacena únicamente un hash criptográfico irreversible (<code>scrypt</code>): una
          vez cierres esta ventana, <strong>no podremos volver a mostrarte el secreto</strong>.
        </div>

        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ padding: 12, borderRadius: 11, background: "#f8f9fc", border: "1px solid #dbe2ff" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>Client ID</div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 4 }}>
              <code style={{ fontSize: 13.5, fontWeight: 700, color: "#1e3a8a", wordBreak: "break-all" }}>{clientId}</code>
              <CopyBtn value={clientId} />
            </div>
          </div>

          {clientSecret.startsWith("neo_sec_") ? (
            <div style={{ padding: 12, borderRadius: 11, background: "#fef2f2", border: "1px solid #fecaca" }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#991b1b", textTransform: "uppercase" }}>Client Secret (única visualización)</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 4 }}>
                <code style={{ fontSize: 13, fontWeight: 700, color: "#7f1d1d", wordBreak: "break-all" }}>{clientSecret}</code>
                <CopyBtn value={clientSecret} />
              </div>
            </div>
          ) : null}

          {webhookSecret ? (
            <div style={{ padding: 12, borderRadius: 11, background: "#ecfdf5", border: "1px solid #a7f3d0" }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#065f46", textTransform: "uppercase" }}>Webhook Signing Secret (HMAC-SHA256)</div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 4 }}>
                <code style={{ fontSize: 13, fontWeight: 700, color: "#064e3b", wordBreak: "break-all" }}>{webhookSecret}</code>
                <CopyBtn value={webhookSecret} />
              </div>
            </div>
          ) : null}

          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: "#475569" }}>Variables de entorno (.env)</span>
              <CopyBtn value={envBlock} label="Copiar .env" />
            </div>
            <pre
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 10,
                background: "#0b1238",
                color: "#e2e8f0",
                fontSize: 12,
                overflowX: "auto",
              }}
            >
              {envBlock}
            </pre>
          </div>
        </div>

        <label style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
          <input type="checkbox" checked={savedConfirm} onChange={(e) => setSavedConfirm(e.target.checked)} />
          <span>Confirmo que guardé estas credenciales en un gestor de secretos seguro de mi servidor backend.</span>
        </label>

        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" className={s.btn} disabled={!savedConfirm} onClick={onClose}>
            Entendido, cerrar ventana
          </button>
        </div>
      </div>
    </div>
  );
}

function CertificateModal({ certificate, onClose }: { certificate: BusinessApiCertificatePayload; onClose: () => void }) {
  function printCertificate() {
    const w = window.open("", "_blank", "noopener,noreferrer");
    if (!w) return;
    w.document.open();
    w.document.write(certificate.printableHtml);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  }

  return (
    <div style={MODAL_BACKDROP} role="dialog" aria-modal="true" aria-label="Certificado Legal API Bre-B">
      <div style={{ ...MODAL_BOX, maxWidth: 740 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div>
            <h2 style={{ margin: 0 }}>Certificado Legal · {certificate.certificateNumber}</h2>
            <div className={s.muted} style={{ fontSize: 12.5 }}>
              Ley 527 de 1999 · Decreto 2364 de 2012 · Versión {certificate.termsVersion}
            </div>
          </div>
          <button type="button" className={s.btnGhost} style={{ padding: "5px 10px" }} onClick={onClose}>
            ✕
          </button>
        </div>

        <div style={{ padding: 14, borderRadius: 12, background: "#f8f9fc", border: "1px solid #dbe2ff", fontSize: 13, display: "grid", gap: 6 }}>
          <div>
            <strong>Firmante:</strong> {certificate.signerName} ({certificate.signerRole}) · {certificate.signerDocType}{" "}
            {certificate.signerDocNumber}
          </div>
          <div>
            <strong>Correo verificado (OTP):</strong> {certificate.signerEmail} · <strong>IP:</strong> {certificate.signerIp}
          </div>
          <div>
            <strong>Fecha y hora UTC:</strong> {certificate.signedAt}
          </div>
          <div>
            <strong>SHA-256:</strong> <code style={{ fontSize: 11.5, wordBreak: "break-all" }}>{certificate.documentSha256}</code>{" "}
            <span className={`${s.pill} ${certificate.integrityVerified ? s.pillOk : s.pillBad}`}>
              {certificate.integrityVerified ? "Integridad verificada ✓" : "Error"}
            </span>
          </div>
        </div>

        <div
          style={{
            maxHeight: 340,
            overflowY: "auto",
            padding: 16,
            borderRadius: 12,
            border: "1px solid #e2e8f0",
            background: "#ffffff",
            whiteSpace: "pre-wrap",
            fontSize: 13,
            lineHeight: 1.6,
          }}
        >
          {certificate.documentMarkdown}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <button type="button" className={s.btnGhost} onClick={printCertificate}>
            Imprimir / Guardar PDF
          </button>
          <button type="button" className={s.btn} onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────── Documentación Interactiva (Generar · Consultar · Dispersar) ─────────────

function ApiDocsSection({ baseUrl, clients }: { baseUrl: string; clients: BusinessApiClientItem[] }) {
  const [lang, setLang] = useState<"curl" | "node" | "python">("curl");
  const active = clients.filter((c) => c.status !== "revoked");
  const [selectedClientId, setSelectedClientId] = useState(active[0]?.clientId ?? "neo_live_TU_CLIENT_ID");
  const cid = selectedClientId || "neo_live_TU_CLIENT_ID";

  const snippets = useMemo(() => {
    if (lang === "curl") {
      return {
        auth: `curl -X POST "${baseUrl}/oauth/token" \\
  -u "${cid}:TU_CLIENT_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"grant_type":"client_credentials"}'`,
        generate: `# 1) Generar QR Bre-B de cobro único ($150.000 COP = 15000000 centavos)
curl -X POST "${baseUrl}/breb/qrs" \\
  -H "Authorization: Bearer $ACCESS_TOKEN" \\
  -H "Idempotency-Key: qr-factura-2026-001" \\
  -H "Content-Type: application/json" \\
  -d '{"usageMode":"single_use","amountMinor":15000000,"expirationSeconds":1800,"label":"Factura #1001"}'

# 2) Generar cuenta / cobro Bre-B independiente con llave y QR
curl -X POST "${baseUrl}/breb/collections" \\
  -H "Authorization: Bearer $ACCESS_TOKEN" \\
  -H "Idempotency-Key: col-pedido-2026-001" \\
  -H "Content-Type: application/json" \\
  -d '{"usageMode":"single_use","label":"Pedido #450","amountMinor":25000000,"expirationSeconds":3600,"includeQr":true}'`,
        query: `# Consultar saldo COP y llave principal
curl "${baseUrl}/breb/balance" -H "Authorization: Bearer $ACCESS_TOKEN"

# Resolver llave Bre-B en el directorio antes de dispersar
curl -X POST "${baseUrl}/breb/resolve" \\
  -H "Authorization: Bearer $ACCESS_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"value":"3001234567"}'

# Consultar estado de un cobro o de una dispersión (por id o externalReference)
curl "${baseUrl}/breb/collections/brk_ID" -H "Authorization: Bearer $ACCESS_TOKEN"
curl "${baseUrl}/breb/dispersions/ERP-PAY-001" -H "Authorization: Bearer $ACCESS_TOKEN"
curl "${baseUrl}/breb/movements?limit=50" -H "Authorization: Bearer $ACCESS_TOKEN"`,
        disperse: `# Dispersar por Bre-B ($80.000 COP = 8000000 centavos) — Idempotency-Key OBLIGATORIO
curl -X POST "${baseUrl}/breb/dispersions" \\
  -H "Authorization: Bearer $ACCESS_TOKEN" \\
  -H "Idempotency-Key: disp-erp-2026-0001" \\
  -H "Content-Type: application/json" \\
  -d '{
    "targetKey": "3001234567",
    "amountMinor": 8000000,
    "description": "Pago proveedor factura #980",
    "externalReference": "ERP-PAY-001"
  }'`,
      };
    }

    if (lang === "node") {
      return {
        auth: `const authRes = await fetch("${baseUrl}/oauth/token", {
  method: "POST",
  headers: {
    "Authorization": "Basic " + Buffer.from("${cid}:" + process.env.NEO_CLIENT_SECRET).toString("base64"),
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ grant_type: "client_credentials" }),
});
const { access_token } = await authRes.json();`,
        generate: `const col = await fetch("${baseUrl}/breb/collections", {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${access_token}\`,
    "Idempotency-Key": "col-pedido-2026-001",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    usageMode: "single_use",
    label: "Pedido #450",
    amountMinor: 25_000_000, // $250.000 COP en centavos
    expirationSeconds: 3600,
    includeQr: true,
  }),
}).then((r) => r.json());`,
        query: `const balance = await fetch("${baseUrl}/breb/balance", {
  headers: { Authorization: \`Bearer \${access_token}\` },
}).then((r) => r.json());

const target = await fetch("${baseUrl}/breb/resolve", {
  method: "POST",
  headers: { Authorization: \`Bearer \${access_token}\`, "Content-Type": "application/json" },
  body: JSON.stringify({ value: "3001234567" }),
}).then((r) => r.json());`,
        disperse: `const payout = await fetch("${baseUrl}/breb/dispersions", {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${access_token}\`,
    "Idempotency-Key": "disp-erp-2026-0001", // Único por operación
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    targetKey: target.key,
    targetId: target.targetId,
    holderName: target.holderName,
    amountMinor: 8_000_000, // $80.000 COP en centavos
    description: "Pago proveedor factura #980",
    externalReference: "ERP-PAY-001",
  }),
}).then((r) => r.json());`,
      };
    }

    return {
      auth: `import os, requests

tok = requests.post(
    "${baseUrl}/oauth/token",
    auth=("${cid}", os.environ["NEO_CLIENT_SECRET"]),
    json={"grant_type": "client_credentials"},
    timeout=10,
).json()["access_token"]`,
      generate: `headers = {"Authorization": f"Bearer {tok}", "Idempotency-Key": "col-pedido-2026-001"}
col = requests.post(
    "${baseUrl}/breb/collections",
    headers=headers,
    json={"usageMode": "single_use", "label": "Pedido #450", "amountMinor": 25000000, "includeQr": True},
    timeout=15,
).json()`,
      query: `headers = {"Authorization": f"Bearer {tok}"}
balance = requests.get("${baseUrl}/breb/balance", headers=headers, timeout=10).json()
target = requests.post("${baseUrl}/breb/resolve", headers=headers, json={"value": "3001234567"}, timeout=15).json()
status = requests.get("${baseUrl}/breb/dispersions/ERP-PAY-001", headers=headers, timeout=10).json()`,
      disperse: `payout = requests.post(
    "${baseUrl}/breb/dispersions",
    headers={"Authorization": f"Bearer {tok}", "Idempotency-Key": "disp-erp-2026-0001"},
    json={
        "targetKey": target["key"],
        "targetId": target["targetId"],
        "holderName": target["holderName"],
        "amountMinor": 8000000,
        "description": "Pago proveedor factura #980",
        "externalReference": "ERP-PAY-001",
    },
    timeout=20,
).json()`,
    };
  }, [baseUrl, cid, lang]);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div className={s.card} style={{ display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2>Guía rápida de integración Bre-B</h2>
            <div className={s.muted}>Todos los montos se expresan en centavos COP (ej. $100.000 COP = <code>10000000</code>).</div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {active.length > 0 ? (
              <select
                className={s.input}
                style={{ width: "auto", padding: "7px 10px", fontSize: 12.5 }}
                value={selectedClientId}
                onChange={(e) => setSelectedClientId(e.target.value)}
              >
                {active.map((c) => (
                  <option key={c.id} value={c.clientId}>
                    {c.name} ({c.clientId})
                  </option>
                ))}
              </select>
            ) : null}
            {(["curl", "node", "python"] as const).map((l) => (
              <button
                key={l}
                type="button"
                className={lang === l ? s.btn : s.btnGhost}
                style={{ padding: "6px 12px", fontSize: 12.5 }}
                onClick={() => setLang(l)}
              >
                {l === "curl" ? "cURL" : l === "node" ? "Node.js" : "Python"}
              </button>
            ))}
          </div>
        </div>

        {(
          [
            ["1. Autenticación · OAuth 2.0 (Token 15 min)", "POST /oauth/token", snippets.auth],
            ["2. Generar · QRs y Cobros Bre-B (scope breb:generate)", "POST /breb/qrs · POST /breb/collections · DELETE /breb/collections/:id", snippets.generate],
            ["3. Consultar · Saldo, Directorio, Cobros y Movimientos (scope breb:read)", "GET /breb/balance · POST /breb/resolve · GET /breb/collections/:id · GET /breb/dispersions/:id · GET /breb/movements", snippets.query],
            ["4. Dispersar · Envíos inmediatos Bre-B (scope breb:disperse)", "POST /breb/dispersions (Idempotency-Key obligatorio)", snippets.disperse],
          ] as const
        ).map(([title, endpoints, codeBlock]) => (
          <div key={title} style={{ display: "grid", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div>
                <strong style={{ fontSize: 14, color: "#0f172a" }}>{title}</strong>
                <div style={{ fontSize: 12, color: "#64748b", fontFamily: "var(--font-mono)" }}>{endpoints}</div>
              </div>
              <CopyBtn value={codeBlock} />
            </div>
            <pre
              style={{
                margin: 0,
                padding: 14,
                borderRadius: 12,
                background: "#0b1238",
                color: "#e2e8f0",
                fontSize: 12,
                lineHeight: 1.55,
                overflowX: "auto",
              }}
            >
              {codeBlock}
            </pre>
          </div>
        ))}

        <div className={s.notice} style={{ fontSize: 13 }}>
          <strong>Verificación de Webhooks (opcional):</strong> Si configuras una URL HTTPS en tu credencial, Neo enviará eventos{" "}
          <code>breb.deposit.credited</code>, <code>breb.dispersion.completed</code> y <code>breb.dispersion.failed</code> firmados en el
          encabezado <code>X-Neo-Signature: t=&lt;unix&gt;,v1=&lt;hmac_sha256&gt;</code> calculado sobre <code>{`\${t}.\${rawBody}`}</code>{" "}
          con tu <code>NEO_WEBHOOK_SECRET</code>.
        </div>
      </div>
    </div>
  );
}
