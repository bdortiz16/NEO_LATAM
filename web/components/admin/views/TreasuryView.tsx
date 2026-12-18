"use client";

import { useState } from "react";
import { customerRateFrom, quote } from "@/lib/fx";
import { formatDateTime, formatMinor, parseToMinor, pct, timeAgo } from "@/lib/format";
import { useSession, useStreamEvent } from "@/lib/admin/session";
import { useLoad } from "@/lib/admin/useLoad";
import type { FxConfig, FxConfigInput } from "@/lib/admin/types";
import { RequirePerm } from "../AdminShell";
import { TransferFeeCard } from "../TransferFeeCard";
import { css as s, cx, ErrorBox, GuardedButton, Kpi, Money, PageHead, Panel, ReasonDialog, Skeleton, StatusBadge, useToast } from "../ui";

const BREAK_LABEL: Record<string, string> = {
  missing_in_ledger: "Falta en ledger",
  missing_in_provider: "Falta en proveedor",
  amount_mismatch: "Monto distinto",
  status_mismatch: "Estado distinto",
};

export function TreasuryView() {
  return (
    <RequirePerm perm="treasury:read">
      <Treasury />
    </RequirePerm>
  );
}

function Treasury() {
  const { can, api } = useSession();
  const toast = useToast();
  const { data: t, setData, error, loading, reload } = useLoad((a) => a.treasury(), []);
  const fx = useLoad((a) => a.fx(), []);
  const transferFees = useLoad((a) => a.transferFees(), []);
  const savingsPool = useLoad((a) => a.savingsPool(), []);
  const loansPool = useLoad((a) => a.loansPool(), []);
  const [reconOpen, setReconOpen] = useState(false);
  const [fxOpen, setFxOpen] = useState(false);
  const [form, setForm] = useState({
    spreadBps: "",
    feeBps: "",
    minFee: "",
    minAmount: "",
    maxAmount: "",
    manualBrlToCopRate: "",
    manualPenToCopRate: "",
    enabled: true,
  });

  useStreamEvent(["treasury.updated"], (e) => {
    if (e.type === "treasury.updated") setData(e.data);
  });

  const manage = can("treasury:write");

  if (error && !t) return <ErrorBox message={error} onRetry={() => void reload()} />;
  if (loading && !t) return <Panel title="Tesorería"><Skeleton rows={8} /></Panel>;
  if (!t || !api) return null;

  const openFx = (f: FxConfig) => {
    setForm({
      spreadBps: String(f.spreadBps),
      feeBps: String(f.feeBps),
      minFee: String(f.minFeeMinor / 100),
      minAmount: String(f.minAmountMinor / 100),
      maxAmount: f.maxAmountMinor ? String(f.maxAmountMinor / 100) : "",
      manualBrlToCopRate: f.manualBrlToCopRate ? String(f.manualBrlToCopRate) : "",
      manualPenToCopRate: f.manualPenToCopRate ? String(f.manualPenToCopRate) : "",
      enabled: f.enabled,
    });
    setFxOpen(true);
  };

  const f = fx.data;
  const sav = savingsPool.data;
  const lp = loansPool.data;
  const previewSpread = Number.parseInt(form.spreadBps || "0", 10);
  const previewFee = Number.parseInt(form.feeBps || "0", 10);
  const previewRate = f ? customerRateFrom(f.midRate, Number.isFinite(previewSpread) ? previewSpread : 0) : 0;
  const previewQuote = f
    ? quote(100_000_000, { customerRate: previewRate, feeBps: Number.isFinite(previewFee) ? previewFee : 0, minFeeMinor: parseToMinor(form.minFee) ?? 0 })
    : null;

  return (
    <>
      <PageHead
        title="Tesorería"
        sub={<>Saldos en proveedores vs. pasivos con clientes (ledger) · {timeAgo(t.asOf)}</>}
        actions={
          <>
            <button
              type="button"
              className={s.btn}
              onClick={() => {
                void reload();
                void savingsPool.reload();
                void loansPool.reload();
              }}
            >
              Actualizar
            </button>
            <GuardedButton allowed={manage} className={s.btnPrimary} onClick={() => setReconOpen(true)} id="treasury-reconcile" disabled={t.reconciliation.status === "running"}>
              {t.reconciliation.status === "running" ? "Conciliando…" : "Correr conciliación"}
            </GuardedButton>
          </>
        }
      />

      <div className={s.kpis}>
        {t.coverage.map((c) => (
          <Kpi
            key={c.currency}
            label={`Cobertura ${c.currency}`}
            value={<span className={c.ratio < 1 ? s.neg : undefined}>{pct(c.ratio, 2)}</span>}
            sub={
              <>
                Diferencia{" "}
                <Money minor={c.differenceMinor} currency={c.currency} sign className={c.differenceMinor < 0 ? s.neg : s.pos} />
              </>
            }
          />
        ))}
        {sav ? (
          <Kpi
            label="Bolsillo de Ahorro"
            href="/admin-portal/savings/"
            value={formatMinor(Number(sav.collectionPoolBalanceMinor), "COP")}
            sub={`Reserva 72h: ${formatMinor(Number(sav.escrowLockedBalanceMinor), "COP")} · ${sav.activeBlocksCount} activos`}
          />
        ) : null}
        {lp ? (
          <Kpi
            label="Fondo de Préstamos"
            href="/admin-portal/loans/"
            value={formatMinor(Number(lp.availablePoolMinor), "COP")}
            sub={`Cartera: ${formatMinor(Number(lp.activePortfolioRemainingMinor), "COP")} · ${lp.pendingApplicationsCount} sol.`}
          />
        ) : null}
        <Kpi label="Ingresos hoy" value={formatMinor(t.revenue.todayMinor, t.revenue.currency)} />
        <Kpi label="Ingresos 30 días" value={formatMinor(t.revenue.monthMinor, t.revenue.currency)} />
      </div>

      <div className={s.grid2}>
        <Panel title="Cuentas en proveedores" bodyless>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Cuenta</th>
                <th className={s.right}>Saldo proveedor</th>
                <th className={s.right}>Ledger</th>
                <th className={s.right}>Diferencia</th>
                <th>Sincronizado</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {t.accounts.map((a) => (
                <tr key={a.id}>
                  <td>
                    {a.name}
                    <div className={cx(s.mono, s.faint)}>{a.id}</div>
                  </td>
                  <td className={s.right}>
                    {a.providerBalanceMinor === null ? <span className={s.faint}>—</span> : <Money minor={a.providerBalanceMinor} currency={a.currency} />}
                  </td>
                  <td className={s.right}>
                    <Money minor={a.ledgerBalanceMinor} currency={a.currency} />
                  </td>
                  <td className={s.right}>
                    {a.differenceMinor === null ? (
                      <span className={s.faint}>—</span>
                    ) : (
                      <Money minor={a.differenceMinor} currency={a.currency} sign className={a.differenceMinor < 0 ? s.neg : a.differenceMinor > 0 ? s.pos : undefined} />
                    )}
                  </td>
                  <td className={s.faint}>{timeAgo(a.lastSyncedAt)}</td>
                  <td>
                    <StatusBadge value={a.status} />
                    {a.error ? <div className={cx(s.faint, s.neg)} style={{ marginTop: 4, maxWidth: 260 }}>{a.error}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>

        <Panel title="Cobertura" bodyless>
          <table className={s.table}>
            <thead>
              <tr>
                <th>Moneda</th>
                <th className={s.right}>Proveedor</th>
                <th className={s.right}>Pasivos (clientes)</th>
                <th className={s.right}>Diferencia</th>
                <th className={s.right}>Ratio</th>
              </tr>
            </thead>
            <tbody>
              {t.coverage.map((c) => (
                <tr key={c.currency}>
                  <td>{c.currency}</td>
                  <td className={s.right}>
                    <Money minor={c.providerMinor} currency={c.currency} />
                  </td>
                  <td className={s.right}>
                    <Money minor={c.liabilitiesMinor} currency={c.currency} />
                  </td>
                  <td className={s.right}>
                    <Money minor={c.differenceMinor} currency={c.currency} sign className={c.differenceMinor < 0 ? s.neg : s.pos} />
                  </td>
                  <td className={cx(s.right, s.num, c.ratio < 1 ? s.neg : s.pos)}>{pct(c.ratio, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>

      <div className={s.grid2}>
        <Panel
          title="Conciliación"
          actions={
            <span className={s.row}>
              <StatusBadge value={t.reconciliation.status} />
              <span className={s.faint}>{t.reconciliation.lastRunAt ? `Última: ${formatDateTime(t.reconciliation.lastRunAt)}` : "Nunca"}</span>
            </span>
          }
          bodyless
        >
          {t.reconciliation.breaks.length === 0 ? (
            <div className={s.empty}>{t.reconciliation.status === "running" ? "Conciliación en curso…" : "Sin diferencias: ledger y proveedores cuadran."}</div>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Tipo</th>
                  <th>Referencia</th>
                  <th>Detalle</th>
                  <th className={s.right}>Monto</th>
                </tr>
              </thead>
              <tbody>
                {t.reconciliation.breaks.map((b, i) => (
                  <tr key={i}>
                    <td>{BREAK_LABEL[b.kind] ?? b.kind}</td>
                    <td className={s.mono}>{b.reference}</td>
                    <td className={s.faint}>{b.detail}</td>
                    <td className={s.right}>
                      <Money minor={b.amountMinor} currency={b.currency} className={s.neg} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel
          title="Configuración FX · COP/BRL"
          actions={
            f ? (
              <GuardedButton allowed={manage} className={s.btnSm} onClick={() => openFx(f)} id="fx-edit">
                Editar
              </GuardedButton>
            ) : null
          }
        >
          {fx.error ? (
            <ErrorBox message={fx.error} onRetry={() => void fx.reload()} />
          ) : !f ? (
            <Skeleton rows={5} />
          ) : (
            <dl className={s.dl}>
              <dt>Estado</dt>
              <dd>{f.enabled ? <StatusBadge value="active" /> : <StatusBadge value="disabled" />}</dd>
              <dt>BRL → COP (mercado API)</dt>
              <dd className={s.num}>
                {f.brlToCopMidRate ? `1 BRL = $ ${f.brlToCopMidRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP` : "—"}
              </dd>
              <dt>BRL → COP (cliente PIX · Personas)</dt>
              <dd className={s.num}>
                {f.brlToCopCustomerRate
                  ? `1 BRL = $ ${f.brlToCopCustomerRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP`
                  : "—"}{" "}
                <span style={{ fontSize: 11, opacity: 0.7 }}>
                  {f.manualBrlToCopRate ? "(Manual fija)" : `(API − ${(f.spreadBps / 100).toFixed(2)}%)`}
                </span>
              </dd>
              <dt>BRL → COP (Empresas / Recaudadores)</dt>
              <dd className={s.num}>
                {(f.businessBrlToCopCustomerRate ?? f.brlToCopCustomerRate)
                  ? `1 BRL = $ ${(f.businessBrlToCopCustomerRate ?? f.brlToCopCustomerRate)!.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP`
                  : "—"}{" "}
                <span style={{ fontSize: 11, opacity: 0.7 }}>
                  {f.businessManualBrlToCopRate
                    ? "(Fija Empresas)"
                    : f.businessSpreadBps != null
                      ? `(Spread Empresas ${(f.businessSpreadBps / 100).toFixed(2)}%)`
                      : "(Hereda general)"}
                </span>
              </dd>
              <dt>PEN → COP (mercado API)</dt>
              <dd className={s.num}>
                {f.penToCopMidRate ? `1 PEN = $ ${f.penToCopMidRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP` : "—"}
              </dd>
              <dt>PEN → COP (cliente Perú · Culqi)</dt>
              <dd className={s.num}>
                {f.penToCopCustomerRate
                  ? `1 PEN = $ ${f.penToCopCustomerRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP`
                  : "—"}{" "}
                <span style={{ fontSize: 11, opacity: 0.7 }}>
                  {f.manualPenToCopRate ? "(Manual fija)" : `(API − ${(f.spreadBps / 100).toFixed(2)}%)`}
                </span>
              </dd>
              <dt>Tasa COP → BRL (cliente)</dt>
              <dd className={s.mono}>{f.customerRate.toFixed(8)}</dd>
              <dt>Spread</dt>
              <dd className={s.num}>
                {f.spreadBps} bps ({(f.spreadBps / 100).toFixed(2)}%)
              </dd>
              <dt>Comisión</dt>
              <dd className={s.num}>
                {f.feeBps} bps · mín. {formatMinor(f.minFeeMinor, "COP")}
              </dd>
              <dt>Monto por operación</dt>
              <dd className={s.num}>
                {formatMinor(f.minAmountMinor, "COP")} – {f.maxAmountMinor ? formatMinor(f.maxAmountMinor, "COP") : "Sin tope"}
              </dd>
              <dt>Actualizado</dt>
              <dd>
                {formatDateTime(f.updatedAt)} · {f.updatedBy}
              </dd>
            </dl>
          )}
        </Panel>
      </div>

      <div style={{ height: 18 }} />

      <div className={s.grid2}>
        <TransferFeeCard
          scope="personas"
          title="Costo por transferencia · Personas"
          subtitle="Por ahora en $0 (sin costo). Puedes activar valor fijo COP o porcentaje sobre envíos Bre-B de Personas."
          data={transferFees.data}
          loading={transferFees.loading && !transferFees.data}
          error={transferFees.error}
          onReload={() => void transferFees.reload()}
          onUpdated={(next) => transferFees.setData(next)}
        />
        <TransferFeeCard
          scope="empresas"
          title="Costo por transferencia · Empresas"
          subtitle="Por ahora en $0 (sin costo). Aplica a envíos Bre-B y dispersiones COP de Empresas."
          data={transferFees.data}
          loading={transferFees.loading && !transferFees.data}
          error={transferFees.error}
          onReload={() => void transferFees.reload()}
          onUpdated={(next) => transferFees.setData(next)}
        />
      </div>

      <ReasonDialog
        open={reconOpen}
        title="Correr conciliación"
        description="Compara el ledger con los saldos y movimientos de los proveedores. Puede tardar unos segundos."
        confirmLabel="Conciliar"
        onClose={() => setReconOpen(false)}
        onConfirm={async (reason) => {
          await api.reconcile(reason);
          toast("Conciliación iniciada");
          void reload(true);
        }}
      />

      <ReasonDialog
        open={fxOpen}
        title="Editar configuración FX (BRL / PEN → COP)"
        confirmLabel="Guardar cambios"
        onClose={() => setFxOpen(false)}
        onConfirm={async (reason) => {
          const minFeeMinor = parseToMinor(form.minFee);
          const minAmountMinor = parseToMinor(form.minAmount);
          const maxAmountMinor = form.maxAmount.trim() ? parseToMinor(form.maxAmount) : null;
          const spreadBps = Number.parseInt(form.spreadBps, 10);
          const feeBps = Number.parseInt(form.feeBps, 10);
          const rawManual = form.manualBrlToCopRate.trim().replace(",", ".");
          const manualBrlToCopRate = rawManual ? Number(rawManual) : null;
          const rawManualPen = form.manualPenToCopRate.trim().replace(",", ".");
          const manualPenToCopRate = rawManualPen ? Number(rawManualPen) : null;
          if (
            minFeeMinor === null ||
            minAmountMinor === null ||
            (form.maxAmount.trim() && maxAmountMinor === null) ||
            !Number.isFinite(spreadBps) ||
            !Number.isFinite(feeBps) ||
            (manualBrlToCopRate !== null && (!Number.isFinite(manualBrlToCopRate) || manualBrlToCopRate <= 0)) ||
            (manualPenToCopRate !== null && (!Number.isFinite(manualPenToCopRate) || manualPenToCopRate <= 0))
          )
            throw new Error("Revisa los campos: hay valores inválidos.");
          // PUT /treasury/fx acepta campos parciales: solo enviamos lo que cambió.
          const next = {
            spreadBps,
            feeBps,
            minFeeMinor,
            minAmountMinor,
            maxAmountMinor,
            manualBrlToCopRate,
            manualPenToCopRate,
            enabled: form.enabled,
          };
          const changes: FxConfigInput = {};
          for (const k of Object.keys(next) as (keyof typeof next)[]) {
            const prevVal = f ? (f as unknown as Record<string, unknown>)[k] ?? null : undefined;
            if (!f || prevVal !== next[k]) (changes as Record<string, unknown>)[k] = next[k];
          }
          if (Object.keys(changes).length === 0) throw new Error("No hay cambios para guardar.");
          await api.updateFx(changes, reason);
          toast("Configuración FX actualizada");
          void fx.reload(true);
        }}
      >
        <div className={s.grid2} style={{ gap: 10 }}>
          <label className={s.field} style={{ gridColumn: "1 / -1" }}>
            <span>Tasa fija manual BRL → COP (opcional · COP por 1 BRL)</span>
            <input
              className={s.input}
              inputMode="decimal"
              placeholder={
                f?.brlToCopMidRate
                  ? `Automática por API (${f.brlToCopMidRate.toFixed(2)} COP − spread)`
                  : "Déjalo vacío para usar la tasa automática de mercado por API"
              }
              value={form.manualBrlToCopRate}
              onChange={(e) => setForm({ ...form, manualBrlToCopRate: e.target.value.replace(/[^0-9.,]/g, "") })}
            />
          </label>
          <label className={s.field} style={{ gridColumn: "1 / -1" }}>
            <span>Tasa fija manual PEN → COP (opcional · COP por 1 Sol peruano)</span>
            <input
              className={s.input}
              inputMode="decimal"
              placeholder={
                f?.penToCopMidRate
                  ? `Automática por API (${f.penToCopMidRate.toFixed(2)} COP − spread)`
                  : "Déjalo vacío para usar la tasa automática de mercado por API"
              }
              value={form.manualPenToCopRate}
              onChange={(e) => setForm({ ...form, manualPenToCopRate: e.target.value.replace(/[^0-9.,]/g, "") })}
            />
          </label>
          <label className={s.field}>
            <span>Spread (bps · 100 = 1%)</span>
            <input className={s.input} inputMode="numeric" value={form.spreadBps} onChange={(e) => setForm({ ...form, spreadBps: e.target.value.replace(/\D/g, "") })} />
          </label>
          <label className={s.field}>
            <span>Comisión (bps)</span>
            <input className={s.input} inputMode="numeric" value={form.feeBps} onChange={(e) => setForm({ ...form, feeBps: e.target.value.replace(/\D/g, "") })} />
          </label>
          <label className={s.field}>
            <span>Comisión mínima (COP)</span>
            <input className={s.input} inputMode="numeric" value={form.minFee} onChange={(e) => setForm({ ...form, minFee: e.target.value })} />
          </label>
          <label className={s.field}>
            <span>Monto mínimo (COP)</span>
            <input className={s.input} inputMode="numeric" value={form.minAmount} onChange={(e) => setForm({ ...form, minAmount: e.target.value })} />
          </label>
          <label className={s.field}>
            <span>Monto máximo (COP)</span>
            <input className={s.input} inputMode="numeric" value={form.maxAmount} onChange={(e) => setForm({ ...form, maxAmount: e.target.value })} />
          </label>
          <label className={s.check} style={{ alignSelf: "end", height: 32 }}>
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            Conversiones habilitadas
          </label>
        </div>
        {previewQuote ? (
          <div className={s.hint}>
            PIX BRL → COP:{" "}
            <strong>
              1 BRL = ${" "}
              {(form.manualBrlToCopRate.trim() && Number(form.manualBrlToCopRate.replace(",", ".")) > 0
                ? Number(form.manualBrlToCopRate.replace(",", "."))
                : (f?.brlToCopMidRate ?? 0) * (1 - (Number.isFinite(previewSpread) ? previewSpread : 0) / 10_000)
              ).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
              COP
            </strong>{" "}
            · R$ 100 →{" "}
            <strong>
              ${" "}
              {(
                100 *
                (form.manualBrlToCopRate.trim() && Number(form.manualBrlToCopRate.replace(",", ".")) > 0
                  ? Number(form.manualBrlToCopRate.replace(",", "."))
                  : (f?.brlToCopMidRate ?? 0) * (1 - (Number.isFinite(previewSpread) ? previewSpread : 0) / 10_000))
              ).toLocaleString("es-CO", { maximumFractionDigits: 0 })}{" "}
              COP
            </strong>
          </div>
        ) : null}
      </ReasonDialog>
    </>
  );
}
