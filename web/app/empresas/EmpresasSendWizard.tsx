"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  empresasApi,
  formatCop,
  type BusinessBeneficiaryItem,
  type BusinessDispersionsPayload,
} from "@/lib/empresas/api";
import s from "./empresas.module.css";

type Rail = "breb" | "ach";

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "NE";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function maskAccount(val: string): string {
  const clean = val.trim();
  if (clean.length <= 4) return clean;
  return `···${clean.slice(-4)}`;
}

function formatDotsInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function EmpresasSendWizard({
  monoAvailableMinor,
  recaudoAvailableMinor,
  initialBeneficiary,
  onGoBrebSend,
  onGoBeneficiaries,
  onSent,
  onClose,
}: {
  monoAvailableMinor: string;
  recaudoAvailableMinor: string;
  initialBeneficiary?: BusinessBeneficiaryItem | null;
  onGoBrebSend: () => void;
  onGoBeneficiaries: () => void;
  onSent: () => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [amountInput, setAmountInput] = useState("10.000");
  const [rail, setRail] = useState<Rail>(initialBeneficiary?.destinationType === "bank_account" ? "ach" : "breb");
  const [search, setSearch] = useState("");
  const [beneficiaries, setBeneficiaries] = useState<BusinessBeneficiaryItem[]>([]);
  const [selectedBen, setSelectedBen] = useState<BusinessBeneficiaryItem | null>(initialBeneficiary ?? null);
  const [dispersionsInfo, setDispersionsInfo] = useState<BusinessDispersionsPayload | null>(null);
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [b, d] = await Promise.all([
        empresasApi.beneficiaries().catch(() => ({ items: [] })),
        empresasApi.dispersions().catch(() => null),
      ]);
      setBeneficiaries(b.items);
      setDispersionsInfo(d);
    } catch {
      // Silencioso; se maneja en pasos siguientes
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void loadData();
    });
  }, [loadData]);

  const monoCop = Math.floor(Number(monoAvailableMinor) / 100);
  const recaudoCop = Math.floor(Number(recaudoAvailableMinor) / 100);
  const maxPocketCop = Math.max(monoCop, recaudoCop);

  const parsedCop = Number(amountInput.replace(/\D/g, "")) || 0;
  const amountMinor = parsedCop * 100;
  const minCop = 5000;

  const filteredBeneficiaries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return beneficiaries.filter((b) => {
      const matchesRail = rail === "breb" ? b.destinationType === "breb" : b.destinationType === "bank_account";
      if (!matchesRail) return false;
      if (!q) return true;
      return (
        b.holderName.toLowerCase().includes(q) ||
        b.bankName.toLowerCase().includes(q) ||
        b.accountNumberOrKey.toLowerCase().includes(q) ||
        b.documentNumber.toLowerCase().includes(q)
      );
    });
  }, [beneficiaries, rail, search]);

  const handleConfirm = async () => {
    if (!selectedBen) return;
    setErr(null);
    setOkMsg(null);

    if (rail === "breb") {
      onClose();
      onGoBrebSend();
      return;
    }

    setSubmitting(true);
    try {
      const res = await empresasApi.createDispersion({
        destinationHolderName: selectedBen.holderName,
        destinationAccount: selectedBen.accountNumberOrKey,
        amountCopMinor: amountMinor,
        reference: reference.trim() || `Pago a ${selectedBen.holderName}`,
        idempotencyKey: `wiz_disp_${Date.now()}`,
      });
      if (res.status === "failed") {
        setErr(res.failureReason ?? "La dispersión falló");
      } else {
        setOkMsg(`Dispersión enviada (${res.status}) · Ref ${res.providerReference ?? res.id}`);
        onSent();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo ejecutar la dispersión");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={s.modalOverlay}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Enviar dinero"
      style={{ backdropFilter: "blur(4px)" }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 520,
          background: "#ffffff",
          borderRadius: 26,
          border: "1px solid #e4e7ef",
          boxShadow: "0 24px 60px rgba(15, 29, 69, 0.18)",
          padding: 26,
          display: "grid",
          gap: 18,
          maxHeight: "90vh",
          overflowY: "auto",
        }}
      >
        {/* Cabecera + botón cerrar */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 800, color: "#0f172a", letterSpacing: "-0.02em" }}>
              {step === 1
                ? "Enviar dinero"
                : step === 2
                  ? "¿Cómo lo enviamos?"
                  : step === 3
                    ? "¿A quién le envías?"
                    : "Confirmar envío"}
            </div>
            <div style={{ fontSize: 13, color: "#64748b", marginTop: 3 }}>
              {step === 1 ? (
                "Desde tus bolsillos en pesos colombianos"
              ) : step === 2 ? (
                <>
                  Enviando <strong style={{ color: "#0f172a" }}>{formatCop(amountMinor)}</strong> ·{" "}
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    style={{ border: 0, background: "transparent", color: "#2554f5", fontWeight: 700, cursor: "pointer", padding: 0, textDecoration: "underline" }}
                  >
                    cambiar
                  </button>
                </>
              ) : step === 3 ? (
                `${formatCop(amountMinor)} · ${rail === "breb" ? "Bre-B · Cuenta Bre-B" : "ACH · Recaudo LATAM"} · solo beneficiarios inscritos`
              ) : (
                "Revisa el resumen antes de autorizar el envío"
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            style={{
              width: 34,
              height: 34,
              borderRadius: 11,
              border: "1px solid #e2e8f0",
              background: "#f8fafc",
              color: "#475569",
              fontSize: 15,
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            ✕
          </button>
        </div>

        {/* Barra de progreso de 4 segmentos en azul Neo */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              style={{
                height: 3.5,
                borderRadius: 99,
                background: idx <= step ? "#2554f5" : "#e5e8f0",
                transition: "background 0.2s ease",
              }}
            />
          ))}
        </div>

        {err ? <div className={s.error}>{err}</div> : null}
        {okMsg ? <div className={s.notice}>{okMsg}</div> : null}

        {/* PASO 1: Monto + Bolsillos Colombia */}
        {step === 1 ? (
          <div style={{ display: "grid", gap: 16 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", color: "#64748b", marginBottom: 8 }}>
                DESDE
              </div>
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "7px 14px",
                  borderRadius: 999,
                  background: "#eef2ff",
                  border: "1.5px solid #2554f5",
                  fontSize: 13,
                  fontWeight: 700,
                  color: "#143086",
                  marginBottom: 12,
                }}
              >
                <span>🇨🇴</span>
                <span>Colombia</span>
              </div>

              <div
                style={{
                  padding: 16,
                  borderRadius: 18,
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  display: "grid",
                  gap: 10,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ fontSize: 22 }}>🇨🇴</span>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 14.5, color: "#0f172a" }}>Peso colombiano</div>
                    <div style={{ fontSize: 12, color: "#64748b" }}>
                      El método de envío en el siguiente paso define de qué bolsillo sale
                    </div>
                  </div>
                </div>

                <div style={{ fontSize: 26, fontWeight: 800, color: "#0f172a", fontVariantNumeric: "tabular-nums" }}>
                  {formatCop(maxPocketCop * 100)}
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      padding: "5px 11px",
                      borderRadius: 999,
                      background: "#ffffff",
                      border: "1px solid #dbe3f0",
                      color: "#0f172a",
                    }}
                  >
                    Cuenta Bre-B · <strong>{formatCop(monoAvailableMinor)}</strong>
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      padding: "5px 11px",
                      borderRadius: 999,
                      background: "#eef2ff",
                      border: "1px solid #c7d7fe",
                      color: "#143086",
                    }}
                  >
                    Recaudo LATAM · <strong>{formatCop(recaudoAvailableMinor)}</strong>
                  </span>
                </div>
              </div>
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: "0.08em", color: "#64748b" }}>MONTO A ENVIAR</span>
                <span style={{ fontSize: 12, color: "#64748b" }}>Mínimo <strong>$ 5.000</strong></span>
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "14px 18px",
                  borderRadius: 16,
                  border: "1.5px solid #cbd5e1",
                  background: "#ffffff",
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  value={amountInput}
                  onChange={(e) => setAmountInput(formatDotsInput(e.target.value))}
                  style={{
                    border: 0,
                    outline: "none",
                    fontSize: 28,
                    fontWeight: 800,
                    color: "#0f172a",
                    width: "100%",
                    fontVariantNumeric: "tabular-nums",
                  }}
                />
                <span style={{ fontSize: 15, fontWeight: 800, color: "#64748b", marginLeft: 10 }}>COP</span>
              </div>

              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                {[10000, 50000, 200000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setAmountInput(formatDotsInput(String(v)))}
                    style={{
                      border: "1px solid #e2e8f0",
                      background: "#f8fafc",
                      color: "#334155",
                      borderRadius: 10,
                      padding: "6px 12px",
                      fontSize: 12.5,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {formatDotsInput(String(v))}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setAmountInput(formatDotsInput(String(Math.max(minCop, maxPocketCop))))}
                  style={{
                    border: "1px solid #dbe3f0",
                    background: "#eef2ff",
                    color: "#2554f5",
                    borderRadius: 10,
                    padding: "6px 12px",
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  Todo
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: 10, marginTop: 4 }}>
              <button type="button" className={s.btnGhost} style={{ padding: "12px 16px", borderRadius: 14 }} onClick={onClose}>
                Cancelar
              </button>
              <button
                type="button"
                disabled={parsedCop < minCop}
                onClick={() => {
                  setErr(null);
                  setStep(2);
                }}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: parsedCop >= minCop ? "#2554f5" : "#cbd5e1",
                  color: "#ffffff",
                  cursor: parsedCop >= minCop ? "pointer" : "not-allowed",
                }}
              >
                Continuar
              </button>
            </div>
          </div>
        ) : step === 2 ? (
          /* PASO 2: ¿Cómo lo enviamos? (Bre-B Mono vs ACH / Dispersión Recaudo LATAM) */
          <div style={{ display: "grid", gap: 12 }}>
            <button
              type="button"
              onClick={() => {
                setRail("breb");
                if (selectedBen?.destinationType !== "breb") setSelectedBen(null);
              }}
              style={{
                textAlign: "left",
                padding: 16,
                borderRadius: 18,
                background: rail === "breb" ? "#f5f8ff" : "#ffffff",
                border: rail === "breb" ? "2px solid #2554f5" : "1.5px solid #e2e8f0",
                cursor: "pointer",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: 15, color: "#0f172a" }}>Bre-B</span>
                  <span style={{ fontSize: 10.5, fontWeight: 800, color: "#0f7a3d", background: "#ecfdf5", padding: "2px 8px", borderRadius: 999 }}>
                    SEGUNDOS
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 4 }}>
                  Por llave a cualquier banco en Colombia · inmediato 24/7
                </div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "#2554f5", marginTop: 6 }}>
                  Sale de Cuenta Bre-B (Mono) · Disponible: {formatCop(monoAvailableMinor)}
                </div>
              </div>
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 99,
                  border: rail === "breb" ? "6px solid #2554f5" : "2px solid #cbd5e1",
                  flexShrink: 0,
                }}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                setRail("ach");
                if (selectedBen?.destinationType !== "bank_account") setSelectedBen(null);
              }}
              style={{
                textAlign: "left",
                padding: 16,
                borderRadius: 18,
                background: rail === "ach" ? "#f5f8ff" : "#ffffff",
                border: rail === "ach" ? "2px solid #2554f5" : "1.5px solid #e2e8f0",
                cursor: "pointer",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: 15, color: "#0f172a" }}>ACH / Dispersión COP</span>
                  <span style={{ fontSize: 10.5, fontWeight: 800, color: "#2554f5", background: "#eef2ff", padding: "2px 8px", borderRadius: 999 }}>
                    RECAUDO LATAM
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 4 }}>
                  Transferencia a cuenta bancaria inscrita desde fondos convertidos de swaps
                </div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "#143086", marginTop: 6 }}>
                  Sale de Recaudo LATAM (Dispersor) · Disponible: {formatCop(recaudoAvailableMinor)}
                </div>
              </div>
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 99,
                  border: rail === "ach" ? "6px solid #2554f5" : "2px solid #cbd5e1",
                  flexShrink: 0,
                }}
              />
            </button>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: 10, marginTop: 6 }}>
              <button type="button" className={s.btnGhost} style={{ padding: "12px 16px", borderRadius: 14 }} onClick={() => setStep(1)}>
                Atrás
              </button>
              <button
                type="button"
                onClick={() => setStep(3)}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: "#2554f5",
                  color: "#ffffff",
                  cursor: "pointer",
                }}
              >
                Continuar
              </button>
            </div>
          </div>
        ) : step === 3 ? (
          /* PASO 3: ¿A quién le envías? (Beneficiarios inscritos filtrados por riel, sin badges de estado) */
          <div style={{ display: "grid", gap: 12 }}>
            <div className={s.searchBox}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2.2" aria-hidden style={{ flexShrink: 0 }}>
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                type="text"
                placeholder="Buscar por nombre, banco o cuenta..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {filteredBeneficiaries.length === 0 ? (
              <div
                style={{
                  padding: 20,
                  borderRadius: 16,
                  background: "#f8fafc",
                  border: "1px dashed #cbd5e1",
                  textAlign: "center",
                  display: "grid",
                  gap: 10,
                }}
              >
                <div style={{ fontWeight: 700, fontSize: 14, color: "#0f172a" }}>
                  No tienes beneficiarios inscritos para {rail === "breb" ? "Bre-B" : "ACH / Cuenta bancaria"}
                </div>
                <div style={{ fontSize: 12.5, color: "#64748b" }}>
                  Inscribe primero el destinatario en la sección Beneficiarios para poder dispersarle.
                </div>
                <div>
                  <button
                    type="button"
                    className={s.btn}
                    onClick={() => {
                      onClose();
                      onGoBeneficiaries();
                    }}
                  >
                    + Inscribir beneficiario
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: 8, maxHeight: 280, overflowY: "auto" }}>
                {filteredBeneficiaries.map((b) => {
                  const isSel = selectedBen?.id === b.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedBen(b)}
                      style={{
                        textAlign: "left",
                        padding: "12px 14px",
                        borderRadius: 16,
                        background: isSel ? "#f5f8ff" : "#ffffff",
                        border: isSel ? "2px solid #2554f5" : "1px solid #e2e8f0",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                      }}
                    >
                      <span
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: 99,
                          background: isSel ? "#2554f5" : "#eef2ff",
                          color: isSel ? "#ffffff" : "#2554f5",
                          fontWeight: 800,
                          fontSize: 13,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          flexShrink: 0,
                        }}
                      >
                        {initialsOf(b.holderName)}
                      </span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 800, fontSize: 14, color: "#0f172a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {b.holderName}
                        </div>
                        <div style={{ fontSize: 12, color: "#64748b", marginTop: 2 }}>
                          {b.destinationType === "breb"
                            ? `Bre-B · ${maskAccount(b.accountNumberOrKey)} · ${b.bankName}`
                            : `${b.accountType === "checking" ? "Corriente" : "Ahorros"} · ${maskAccount(b.accountNumberOrKey)} · ${b.bankName}`}
                        </div>
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: "#2554f5",
                          background: "#eef2ff",
                          padding: "3px 9px",
                          borderRadius: 999,
                          flexShrink: 0,
                        }}
                      >
                        {b.documentType} {b.documentNumber}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: 10, marginTop: 4 }}>
              <button type="button" className={s.btnGhost} style={{ padding: "12px 16px", borderRadius: 14 }} onClick={() => setStep(2)}>
                Atrás
              </button>
              <button
                type="button"
                disabled={!selectedBen}
                onClick={() => setStep(4)}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: selectedBen ? "#2554f5" : "#cbd5e1",
                  color: "#ffffff",
                  cursor: selectedBen ? "pointer" : "not-allowed",
                }}
              >
                Continuar
              </button>
            </div>
          </div>
        ) : (
          /* PASO 4: Confirmar envío */
          <div style={{ display: "grid", gap: 14 }}>
            {rail === "ach" && dispersionsInfo && !dispersionsInfo.dispersorConfigured ? (
              <div className={s.notice}>
                El dispersor COP de Recaudo LATAM aún no ha sido conectado en producción. En cuanto lo definas se habilitará la ejecución directa.
              </div>
            ) : null}

            <div
              style={{
                padding: 16,
                borderRadius: 18,
                background: "#f8fafc",
                border: "1px solid #e2e8f0",
                display: "grid",
                gap: 10,
                fontSize: 13.5,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748b" }}>Bolsillo origen</span>
                <strong>{rail === "breb" ? "Cuenta Bre-B (Mono)" : "Recaudo LATAM (Dispersor)"}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748b" }}>Beneficiario</span>
                <strong>{selectedBen?.holderName}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748b" }}>Destino</span>
                <strong>{selectedBen?.bankName} · {selectedBen?.accountNumberOrKey}</strong>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", paddingTop: 10 }}>
                <span style={{ color: "#64748b" }}>Monto total</span>
                <strong style={{ fontSize: 17, color: "#2554f5" }}>{formatCop(amountMinor)}</strong>
              </div>
            </div>

            <input
              type="text"
              className={s.input}
              placeholder="Referencia o concepto (opcional)"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1.5fr", gap: 10 }}>
              <button type="button" className={s.btnGhost} style={{ padding: "12px 16px", borderRadius: 14 }} onClick={() => setStep(3)}>
                Atrás
              </button>
              <button
                type="button"
                disabled={submitting || (rail === "ach" && !(dispersionsInfo?.dispersorConfigured ?? false))}
                onClick={() => void handleConfirm()}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: submitting || (rail === "ach" && !(dispersionsInfo?.dispersorConfigured ?? false)) ? "#cbd5e1" : "#2554f5",
                  color: "#ffffff",
                  cursor: submitting ? "wait" : "pointer",
                }}
              >
                {submitting ? "Enviando…" : rail === "breb" ? "Continuar a envío Bre-B" : "Confirmar dispersión"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
