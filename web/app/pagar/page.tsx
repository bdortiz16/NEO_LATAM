"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL || "https://api.neolatam.com/v1").replace(/\/+$/, "");

interface PublicCulqiOrder {
  id: string;
  recipientName: string;
  description: string;
  amountPenMinor: number;
  currency: "PEN";
  status: "open" | "completed" | "canceled" | "expired" | "failed";
  expiresAt: string;
  providerOrderId: string;
  publicKey: string;
  mode: "live" | "test";
  paymentMethod: "yape" | "billetera" | "card" | "pagoefectivo" | null;
  payerLabel: string | null;
  paidAt: string | null;
  yapeMaxPenMinor: number;
  plinMaxPenMinor: number;
}

declare global {
  interface Window {
    CulqiCheckout?: new (
      publicKey: string,
      config: Record<string, unknown>,
    ) => {
      open: () => void;
      close: () => void;
      culqi?: () => void;
      token?: { id: string; email?: string };
      order?: { id: string; state?: string; payment_code?: string };
      error?: { user_message?: string; merchant_message?: string };
    };
  }
}

function formatPen(minor: number): string {
  return `S/ ${(minor / 100).toLocaleString("es-PE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function PagarContent() {
  const searchParams = useSearchParams();
  const orderId = searchParams.get("id")?.trim() || "";

  const [order, setOrder] = useState<PublicCulqiOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [payerEmail, setPayerEmail] = useState("");
  const [scriptReady, setScriptReady] = useState(false);
  const [charging, setCharging] = useState(false);
  // Guard síncrono contra doble cobro (el estado `charging` se actualiza de forma asíncrona).
  const chargingRef = useRef(false);
  const [waitingWallet, setWaitingWallet] = useState(false);
  const culqiRef = useRef<InstanceType<NonNullable<Window["CulqiCheckout"]>> | null>(null);

  const loadOrder = useCallback(async () => {
    if (!orderId) {
      setError("Enlace de pago incompleto. Solicita un nuevo link a quien te cobra.");
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/public/culqi/orders/${encodeURIComponent(orderId)}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as PublicCulqiOrder & { error?: { message?: string } };
      if (!res.ok) {
        setError(json?.error?.message || "Este link de pago no existe o ya venció.");
        setOrder(null);
      } else {
        setOrder(json);
        setError(null);
      }
    } catch {
      setError("No pudimos conectar con Neo. Revisa tu conexión e intenta de nuevo.");
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    queueMicrotask(() => {
      void loadOrder();
    });
  }, [loadOrder]);

  // Cargar script oficial de Culqi Checkout Custom
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.CulqiCheckout) {
      queueMicrotask(() => setScriptReady(true));
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://js.culqi.com/checkout-js"]');
    if (existing) {
      existing.addEventListener("load", () => setScriptReady(true));
      return;
    }
    const s = document.createElement("script");
    s.src = "https://js.culqi.com/checkout-js";
    s.async = true;
    s.onload = () => setScriptReady(true);
    s.onerror = () => setError("No se pudo cargar la pasarela segura de Culqi.");
    document.body.appendChild(s);
  }, []);

  const autoOpen = searchParams.get("auto") === "1";
  const embedMode = searchParams.get("embed") === "1";
  const autoOpenedRef = useRef(false);

  const notifyNative = useCallback((payload: Record<string, unknown>) => {
    try {
      const wk = (window as unknown as {
        webkit?: { messageHandlers?: { neoCulqi?: { postMessage: (msg: unknown) => void } } };
      }).webkit;
      wk?.messageHandlers?.neoCulqi?.postMessage(payload);
    } catch {
      // ignore outside iOS WebView
    }
  }, []);

  // Poll cada 3s cuando el cliente generó QR de Billetera (Plin / Yape QR)
  useEffect(() => {
    if (!waitingWallet || !order || order.status !== "open") return;
    const t = setInterval(() => {
      void loadOrder();
    }, 3000);
    return () => clearInterval(t);
  }, [waitingWallet, order, loadOrder]);

  useEffect(() => {
    if (order?.status === "completed") {
      notifyNative({ type: "completed", orderId: order.id });
    }
  }, [order?.status, order?.id, notifyNative]);

  const handleOpenCheckout = useCallback(() => {
    if (!order || !window.CulqiCheckout) return;
    if (!order.publicKey) {
      setError("La pasarela de Culqi no tiene llave pública configurada.");
      return;
    }
    const cleanEmail = payerEmail.trim() || "pagador@neolatam.com";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Ingresa un correo electrónico válido para tu comprobante.");
      return;
    }
    setError(null);

    const canYape = order.amountPenMinor <= order.yapeMaxPenMinor;
    const canBilletera = order.amountPenMinor >= 600 && order.amountPenMinor <= order.plinMaxPenMinor;

    const paymentMethods: Record<string, boolean> = {
      yape: canYape,
      billetera: canBilletera,
      tarjeta: true,
      bancaMovil: false,
      agente: false,
      cuotealo: false,
    };

    const config = {
      settings: {
        title: `Neo · ${order.recipientName}`,
        currency: "PEN",
        amount: order.amountPenMinor,
        order: order.providerOrderId,
      },
      client: {
        email: cleanEmail,
      },
      options: {
        lang: "es",
        installments: false,
        modal: !embedMode,
        ...(embedMode ? { container: "#culqi-container" } : {}),
        paymentMethods,
        paymentMethodsSort: ["yape", "billetera", "tarjeta"],
      },
      appearance: {
        theme: "default",
        hiddenCulqiLogo: false,
        hiddenBanner: embedMode,
        hiddenToolBarAmount: embedMode,
        menuType: "sliderTop",
        logo: "https://www.neolatam.com/brand/neo-isotipo.png",
        buttonCardPayText: `Pagar ${formatPen(order.amountPenMinor)}`,
        defaultStyle: {
          bannerColor: "#0F172A",
          buttonBackground: "#2563EB",
          menuColor: "#2563EB",
          linksColor: "#2563EB",
          buttonTextColor: "#FFFFFF",
          priceColor: "#0F172A",
        },
      },
    };

    const instance = new window.CulqiCheckout(order.publicKey, config);
    culqiRef.current = instance;

    instance.culqi = async () => {
      if (instance.token?.id) {
        if (chargingRef.current) return;
        chargingRef.current = true;
        const tokenId = instance.token.id;
        const tokenEmail = instance.token.email || cleanEmail;
        if (!embedMode) instance.close();
        setCharging(true);
        setError(null);
        try {
          const res = await fetch(`${API_BASE}/public/culqi/orders/${encodeURIComponent(order.id)}/charge`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tokenId, email: tokenEmail }),
          });
          const json = (await res.json()) as PublicCulqiOrder & { error?: { message?: string } };
          if (!res.ok) {
            setError(json?.error?.message || "No se pudo completar el cobro. Intenta nuevamente.");
          } else {
            setOrder(json);
            notifyNative({ type: "completed", orderId: json.id });
          }
        } catch {
          setError("Ocurrió un error de red al confirmar tu pago. Verifica tu estado.");
        } finally {
          chargingRef.current = false;
          setCharging(false);
        }
      } else if (instance.order?.id) {
        // El cliente seleccionó Billeteras móviles (Plin / Yape QR): activamos verificación automática
        setWaitingWallet(true);
        void loadOrder();
      } else if (instance.error) {
        setError(instance.error.user_message || "El pago fue cancelado o rechazado.");
      }
    };

    instance.open();
  }, [order, payerEmail, loadOrder, embedMode, notifyNative]);

  useEffect(() => {
    if ((autoOpen || embedMode) && !autoOpenedRef.current && scriptReady && order && order.status === "open") {
      autoOpenedRef.current = true;
      handleOpenCheckout();
    }
  }, [autoOpen, embedMode, scriptReady, order, handleOpenCheckout]);

  if (embedMode) {
    return (
      <main
        style={{
          minHeight: "100vh",
          background: "#FFFFFF",
          margin: 0,
          padding: "0 0 16px",
          overflowX: "hidden",
          overflowY: "auto",
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif",
          color: "#0F172A",
        }}
      >
        <style>{`
          html, body { margin: 0; padding: 0; background: #FFFFFF; overflow-x: hidden; overflow-y: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; -ms-overflow-style: none; }
          html::-webkit-scrollbar, body::-webkit-scrollbar { display: none; }
          #culqi-container, #culqi-container > div { width: 100% !important; min-height: 620px !important; overflow-x: hidden !important; overflow-y: auto !important; }
          #culqi-container iframe { width: 100% !important; min-height: 620px !important; height: 620px !important; border: 0 !important; }
        `}</style>
        {loading ? (
          <div style={{ textAlign: "center", padding: "48px 16px", color: "#64748B", fontSize: 14 }}>
            Cargando Yape, Plin y Tarjeta…
          </div>
        ) : charging ? (
          <div style={{ textAlign: "center", padding: "56px 16px", color: "#0F172A", fontSize: 15, fontWeight: 600 }}>
            Confirmando tu pago con Culqi…
          </div>
        ) : !order ? (
          <div style={{ textAlign: "center", padding: "32px 16px", color: "#B91C1C", fontSize: 14 }}>
            {error || "Orden no disponible."}
          </div>
        ) : order.status === "completed" ? (
          <div style={{ textAlign: "center", padding: "40px 16px" }}>
            <div style={{ fontSize: 36, color: "#15803D", marginBottom: 8 }}>✓</div>
            <div style={{ fontSize: 18, fontWeight: 700 }}>¡Pago confirmado!</div>
            <div style={{ fontSize: 13, color: "#64748B", marginTop: 4 }}>{formatPen(order.amountPenMinor)} acreditados en Neo.</div>
          </div>
        ) : (
          <>
            {error && (
              <div
                style={{
                  background: "#FEF2F2",
                  border: "1px solid #FECACA",
                  color: "#B91C1C",
                  borderRadius: 12,
                  padding: "10px 12px",
                  fontSize: 13,
                  margin: "8px 8px 10px",
                }}
              >
                {error}
              </div>
            )}
            {waitingWallet && (
              <div
                style={{
                  background: "#EFF6FF",
                  border: "1px solid #BFDBFE",
                  color: "#1E40AF",
                  borderRadius: 12,
                  padding: "10px 12px",
                  fontSize: 13,
                  margin: "8px 8px 10px",
                }}
              >
                Esperando confirmación de tu pago con Plin / Yape QR…
              </div>
            )}
            <div id="culqi-container" style={{ width: "100%", height: 640, minHeight: 640 }} />
          </>
        )}
      </main>
    );
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        background: "#F8FAFC",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px 16px",
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif",
        color: "#0F172A",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 440,
          background: "#FFFFFF",
          borderRadius: 24,
          boxShadow: "0 16px 40px rgba(15, 23, 42, 0.08)",
          border: "1px solid #E2E8F0",
          padding: 28,
        }}
      >
        {/* Header Neo */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 12,
                background: "#0F172A",
                color: "#FFFFFF",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontWeight: 800,
                fontSize: 16,
              }}
            >
              N
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 15, lineHeight: 1.2 }}>Neo Latam</div>
              <div style={{ fontSize: 12, color: "#64748B" }}>Pago seguro · Perú 🇵🇪</div>
            </div>
          </div>
          {order?.mode === "test" && (
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: "4px 10px",
                borderRadius: 999,
                background: "#FEF3C7",
                color: "#92400E",
              }}
            >
              MODO PRUEBA
            </span>
          )}
        </div>

        {loading ? (
          <div style={{ textAlign: "center", padding: "48px 0", color: "#64748B", fontSize: 14 }}>
            Cargando enlace de pago…
          </div>
        ) : !order ? (
          <div style={{ textAlign: "center", padding: "28px 0" }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 8 }}>Enlace no disponible</div>
            <p style={{ fontSize: 14, color: "#64748B", margin: 0 }}>{error || "No encontramos esta orden."}</p>
          </div>
        ) : order.status === "completed" ? (
          <div style={{ textAlign: "center", padding: "16px 0" }}>
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: 999,
                background: "#DCFCE7",
                color: "#15803D",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                margin: "0 auto 16px",
                fontSize: 30,
                fontWeight: 700,
              }}
            >
              ✓
            </div>
            <h1 style={{ fontSize: 22, fontWeight: 800, margin: "0 0 6px" }}>¡Pago confirmado!</h1>
            <p style={{ fontSize: 14, color: "#64748B", margin: "0 0 20px" }}>
              Tu pago a <strong>{order.recipientName}</strong> fue recibido correctamente.
            </p>
            <div
              style={{
                background: "#F8FAFC",
                borderRadius: 16,
                padding: 16,
                border: "1px solid #E2E8F0",
                textAlign: "left",
                fontSize: 13,
                display: "grid",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748B" }}>Monto pagado</span>
                <strong>{formatPen(order.amountPenMinor)}</strong>
              </div>
              {order.payerLabel && (
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#64748B" }}>Medio de pago</span>
                  <strong>{order.payerLabel}</strong>
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "#64748B" }}>Referencia</span>
                <span style={{ fontFamily: "monospace", fontSize: 12 }}>{order.id}</span>
              </div>
            </div>
          </div>
        ) : order.status !== "open" ? (
          <div style={{ textAlign: "center", padding: "24px 0" }}>
            <h1 style={{ fontSize: 20, fontWeight: 700, margin: "0 0 8px" }}>
              {order.status === "expired" ? "Este enlace expiró" : "Enlace cancelado"}
            </h1>
            <p style={{ fontSize: 14, color: "#64748B", margin: 0 }}>
              Pídele a <strong>{order.recipientName}</strong> que genere un nuevo link de pago desde Neo.
            </p>
          </div>
        ) : (
          <>
            {/* Monto y destinatario */}
            <div
              style={{
                background: "#F8FAFC",
                borderRadius: 18,
                padding: 20,
                border: "1px solid #E2E8F0",
                marginBottom: 18,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: "#64748B", textTransform: "uppercase", letterSpacing: 0.4 }}>
                Pago para {order.recipientName}
              </div>
              <div style={{ fontSize: 34, fontWeight: 800, letterSpacing: -0.5, marginTop: 4 }}>
                {formatPen(order.amountPenMinor)}
              </div>
              <div style={{ fontSize: 13, color: "#475569", marginTop: 6 }}>{order.description}</div>
            </div>

            {/* Métodos aceptados */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 18 }}>
              {order.amountPenMinor <= order.yapeMaxPenMinor && (
                <span style={{ fontSize: 12, fontWeight: 600, padding: "5px 10px", borderRadius: 999, background: "#F3E8FF", color: "#6B21A8" }}>
                  Yape
                </span>
              )}
              {order.amountPenMinor >= 600 && order.amountPenMinor <= order.plinMaxPenMinor && (
                <span style={{ fontSize: 12, fontWeight: 600, padding: "5px 10px", borderRadius: 999, background: "#E0F2FE", color: "#0369A1" }}>
                  Plin · QR Billeteras
                </span>
              )}
              <span style={{ fontSize: 12, fontWeight: 600, padding: "5px 10px", borderRadius: 999, background: "#F1F5F9", color: "#334155" }}>
                Visa / Mastercard
              </span>
            </div>

            {/* Correo para comprobante */}
            <label style={{ display: "block", marginBottom: 16 }}>
              <span style={{ display: "block", fontSize: 12, fontWeight: 600, color: "#475569", marginBottom: 6 }}>
                Tu correo para el comprobante (opcional)
              </span>
              <input
                type="email"
                placeholder="tucorreo@ejemplo.com"
                value={payerEmail}
                onChange={(e) => setPayerEmail(e.target.value)}
                style={{
                  width: "100%",
                  boxSizing: "border-box",
                  padding: "12px 14px",
                  borderRadius: 12,
                  border: "1px solid #CBD5E1",
                  fontSize: 14,
                  outline: "none",
                }}
              />
            </label>

            {waitingWallet && (
              <div
                style={{
                  background: "#EFF6FF",
                  border: "1px solid #BFDBFE",
                  color: "#1E40AF",
                  borderRadius: 12,
                  padding: "12px 14px",
                  fontSize: 13,
                  marginBottom: 14,
                }}
              >
                Esperando confirmación de tu pago con Plin / Yape QR… Esta pantalla se actualizará automáticamente.
              </div>
            )}

            {error && (
              <div
                style={{
                  background: "#FEF2F2",
                  border: "1px solid #FECACA",
                  color: "#B91C1C",
                  borderRadius: 12,
                  padding: "12px 14px",
                  fontSize: 13,
                  marginBottom: 14,
                }}
              >
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={handleOpenCheckout}
              disabled={!scriptReady || charging}
              style={{
                width: "100%",
                padding: "15px 18px",
                borderRadius: 14,
                border: "none",
                background: !scriptReady || charging ? "#94A3B8" : "#2563EB",
                color: "#FFFFFF",
                fontWeight: 700,
                fontSize: 16,
                cursor: !scriptReady || charging ? "not-allowed" : "pointer",
              }}
            >
              {charging
                ? "Confirmando pago…"
                : !scriptReady
                  ? "Cargando pasarela segura…"
                  : `Pagar ${formatPen(order.amountPenMinor)} con Yape, Plin o Tarjeta`}
            </button>

            <div style={{ textAlign: "center", fontSize: 11, color: "#94A3B8", marginTop: 14 }}>
              Procesado de forma segura por Culqi · Neo Latam
            </div>
          </>
        )}
      </div>
    </main>
  );
}

export default function PagarPage() {
  return (
    <Suspense
      fallback={
        <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#F8FAFC" }}>
          Cargando…
        </main>
      }
    >
      <PagarContent />
    </Suspense>
  );
}
