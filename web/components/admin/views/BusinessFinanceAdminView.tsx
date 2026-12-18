"use client";

import Link from "next/link";
import { useState } from "react";
import { formatDateTime, formatMinor } from "@/lib/format";
import { useSession } from "@/lib/admin/session";
import { useLoad } from "@/lib/admin/useLoad";
import type { FxConfig } from "@/lib/admin/types";
import { RequirePerm } from "../AdminShell";
import { describeTransferFee, TransferFeeCard } from "../TransferFeeCard";
import { Badge, css as s, ErrorBox, GuardedButton, Kpi, PageHead, Panel, ReasonDialog, Skeleton, useToast } from "../ui";

export function BusinessFinanceAdminView() {
  return (
    <RequirePerm perm="treasury:read">
      <BusinessFinance />
    </RequirePerm>
  );
}

function BusinessFinance() {
  const { api, can } = useSession();
  const toast = useToast();
  const manage = can("treasury:write");

  const fx = useLoad((a) => a.fx(), []);
  const fees = useLoad((a) => a.transferFees(), []);
  const biz = useLoad((a) => a.businesses(), []);

  const [rateOpen, setRateOpen] = useState(false);
  const [manualRateStr, setManualRateStr] = useState("");
  const [spreadStr, setSpreadStr] = useState("");

  const f = fx.data;
  const openRateEditor = (cfg: FxConfig) => {
    setManualRateStr(cfg.businessManualBrlToCopRate ? String(cfg.businessManualBrlToCopRate) : "");
    setSpreadStr(cfg.businessSpreadBps != null ? String(cfg.businessSpreadBps) : "");
    setRateOpen(true);
  };

  const marketBrl = f?.brlToCopMidRate ?? null;
  const activeBizBrl = f?.businessBrlToCopCustomerRate ?? f?.brlToCopCustomerRate ?? null;
  const draftManual = manualRateStr.trim() ? Number(manualRateStr.trim().replace(",", ".")) : null;
  const draftSpread = spreadStr.trim() ? Number.parseInt(spreadStr.trim(), 10) : (f?.spreadBps ?? 150);
  const previewBizRate =
    draftManual && Number.isFinite(draftManual) && draftManual > 0
      ? draftManual
      : marketBrl && Number.isFinite(draftSpread)
        ? Number((marketBrl * (1 - Math.max(0, draftSpread) / 10_000)).toFixed(4))
        : null;

  const approvedBiz = (biz.data?.items ?? []).filter((b) => b.status === "approved").length;
  const totalBiz = biz.data?.items.length ?? 0;

  return (
    <>
      <PageHead
        title="Finanzas · Empresas"
        sub="Configura la tasa BRL → COP exclusiva para Empresas/Recaudadores y el costo por transferencia saliente de Empresas."
        actions={
          <button
            type="button"
            className={s.btn}
            onClick={() => {
              void fx.reload();
              void fees.reload();
              void biz.reload();
            }}
          >
            Actualizar
          </button>
        }
      />

      <div className={s.kpis}>
        <Kpi
          label="Tasa BRL → COP (Empresas)"
          value={
            activeBizBrl
              ? `$ ${activeBizBrl.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : "—"
          }
          sub={
            f?.businessManualBrlToCopRate
              ? "Manual fija (Empresas)"
              : f?.manualBrlToCopRate
                ? "Hereda manual general"
                : f
                  ? `Mercado − ${((f.businessSpreadBps ?? f.spreadBps) / 100).toFixed(2)}%`
                  : ""
          }
        />
        <Kpi
          label="BRL → COP (mercado API)"
          value={
            marketBrl
              ? `$ ${marketBrl.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : "—"
          }
          sub="Referencia en tiempo real"
        />
        <Kpi
          label="Costo transferencia Empresas"
          value={fees.data ? describeTransferFee(fees.data.empresas) : "—"}
          sub="Aplica a envíos Bre-B y dispersiones"
        />
        <Kpi
          label="Empresas activas"
          value={approvedBiz}
          sub={`${totalBiz} empresas registradas`}
          href="/admin-portal/empresas/"
        />
      </div>

      <div className={s.grid2}>
        <Panel
          title="Tasa BRL / COP · Empresas y Recaudadores"
          actions={
            f ? (
              <GuardedButton allowed={manage} className={s.btnSm} onClick={() => openRateEditor(f)}>
                Configurar BRL/COP
              </GuardedButton>
            ) : null
          }
        >
          <p className={s.faint} style={{ marginTop: 0, marginBottom: 12, fontSize: 12.5 }}>
            Define la tasa que reciben las empresas cuando sus recaudadores cobran PIX en Brasil. Si la dejas vacía, hereda la tasa general de Tesorería.
          </p>
          {fx.error && !f ? (
            <ErrorBox message={fx.error} onRetry={() => void fx.reload()} />
          ) : !f ? (
            <Skeleton rows={5} />
          ) : (
            <dl className={s.dl}>
              <dt>Tasa de mercado (API)</dt>
              <dd className={s.num}>
                {marketBrl
                  ? `1 BRL = $ ${marketBrl.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP`
                  : "—"}
              </dd>
              <dt>Tasa activa Empresas</dt>
              <dd className={s.num} style={{ fontWeight: 700 }}>
                {activeBizBrl
                  ? `1 BRL = $ ${activeBizBrl.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP`
                  : "—"}{" "}
                <Badge tone={f.businessManualBrlToCopRate ? "info" : "neutral"}>
                  {f.businessManualBrlToCopRate
                    ? "Fija Empresas"
                    : f.businessSpreadBps != null
                      ? `Spread Empresas ${(f.businessSpreadBps / 100).toFixed(2)}%`
                      : "Hereda general"}
                </Badge>
              </dd>
              <dt>Tasa fija manual Empresas</dt>
              <dd className={s.num}>
                {f.businessManualBrlToCopRate
                  ? `$ ${f.businessManualBrlToCopRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP`
                  : "No definida (usa mercado o general)"}
              </dd>
              <dt>Spread Empresas</dt>
              <dd className={s.num}>
                {f.businessSpreadBps != null
                  ? `${f.businessSpreadBps} bps (${(f.businessSpreadBps / 100).toFixed(2)}%)`
                  : `Hereda general (${f.spreadBps} bps · ${(f.spreadBps / 100).toFixed(2)}%)`}
              </dd>
              <dt>Ejemplo cobro R$ 100</dt>
              <dd className={s.num}>
                {activeBizBrl ? formatMinor(Math.round(100 * activeBizBrl * 100), "COP") : "—"}
              </dd>
              <dt>Último cambio</dt>
              <dd className={s.faint}>
                {formatDateTime(f.updatedAt)} · {f.updatedBy}
              </dd>
            </dl>
          )}
        </Panel>

        <TransferFeeCard
          scope="empresas"
          title="Costo por transferencia · Empresas"
          subtitle="Por ahora está en $0 (sin costo). Puedes activar un valor fijo en COP o un porcentaje sobre cada envío Bre-B y dispersión COP."
          data={fees.data}
          loading={fees.loading && !fees.data}
          error={fees.error}
          onReload={() => void fees.reload()}
          onUpdated={(next) => fees.setData(next)}
        />
      </div>

      <div style={{ height: 18 }} />

      <Panel title="Accesos de operación para Empresas">
        <div className={s.row} style={{ flexWrap: "wrap", gap: 10 }}>
          <Link href="/admin-portal/empresas/" className={s.btn}>
            Empresas y solicitudes
          </Link>
          <Link href="/admin-portal/recaudadores/" className={s.btn}>
            Recaudadores y cobros PIX
          </Link>
          <Link href="/admin-portal/transactions/" className={s.btn}>
            Transacciones
          </Link>
          <Link href="/admin-portal/cards/" className={s.btn}>
            Tarjetas virtuales
          </Link>
          <Link href="/admin-portal/treasury/" className={s.btn}>
            Tesorería general y Personas
          </Link>
          <Link href="/admin-portal/limits/" className={s.btn}>
            Límites
          </Link>
        </div>
      </Panel>

      <ReasonDialog
        open={rateOpen}
        title="Configurar tasa BRL / COP · Empresas"
        description="Si dejas la tasa fija vacía, Empresas usará la tasa de mercado menos el spread configurado (o heredará el spread general si también lo dejas vacío)."
        confirmLabel="Guardar tasa Empresas"
        onClose={() => setRateOpen(false)}
        onConfirm={async (reason) => {
          if (!api) return;
          const rawManual = manualRateStr.trim().replace(",", ".");
          const businessManualBrlToCopRate = rawManual ? Number(rawManual) : null;
          const rawSpread = spreadStr.trim();
          const businessSpreadBps = rawSpread ? Number.parseInt(rawSpread, 10) : null;
          if (businessManualBrlToCopRate !== null && (!Number.isFinite(businessManualBrlToCopRate) || businessManualBrlToCopRate <= 0)) {
            throw new Error("La tasa fija BRL → COP debe ser un número mayor a 0.");
          }
          if (businessSpreadBps !== null && (!Number.isInteger(businessSpreadBps) || businessSpreadBps < 0 || businessSpreadBps > 5000)) {
            throw new Error("El spread debe estar entre 0 y 5000 bps (0% – 50%).");
          }
          await api.updateFx({ businessManualBrlToCopRate, businessSpreadBps }, reason);
          toast("Tasa BRL/COP de Empresas actualizada");
          void fx.reload(true);
        }}
      >
        <div className={s.stack}>
          <label className={s.field}>
            <span>Tasa fija BRL → COP exclusiva Empresas (opcional — vacío = automático)</span>
            <input
              className={s.input}
              inputMode="decimal"
              placeholder={marketBrl ? `Mercado hoy: ${marketBrl.toFixed(2)}` : "Ej: 610"}
              value={manualRateStr}
              onChange={(e) => setManualRateStr(e.target.value)}
            />
          </label>
          <label className={s.field}>
            <span>Spread Empresas en bps (opcional — 100 = 1%, vacío = hereda general)</span>
            <input
              className={s.input}
              inputMode="numeric"
              placeholder={f ? `General: ${f.spreadBps} bps` : "150"}
              value={spreadStr}
              onChange={(e) => setSpreadStr(e.target.value)}
            />
          </label>
          {previewBizRate ? (
            <div className={s.card} style={{ padding: 12, fontSize: 12.5 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>Vista previa para Empresas</div>
              <div>
                1 BRL = <strong className={s.num}>$ {previewBizRate.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} COP</strong>
              </div>
              <div>
                Cobro de R$ 1.000 → <strong className={s.num}>{formatMinor(Math.round(1000 * previewBizRate * 100), "COP")}</strong>
              </div>
            </div>
          ) : null}
        </div>
      </ReasonDialog>
    </>
  );
}
