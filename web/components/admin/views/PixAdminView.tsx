"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { formatDateTime, formatMinor, parseToMinor } from "@/lib/format";
import { useSession } from "@/lib/admin/session";
import { useLoad } from "@/lib/admin/useLoad";
import type { AdminPixKey, PixDepositQuote, PixKeyStatus, PixKeyType } from "@/lib/admin/types";
import {
  Badge,
  css as s,
  cx,
  Empty,
  ErrorBox,
  errorMessage,
  GuardedButton,
  Kpi,
  PageHead,
  Panel,
  ReasonDialog,
  Skeleton,
  StatusBadge,
  useToast,
} from "../ui";

export const PIX_KEY_TYPE: Record<PixKeyType, string> = {
  cpf: "CPF",
  cnpj: "CNPJ",
  email: "Correo",
  phone: "Celular",
  random: "Aleatoria (EVP)",
};

const TABS: { value: PixKeyStatus; label: string }[] = [
  { value: "requested", label: "Solicitudes" },
  { value: "active", label: "Activas" },
  { value: "rejected", label: "Rechazadas" },
  { value: "revoked", label: "Revocadas" },
];

function PixStatusBadge({ status }: { status: PixKeyStatus }) {
  switch (status) {
    case "requested":
      return <Badge tone="warn">Solicitada</Badge>;
    case "active":
      return <Badge tone="ok">Activa</Badge>;
    case "rejected":
      return <Badge tone="bad">Rechazada</Badge>;
    default:
      return <Badge>Revocada</Badge>;
  }
}

/** Diálogo modal genérico (mismo estilo que ReasonDialog) para formularios sin campo de motivo. */
function FormDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  busy,
  canConfirm,
  error,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  confirmLabel: string;
  busy: boolean;
  canConfirm: boolean;
  error: string | null;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={s.dialog} onClose={onClose} aria-labelledby="pix-dialog-title">
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <div className={s.dialogHead}>
            <h2 id="pix-dialog-title">{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          <div className={s.dialogBody}>
            {children}
            {error ? <div className={s.error}>{error}</div> : null}
          </div>
          <div className={s.dialogFoot}>
            <button type="button" className={s.btn} onClick={() => ref.current?.close()} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className={cx(s.btn, s.btnPrimary)} disabled={busy || !canConfirm}>
              {busy ? "Procesando…" : confirmLabel}
            </button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}

/** Asignar (o editar) la llave Pix de la cuenta del negocio en Brasil para un cliente. */
function AssignDialog({ item, onClose, onDone }: { item: AdminPixKey | null; onClose: () => void; onDone: (k: AdminPixKey) => void }) {
  const { api } = useSession();
  const [key, setKey] = useState("");
  const [keyType, setKeyType] = useState<PixKeyType>("random");
  const [holderName, setHolderName] = useState("");
  const [bankName, setBankName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  if (item && loadedFor !== item.id) {
    setLoadedFor(item.id);
    setKey(item.key ?? "");
    setKeyType(item.keyType ?? "random");
    setHolderName(item.holderName ?? "");
    setBankName(item.bankName ?? "");
    setErr(null);
    setBusy(false);
  }

  const valid = key.trim().length >= 3 && holderName.trim().length >= 2;
  return (
    <FormDialog
      open={item !== null}
      title={item?.status === "active" ? "Editar llave Pix" : "Asignar llave Pix"}
      description={
        item ? (
          <>
            Llave de la cuenta de Neo en Brasil que usará <strong>{item.customerName ?? item.customerId}</strong> para recibir reales. Los
            pagos que lleguen a esta llave se registran aquí y se acreditan en COP.
          </>
        ) : null
      }
      confirmLabel={item?.status === "active" ? "Guardar cambios" : "Asignar llave"}
      busy={busy}
      canConfirm={valid}
      error={err}
      onClose={() => {
        setLoadedFor(null);
        onClose();
      }}
      onSubmit={async () => {
        if (!api || !item) return;
        setBusy(true);
        setErr(null);
        try {
          const updated = await api.assignPixKey(item.id, { key: key.trim(), keyType, holderName: holderName.trim(), bankName: bankName.trim() || null });
          setLoadedFor(null);
          onDone(updated);
        } catch (ex) {
          setErr(errorMessage(ex));
          setBusy(false);
        }
      }}
    >
      <label className={s.field}>
        <span>Tipo de llave</span>
        <select className={s.select} value={keyType} onChange={(e) => setKeyType(e.target.value as PixKeyType)}>
          {Object.entries(PIX_KEY_TYPE).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className={s.field}>
        <span>Llave Pix</span>
        <input className={s.input} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Ej.: 123e4567-e89b-12d3-a456-426614174000" required maxLength={140} autoFocus />
      </label>
      <label className={s.field}>
        <span>Titular</span>
        <input className={s.input} value={holderName} onChange={(e) => setHolderName(e.target.value)} placeholder="Ej.: Neo Pagamentos Ltda" required maxLength={140} />
      </label>
      <label className={s.field}>
        <span>Banco (opcional)</span>
        <input className={s.input} value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Ej.: Banco Inter" maxLength={140} />
      </label>
    </FormDialog>
  );
}

/** Registrar un pago Pix recibido: muestra la conversión BRL → COP antes de confirmar. */
function DepositDialog({ item, onClose, onDone }: { item: AdminPixKey | null; onClose: () => void; onDone: (msg: string) => void }) {
  const { api } = useSession();
  const [amountText, setAmountText] = useState("");
  const [payerName, setPayerName] = useState("");
  const [reference, setReference] = useState("");
  const [preview, setPreview] = useState<PixDepositQuote | null>(null);
  const [previewErr, setPreviewErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  if (item && loadedFor !== item.id) {
    setLoadedFor(item.id);
    setAmountText("");
    setPayerName("");
    setReference("");
    setPreview(null);
    setPreviewErr(null);
    setErr(null);
    setBusy(false);
  }

  const amountBrlMinor = parseToMinor(amountText) ?? 0;
  const itemId = item?.id ?? null;

  useEffect(() => {
    if (!api || !itemId || amountBrlMinor <= 0) return;
    let cancelled = false;
    const t = setTimeout(() => {
      api
        .previewPixDeposit(itemId, amountBrlMinor)
        .then((q) => {
          if (!cancelled) {
            setPreview(q);
            setPreviewErr(null);
          }
        })
        .catch((ex) => {
          if (!cancelled) {
            setPreview(null);
            setPreviewErr(errorMessage(ex));
          }
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [api, itemId, amountBrlMinor]);

  const shownPreview = preview && preview.amountBrlMinor === amountBrlMinor && amountBrlMinor > 0 ? preview : null;
  const valid = amountBrlMinor > 0 && reference.trim().length > 0 && shownPreview !== null;

  return (
    <FormDialog
      open={item !== null}
      title="Registrar depósito Pix"
      description={
        item ? (
          <>
            Pago recibido en la llave <strong>{item.key}</strong> para {item.customerName ?? item.customerId}. Se convierte a COP con la tasa
            vigente (spread de Tesorería) y se acredita en su billetera.
          </>
        ) : null
      }
      confirmLabel={shownPreview ? `Acreditar ${formatMinor(shownPreview.amountCopMinor, "COP", { decimals: true })}` : "Acreditar"}
      busy={busy}
      canConfirm={valid}
      error={err}
      onClose={() => {
        setLoadedFor(null);
        onClose();
      }}
      onSubmit={async () => {
        if (!api || !item || !valid) return;
        setBusy(true);
        setErr(null);
        try {
          const r = await api.registerPixDeposit(item.id, {
            amountBrlMinor,
            payerName: payerName.trim() || undefined,
            reference: reference.trim(),
          });
          setLoadedFor(null);
          onDone(
            `Depósito acreditado: ${formatMinor(r.quote.amountBrlMinor, "BRL")} → ${formatMinor(r.transaction.amountMinor, "COP", { decimals: true })}${
              r.transaction.flagged ? " (marcado para cumplimiento)" : ""
            }`,
          );
        } catch (ex) {
          setErr(errorMessage(ex));
          setBusy(false);
        }
      }}
    >
      <label className={s.field}>
        <span>Monto recibido (BRL)</span>
        <input className={s.input} inputMode="decimal" value={amountText} onChange={(e) => setAmountText(e.target.value)} placeholder="Ej.: 250,00" required autoFocus />
      </label>
      <label className={s.field}>
        <span>Pagador (opcional)</span>
        <input className={s.input} value={payerName} onChange={(e) => setPayerName(e.target.value)} placeholder="Ej.: João Silva" maxLength={140} />
      </label>
      <label className={s.field}>
        <span>Referencia / ID end-to-end del Pix</span>
        <input className={s.input} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Ej.: E18236120202612081530s0123456789" required maxLength={120} />
        <span className={s.hint}>Debe ser única: evita acreditar dos veces el mismo pago.</span>
      </label>
      <div className={s.panel} style={{ padding: 12 }} aria-live="polite">
        {amountBrlMinor <= 0 ? (
          <span className={s.faint}>Ingresa el monto para ver la conversión.</span>
        ) : previewErr ? (
          <span className={s.faint}>{previewErr}</span>
        ) : shownPreview ? (
          <div className={s.stack}>
            <div className={s.spread}>
              <span className={s.faint}>El cliente recibe</span>
              <strong className={s.num}>{formatMinor(shownPreview.amountCopMinor, "COP", { decimals: true })}</strong>
            </div>
            <div className={s.spread}>
              <span className={s.faint}>Tasa aplicada</span>
              <span className={s.num}>
                1 BRL = {shownPreview.rate.toLocaleString("es-CO", { maximumFractionDigits: 2 })} COP
              </span>
            </div>
            <div className={s.spread}>
              <span className={s.faint}>Tasa media · spread</span>
              <span className={s.num}>
                {shownPreview.midRate.toLocaleString("es-CO", { maximumFractionDigits: 2 })} · {shownPreview.spreadBps} pb
              </span>
            </div>
          </div>
        ) : (
          <span className={s.faint}>Calculando conversión…</span>
        )}
      </div>
    </FormDialog>
  );
}

export function PixAdminView() {
  const [section, setSection] = useState<"orders" | "audit" | "legacy">("orders");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [selectedOrder, setSelectedOrder] = useState<import("@/lib/admin/types").AdminPixOrder | null>(null);

  const orders = useLoad((a) => a.pixOrders({ status: statusFilter || undefined, q: search.trim() || undefined }), [statusFilter, search]);

  const ORDER_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "info" | "neutral" }> = {
    open: { label: "Abierta (QR activo)", tone: "info" },
    processing: { label: "Procesando", tone: "warn" },
    completed: { label: "Pagada / Acreditada", tone: "ok" },
    canceled: { label: "Cancelada", tone: "neutral" },
    expired: { label: "Vencida", tone: "neutral" },
    failed: { label: "Fallida", tone: "bad" },
  };

  const AUDIT_LABEL: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "info" | "neutral" }> = {
    "pix_order.created": { label: "QR PIX generado", tone: "info" },
    "pix_order.credited": { label: "PIX acreditado", tone: "ok" },
    "pix_order.canceled": { label: "Orden cancelada", tone: "neutral" },
    "treasury.fx_update": { label: "Cambio de tasa FX", tone: "warn" },
    "provider.pix_routing_update": { label: "Cambio de ruteo PIX", tone: "warn" },
  };

  const summary = orders.data?.summary;

  return (
    <>
      <PageHead
        title="Pix (BRL) · Personas"
        sub="Seguimiento y auditoría de QR PIX temporales generados por clientes (Ia2Pay): quién los creó, monto BRL/COP, pagador en Brasil, referencia E2E y traza de eventos."
        actions={
          <button type="button" className={s.btn} onClick={() => void orders.reload()}>
            Actualizar
          </button>
        }
      />

      {summary ? (
        <div className={s.kpis}>
          <Kpi label="QR PIX generados" value={summary.totalCount} sub={`${summary.openCount + summary.processingCount} en curso`} />
          <Kpi label="Pagados / Acreditados" value={summary.completedCount} sub={`${summary.expiredOrCanceledCount} vencidos/cancelados`} />
          <Kpi
            label="Volumen BRL acreditado"
            value={`R$ ${(summary.totalBrlMinor / 100).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
          />
          <Kpi label="Total COP acreditado" value={formatMinor(summary.totalCopMinor, "COP")} />
        </div>
      ) : null}

      <div className={s.tabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={section === "orders"}
          className={cx(s.tab, section === "orders" && s.tabActive)}
          onClick={() => setSection("orders")}
        >
          Órdenes PIX ({orders.data?.items.length ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "audit"}
          className={cx(s.tab, section === "audit" && s.tabActive)}
          onClick={() => setSection("audit")}
        >
          Auditoría PIX ({orders.data?.audit.length ?? 0})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "legacy"}
          className={cx(s.tab, section === "legacy" && s.tabActive)}
          onClick={() => setSection("legacy")}
        >
          Llaves fijas (histórico)
        </button>
      </div>

      {section === "orders" ? (
        <Panel bodyless>
          <div className={s.filters}>
            <input
              type="search"
              className={s.input}
              placeholder="Buscar cliente, pagador, CPF, E2E o ID de orden…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className={s.select}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Estado de orden PIX"
            >
              <option value="">Estado: todos</option>
              {Object.entries(ORDER_STATUS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          {orders.error && !orders.data ? (
            <div style={{ padding: 16 }}>
              <ErrorBox message={orders.error} onRetry={() => void orders.reload()} />
            </div>
          ) : orders.loading && !orders.data ? (
            <Skeleton rows={6} />
          ) : (orders.data?.items.length ?? 0) === 0 ? (
            <Empty>Aún no hay órdenes PIX temporales registradas con estos filtros.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Fecha</th>
                    <th>Generado por</th>
                    <th className={s.right}>Monto BRL</th>
                    <th className={s.right}>COP / Tasa</th>
                    <th>Pagador / E2E</th>
                    <th>Estado</th>
                    <th className={s.right}>Auditoría</th>
                  </tr>
                </thead>
                <tbody>
                  {(orders.data?.items ?? []).map((o) => {
                    const st = ORDER_STATUS[o.status] ?? { label: o.status, tone: "neutral" as const };
                    return (
                      <tr key={o.id}>
                        <td className={s.faint}>
                          <div>{formatDateTime(o.createdAt)}</div>
                          <div className={s.mono} style={{ fontSize: 10.5 }} title={o.providerOrderId}>
                            {o.id}
                          </div>
                        </td>
                        <td>
                          <Link href={`/admin-portal/customers/?id=${o.userId}`} style={{ fontWeight: 600 }}>
                            {o.customerName}
                          </Link>
                          <div className={s.faint} style={{ fontSize: 11 }}>
                            {[o.customerEmail, o.customerPhone].filter(Boolean).join(" · ")}
                          </div>
                        </td>
                        <td className={cx(s.right, s.num)} style={{ fontWeight: 600 }}>
                          R$ {(o.amountBrlMinor / 100).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td className={cx(s.right, s.num)}>
                          <div>{formatMinor(o.quotedCopMinor, "COP")}</div>
                          {o.effectiveRate ? (
                            <div className={s.faint} style={{ fontSize: 11 }}>
                              1 BRL = $ {o.effectiveRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          {o.payerName ? <div style={{ fontWeight: 600 }}>{o.payerName}</div> : <span className={s.faint}>Sin pagador aún</span>}
                          {o.payerDocument || o.payerBankIspb ? (
                            <div className={s.faint} style={{ fontSize: 11 }}>
                              {[o.payerDocument ? `Doc: ${o.payerDocument}` : null, o.payerBankIspb ? `ISPB: ${o.payerBankIspb}` : null]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          ) : null}
                          {o.endToEndId ? (
                            <div className={s.mono} style={{ fontSize: 10.5, opacity: 0.78 }} title={o.endToEndId}>
                              E2E: {o.endToEndId.length > 22 ? `${o.endToEndId.slice(0, 20)}…` : o.endToEndId}
                            </div>
                          ) : null}
                        </td>
                        <td>
                          <Badge tone={st.tone}>{st.label}</Badge>
                          {o.paidAt ? (
                            <div className={s.faint} style={{ fontSize: 10.5 }}>
                              Pagado {formatDateTime(o.paidAt)}
                            </div>
                          ) : null}
                        </td>
                        <td className={s.right}>
                          <button type="button" className={cx(s.btn, s.btnSm)} onClick={() => setSelectedOrder(o)}>
                            Ver detalle
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : section === "audit" ? (
        <Panel title="Auditoría PIX (eventos de generación, acreditación, cancelación y tasa)" bodyless>
          {orders.loading && !orders.data ? (
            <Skeleton rows={6} />
          ) : (orders.data?.audit.length ?? 0) === 0 ? (
            <Empty>Sin eventos de auditoría PIX todavía.</Empty>
          ) : (
            <div className={s.tableWrap}>
              <table className={s.table}>
                <thead>
                  <tr>
                    <th>Fecha y hora</th>
                    <th>Evento</th>
                    <th>Actor</th>
                    <th>Orden / Objetivo</th>
                    <th>Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {(orders.data?.audit ?? []).map((ev) => {
                    const meta = AUDIT_LABEL[ev.action] ?? { label: ev.action, tone: "neutral" as const };
                    return (
                      <tr key={ev.id}>
                        <td className={s.faint}>{formatDateTime(ev.at)}</td>
                        <td>
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          <div className={s.mono} style={{ fontSize: 10.5, opacity: 0.65 }}>
                            {ev.action}
                          </div>
                        </td>
                        <td className={s.faint}>{ev.actor}</td>
                        <td className={s.mono} style={{ fontSize: 11.5 }}>
                          {ev.targetId ?? "—"}
                        </td>
                        <td>{ev.reason ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : (
        <LegacyPixKeysSection />
      )}

      {selectedOrder ? (
        <div
          className={s.backdrop}
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedOrder(null);
          }}
        >
          <div className={s.dialog} style={{ maxWidth: 620 }}>
            <div className={s.spread} style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Auditoría de orden PIX · {selectedOrder.id}</h3>
              <button type="button" className={cx(s.btn, s.btnSm)} onClick={() => setSelectedOrder(null)}>
                Cerrar
              </button>
            </div>
            <dl className={s.dl}>
              <dt>Generada por</dt>
              <dd>
                <Link href={`/admin-portal/customers/?id=${selectedOrder.userId}`} style={{ fontWeight: 600 }}>
                  {selectedOrder.customerName}
                </Link>{" "}
                <span className={s.faint}>({selectedOrder.customerEmail || selectedOrder.customerPhone})</span>
              </dd>
              <dt>Estado</dt>
              <dd>
                <Badge tone={(ORDER_STATUS[selectedOrder.status] ?? { tone: "neutral" as const }).tone}>
                  {(ORDER_STATUS[selectedOrder.status] ?? { label: selectedOrder.status }).label}
                </Badge>
              </dd>
              <dt>Monto BRL</dt>
              <dd className={s.num}>
                R$ {(selectedOrder.amountBrlMinor / 100).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </dd>
              <dt>COP acreditado</dt>
              <dd className={s.num}>
                {formatMinor(selectedOrder.quotedCopMinor, "COP")}
                {selectedOrder.effectiveRate
                  ? ` (1 BRL = $ ${selectedOrder.effectiveRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP)`
                  : ""}
              </dd>
              <dt>ID Ia2Pay</dt>
              <dd className={s.mono}>{selectedOrder.providerOrderId}</dd>
              <dt>Idempotency Key</dt>
              <dd className={s.mono}>{selectedOrder.idempotencyKey}</dd>
              <dt>Transacción Neo</dt>
              <dd className={s.mono}>
                {selectedOrder.transactionId ? (
                  <Link href={`/admin-portal/transactions/?id=${selectedOrder.transactionId}`}>{selectedOrder.transactionId}</Link>
                ) : (
                  "—"
                )}
              </dd>
              <dt>Pagador (Brasil)</dt>
              <dd>{selectedOrder.payerName ?? "—"}</dd>
              <dt>Documento (CPF/CNPJ)</dt>
              <dd className={s.mono}>{selectedOrder.payerDocument ?? "—"}</dd>
              <dt>Banco ISPB</dt>
              <dd className={s.mono}>{selectedOrder.payerBankIspb ?? "—"}</dd>
              <dt>End-to-End ID</dt>
              <dd className={s.mono} style={{ wordBreak: "break-all" }}>
                {selectedOrder.endToEndId ?? "—"}
              </dd>
              <dt>Tx Hash (USDT)</dt>
              <dd className={s.mono} style={{ wordBreak: "break-all" }}>
                {selectedOrder.transactionHash ?? "—"}
              </dd>
              <dt>Creada / Pagada</dt>
              <dd className={s.faint}>
                {formatDateTime(selectedOrder.createdAt)} · {selectedOrder.paidAt ? formatDateTime(selectedOrder.paidAt) : "Pendiente"}
              </dd>
            </dl>
          </div>
        </div>
      ) : null}
    </>
  );
}

function LegacyPixKeysSection() {
  const toast = useToast();
  const { api, can } = useSession();
  const [tab, setTab] = useState<PixKeyStatus>("requested");
  const [assigning, setAssigning] = useState<AdminPixKey | null>(null);
  const [rejecting, setRejecting] = useState<AdminPixKey | null>(null);
  const [revoking, setRevoking] = useState<AdminPixKey | null>(null);
  const [depositing, setDepositing] = useState<AdminPixKey | null>(null);
  const canManage = can("pix:manage");

  const { data, error, loading, reload } = useLoad((a) => a.pixKeys(tab), [tab]);

  const done = (msg: string) => {
    toast(msg);
    void reload(true);
  };

  return (
    <>
      <p className={s.faint} style={{ marginTop: 0, marginBottom: 14, fontSize: 12.5 }}>
        Flujo histórico de llaves Pix fijas manuales. Las operaciones actuales de Personas usan QR PIX temporal (Ia2Pay) en la pestaña «Órdenes PIX».
      </p>
      {data ? (
        <div className={s.kpis}>
          <Kpi label="Solicitudes pendientes" value={data.counts.requested} />
          <Kpi label="Llaves activas" value={data.counts.active} />
          <Kpi label="Rechazadas" value={data.counts.rejected} />
          <Kpi label="Revocadas" value={data.counts.revoked} />
        </div>
      ) : null}
      <div className={s.tabs} role="tablist">
        {TABS.map((t) => (
          <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} className={cx(s.tab, tab === t.value && s.tabOn)} onClick={() => setTab(t.value)}>
            {t.label}
            {data && data.counts[t.value] > 0 ? ` (${data.counts[t.value]})` : ""}
          </button>
        ))}
      </div>
      <Panel bodyless>
        {error ? (
          <div style={{ padding: 16 }}>
            <ErrorBox message={error} onRetry={() => void reload()} />
          </div>
        ) : loading && !data ? (
          <Skeleton rows={8} />
        ) : data && data.items.length === 0 ? (
          <Empty>{tab === "requested" ? "No hay solicitudes de llave Pix pendientes." : "No hay llaves en este estado."}</Empty>
        ) : data ? (
          <div className={s.tableWrap} style={{ opacity: loading ? 0.6 : 1 }}>
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>KYC</th>
                  <th>Estado</th>
                  <th>Llave</th>
                  <th>Solicitada</th>
                  <th>{tab === "rejected" ? "Motivo" : "Asignada"}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((k) => (
                  <tr key={k.id}>
                    <td>
                      <Link href={`/admin-portal/customers/?id=${k.customerId}`}>{k.customerName ?? k.customerId}</Link>
                      <div className={s.faint} style={{ fontSize: 12 }}>
                        {[k.customerEmail, k.customerPhone].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td>{k.kycStatus ? <StatusBadge value={k.kycStatus} /> : "—"}</td>
                    <td>
                      <PixStatusBadge status={k.status} />
                    </td>
                    <td>
                      {k.key ? (
                        <>
                          <strong style={{ wordBreak: "break-all" }}>{k.key}</strong>
                          <div className={s.faint} style={{ fontSize: 12 }}>
                            {k.keyType ? PIX_KEY_TYPE[k.keyType] : ""}
                            {k.holderName ? ` · ${k.holderName}` : ""}
                            {k.bankName ? ` · ${k.bankName}` : ""}
                          </div>
                        </>
                      ) : (
                        <span className={s.faint}>Sin asignar</span>
                      )}
                    </td>
                    <td className={s.faint}>{formatDateTime(k.requestedAt)}</td>
                    <td className={s.faint}>
                      {tab === "rejected" ? (k.rejectionReason ?? "—") : k.assignedAt ? `${formatDateTime(k.assignedAt)}${k.assignedBy ? ` · ${k.assignedBy}` : ""}` : "—"}
                    </td>
                    <td className={s.right}>
                      <div className={s.row} style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
                        {k.status === "requested" ? (
                          <>
                            <GuardedButton allowed={canManage} className={cx(s.btnPrimary, s.btnSm)} onClick={() => setAssigning(k)}>
                              Asignar llave
                            </GuardedButton>
                            <GuardedButton allowed={canManage} className={cx(s.btnDanger, s.btnSm)} onClick={() => setRejecting(k)}>
                              Rechazar
                            </GuardedButton>
                          </>
                        ) : null}
                        {k.status === "active" ? (
                          <>
                            <GuardedButton allowed={canManage} className={cx(s.btnPrimary, s.btnSm)} onClick={() => setDepositing(k)}>
                              Registrar depósito Pix
                            </GuardedButton>
                            <GuardedButton allowed={canManage} className={s.btnSm} onClick={() => setAssigning(k)}>
                              Editar
                            </GuardedButton>
                            <GuardedButton allowed={canManage} className={cx(s.btnDanger, s.btnSm)} onClick={() => setRevoking(k)}>
                              Revocar
                            </GuardedButton>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Panel>

      <AssignDialog
        item={assigning}
        onClose={() => setAssigning(null)}
        onDone={(k) => {
          setAssigning(null);
          done(`Llave Pix ${k.key} asignada a ${k.customerName ?? k.customerId}`);
        }}
      />
      <DepositDialog
        item={depositing}
        onClose={() => setDepositing(null)}
        onDone={(msg) => {
          setDepositing(null);
          done(msg);
        }}
      />
      <ReasonDialog
        open={rejecting !== null}
        title="Rechazar solicitud de llave Pix"
        description={rejecting ? <>El cliente {rejecting.customerName ?? rejecting.customerId} verá el motivo en la app y podrá volver a solicitarla.</> : null}
        reasonLabel="Motivo (visible para el cliente y en el audit log)"
        confirmLabel="Rechazar"
        danger
        onClose={() => setRejecting(null)}
        onConfirm={async (reason) => {
          if (!api || !rejecting) return;
          await api.rejectPixKey(rejecting.id, reason);
          done("Solicitud rechazada");
        }}
      />
      <ReasonDialog
        open={revoking !== null}
        title="Revocar llave Pix"
        description={
          revoking ? (
            <>
              La llave <strong>{revoking.key}</strong> deja de estar asignada a {revoking.customerName ?? revoking.customerId}. No se podrán registrar más
              depósitos en ella y el cliente podrá solicitar una nueva.
            </>
          ) : null
        }
        confirmLabel="Revocar llave"
        danger
        onClose={() => setRevoking(null)}
        onConfirm={async (reason) => {
          if (!api || !revoking) return;
          await api.revokePixKey(revoking.id, reason);
          done("Llave Pix revocada");
        }}
      />
    </>
  );
}
