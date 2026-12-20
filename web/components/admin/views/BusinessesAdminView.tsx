"use client";

import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/lib/admin/session";
import { useLoad } from "@/lib/admin/useLoad";
import type {
  AdminBusiness,
  AdminBusinessDetail,
  AdminBusinessDeviceDto,
  BusinessFeatures,
  BusinessInviteDto,
  BusinessStatus,
  CreateBusinessInput,
} from "@/lib/admin/types";
import { Badge, css as s, Empty, ErrorBox, errorMessage, GuardedButton, Kpi, Money, PageHead, Panel, ReasonDialog, Skeleton, useToast } from "../ui";

const STATUS: Record<BusinessStatus, { label: string; tone: "neutral" | "warn" | "ok" | "bad" }> = {
  email_pending: { label: "Correo sin confirmar", tone: "neutral" },
  pending_review: { label: "En revisión", tone: "warn" },
  approved: { label: "Activa", tone: "ok" },
  rejected: { label: "Rechazada", tone: "bad" },
  suspended: { label: "Suspendida", tone: "warn" },
  blocked: { label: "Bloqueada", tone: "bad" },
};

const INVITE_STATUS: Record<BusinessInviteDto["status"], { label: string; tone: "ok" | "neutral" | "warn" | "bad" }> = {
  active: { label: "Activo", tone: "ok" },
  used: { label: "Usado", tone: "neutral" },
  expired: { label: "Vencido", tone: "warn" },
  revoked: { label: "Revocado", tone: "bad" },
};

const DEV_STATUS: Record<AdminBusinessDeviceDto["status"], { label: string; tone: "ok" | "neutral" | "warn" | "bad" }> = {
  online: { label: "En línea", tone: "ok" },
  offline: { label: "Desconectado", tone: "warn" },
  pending_link: { label: "Sin conectar", tone: "neutral" },
  blocked: { label: "Bloqueado", tone: "bad" },
};

const EMPTY_FORM: CreateBusinessInput = {
  legalName: "",
  nit: "",
  representativeName: "",
  email: "",
  phone: "",
  password: "",
  note: "",
};

/** Back-office de Neo Empresas: links únicos de registro, revisión con documento, dispositivos, bloqueos y switches de funciones. */
export function BusinessesAdminView() {
  const sp = useSearchParams();
  const { api, can } = useSession();
  const toast = useToast();
  const initialTab = sp.get("tab") === "invites" ? "invites" : sp.get("tab") === "devices" ? "devices" : "businesses";
  const [tab, setTab] = useState<"businesses" | "invites" | "devices">(initialTab);
  const [selectedId, setSelectedId] = useState<string | null>(sp.get("id"));
  const [status, setStatus] = useState<BusinessStatus | "">("");
  const [reviewing, setReviewing] = useState<{ b: AdminBusiness; decision: "approved" | "rejected" } | null>(null);
  const [revokingInvite, setRevokingInvite] = useState<BusinessInviteDto | null>(null);
  const [blockingDev, setBlockingDev] = useState<AdminBusinessDeviceDto | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Registro de dispositivo (Neo Box) en inventario
  const [devSerial, setDevSerial] = useState("");
  const [devModel, setDevModel] = useState("Neo Box V26 (4G/WiFi)");
  const [devCompanyId, setDevCompanyId] = useState("");
  const [devLabel, setDevLabel] = useState("");
  const [devSaving, setDevSaving] = useState(false);
  const [newDevToken, setNewDevToken] = useState<{ serial: string; token: string } | null>(null);

  // Panel de generar link único
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invHintCompany, setInvHintCompany] = useState("");
  const [invHintEmail, setInvHintEmail] = useState("");
  const [invNote, setInvNote] = useState("");
  const [invDays, setInvDays] = useState(7);
  const [invSaving, setInvSaving] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);

  // Panel de alta directa (opcional)
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<CreateBusinessInput>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const [refreshTick, setRefreshTick] = useState(0);
  const bump = () => setRefreshTick((t) => t + 1);

  const { data, error, loading, reload } = useLoad((a) => a.businesses(status || undefined), [status, refreshTick]);
  const all = useLoad((a) => a.businesses(), [status, reviewing === null, refreshTick]);
  const invites = useLoad((a) => a.businessInvites(), [refreshTick]);
  const devices = useLoad((a) => a.businessDevices(), [refreshTick]);

  const counts = (all.data?.items ?? []).reduce<Record<string, number>>((acc, b) => {
    acc[b.status] = (acc[b.status] ?? 0) + 1;
    return acc;
  }, {});

  if (selectedId) {
    return (
      <BusinessDetailPanel
        id={selectedId}
        onBack={() => {
          setSelectedId(null);
          bump();
        }}
      />
    );
  }

  async function submitInvite(e: FormEvent) {
    e.preventDefault();
    if (!api) return;
    setInvSaving(true);
    try {
      const r = await api.createBusinessInvite({
        hintCompanyName: invHintCompany.trim() || undefined,
        hintEmail: invHintEmail.trim() || undefined,
        note: invNote.trim() || undefined,
        expiresInDays: invDays,
      });
      setGeneratedUrl(r.url);
      setInvHintCompany("");
      setInvHintEmail("");
      setInvNote("");
      toast("Link de registro generado");
      bump();
    } catch (ex) {
      toast(errorMessage(ex));
    } finally {
      setInvSaving(false);
    }
  }

  async function submitNew(e: FormEvent) {
    e.preventDefault();
    if (!api) return;
    setFormErr(null);
    setSaving(true);
    try {
      const created = await api.createBusiness(form);
      toast(`Empresa ${created.legalName} creada y aprobada`);
      setForm(EMPTY_FORM);
      setCreating(false);
      bump();
    } catch (ex) {
      setFormErr(errorMessage(ex));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHead
        title="Neo Empresas"
        sub="Genera un link único para que la empresa complete sus datos, verifique correo/celular y cargue su documento por ambos lados. Luego revisa, aprueba y controla sus funcionalidades."
        actions={
          <>
            <GuardedButton
              allowed={can("compliance:decide")}
              className={s.btnPrimary}
              onClick={() => {
                setGeneratedUrl(null);
                setCreating(false);
                setInviteOpen((v) => !v);
              }}
            >
              {inviteOpen ? "Cerrar" : "+ Generar link de registro"}
            </GuardedButton>
            <GuardedButton
              allowed={can("compliance:decide")}
              onClick={() => {
                setInviteOpen(false);
                setFormErr(null);
                setCreating((v) => !v);
              }}
            >
              Alta directa
            </GuardedButton>
            <GuardedButton
              allowed={can("treasury:write")}
              disabled={syncing}
              onClick={async () => {
                if (!api) return;
                setSyncing(true);
                try {
                  const r = await api.reconcileBusinesses();
                  toast(`Conciliado: ${r.keys} llaves, ${r.credited} pagos nuevos`);
                  void reload(true);
                } catch (ex) {
                  toast(errorMessage(ex));
                } finally {
                  setSyncing(false);
                }
              }}
            >
              {syncing ? "Conciliando…" : "Conciliar Mono"}
            </GuardedButton>
          </>
        }
      />

      {inviteOpen ? (
        <Panel title="Generar link único de registro para empresa">
          <form onSubmit={submitInvite} style={{ display: "grid", gap: 12, maxWidth: 680 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label className={s.field}>
                <span>Empresa / razón social (opcional)</span>
                <input
                  className={s.input}
                  value={invHintCompany}
                  onChange={(e) => setInvHintCompany(e.target.value)}
                  placeholder="Comercializadora Ejemplo SAS"
                />
              </label>
              <label className={s.field}>
                <span>Correo de contacto (opcional)</span>
                <input
                  className={s.input}
                  type="email"
                  value={invHintEmail}
                  onChange={(e) => setInvHintEmail(e.target.value)}
                  placeholder="gerencia@empresa.com"
                />
              </label>
              <label className={s.field}>
                <span>Nota interna (opcional)</span>
                <input
                  className={s.input}
                  value={invNote}
                  onChange={(e) => setInvNote(e.target.value)}
                  placeholder="Solicitud recibida por correo"
                />
              </label>
              <label className={s.field}>
                <span>Vigencia (días)</span>
                <input
                  className={s.input}
                  type="number"
                  min={1}
                  max={30}
                  value={invDays}
                  onChange={(e) => setInvDays(Number(e.target.value) || 7)}
                />
              </label>
            </div>
            <div className={s.row}>
              <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={invSaving}>
                {invSaving ? "Generando…" : "Generar link"}
              </button>
              <button type="button" className={s.btn} onClick={() => setInviteOpen(false)}>
                Cancelar
              </button>
            </div>
          </form>
          {generatedUrl ? (
            <div style={{ marginTop: 16, padding: 14, borderRadius: 10, background: "rgba(43,59,255,0.12)", border: "1px solid rgba(143,160,255,0.35)" }}>
              <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 6 }}>Envía este enlace único al cliente por correo (solo se muestra una vez):</div>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <code style={{ wordBreak: "break-all", fontSize: 13 }}>{generatedUrl}</code>
                <button
                  type="button"
                  className={`${s.btn} ${s.btnSm} ${s.btnPrimary}`}
                  onClick={async () => {
                    await navigator.clipboard.writeText(generatedUrl);
                    toast("Link copiado al portapapeles");
                  }}
                >
                  Copiar link
                </button>
              </div>
            </div>
          ) : null}
        </Panel>
      ) : null}

      {creating ? (
        <Panel title="Alta directa de empresa (aprobada de inmediato)">
          <form onSubmit={submitNew} style={{ display: "grid", gap: 12, maxWidth: 720 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label className={s.field}>
                <span>Razón social</span>
                <input className={s.input} required value={form.legalName} onChange={(e) => setForm((p) => ({ ...p, legalName: e.target.value }))} />
              </label>
              <label className={s.field}>
                <span>NIT</span>
                <input className={s.input} required value={form.nit} onChange={(e) => setForm((p) => ({ ...p, nit: e.target.value }))} />
              </label>
              <label className={s.field}>
                <span>Representante legal</span>
                <input className={s.input} required value={form.representativeName} onChange={(e) => setForm((p) => ({ ...p, representativeName: e.target.value }))} />
              </label>
              <label className={s.field}>
                <span>Celular</span>
                <input className={s.input} required value={form.phone} onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))} />
              </label>
              <label className={s.field}>
                <span>Correo</span>
                <input className={s.input} type="email" required value={form.email} onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))} />
              </label>
              <label className={s.field}>
                <span>Contraseña inicial</span>
                <input className={s.input} type="text" required minLength={8} value={form.password} onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))} />
              </label>
            </div>
            {formErr ? <ErrorBox message={formErr} /> : null}
            <div className={s.row}>
              <button type="submit" className={`${s.btn} ${s.btnPrimary}`} disabled={saving}>
                {saving ? "Creando…" : "Crear empresa"}
              </button>
              <button type="button" className={s.btn} onClick={() => setCreating(false)}>
                Cancelar
              </button>
            </div>
          </form>
        </Panel>
      ) : null}

      <div className={s.kpis}>
        <Kpi label="En revisión" value={counts.pending_review ?? 0} />
        <Kpi label="Activas" value={counts.approved ?? 0} />
        <Kpi label="Suspendidas / Bloqueadas" value={(counts.suspended ?? 0) + (counts.blocked ?? 0)} />
        <Kpi label="Links activos" value={(invites.data?.items ?? []).filter((i) => i.status === "active").length} />
      </div>

      <div className={s.row} style={{ marginBottom: 14 }}>
        <button type="button" className={`${s.btn} ${tab === "businesses" ? s.btnPrimary : ""}`} onClick={() => setTab("businesses")}>
          Empresas y solicitudes ({all.data?.items.length ?? 0})
        </button>
        <button type="button" className={`${s.btn} ${tab === "invites" ? s.btnPrimary : ""}`} onClick={() => setTab("invites")}>
          Links de registro ({invites.data?.items.length ?? 0})
        </button>
        <button type="button" className={`${s.btn} ${tab === "devices" ? s.btnPrimary : ""}`} onClick={() => setTab("devices")}>
          Dispositivos ({devices.data?.items.length ?? 0})
        </button>
      </div>

      {tab === "businesses" ? (
        <Panel bodyless>
          <div className={s.filters}>
            <select className={s.select} value={status} onChange={(e) => setStatus(e.target.value as BusinessStatus | "")} aria-label="Estado">
              <option value="">Estado: todas</option>
              {Object.entries(STATUS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          {error ? (
            <div style={{ padding: 16 }}>
              <ErrorBox message={error} onRetry={() => void reload()} />
            </div>
          ) : loading && !data ? (
            <Skeleton rows={6} />
          ) : data && data.items.length === 0 ? (
            <Empty>No hay empresas con ese estado.</Empty>
          ) : data ? (
            <div className={s.tableWrap} style={{ opacity: loading ? 0.6 : 1 }}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Empresa</th>
                    <th>Representante</th>
                    <th>Estado</th>
                    <th>Funciones activas</th>
                    <th className={s.right}>Saldo</th>
                    <th>Registro</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((b) => {
                    const f = b.features ?? { receiveBreb: true, sendBreb: false, issueCards: false };
                    return (
                      <tr key={b.id} style={{ cursor: "pointer" }} onClick={() => setSelectedId(b.id)}>
                        <td>
                          <strong>{b.legalName}</strong>
                          <div className={s.faint} style={{ fontSize: 12 }}>
                            NIT {b.nit}
                            {b.city ? ` · ${b.city}` : ""}
                          </div>
                        </td>
                        <td>
                          {b.representativeName}
                          <div className={s.faint} style={{ fontSize: 12 }}>
                            {b.email} · {b.phone}
                          </div>
                        </td>
                        <td>
                          <Badge tone={STATUS[b.status].tone}>{STATUS[b.status].label}</Badge>
                          {b.documents?.hasFront && b.documents?.hasBack ? (
                            <div className={s.faint} style={{ fontSize: 11, marginTop: 2 }}>
                              Doc. frente/reverso ✓
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                            {f.receiveBreb ? <Badge tone="info">QRs Bre-B</Badge> : null}
                            {f.sendBreb ? <Badge tone="info">Envíos Bre-B</Badge> : null}
                            {f.issueCards ? <Badge tone="info">Tarjetas</Badge> : null}
                            {!f.receiveBreb && !f.sendBreb && !f.issueCards ? <span className={s.faint}>Ninguna</span> : null}
                          </div>
                        </td>
                        <td className={s.right}>
                          <Money minor={Number(b.balanceMinor)} currency="COP" />
                        </td>
                        <td className={s.faint}>{formatDateTime(b.createdAt)}</td>
                        <td className={s.right} onClick={(e) => e.stopPropagation()}>
                          <button type="button" className={`${s.btn} ${s.btnSm}`} onClick={() => setSelectedId(b.id)}>
                            Gestionar
                          </button>{" "}
                          {b.status === "pending_review" ? (
                            <GuardedButton
                              allowed={can("compliance:decide")}
                              className={`${s.btnSm} ${s.btnPrimary}`}
                              onClick={() => setReviewing({ b, decision: "approved" })}
                            >
                              Aprobar
                            </GuardedButton>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </Panel>
      ) : tab === "invites" ? (
        <Panel bodyless>
          {invites.loading && !invites.data ? (
            <Skeleton rows={4} />
          ) : !invites.data || invites.data.items.length === 0 ? (
            <Empty>Aún no has generado links de registro. Usa el botón “+ Generar link de registro”.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Referencia</th>
                    <th>Estado</th>
                    <th>Creado por</th>
                    <th>Expira</th>
                    <th>Nota</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {invites.data.items.map((inv) => (
                    <tr key={inv.id}>
                      <td>
                        <strong>{inv.hintCompanyName || inv.hintEmail || inv.id}</strong>
                        {inv.hintEmail && inv.hintCompanyName ? (
                          <div className={s.faint} style={{ fontSize: 12 }}>
                            {inv.hintEmail}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={INVITE_STATUS[inv.status].tone}>{INVITE_STATUS[inv.status].label}</Badge>
                      </td>
                      <td className={s.faint}>{inv.createdBy}</td>
                      <td className={s.faint}>{formatDateTime(inv.expiresAt)}</td>
                      <td className={s.faint}>{inv.note ?? "—"}</td>
                      <td className={s.right}>
                        {inv.status === "active" ? (
                          <GuardedButton
                            allowed={can("compliance:decide")}
                            className={`${s.btnSm} ${s.btnDanger}`}
                            onClick={() => setRevokingInvite(inv)}
                          >
                            Revocar
                          </GuardedButton>
                        ) : inv.usedByUserId ? (
                          <button type="button" className={`${s.btn} ${s.btnSm}`} onClick={() => setSelectedId(inv.usedByUserId)}>
                            Ver empresa
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          <Panel title="Registrar dispositivo (Neo Box / Soundbox Bre-B)">
            <form
              style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10, alignItems: "end" }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!api) return;
                setDevSaving(true);
                try {
                  const created = await api.registerBusinessDevice({
                    serialNumber: devSerial.trim(),
                    model: devModel.trim() || undefined,
                    userId: devCompanyId || null,
                    label: devLabel.trim() || undefined,
                  });
                  if (created.deviceToken) setNewDevToken({ serial: created.serialNumber, token: created.deviceToken });
                  setDevSerial("");
                  setDevLabel("");
                  setDevCompanyId("");
                  toast(`Dispositivo ${created.serialNumber} registrado`);
                  bump();
                } catch (ex) {
                  toast(errorMessage(ex));
                } finally {
                  setDevSaving(false);
                }
              }}
            >
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                <span>Serial (SN)</span>
                <input
                  required
                  className={s.input}
                  value={devSerial}
                  onChange={(e) => setDevSerial(e.target.value.toUpperCase())}
                  placeholder="JT26-001234"
                />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                <span>Modelo</span>
                <input className={s.input} value={devModel} onChange={(e) => setDevModel(e.target.value)} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                <span>Asignar a empresa (opcional)</span>
                <select className={s.select} value={devCompanyId} onChange={(e) => setDevCompanyId(e.target.value)}>
                  <option value="">En inventario (sin asignar)</option>
                  {(all.data?.items ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.legalName} (NIT {b.nit})
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 12.5 }}>
                <span>Nombre / caja</span>
                <input className={s.input} value={devLabel} onChange={(e) => setDevLabel(e.target.value)} placeholder="Caja 1" />
              </label>
              <GuardedButton allowed={can("compliance:decide")} type="submit" className={s.btnPrimary} disabled={devSaving}>
                {devSaving ? "Registrando…" : "+ Registrar equipo"}
              </GuardedButton>
            </form>
            {newDevToken ? (
              <div style={{ marginTop: 12, padding: 10, borderRadius: 8, background: "#eef2ff", fontSize: 12.5 }}>
                <strong>Token del equipo {newDevToken.serial}:</strong> <code>{newDevToken.token}</code> (guárdalo para configurar el dispositivo / MQTT).
              </div>
            ) : null}
          </Panel>

          <Panel bodyless>
            {devices.loading && !devices.data ? (
              <Skeleton rows={4} />
            ) : !devices.data || devices.data.items.length === 0 ? (
              <Empty>Aún no hay dispositivos registrados en inventario ni vinculados por empresas.</Empty>
            ) : (
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th>Serial / Modelo</th>
                      <th>Empresa</th>
                      <th>Cuenta Bre-B</th>
                      <th>Estado</th>
                      <th>Última señal</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {devices.data.items.map((dev) => (
                      <tr key={dev.id}>
                        <td>
                          <strong>{dev.serialNumber}</strong>
                          <div className={s.faint} style={{ fontSize: 12 }}>
                            {dev.model} · {dev.label}
                          </div>
                        </td>
                        <td>{dev.companyName ?? <span className={s.faint}>En inventario</span>}</td>
                        <td>
                          {dev.linkedAccountLabel ?? <span className={s.faint}>—</span>}
                          {dev.linkedAccountKey ? <div className={s.faint} style={{ fontSize: 11.5 }}>{dev.linkedAccountKey}</div> : null}
                        </td>
                        <td>
                          <Badge tone={DEV_STATUS[dev.status].tone}>{DEV_STATUS[dev.status].label}</Badge>
                        </td>
                        <td className={s.faint}>{dev.lastSeenAt ? formatDateTime(dev.lastSeenAt) : "Sin conexión"}</td>
                        <td className={s.right}>
                          <GuardedButton
                            allowed={can("customers:freeze")}
                            className={`${s.btnSm} ${dev.status === "blocked" ? s.btnPrimary : s.btnDanger}`}
                            onClick={() => setBlockingDev(dev)}
                          >
                            {dev.status === "blocked" ? "Desbloquear" : "Bloquear"}
                          </GuardedButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}

      <ReasonDialog
        open={blockingDev !== null}
        title={blockingDev?.status === "blocked" ? "Desbloquear dispositivo" : "Bloquear dispositivo"}
        description={
          blockingDev ? (
            <>
              Dispositivo <strong>{blockingDev.serialNumber}</strong> ({blockingDev.companyName ?? "En inventario"}).
            </>
          ) : null
        }
        confirmLabel={blockingDev?.status === "blocked" ? "Desbloquear" : "Bloquear"}
        danger={blockingDev?.status !== "blocked"}
        onClose={() => setBlockingDev(null)}
        onConfirm={async (reason) => {
          if (!api || !blockingDev) return;
          await api.setBusinessDeviceBlocked(blockingDev.id, blockingDev.status !== "blocked", reason);
          toast(blockingDev.status === "blocked" ? "Dispositivo desbloqueado" : "Dispositivo bloqueado");
          setBlockingDev(null);
          bump();
        }}
      />

      <ReasonDialog
        open={reviewing !== null}
        title={reviewing?.decision === "approved" ? "Aprobar empresa" : "Rechazar empresa"}
        description={
          reviewing ? (
            <>
              <strong>{reviewing.b.legalName}</strong> (NIT {reviewing.b.nit}).
            </>
          ) : null
        }
        confirmLabel={reviewing?.decision === "approved" ? "Aprobar" : "Rechazar"}
        danger={reviewing?.decision === "rejected"}
        onClose={() => setReviewing(null)}
        onConfirm={async (reason) => {
          if (!api || !reviewing) return;
          await api.reviewBusiness(reviewing.b.id, reviewing.decision, reason);
          toast(reviewing.decision === "approved" ? "Empresa aprobada" : "Empresa rechazada");
          setReviewing(null);
          bump();
        }}
      />

      <ReasonDialog
        open={revokingInvite !== null}
        title="Revocar link de registro"
        description="El enlace dejará de funcionar de inmediato."
        confirmLabel="Revocar"
        danger
        onClose={() => setRevokingInvite(null)}
        onConfirm={async (reason) => {
          if (!api || !revokingInvite) return;
          await api.revokeBusinessInvite(revokingInvite.id, reason);
          toast("Invitación revocada");
          setRevokingInvite(null);
          bump();
        }}
      />
    </>
  );
}

/** Ficha completa de una empresa: documentos frente/reverso, aprobación, bloqueo/suspensión y switches de funciones. */
function BusinessDetailPanel({ id, onBack }: { id: string; onBack: () => void }) {
  const { api, can } = useSession();
  const toast = useToast();
  const [tick, setTick] = useState(0);
  const { data, error, loading, reload } = useLoad<AdminBusinessDetail>((a) => a.business(id), [id, tick]);
  const [frontUrl, setFrontUrl] = useState<string | null>(null);
  const [backUrl, setBackUrl] = useState<string | null>(null);
  const [statusModal, setStatusModal] = useState<"approved" | "suspended" | "blocked" | null>(null);
  const [featureModal, setFeatureModal] = useState<{ key: keyof BusinessFeatures; next: boolean; label: string } | null>(null);
  const [reviewModal, setReviewModal] = useState<"approved" | "rejected" | null>(null);
  const [apiRevokeModal, setApiRevokeModal] = useState<{ id: string; name: string; clientId: string } | null>(null);

  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    async function loadDocs() {
      if (!api || !data) return;
      if (data.documents?.hasFront) {
        try {
          const blob = await api.businessDocumentBlob(id, "front");
          const u = URL.createObjectURL(blob);
          urls.push(u);
          if (active) setFrontUrl(u);
        } catch {
          /* sin acceso */
        }
      }
      if (data.documents?.hasBack) {
        try {
          const blob = await api.businessDocumentBlob(id, "back");
          const u = URL.createObjectURL(blob);
          urls.push(u);
          if (active) setBackUrl(u);
        } catch {
          /* sin acceso */
        }
      }
    }
    void loadDocs();
    return () => {
      active = false;
      for (const u of urls) URL.revokeObjectURL(u);
    };
  }, [api, id, data]);

  if (error) return <ErrorBox message={error} onRetry={() => void reload()} />;
  if (loading || !data) return <Skeleton rows={8} />;

  const f = { receiveBreb: true, sendBreb: false, issueCards: false, apiAccess: true, ...(data.features ?? {}) };

  return (
    <>
      <PageHead
        title={data.legalName}
        sub={
          <>
            <button type="button" className={`${s.btn} ${s.btnSm}`} onClick={onBack} style={{ marginRight: 10 }}>
              ← Volver a Empresas
            </button>
            NIT {data.nit} · {data.email} · {data.phone}
          </>
        }
        actions={
          <>
            <Badge tone={STATUS[data.status].tone}>{STATUS[data.status].label}</Badge>
            {data.status === "pending_review" ? (
              <>
                <GuardedButton allowed={can("compliance:decide")} className={s.btnPrimary} onClick={() => setReviewModal("approved")}>
                  Aprobar empresa
                </GuardedButton>
                <GuardedButton allowed={can("compliance:decide")} className={s.btnDanger} onClick={() => setReviewModal("rejected")}>
                  Rechazar
                </GuardedButton>
              </>
            ) : null}
            {data.status === "approved" ? (
              <>
                <GuardedButton allowed={can("customers:freeze")} onClick={() => setStatusModal("suspended")}>
                  Suspender
                </GuardedButton>
                <GuardedButton allowed={can("customers:freeze")} className={s.btnDanger} onClick={() => setStatusModal("blocked")}>
                  Bloquear
                </GuardedButton>
              </>
            ) : data.status === "suspended" || data.status === "blocked" ? (
              <GuardedButton allowed={can("customers:freeze")} className={s.btnPrimary} onClick={() => setStatusModal("approved")}>
                Reactivar cuenta
              </GuardedButton>
            ) : null}
          </>
        }
      />

      <div className={s.kpis}>
        <Kpi label="Saldo disponible COP" value={<Money minor={Number(data.balanceMinor)} currency="COP" />} />
        <Kpi label="Saldo retenido" value={<Money minor={Number(data.heldMinor)} currency="COP" />} />
        <Kpi label="Llaves / QRs Bre-B" value={data.keys.length} />
        <Kpi label="Movimientos recientes" value={data.recentTransactions.length} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
        <Panel title="Datos de la empresa y representante">
          <div style={{ display: "grid", gap: 8, fontSize: 14 }}>
            <div>
              <strong>Razón social:</strong> {data.legalName}
            </div>
            <div>
              <strong>NIT:</strong> {data.nit}
            </div>
            <div>
              <strong>Dirección:</strong> {data.address ?? "—"} {data.city ? `(${data.city})` : ""}
            </div>
            <div>
              <strong>Representante legal:</strong> {data.representativeName}
            </div>
            <div>
              <strong>Documento:</strong> {data.representativeDocType ? `${data.representativeDocType} ${data.representativeDocNumber}` : "—"}
            </div>
            <div>
              <strong>Correo:</strong> {data.email} · <strong>Celular:</strong> {data.phone}
            </div>
            {data.reviewNote ? (
              <div className={s.faint}>
                <strong>Última nota:</strong> {data.reviewNote}
              </div>
            ) : null}
          </div>
        </Panel>

        <Panel title="Control de funcionalidades">
          <p className={s.faint} style={{ marginTop: 0, fontSize: 13 }}>
            Activa o suspende módulos específicos para esta empresa. Cada cambio queda en el audit log.
          </p>
          <div style={{ display: "grid", gap: 10 }}>
            {(
              [
                ["receiveBreb", "Recaudo y QRs Bre-B", "Permite generar llaves/QRs de cobro en Mono y recibir pagos."],
                ["sendBreb", "Envíos de dinero por Bre-B", "Permite transferir saldo COP hacia cualquier llave Bre-B."],
                ["issueCards", "Tarjetas virtuales para clientes", "Permite emitir tarjetas con saldo asignado para clientes o equipo."],
                ["apiAccess", "API Bre-B (solo web)", "Permite firmar el contrato legal y crear credenciales Client ID/Secret para generar, consultar y dispersar vía API."],
              ] as const
            ).map(([key, label, desc]) => (
              <div
                key={key}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "#f8f9fc",
                  border: "1px solid #e5e8f0",
                }}
              >
                <div>
                  <strong>{label}</strong>
                  <div className={s.faint} style={{ fontSize: 12 }}>
                    {desc}
                  </div>
                </div>
                <GuardedButton
                  allowed={can("compliance:decide")}
                  className={`${s.btnSm} ${f[key] ? s.btnPrimary : ""}`}
                  onClick={() => setFeatureModal({ key, next: !f[key], label })}
                >
                  {f[key] ? "Activo · Apagar" : "Apagado · Activar"}
                </GuardedButton>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <Panel title="API Bre-B · Contrato legal y credenciales">
        {!data.api?.agreement ? (
          <Empty>Esta empresa todavía no ha firmado el contrato legal para habilitar la API Bre-B.</Empty>
        ) : (
          <div style={{ display: "grid", gap: 14 }}>
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "#f8f9fc",
                border: "1px solid #e5e8f0",
                fontSize: 13,
                display: "grid",
                gap: 4,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong>Certificado {data.api.agreement.certificateNumber}</strong>
                <Badge tone={data.api.agreement.integrityVerified ? "ok" : "bad"}>
                  {data.api.agreement.integrityVerified ? "SHA-256 íntegro ✓" : "Integridad inválida"}
                </Badge>
                <span className={s.faint}>v{data.api.agreement.termsVersion}</span>
              </div>
              <div>
                <strong>Firmante:</strong> {data.api.agreement.signerName} ({data.api.agreement.signerRole}) ·{" "}
                {data.api.agreement.signerDocType} {data.api.agreement.signerDocNumber}
              </div>
              <div className={s.faint} style={{ fontSize: 12 }}>
                Firmado: {formatDateTime(data.api.agreement.signedAt)} · IP: {data.api.agreement.signerIp} · SHA-256:{" "}
                <code>{data.api.agreement.documentSha256.slice(0, 24)}…</code>
              </div>
            </div>

            {data.api.clients.length === 0 ? (
              <div className={s.faint} style={{ fontSize: 13 }}>
                Contrato firmado; sin credenciales API creadas todavía.
              </div>
            ) : (
              <div className={s.tableWrap}>
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th>Credencial</th>
                      <th>Permisos</th>
                      <th>Estado</th>
                      <th>Uso</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {data.api.clients.map((cl) => (
                      <tr key={cl.id}>
                        <td>
                          <strong>{cl.name}</strong>
                          <div className={s.faint} style={{ fontSize: 12 }}>
                            <code>{cl.clientId}</code>
                          </div>
                        </td>
                        <td style={{ fontSize: 12 }}>{cl.scopes.join(", ")}</td>
                        <td>
                          <Badge tone={cl.status === "active" ? "ok" : cl.status === "paused" ? "warn" : "bad"}>{cl.status}</Badge>
                        </td>
                        <td style={{ fontSize: 12 }}>
                          {cl.requestCount} reqs
                          {cl.lastUsedAt ? <div className={s.faint}>{formatDateTime(cl.lastUsedAt)}</div> : null}
                        </td>
                        <td className={s.right}>
                          {cl.status !== "revoked" ? (
                            <GuardedButton
                              allowed={can("customers:freeze")}
                              className={`${s.btnSm} ${s.btnDanger}`}
                              onClick={() => setApiRevokeModal({ id: cl.id, name: cl.name, clientId: cl.clientId })}
                            >
                              Revocar
                            </GuardedButton>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Panel>

      <Panel title="Documento de identidad del representante (ambos lados)">
        {!data.documents?.hasFront && !data.documents?.hasBack ? (
          <Empty>Esta empresa no tiene imágenes de documento cargadas (fue creada antes de los links de invitación o por alta directa).</Empty>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
            <div>
              <div className={s.faint} style={{ marginBottom: 6, fontSize: 13 }}>
                Frente del documento
              </div>
              {frontUrl ? (
                <a href={frontUrl} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={frontUrl} alt="Documento frente" style={{ width: "100%", maxHeight: 320, objectFit: "contain", borderRadius: 10, background: "#000" }} />
                </a>
              ) : (
                <div className={s.faint}>Cargando imagen…</div>
              )}
            </div>
            <div>
              <div className={s.faint} style={{ marginBottom: 6, fontSize: 13 }}>
                Reverso del documento
              </div>
              {backUrl ? (
                <a href={backUrl} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={backUrl} alt="Documento reverso" style={{ width: "100%", maxHeight: 320, objectFit: "contain", borderRadius: 10, background: "#000" }} />
                </a>
              ) : (
                <div className={s.faint}>Cargando imagen…</div>
              )}
            </div>
          </div>
        )}
      </Panel>

      <ReasonDialog
        open={reviewModal !== null}
        title={reviewModal === "approved" ? "Aprobar empresa" : "Rechazar empresa"}
        confirmLabel={reviewModal === "approved" ? "Aprobar" : "Rechazar"}
        danger={reviewModal === "rejected"}
        onClose={() => setReviewModal(null)}
        onConfirm={async (reason) => {
          if (!api || !reviewModal) return;
          await api.reviewBusiness(id, reviewModal, reason);
          toast(reviewModal === "approved" ? "Empresa aprobada" : "Empresa rechazada");
          setReviewModal(null);
          setTick((t) => t + 1);
        }}
      />

      <ReasonDialog
        open={statusModal !== null}
        title={statusModal === "approved" ? "Reactivar empresa" : statusModal === "suspended" ? "Suspender empresa" : "Bloquear empresa"}
        description={
          statusModal === "approved"
            ? "La empresa podrá iniciar sesión y operar con las funcionalidades activas."
            : "Se cerrarán sus sesiones activas y no podrá iniciar sesión ni operar hasta que la reactives."
        }
        confirmLabel="Confirmar"
        danger={statusModal !== "approved"}
        onClose={() => setStatusModal(null)}
        onConfirm={async (reason) => {
          if (!api || !statusModal) return;
          await api.setBusinessStatus(id, statusModal, reason);
          toast("Estado actualizado");
          setStatusModal(null);
          setTick((t) => t + 1);
        }}
      />

      <ReasonDialog
        open={featureModal !== null}
        title={featureModal ? `${featureModal.next ? "Activar" : "Desactivar"} ${featureModal.label}` : ""}
        confirmLabel="Guardar cambio"
        danger={featureModal ? !featureModal.next : false}
        onClose={() => setFeatureModal(null)}
        onConfirm={async (reason) => {
          if (!api || !featureModal) return;
          await api.setBusinessFeatures(id, { [featureModal.key]: featureModal.next }, reason);
          toast("Funcionalidad actualizada");
          setFeatureModal(null);
          setTick((t) => t + 1);
        }}
      />

      <ReasonDialog
        open={apiRevokeModal !== null}
        title={apiRevokeModal ? `Revocar credencial API · ${apiRevokeModal.name}` : ""}
        description={
          apiRevokeModal ? (
            <>
              Se revocará <code>{apiRevokeModal.clientId}</code> y todos sus tokens Bearer activos quedarán invalidados al instante.
            </>
          ) : null
        }
        confirmLabel="Revocar credencial"
        danger
        onClose={() => setApiRevokeModal(null)}
        onConfirm={async (reason) => {
          if (!api || !apiRevokeModal) return;
          await api.revokeBusinessApiClient(id, apiRevokeModal.id, reason);
          toast("Credencial API revocada");
          setApiRevokeModal(null);
          setTick((t) => t + 1);
        }}
      />
    </>
  );
}
