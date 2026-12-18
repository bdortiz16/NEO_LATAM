"use client";

import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { formatDateTime, formatMinor, timeAgo } from "@/lib/format";
import { useSession, useStreamEvent } from "@/lib/admin/session";
import { useLoad } from "@/lib/admin/useLoad";
import type { AdminCollector, AdminCollectorCollection, CollectorLinkStatus } from "@/lib/admin/types";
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

export function CollectorsAdminView() {
  const params = useSearchParams();
  const tab: "collectors" | "cobros" = params.get("tab") === "cobros" ? "cobros" : "collectors";
  const { can } = useSession();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState<CollectorLinkStatus | "">("");
  const [target, setTarget] = useState<{ c: AdminCollector; block: boolean } | null>(null);
  const [colStatus, setColStatus] = useState("");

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
          <a className={s.btn} href={tab === "cobros" ? "/admin-portal/recaudadores/" : "/admin-portal/recaudadores/?tab=cobros"}>
            {tab === "cobros" ? "Ver recaudadores" : "Ver cobros PIX"}
          </a>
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
                    <tr key={c.userId}>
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
                      <td className={s.right}>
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
