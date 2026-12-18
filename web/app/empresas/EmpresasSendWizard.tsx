"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  empresasApi,
  formatCop,
  type BusinessBeneficiaryItem,
  type BusinessDispersionsPayload,
} from "@/lib/empresas/api";
import s from "./empresas.module.css";

type PocketId = "mono" | "recaudo";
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
  const monoCop = Math.floor(Number(monoAvailableMinor) / 100);
  const recaudoCop = Math.floor(Number(recaudoAvailableMinor) / 100);
  const maxPocketCop = Math.max(monoCop, recaudoCop);
  const minCop = 5000;

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [amountInput, setAmountInput] = useState(() =>
    maxPocketCop >= minCop ? formatDotsInput(String(Math.min(10000, maxPocketCop))) : "",
  );
  const [pocket, setPocket] = useState<PocketId | null>(null);
  const [rail, setRail] = useState<Rail>(initialBeneficiary?.destinationType === "bank_account" ? "ach" : "breb");
  const [search, setSearch] = useState("");
  const [beneficiaries, setBeneficiaries] = useState<BusinessBeneficiaryItem[]>([]);
  const [selectedBen, setSelectedBen] = useState<BusinessBeneficiaryItem | null>(initialBeneficiary ?? null);
  const [dispersionsInfo, setDispersionsInfo] = useState<BusinessDispersionsPayload | null>(null);
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  // Guard síncrono anti doble clic + clave de idempotencia estable por intento (se reutiliza en reintentos).
  const inFlight = useRef(false);
  const idemRef = useRef<{ fp: string; key: string } | null>(null);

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

  const parsedCop = Number(amountInput.replace(/\D/g, "")) || 0;
  const amountMinor = parsedCop * 100;

  const monoCanPay = parsedCop >= minCop && parsedCop <= monoCop;
  const recaudoCanPay = parsedCop >= minCop && parsedCop <= recaudoCop;
  const canProceedStep1 = parsedCop >= minCop && parsedCop <= maxPocketCop;

  const step1ValidationError = useMemo(() => {
    if (maxPocketCop < minCop) {
      return `Saldo insuficiente en tus billeteras. El mínimo de envío es ${formatCop(minCop * 100)}.`;
    }
    if (parsedCop === 0) return null;
    if (parsedCop < minCop) return `El monto mínimo de envío es ${formatCop(minCop * 100)}.`;
    if (parsedCop > maxPocketCop) {
      return `Saldo insuficiente. Tu máximo disponible en una billetera es ${formatCop(maxPocketCop * 100)}.`;
    }
    return null;
  }, [parsedCop, maxPocketCop, minCop]);

  const canProceedStep2 =
    (pocket === "mono" && monoCanPay) || (pocket === "recaudo" && recaudoCanPay);

  const filteredBeneficiaries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return beneficiaries.filter((b) => {
      const matchesRail = pocket === "mono" ? b.destinationType === "breb" : rail === "breb" ? b.destinationType === "breb" : b.destinationType === "bank_account";
      if (!matchesRail) return false;
      if (!q) return true;
      return (
        b.holderName.toLowerCase().includes(q) ||
        b.bankName.toLowerCase().includes(q) ||
        b.accountNumberOrKey.toLowerCase().includes(q) ||
        b.documentNumber.toLowerCase().includes(q)
      );
    });
  }, [beneficiaries, pocket, rail, search]);

  const handleConfirm = async () => {
    if (!selectedBen || !pocket) return;
    setErr(null);
    setOkMsg(null);

    if (pocket === "mono") {
      onClose();
      onGoBrebSend();
      return;
    }

    if (inFlight.current) return;
    const fp = `${amountMinor}|${selectedBen.accountNumberOrKey}|${selectedBen.holderName}`;
    if (!idemRef.current || idemRef.current.fp !== fp) {
      idemRef.current = { fp, key: `wiz_disp_${crypto.randomUUID()}` };
    }
    const idempotencyKey = idemRef.current.key;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const res = await empresasApi.createDispersion({
        destinationHolderName: selectedBen.holderName,
        destinationAccount: selectedBen.accountNumberOrKey,
        amountCopMinor: amountMinor,
        reference: reference.trim() || `Pago a ${selectedBen.holderName}`,
        idempotencyKey,
      });
      if (res.status === "failed") {
        setErr(res.failureReason ?? "La dispersión falló");
      } else {
        setOkMsg(`Dispersión enviada (${res.status}) · Ref ${res.providerReference ?? res.id}`);
        onSent();
      }
      idemRef.current = null; // éxito/rechazo definitivo: el siguiente envío usa clave nueva
    } catch (e) {
      setErr(e instanceof Error ? e.message : "No se pudo ejecutar la dispersión");
    } finally {
      inFlight.current = false;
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
                  ? "¿De qué billetera sale el dinero?"
                  : step === 3
                    ? "¿A quién le envías?"
                    : "Confirmar envío"}
            </div>
            <div style={{ fontSize: 13, color: "#64748b", marginTop: 3 }}>
              {step === 1 ? (
                "Desde tus billeteras en pesos colombianos"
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
                `${formatCop(amountMinor)} · ${pocket === "mono" ? "Cuenta Bre-B (Mono)" : `Recaudo LATAM (${rail === "breb" ? "Bre-B" : "ACH"})`} · solo beneficiarios inscritos`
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

        {/* PASO 1: Monto + Validación estricta de saldo */}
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
                      Máximo por envío · en el siguiente paso eliges de qué billetera sale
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
                  border: step1ValidationError ? "1.5px solid #e11d48" : "1.5px solid #cbd5e1",
                  background: "#ffffff",
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="0"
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

              {step1ValidationError ? (
                <div style={{ fontSize: 12.5, fontWeight: 600, color: "#e11d48", marginTop: 8 }}>
                  {step1ValidationError}
                </div>
              ) : null}

              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                {[10000, 50000, 200000].map((v) => {
                  const disabledChip = v > maxPocketCop;
                  return (
                    <button
                      key={v}
                      type="button"
                      disabled={disabledChip}
                      onClick={() => setAmountInput(formatDotsInput(String(v)))}
                      style={{
                        border: "1px solid #e2e8f0",
                        background: disabledChip ? "#f1f5f9" : "#f8fafc",
                        color: disabledChip ? "#94a3b8" : "#334155",
                        borderRadius: 10,
                        padding: "6px 12px",
                        fontSize: 12.5,
                        fontWeight: 700,
                        cursor: disabledChip ? "not-allowed" : "pointer",
                        opacity: disabledChip ? 0.65 : 1,
                      }}
                    >
                      {formatDotsInput(String(v))}
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={maxPocketCop < minCop}
                  onClick={() => setAmountInput(formatDotsInput(String(maxPocketCop)))}
                  style={{
                    border: "1px solid #dbe3f0",
                    background: maxPocketCop < minCop ? "#f1f5f9" : "#eef2ff",
                    color: maxPocketCop < minCop ? "#94a3b8" : "#2554f5",
                    borderRadius: 10,
                    padding: "6px 12px",
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: maxPocketCop < minCop ? "not-allowed" : "pointer",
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
                disabled={!canProceedStep1}
                onClick={() => {
                  setErr(null);
                  // Preseleccionar automáticamente solo si únicamente una billetera tiene saldo suficiente
                  if (monoCanPay && !recaudoCanPay) {
                    setPocket("mono");
                    setRail("breb");
                  } else if (recaudoCanPay && !monoCanPay) {
                    setPocket("recaudo");
                    setRail("ach");
                  } else {
                    setPocket(null);
                  }
                  setStep(2);
                }}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: canProceedStep1 ? "#2554f5" : "#cbd5e1",
                  color: "#ffffff",
                  cursor: canProceedStep1 ? "pointer" : "not-allowed",
                }}
              >
                Continuar
              </button>
            </div>
          </div>
        ) : step === 2 ? (
          /* PASO 2: ¿De qué billetera sale el dinero? (Cuenta Bre-B blanca vs Recaudo LATAM azul, con validación individual) */
          <div style={{ display: "grid", gap: 12 }}>
            {/* Opción 1: Cuenta Bre-B (Blanca · Mono) */}
            <button
              type="button"
              disabled={!monoCanPay}
              onClick={() => {
                setPocket("mono");
                setRail("breb");
                if (selectedBen?.destinationType !== "breb") setSelectedBen(null);
              }}
              style={{
                textAlign: "left",
                padding: 16,
                borderRadius: 18,
                background: !monoCanPay ? "#f8fafc" : pocket === "mono" ? "#f5f8ff" : "#ffffff",
                border: pocket === "mono" && monoCanPay ? "2px solid #2554f5" : "1.5px solid #e2e8f0",
                cursor: monoCanPay ? "pointer" : "not-allowed",
                opacity: monoCanPay ? 1 : 0.6,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: 15, color: "#0f172a" }}>Cuenta Bre-B</span>
                  <span style={{ fontSize: 10.5, fontWeight: 800, color: "#2554f5", background: "#eef2ff", padding: "2px 8px", borderRadius: 999 }}>
                    OPERATIVA · MONO
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: "#64748b", marginTop: 4 }}>
                  Envío inmediato por llave Bre-B a cualquier banco en Colombia (24/7)
                </div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: monoCanPay ? "#0f7a3d" : "#e11d48", marginTop: 6 }}>
                  {monoCanPay
                    ? `Disponible: ${formatCop(monoAvailableMinor)}`
                    : `Saldo insuficiente (${formatCop(monoAvailableMinor)}) · te faltan ${formatCop((parsedCop - monoCop) * 100)}`}
                </div>
              </div>
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 99,
                  border: pocket === "mono" && monoCanPay ? "6px solid #2554f5" : "2px solid #cbd5e1",
                  flexShrink: 0,
                }}
              />
            </button>

            {/* Opción 2: Recaudo LATAM (Azul · Dispersor) */}
            <button
              type="button"
              disabled={!recaudoCanPay}
              onClick={() => {
                setPocket("recaudo");
                setRail("ach");
                if (selectedBen?.destinationType !== "bank_account") setSelectedBen(null);
              }}
              style={{
                textAlign: "left",
                padding: 16,
                borderRadius: 18,
                background: !recaudoCanPay
                  ? "#f8fafc"
                  : pocket === "recaudo"
                    ? "linear-gradient(135deg, #2554f5 0%, #143086 100%)"
                    : "#ffffff",
                border: pocket === "recaudo" && recaudoCanPay ? "2px solid #143086" : "1.5px solid #e2e8f0",
                cursor: recaudoCanPay ? "pointer" : "not-allowed",
                opacity: recaudoCanPay ? 1 : 0.6,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontWeight: 800, fontSize: 15, color: pocket === "recaudo" && recaudoCanPay ? "#ffffff" : "#0f172a" }}>
                    Recaudo LATAM
                  </span>
                  <span
                    style={{
                      fontSize: 10.5,
                      fontWeight: 800,
                      color: pocket === "recaudo" && recaudoCanPay ? "#ffffff" : "#143086",
                      background: pocket === "recaudo" && recaudoCanPay ? "rgba(255,255,255,0.2)" : "#eef2ff",
                      padding: "2px 8px",
                      borderRadius: 999,
                    }}
                  >
                    SWAPS · DISPERSOR
                  </span>
                </div>
                <div style={{ fontSize: 12.5, color: pocket === "recaudo" && recaudoCanPay ? "rgba(255,255,255,0.85)" : "#64748b", marginTop: 4 }}>
                  Dispersión COP (ACH / Bre-B) desde fondos convertidos de recaudadores
                </div>
                <div
                  style={{
                    fontSize: 12.5,
                    fontWeight: 700,
                    color: recaudoCanPay ? (pocket === "recaudo" ? "#ffffff" : "#0f7a3d") : "#e11d48",
                    marginTop: 6,
                  }}
                >
                  {recaudoCanPay
                    ? `Disponible: ${formatCop(recaudoAvailableMinor)}`
                    : `Saldo insuficiente (${formatCop(recaudoAvailableMinor)}) · te faltan ${formatCop((parsedCop - recaudoCop) * 100)}`}
                </div>
              </div>
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 99,
                  border: pocket === "recaudo" && recaudoCanPay ? "6px solid #ffffff" : "2px solid #cbd5e1",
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
                disabled={!canProceedStep2}
                onClick={() => setStep(3)}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: canProceedStep2 ? "#2554f5" : "#cbd5e1",
                  color: "#ffffff",
                  cursor: canProceedStep2 ? "pointer" : "not-allowed",
                }}
              >
                Continuar
              </button>
            </div>
          </div>
        ) : step === 3 ? (
          /* PASO 3: ¿A quién le envías? (Beneficiarios inscritos) */
          <div style={{ display: "grid", gap: 12 }}>
            {pocket === "recaudo" ? (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", background: "#f1f4f9", padding: 4, borderRadius: 12, gap: 4 }}>
                <button
                  type="button"
                  onClick={() => {
                    setRail("ach");
                    setSelectedBen(null);
                  }}
                  style={{
                    border: 0,
                    padding: "7px 10px",
                    borderRadius: 9,
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: "pointer",
                    background: rail === "ach" ? "#ffffff" : "transparent",
                    color: rail === "ach" ? "#2554f5" : "#64748b",
                  }}
                >
                  ACH · Cuenta bancaria
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRail("breb");
                    setSelectedBen(null);
                  }}
                  style={{
                    border: 0,
                    padding: "7px 10px",
                    borderRadius: 9,
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: "pointer",
                    background: rail === "breb" ? "#ffffff" : "transparent",
                    color: rail === "breb" ? "#2554f5" : "#64748b",
                  }}
                >
                  Bre-B · Llave
                </button>
              </div>
            ) : null}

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
                  No tienes beneficiarios inscritos para {pocket === "mono" || rail === "breb" ? "Bre-B" : "ACH / Cuenta bancaria"}
                </div>
                <div style={{ fontSize: 12.5, color: "#64748b" }}>
                  Inscribe primero el destinatario en la sección Beneficiarios para poder enviarle.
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
            {pocket === "recaudo" && dispersionsInfo && !dispersionsInfo.dispersorConfigured ? (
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
                <span style={{ color: "#64748b" }}>Billetera origen</span>
                <strong>{pocket === "mono" ? "Cuenta Bre-B (Mono)" : "Recaudo LATAM (Dispersor)"}</strong>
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
                disabled={submitting || (pocket === "recaudo" && !(dispersionsInfo?.dispersorConfigured ?? false))}
                onClick={() => void handleConfirm()}
                style={{
                  border: 0,
                  borderRadius: 14,
                  padding: "12px 18px",
                  fontSize: 14,
                  fontWeight: 800,
                  background: submitting || (pocket === "recaudo" && !(dispersionsInfo?.dispersorConfigured ?? false)) ? "#cbd5e1" : "#2554f5",
                  color: "#ffffff",
                  cursor: submitting ? "wait" : "pointer",
                }}
              >
                {submitting ? "Enviando…" : pocket === "mono" ? "Continuar a envío Bre-B" : "Confirmar dispersión"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
