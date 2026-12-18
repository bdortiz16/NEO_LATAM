"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { formatDateTime, formatMinor, timeAgo } from "@/lib/format";
import { useSession, useStreamEvent } from "@/lib/admin/session";
import { useLoad } from "@/lib/admin/useLoad";
import type { AdminCollector, AdminCollectorCollection, AdminCollectorDetail, CollectorLinkStatus } from "@/lib/admin/types";
import {
  Badge,
  css as s,
  Empty,
  ErrorBox,
  errorMessage,
  GuardedButton,
  Kpi,
  PageHead,
  Panel,
  ReasonDialog,
  Skeleton,
  useToast,
} from "../ui";

type Tone = "ok" | "warn" | "bad" | "info" | "neutral";

const LINK: Record<CollectorLinkStatus, { label: string; tone: Tone }> = {
  unlinked: { label: "Sin empresa", tone: "neutral" },
  pending_approval: { label: "Pendiente de aprobar", tone: "warn" },
  approved: { label: "Activo", tone: "ok" },
  blocked: { label: "Bloqueado", tone: "bad" },
};

const COLLECTION: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "Esperando pago", tone: "warn" },
  paid: { label: "Pagado", tone: "ok" },
  pending_settlement: { label: "Liquidando", tone: "info" },
  expired: { label: "Expirado", tone: "neutral" },
  returned: { label: "Devuelto", tone: "bad" },
};

const PROVIDER: Record<string, string> = { ia2pay: "Ia2Pay", foxbit: "Foxbit" };

const yn = (v: boolean | null | undefined) => (v == null ? "—" : v ? "Sí" : "No");

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{children ?? "—"}</dd>
    </>
  );
}

function CollectorDetailPanel({ id, onBack }: { id: string; onBack: () => void }) {
  const { api, can } = useSession();
  const toast = useToast();
  const { data, error, loading, reload } = useLoad<AdminCollectorDetail>((a) => a.collector(id), [id]);
  const [block, setBlock] = useState<boolean | null>(null);

  useStreamEvent(["transaction.created"], () => void reload(true));

  if (error) return <ErrorBox message={error} onRetry={() => void reload()} />;
  if (loading || !data) return <Skeleton rows={8} />;

  const p = data.profile;
  const k = data.kyc;
  const lim = (v: number | null) => (v == null ? "Sin límite" : formatMinor(v, "COP"));
  const paid = data.totals.paid;

  async function confirm(reason: string) {
    if (!api || block == null) return;
    try {
      await api.setCollectorBlocked(id, block, reason);
      toast(block ? "Recaudador bloqueado" : "Recaudador reactivado", "ok");
      setBlock(null);
      void reload(true);
    } catch (e) {
      throw new Error(errorMessage(e));
    }
  }

  return (
    <>
      <PageHead
        title={data.name}
        sub={
          <>
            <button type="button" className={`${s.btn} ${s.btnSm}`} onClick={onBack} style={{ marginRight: 10 }}>
              ← Volver a Recaudadores
            </button>
            {data.email}
            {data.phone ? ` · ${data.phone}` : ""} · {data.country}
          </>
        }
        actions={
          <>
            <Badge tone={LINK[data.linkStatus].tone}>{LINK[data.linkStatus].label}</Badge>
            {data.linkStatus === "blocked" ? (
              <GuardedButton allowed={can("customers:freeze")} className={s.btnPrimary} onClick={() => setBlock(false)}>
                Reactivar
              </GuardedButton>
            ) : (
              <GuardedButton allowed={can("customers:freeze")} className={s.btnDanger} onClick={() => setBlock(true)}>
                Bloquear
              </GuardedButton>
            )}
          </>
        }
      />

      {data.linkStatus === "blocked" && data.blockReason ? (
        <div style={{ margin: "0 0 14px" }}>
          <ErrorBox message={`Bloqueado${data.blockedAt ? ` el ${formatDateTime(data.blockedAt)}` : ""}: ${data.blockReason}`} />
        </div>
      ) : null}

      <div className={s.kpis}>
        <Kpi label="Cobrado (COP)" value={formatMinor(data.paidCopMinor, "COP")} sub={`${paid?.count ?? 0} cobros pagados`} />
        <Kpi label="En curso" value={data.pendingCount} sub="Esperando pago o liquidando" />
        <Kpi label="Límite por cobro" value={lim(data.limitPerCollectionMinor)} />
        <Kpi label="Límite diario" value={lim(data.limitDailyMinor)} />
      </div>

      <div className={s.grid2}>
        <Panel title="Datos personales">
          <dl className={s.dl}>
            <Row k="Nombre">{`${p.firstName} ${p.lastName}`.trim()}</Row>
            <Row k="Tipo">{data.entityType === "company" ? "Empresa (PJ)" : "Persona natural"}</Row>
            {data.entityType === "company" ? <Row k="Razón social">{p.companyLegalName}</Row> : null}
            {p.companyTradeName ? <Row k="Nombre comercial">{p.companyTradeName}</Row> : null}
            <Row k="Documento fiscal (CPF/CNPJ)">{p.taxIdMasked ?? (p.needsTaxId ? "Falta registrar" : "—")}</Row>
            <Row k="Nacimiento">{p.birthDate}</Row>
            <Row k="Dirección">{p.addressLine}</Row>
            <Row k="Correo">
              {data.email} <Badge tone={p.emailVerified ? "ok" : "warn"}>{p.emailVerified ? "Verificado" : "Sin verificar"}</Badge>
            </Row>
            <Row k="Celular">{data.phone}</Row>
            <Row k="Idioma">{p.language === "pt" ? "Português" : "Español"}</Row>
            <Row k="Registro">{formatDateTime(data.createdAt)}</Row>
          </dl>
        </Panel>

        <Panel title="Empresa y vínculo">
          <dl className={s.dl}>
            <Row k="Empresa">{data.companyName ?? "Sin empresa vinculada"}</Row>
            <Row k="ID empresa">
              {data.companyId ? <span className={s.mono}>{data.companyId}</span> : "—"}
            </Row>
            <Row k="Estado">
              <Badge tone={LINK[data.linkStatus].tone}>{LINK[data.linkStatus].label}</Badge>
            </Row>
            <Row k="Vinculado">{data.linkedAt ? formatDateTime(data.linkedAt) : "—"}</Row>
            <Row k="Aprobado">{data.approvedAt ? formatDateTime(data.approvedAt) : "—"}</Row>
            <Row k="Bloqueado">{data.blockedAt ? formatDateTime(data.blockedAt) : "—"}</Row>
            <Row k="Puede cobrar">
              <Badge tone={data.canCollect ? "ok" : "warn"}>{data.canCollect ? "Sí" : "No (falta KYC o aprobación)"}</Badge>
            </Row>
            <Row k="Último cobro">{data.lastCollectionAt ? formatDateTime(data.lastCollectionAt) : "—"}</Row>
          </dl>
        </Panel>

        <Panel title="Verificación (KYC / AML)">
          <dl className={s.dl}>
            <Row k="KYC">
              <Badge tone={k.status === "approved" ? "ok" : k.status === "rejected" ? "bad" : "warn"}>
                {k.status === "approved" ? "Aprobado" : k.status === "rejected" ? "Rechazado" : "Pendiente"}
              </Badge>
            </Row>
            <Row k="Sumsub">{k.sumsubStatus}</Row>
            <Row k="Identidad iniciada">{yn(k.identityStarted)}</Row>
            <Row k="Cuestionario">{p.questionnaireCompleted ? "Completado" : "Pendiente"}</Row>
            <Row k="Ocupación">{p.occupation}</Row>
            <Row k="Origen de fondos">{p.sourceOfFunds}</Row>
            <Row k="Ingresos mensuales">{p.monthlyIncomeRange}</Row>
            <Row k="PEP (persona expuesta)">{yn(p.isPep)}</Row>
            <Row k="Persona de EE. UU.">{yn(p.isUsPerson)}</Row>
            <Row k="Beneficiarios finales">{p.beneficialOwnersCount}</Row>
          </dl>
        </Panel>

        <Panel title="Proveedor de cobro (Brasil)">
          <dl className={s.dl}>
            <Row k="Sub-cuenta Foxbit">{k.foxbitSubMemberSn ?? "—"}</Row>
            <Row k="Nivel KYC Foxbit">{k.foxbitKycLevel ?? "—"}</Row>
            <Row k="Sincronizado">{k.foxbitSyncedAt ? formatDateTime(k.foxbitSyncedAt) : "—"}</Row>
            <Row k="Entorno">{k.foxbitEnvironment ?? "—"}</Row>
          </dl>
          <p className={s.faint} style={{ fontSize: 12, marginBottom: 0 }}>
            Con Ia2Pay activo, Foxbit no es requisito para cobrar.
          </p>
        </Panel>
      </div>

      <div style={{ height: 18 }} />
      <Panel title={`Cobros recientes (${data.collections.length})`} bodyless>
        {data.collections.length === 0 ? (
          <Empty>Este recaudador aún no ha generado cobros.</Empty>
        ) : (
          <div className={s.tableWrap}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Pagador / Ref.</th>
                  <th className={s.right}>Monto</th>
                  <th className={s.right}>Acreditado (COP)</th>
                  <th>Proveedor</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {data.collections.map((c) => {
                  const st = COLLECTION[c.status] ?? { label: c.status, tone: "neutral" as Tone };
                  return (
                    <tr key={c.id}>
                      <td className={s.faint}>{formatDateTime(c.createdAt)}</td>
                      <td>
                        {c.payerName ? <div style={{ fontWeight: 600 }}>{c.payerName}</div> : <span className={s.faint}>—</span>}
                        {c.payerDocument || c.payerBankIspb ? (
                          <div className={s.faint} style={{ fontSize: 11 }}>
                            {[c.payerDocument ? `Doc: ${c.payerDocument}` : null, c.payerBankIspb ? `ISPB: ${c.payerBankIspb}` : null]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        ) : null}
                        {c.endToEndId ? (
                          <div className={s.mono} style={{ fontSize: 10.5, opacity: 0.75 }} title={c.endToEndId}>
                            E2E: {c.endToEndId.length > 20 ? `${c.endToEndId.slice(0, 18)}…` : c.endToEndId}
                          </div>
                        ) : null}
                        {c.transactionHash ? (
                          <div className={s.mono} style={{ fontSize: 10.5, opacity: 0.7 }} title={c.transactionHash}>
                            Tx: {c.transactionHash.length > 16 ? `${c.transactionHash.slice(0, 14)}…` : c.transactionHash}
                          </div>
                        ) : null}
                      </td>
                      <td className={s.right}>R$ {(c.originalAmountMinor / 100).toLocaleString("es-CO", { minimumFractionDigits: 2 })}</td>
                      <td className={s.right}>{c.status === "paid" ? formatMinor(c.copAmountMinor, "COP") : "—"}</td>
                      <td>{PROVIDER[c.provider] ?? c.provider}</td>
                      <td>
                        <Badge tone={st.tone}>{st.label}</Badge>
                        {c.failureReason ? (
                          <div className={s.faint} style={{ fontSize: 11 }}>
                            {c.failureReason}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div style={{ height: 18 }} />
      <div className={s.grid2}>
        <Panel title="Dispositivos" bodyless>
          {data.devices.length === 0 ? (
            <Empty>Sin dispositivos vinculados.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Dispositivo</th>
                    <th>Último uso</th>
                    <th>Push</th>
                  </tr>
                </thead>
                <tbody>
                  {data.devices.map((d) => (
                    <tr key={d.id}>
                      <td>
                        {d.name}
                        {d.revokedAt ? (
                          <div>
                            <Badge tone="bad">Revocado</Badge>
                          </div>
                        ) : null}
                      </td>
                      <td className={s.faint}>{d.lastUsedAt ? timeAgo(d.lastUsedAt) : "—"}</td>
                      <td>
                        <Badge tone={d.pushRegistered ? "ok" : "warn"}>
                          {d.pushRegistered ? `Activo${d.pushEnvironment ? ` · ${d.pushEnvironment}` : ""}` : "Sin token"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="Historial y auditoría" bodyless>
          {data.audit.length === 0 ? (
            <Empty>Sin eventos registrados.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Acción</th>
                    <th>Por</th>
                  </tr>
                </thead>
                <tbody>
                  {data.audit.map((e, i) => (
                    <tr key={`${e.at}-${i}`}>
                      <td className={s.faint}>{formatDateTime(e.at)}</td>
                      <td>
                        <span className={s.mono}>{e.action}</span>
                        {e.reason ? (
                          <div className={s.faint} style={{ fontSize: 11 }}>
                            {e.reason}
                          </div>
                        ) : null}
                      </td>
                      <td className={s.faint}>{e.actor}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <ReasonDialog
        open={block != null}
        title={block ? "Bloquear recaudador" : "Reactivar recaudador"}
        description={block ? `${data.name} no podrá generar cobros y recibirá un aviso.` : `${data.name} volverá a poder generar cobros.`}
        confirmLabel={block ? "Bloquear" : "Reactivar"}
        danger={Boolean(block)}
        onConfirm={confirm}
        onClose={() => setBlock(null)}
      />
    </>
  );
}

export function CollectorsAdminView() {
  const params = useSearchParams();
  const tab: "collectors" | "cobros" = params.get("tab") === "cobros" ? "cobros" : "collectors";
  const { can } = useSession();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<CollectorLinkStatus | "">("");
  const [target, setTarget] = useState<{ c: AdminCollector; block: boolean } | null>(null);
  const [colStatus, setColStatus] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(params.get("id"));

  const list = useLoad((api) => api.collectors(), []);
  const cols = useLoad((api) => api.collectorCollections(colStatus || undefined), [colStatus]);
  const { api } = useSession();

  // Los cobros llegan en tiempo real por el stream de transacciones.
  useStreamEvent(["transaction.created"], () => {
    void list.reload(true);
    void cols.reload(true);
  });

  const items = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (list.data?.items ?? []).filter(
      (c) =>
        (!statusFilter || c.linkStatus === statusFilter) &&
        (!term ||
          c.name.toLowerCase().includes(term) ||
          c.email.toLowerCase().includes(term) ||
          (c.companyName ?? "").toLowerCase().includes(term)),
    );
  }, [list.data, q, statusFilter]);

  const all = list.data?.items ?? [];
  const active = all.filter((c) => c.linkStatus === "approved").length;
  const pending = all.filter((c) => c.linkStatus === "pending_approval").length;
  const blocked = all.filter((c) => c.linkStatus === "blocked").length;
  const totalPaid = all.reduce((a, c) => a + c.paidCopMinor, 0);

  if (selectedId) {
    return (
      <CollectorDetailPanel
        id={selectedId}
        onBack={() => {
          setSelectedId(null);
          void list.reload(true);
        }}
      />
    );
  }

  async function confirm(reason: string) {
    if (!target || !api) return;
    try {
      await api.setCollectorBlocked(target.c.userId, target.block, reason);
      toast(target.block ? "Recaudador bloqueado" : "Recaudador reactivado", "ok");
      setTarget(null);
      void list.reload(true);
    } catch (e) {
      throw new Error(errorMessage(e));
    }
  }

  return (
    <>
      <PageHead
        title="Recaudadores"
        sub="Cobradores vinculados a empresas que generan cobros PIX (Brasil) y liquidan en COP."
        actions={
          <Link className={s.btn} href={tab === "cobros" ? "/admin-portal/recaudadores/" : "/admin-portal/recaudadores/?tab=cobros"}>
            {tab === "cobros" ? "Ver recaudadores" : "Ver cobros PIX"}
          </Link>
        }
      />

      <div className={s.kpis}>
        <Kpi label="Recaudadores" value={all.length} sub={`${active} activos`} />
        <Kpi label="Pendientes de aprobar" value={pending} sub="Los aprueba cada empresa" />
        <Kpi label="Bloqueados" value={blocked} />
        <Kpi label="Cobrado (COP)" value={formatMinor(totalPaid, "COP")} sub="Cobros pagados acumulados" />
      </div>

      {tab === "collectors" ? (
        <Panel bodyless>
          <div className={s.filters}>
            <input
              className={s.input}
              type="search"
              placeholder="Buscar por nombre, correo o empresa…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Buscar recaudador"
            />
            <select
              className={s.select}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as CollectorLinkStatus | "")}
              aria-label="Estado"
            >
              <option value="">Estado: todos</option>
              {Object.entries(LINK).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          {list.error ? (
            <div style={{ padding: 16 }}>
              <ErrorBox message={list.error} onRetry={() => void list.reload()} />
            </div>
          ) : list.loading && !list.data ? (
            <Skeleton rows={6} />
          ) : items.length === 0 ? (
            <Empty>No hay recaudadores con esos filtros.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Recaudador</th>
                    <th>Empresa</th>
                    <th>Estado</th>
                    <th>KYC</th>
                    <th className={s.right}>Cobrado</th>
                    <th>Último cobro</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {items.map((c) => (
                    <tr key={c.userId} style={{ cursor: "pointer" }} onClick={() => setSelectedId(c.userId)}>
                      <td>
                        <strong>{c.name}</strong>
                        <div className={s.faint} style={{ fontSize: 12 }}>
                          {c.email} · {c.country} · {c.entityType === "company" ? "Empresa" : "Persona"}
                        </div>
                      </td>
                      <td>{c.companyName ?? <span className={s.faint}>—</span>}</td>
                      <td>
                        <Badge tone={LINK[c.linkStatus].tone}>{LINK[c.linkStatus].label}</Badge>
                        {c.blockReason ? (
                          <div className={s.faint} style={{ fontSize: 11, marginTop: 2 }}>
                            {c.blockReason}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <Badge tone={c.kycStatus === "approved" ? "ok" : c.kycStatus === "rejected" ? "bad" : "warn"}>
                          {c.kycStatus === "approved" ? "Aprobado" : c.kycStatus === "rejected" ? "Rechazado" : "Pendiente"}
                        </Badge>
                      </td>
                      <td className={s.right}>
                        {formatMinor(c.paidCopMinor, "COP")}
                        <div className={s.faint} style={{ fontSize: 11 }}>
                          {c.paidCount} pagados{c.pendingCount ? ` · ${c.pendingCount} en curso` : ""}
                        </div>
                      </td>
                      <td className={s.faint}>{c.lastCollectionAt ? timeAgo(c.lastCollectionAt) : "—"}</td>
                      <td className={s.right} onClick={(e) => e.stopPropagation()}>
                        <button type="button" className={`${s.btn} ${s.btnSm}`} onClick={() => setSelectedId(c.userId)}>
                          Ver ficha
                        </button>{" "}
                        {c.linkStatus === "blocked" ? (
                          <GuardedButton
                            allowed={can("customers:freeze")}
                            className={s.btnSm}
                            onClick={() => setTarget({ c, block: false })}
                          >
                            Reactivar
                          </GuardedButton>
                        ) : (
                          <GuardedButton
                            allowed={can("customers:freeze")}
                            className={s.btnSm}
                            onClick={() => setTarget({ c, block: true })}
                          >
                            Bloquear
                          </GuardedButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : (
        <Panel bodyless>
          <div className={s.filters}>
            <select className={s.select} value={colStatus} onChange={(e) => setColStatus(e.target.value)} aria-label="Estado del cobro">
              <option value="">Estado: todos</option>
              {Object.entries(COLLECTION).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          {cols.error ? (
            <div style={{ padding: 16 }}>
              <ErrorBox message={cols.error} onRetry={() => void cols.reload()} />
            </div>
          ) : cols.loading && !cols.data ? (
            <Skeleton rows={6} />
          ) : (cols.data?.items.length ?? 0) === 0 ? (
            <Empty>Aún no hay cobros. Los cobros se conservan mientras el servidor no se reinicie.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Recaudador</th>
                    <th>Empresa</th>
                    <th>Pagador / Ref.</th>
                    <th className={s.right}>Monto</th>
                    <th className={s.right}>Acreditado (COP)</th>
                    <th>Proveedor</th>
                    <th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {(cols.data?.items ?? []).map((c: AdminCollectorCollection) => {
                    const st = COLLECTION[c.status] ?? { label: c.status, tone: "neutral" as Tone };
                    return (
                      <tr key={c.id}>
                        <td className={s.faint}>{formatDateTime(c.createdAt)}</td>
                        <td>{c.collectorName}</td>
                        <td>{c.companyName}</td>
                        <td>
                          {c.payerName ? <div style={{ fontWeight: 600 }}>{c.payerName}</div> : <span className={s.faint}>—</span>}
                          {c.payerDocument || c.payerBankIspb ? (
                            <div className={s.faint} style={{ fontSize: 11 }}>
                              {[c.payerDocument ? `Doc: ${c.payerDocument}` : null, c.payerBankIspb ? `ISPB: ${c.payerBankIspb}` : null]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          ) : null}
                          {c.endToEndId ? (
                            <div className={s.mono} style={{ fontSize: 10.5, opacity: 0.75 }} title={c.endToEndId}>
                              E2E: {c.endToEndId.length > 20 ? `${c.endToEndId.slice(0, 18)}…` : c.endToEndId}
                            </div>
                          ) : null}
                          {c.transactionHash ? (
                            <div className={s.mono} style={{ fontSize: 10.5, opacity: 0.7 }} title={c.transactionHash}>
                              Tx: {c.transactionHash.length > 16 ? `${c.transactionHash.slice(0, 14)}…` : c.transactionHash}
                            </div>
                          ) : null}
                        </td>
                        <td className={s.right}>R$ {(c.originalAmountMinor / 100).toLocaleString("es-CO", { minimumFractionDigits: 2 })}</td>
                        <td className={s.right}>{c.status === "paid" ? formatMinor(c.copAmountMinor, "COP") : "—"}</td>
                        <td>{PROVIDER[c.provider] ?? c.provider}</td>
                        <td>
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {c.failureReason ? (
                            <div className={s.faint} style={{ fontSize: 11 }}>
                              {c.failureReason}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      <ReasonDialog
        open={!!target}
        title={target?.block ? "Bloquear recaudador" : "Reactivar recaudador"}
        description={
          target ? (
            <>
              {target.block
                ? `${target.c.name} no podrá generar cobros y recibirá un aviso.`
                : `${target.c.name} volverá a poder generar cobros para ${target.c.companyName ?? "su empresa"}.`}
            </>
          ) : null
        }
        confirmLabel={target?.block ? "Bloquear" : "Reactivar"}
        danger={target?.block}
        onConfirm={confirm}
        onClose={() => setTarget(null)}
      />
    </>
  );
}
