"use client";

import { useState } from "react";
import { formatDateTime, formatMinor, parseToMinor } from "@/lib/format";
import { useSession } from "@/lib/admin/session";
import type { TransferFeeMode, TransferFeeRule, TransferFeesConfig } from "@/lib/admin/types";
import { Badge, css as s, errorMessage, GuardedButton, Panel, ReasonDialog, Skeleton, useToast } from "./ui";

const MODE_LABEL: Record<TransferFeeMode, string> = {
  none: "Sin costo ($0)",
  fixed: "Valor fijo (COP)",
  percent: "Porcentaje (%)",
};

export function previewTransferFeeMinor(amountMinor: number, rule: TransferFeeRule): number {
  if (amountMinor <= 0 || rule.mode === "none") return 0;
  if (rule.mode === "fixed") return Math.max(0, Math.round(rule.fixedMinor));
  let fee = Math.round((amountMinor * rule.percentBps) / 10_000);
  if (rule.minFeeMinor > 0 && fee < rule.minFeeMinor) fee = rule.minFeeMinor;
  if (rule.maxFeeMinor !== null && rule.maxFeeMinor > 0 && fee > rule.maxFeeMinor) fee = rule.maxFeeMinor;
  return fee;
}

export function describeTransferFee(rule: TransferFeeRule): string {
  if (rule.mode === "none") return "$ 0 · Sin costo";
  if (rule.mode === "fixed") return `${formatMinor(rule.fixedMinor, "COP")} fijo por transferencia`;
  const pct = (rule.percentBps / 100).toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const extras: string[] = [];
  if (rule.minFeeMinor > 0) extras.push(`mín. ${formatMinor(rule.minFeeMinor, "COP")}`);
  if (rule.maxFeeMinor) extras.push(`máx. ${formatMinor(rule.maxFeeMinor, "COP")}`);
  return `${pct}% por transferencia${extras.length ? ` (${extras.join(" · ")})` : ""}`;
}

export function TransferFeeCard({
  scope,
  title,
  subtitle,
  data,
  loading,
  error,
  onReload,
  onUpdated,
}: {
  scope: "personas" | "empresas";
  title: string;
  subtitle?: string;
  data: TransferFeesConfig | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onUpdated: (next: TransferFeesConfig) => void;
}) {
  const { api, can } = useSession();
  const toast = useToast();
  const manage = can("treasury:write");
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<TransferFeeMode>("none");
  const [fixedCop, setFixedCop] = useState("0");
  const [percentStr, setPercentStr] = useState("0");
  const [minCop, setMinCop] = useState("0");
  const [maxCop, setMaxCop] = useState("");

  const rule = data ? data[scope] : null;

  const openEditor = (r: TransferFeeRule) => {
    setMode(r.mode);
    setFixedCop(r.fixedMinor ? String(r.fixedMinor / 100) : "0");
    setPercentStr(r.percentBps ? String(r.percentBps / 100) : "0");
    setMinCop(r.minFeeMinor ? String(r.minFeeMinor / 100) : "0");
    setMaxCop(r.maxFeeMinor ? String(r.maxFeeMinor / 100) : "");
    setOpen(true);
  };

  const draftRule = (): TransferFeeRule => {
    const fixedMinor = parseToMinor(fixedCop) ?? 0;
    const pctNum = Number(percentStr.replace(",", "."));
    const percentBps = Number.isFinite(pctNum) && pctNum >= 0 ? Math.min(2000, Math.round(pctNum * 100)) : 0;
    const minFeeMinor = parseToMinor(minCop) ?? 0;
    const maxFeeMinor = maxCop.trim() ? parseToMinor(maxCop) ?? null : null;
    return {
      mode,
      fixedMinor: mode === "fixed" ? fixedMinor : 0,
      percentBps: mode === "percent" ? percentBps : 0,
      minFeeMinor: mode === "percent" ? minFeeMinor : 0,
      maxFeeMinor: mode === "percent" ? maxFeeMinor : null,
    };
  };

  const draft = draftRule();
  const sample100k = previewTransferFeeMinor(10_000_000, draft);
  const sample1m = previewTransferFeeMinor(100_000_000, draft);

  return (
    <>
      <Panel
        title={title}
        actions={
          rule ? (
            <GuardedButton allowed={manage} className={s.btnSm} onClick={() => openEditor(rule)}>
              Configurar tarifa
            </GuardedButton>
          ) : null
        }
      >
        {subtitle ? (
          <p className={s.faint} style={{ marginTop: 0, marginBottom: 12, fontSize: 12.5 }}>
            {subtitle}
          </p>
        ) : null}
        {error && !data ? (
          <div className={s.error}>
            {error}{" "}
            <button type="button" className={s.btnSm} onClick={onReload}>
              Reintentar
            </button>
          </div>
        ) : loading || !rule ? (
          <Skeleton rows={4} />
        ) : (
          <dl className={s.dl}>
            <dt>Modalidad</dt>
            <dd>
              <Badge tone={rule.mode === "none" ? "ok" : "info"}>{MODE_LABEL[rule.mode]}</Badge>
            </dd>
            <dt>Tarifa activa</dt>
            <dd className={s.num} style={{ fontWeight: 700 }}>
              {describeTransferFee(rule)}
            </dd>
            <dt>Ejemplo envío $ 100.000</dt>
            <dd className={s.num}>{formatMinor(previewTransferFeeMinor(10_000_000, rule), "COP")}</dd>
            <dt>Ejemplo envío $ 1.000.000</dt>
            <dd className={s.num}>{formatMinor(previewTransferFeeMinor(100_000_000, rule), "COP")}</dd>
            <dt>Último cambio</dt>
            <dd className={s.faint}>
              {data?.updatedAt ? `${formatDateTime(data.updatedAt)} · ${data.updatedBy ?? "—"}` : "Por defecto ($0)"}
            </dd>
          </dl>
        )}
      </Panel>

      <ReasonDialog
        open={open}
        title={`Tarifa por transferencia · ${scope === "personas" ? "Personas" : "Empresas"}`}
        description="El cambio aplica de inmediato a las nuevas transferencias salientes. El motivo queda en el audit log."
        confirmLabel="Guardar tarifa"
        onClose={() => setOpen(false)}
        onConfirm={async (reason) => {
          if (!api) return;
          try {
            const nextRule = draftRule();
            if (nextRule.mode === "fixed" && nextRule.fixedMinor <= 0) {
              throw new Error("Ingresa un valor fijo en COP mayor a 0 (o selecciona Sin costo).");
            }
            if (nextRule.mode === "percent" && nextRule.percentBps <= 0) {
              throw new Error("Ingresa un porcentaje mayor a 0% (o selecciona Sin costo).");
            }
            if (nextRule.maxFeeMinor !== null && nextRule.maxFeeMinor < nextRule.minFeeMinor) {
              throw new Error("El tope máximo debe ser mayor o igual al mínimo.");
            }
            const res = await api.updateTransferFees(
              scope === "personas" ? { personas: nextRule } : { empresas: nextRule },
              reason,
            );
            onUpdated(res);
            toast("Tarifa por transferencia actualizada");
          } catch (ex) {
            toast(errorMessage(ex, "No se pudo guardar la tarifa."));
            throw ex;
          }
        }}
      >
        <div className={s.stack}>
          <label className={s.field}>
            <span>Tipo de cobro</span>
            <select className={s.select} value={mode} onChange={(e) => setMode(e.target.value as TransferFeeMode)}>
              <option value="none">Sin costo ($ 0 COP)</option>
              <option value="fixed">Valor fijo por transferencia (COP)</option>
              <option value="percent">Porcentaje del monto (%)</option>
            </select>
          </label>

          {mode === "fixed" ? (
            <label className={s.field}>
              <span>Valor fijo (COP)</span>
              <input
                className={s.input}
                inputMode="decimal"
                placeholder="Ej: 1500"
                value={fixedCop}
                onChange={(e) => setFixedCop(e.target.value)}
              />
            </label>
          ) : null}

          {mode === "percent" ? (
            <>
              <label className={s.field}>
                <span>Porcentaje (%) — ej. 0.5 para 0,50%, máx. 20%</span>
                <input
                  className={s.input}
                  inputMode="decimal"
                  placeholder="Ej: 0.5"
                  value={percentStr}
                  onChange={(e) => setPercentStr(e.target.value)}
                />
              </label>
              <div className={s.grid2}>
                <label className={s.field}>
                  <span>Mínimo (COP, opcional)</span>
                  <input className={s.input} inputMode="decimal" value={minCop} onChange={(e) => setMinCop(e.target.value)} />
                </label>
                <label className={s.field}>
                  <span>Máximo (COP, opcional)</span>
                  <input
                    className={s.input}
                    inputMode="decimal"
                    placeholder="Sin tope"
                    value={maxCop}
                    onChange={(e) => setMaxCop(e.target.value)}
                  />
                </label>
              </div>
            </>
          ) : null}

          <div className={s.card} style={{ padding: 12, fontSize: 12.5 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>Vista previa</div>
            <div>
              Envío de $ 100.000 COP → costo: <strong className={s.num}>{formatMinor(sample100k, "COP")}</strong>
            </div>
            <div>
              Envío de $ 1.000.000 COP → costo: <strong className={s.num}>{formatMinor(sample1m, "COP")}</strong>
            </div>
          </div>
        </div>
      </ReasonDialog>
    </>
  );
}
