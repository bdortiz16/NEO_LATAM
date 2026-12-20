"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Isotype } from "@/components/site/Logo";
import {
  empresasApi,
  EmpresasApiError,
  formatCop,
  hasSession,
  SESSION_EXPIRED_EVENT,
  logout,
  previewSuffix,
  type BrebTarget,
  type BusinessBeneficiaryItem,
  type BusinessBrebAccount,
  type BusinessCard,
  type BusinessDevice,
  type BusinessQr,
  type CodeChallenge,
  type KeyKind,
  type Overview,
  type Payment,
} from "@/lib/empresas/api";
import { EmpresasHomeDashboard } from "./EmpresasHomeDashboard";
import { BeneficiariosPanel, DispersionesCopPanel, RecaudadoresPanel } from "./EmpresasRecaudoTabs";
import { EmpresasSendWizard } from "./EmpresasSendWizard";
import { EmpresasApiPanel } from "./EmpresasApiPanel";
import s from "./empresas.module.css";

const msg = (e: unknown) => (e instanceof EmpresasApiError || e instanceof Error ? e.message : "Ocurrió un error inesperado.");

/** Formatea dígitos COP con puntos de miles mientras se escribe ("100000" → "100.000"). */
function formatCopInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (!digits) return "";
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function parseCopInputMinor(formatted: string): number {
  const digits = formatted.replace(/\D/g, "");
  return digits ? Math.round(Number(digits) * 100) : 0;
}

export function EmpresasApp() {
  const [ready, setReady] = useState(false);
  const [authed, setAuthed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setAuthed(hasSession());
      setReady(true);
    }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    const onExpired = () => setAuthed(false);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  if (!ready) return null;
  if (authed) return <Dashboard onLogout={() => setAuthed(false)} />;

  return (
    <div className={s.shell}>
      <header className={s.top}>
        <Link href="/empresas/" className={s.brand}>
          <Isotype size={24} />
          <span>neo</span>
          <small>Empresas</small>
        </Link>
        <a href="https://www.neolatam.com" className={s.muted}>
          neolatam.com
        </a>
      </header>
      <main className={s.wrap}>
        <Access onDone={() => setAuthed(true)} />
      </main>
    </div>
  );
}

// ───────────── Ingreso ─────────────

function Access({ onDone }: { onDone: () => void }) {
  const [challenge, setChallenge] = useState<CodeChallenge | null>(null);

  return (
    <div className={s.hero}>
      <section>
        <div className={s.eyebrow}>Neo Empresas · Plataforma Financiera</div>
        <h1>Recibe, envía y emite tarjetas desde una sola cuenta</h1>
        <p>
          Ingresa a la cuenta de tu empresa para gestionar tu llave Bre-B principal, crear cuentas Bre-B independientes para tus clientes,
          enviar pagos 24/7 y emitir tarjetas virtuales con saldo para tus colaboradores.
        </p>
        <ul className={s.bullets}>
          <li>Llave Bre-B principal y cuentas Bre-B independientes (temporales o permanentes).</li>
          <li>Envíos inmediatos por Bre-B hacia cualquier banco o billetera en Colombia.</li>
          <li>Tarjetas virtuales para colaboradores con saldo asignado y control en tiempo real.</li>
          <li>
            ¿Aún no tienes cuenta? Escríbenos a <a href="mailto:empresas@neolatam.com">empresas@neolatam.com</a>.
          </li>
        </ul>
      </section>
      <section className={s.card}>
        {challenge ? (
          <CodeStep kind="login" challenge={challenge} onBack={() => setChallenge(null)} onDone={onDone} />
        ) : (
          <LoginForm onCode={setChallenge} />
        )}
      </section>
    </div>
  );
}

function LoginForm({ onCode }: { onCode: (c: CodeChallenge) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      onCode(await empresasApi.login(email, password));
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={s.form} onSubmit={submit}>
      <div>
        <h2>Iniciar sesión</h2>
        <div className={s.muted}>Después te pediremos el código de 6 dígitos que llega a tu correo.</div>
      </div>
      <label className={s.field}>
        Correo corporativo
        <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="pagos@empresa.com" />
      </label>
      <label className={s.field}>
        Contraseña
        <div className={s.pwWrap}>
          <input
            required
            type={showPw ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          <button type="button" className={s.pwToggle} onClick={() => setShowPw((v) => !v)} aria-label={showPw ? "Ocultar contraseña" : "Ver contraseña"}>
            {showPw ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                <line x1="1" y1="1" x2="23" y2="23" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
        </div>
      </label>
      {err ? <div className={s.error}>{err}</div> : null}
      <button className={s.btn} disabled={busy}>
        {busy ? "Verificando…" : "Continuar"}
      </button>
    </form>
  );
}

function CodeStep({ kind, challenge, onBack, onDone }: { kind: "signup" | "login"; challenge: CodeChallenge; onBack: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await empresasApi.verify(kind, challenge.otpId, code);
      onDone();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={s.form} onSubmit={submit}>
      <div>
        <h2>Revisa tu correo</h2>
        <div className={s.muted}>Enviamos un código de 6 dígitos a {challenge.maskedEmail}.</div>
      </div>
      <label className={s.field}>
        Código
        <input
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          style={{ letterSpacing: "0.3em", fontSize: 20, textAlign: "center" }}
        />
      </label>
      {err ? <div className={s.error}>{err}</div> : null}
      <button className={s.btn} disabled={busy || code.length !== 6}>
        {busy ? "Verificando…" : "Confirmar"}
      </button>
      <button type="button" className={s.btnGhost} onClick={onBack}>
        Volver
      </button>
    </form>
  );
}

// ───────────── Panel Fintech Neo Empresas ─────────────

const STATUS_LABEL = {
  email_pending: { t: "Correo sin confirmar", c: s.pill },
  pending_review: { t: "En revisión", c: s.pillWarn },
  approved: { t: "Activa", c: s.pillOk },
  rejected: { t: "Rechazada", c: s.pillBad },
  suspended: { t: "Suspendida", c: s.pillWarn },
  blocked: { t: "Bloqueada", c: s.pillBad },
} as const;

type TabId = "home" | "collectors" | "beneficiaries" | "dispersions" | "accounts" | "send" | "devices" | "cards" | "api";

const TAB_TITLES: Record<TabId, string> = {
  home: "Cuenta principal",
  collectors: "Recaudadores y cobros",
  beneficiaries: "Beneficiarios inscritos",
  dispersions: "Recaudo LATAM · Dispersión COP",
  accounts: "Cuentas Bre-B",
  send: "Cuenta Bre-B · Enviar por Bre-B",
  devices: "Dispositivos · Neo Box",
  cards: "Tarjetas de colaboradores",
  api: "API Bre-B · Desarrolladores",
};

type SearchItem = { id: string; label: string; hint: string; keywords: string; run: () => void };

/** Buscador del menú (⌘K / Ctrl+K): salta a una sección o ejecuta una acción rápida. */
function SideSearch({ items }: { items: SearchItem[] }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const results = useMemo(() => {
    const term = norm(q.trim());
    if (!term) return items.slice(0, 8);
    return items.filter((i) => norm(`${i.label} ${i.hint} ${i.keywords}`).includes(term)).slice(0, 8);
  }, [q, items]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, []);

  function pick(i: SearchItem) {
    setOpen(false);
    setQ("");
    inputRef.current?.blur();
    i.run();
  }

  return (
    <div ref={boxRef} style={{ position: "relative" }}>
      <div className={s.sideSearch}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          placeholder="Buscar…"
          aria-label="Buscar en el menú"
          autoComplete="off"
          value={q}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && results[active]) {
              e.preventDefault();
              pick(results[active]);
            } else if (e.key === "Escape") {
              setOpen(false);
              setQ("");
              inputRef.current?.blur();
            }
          }}
        />
        <span style={{ fontSize: 10, fontWeight: 700, background: "#ffffff", padding: "2px 6px", borderRadius: 6, color: "#64748b" }}>⌘K</span>
      </div>
      {open ? (
        <div
          role="listbox"
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            left: 0,
            right: 0,
            zIndex: 50,
            background: "#fff",
            borderRadius: 14,
            border: "1px solid #e5e8f0",
            boxShadow: "0 14px 36px rgba(15,23,42,0.16)",
            padding: 6,
            maxHeight: 320,
            overflowY: "auto",
          }}
        >
          {results.length === 0 ? (
            <div style={{ padding: "12px 10px", fontSize: 12.5, color: "#64748b" }}>Sin resultados para «{q}».</div>
          ) : (
            results.map((i, idx) => (
              <button
                key={i.id}
                type="button"
                role="option"
                aria-selected={idx === active}
                onMouseEnter={() => setActive(idx)}
                onClick={() => pick(i)}
                style={{
                  display: "block",
                  width: "100%",
                  textAlign: "left",
                  border: 0,
                  cursor: "pointer",
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: idx === active ? "#eef1ff" : "transparent",
                  color: "#0f172a",
                  font: "inherit",
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 700 }}>{i.label}</div>
                <div style={{ fontSize: 11.5, color: "#64748b" }}>{i.hint}</div>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

function Dashboard({ onLogout }: { onLogout: () => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [qrs, setQrs] = useState<BusinessQr[]>([]);
  const [accounts, setAccounts] = useState<BusinessBrebAccount[]>([]);
  const [devices, setDevices] = useState<BusinessDevice[]>([]);
  const [cards, setCards] = useState<BusinessCard[]>([]);
  const [apiActiveCount, setApiActiveCount] = useState<number>(0);
  const [tab, setTab] = useState<TabId>("home");
  const [showKey, setShowKey] = useState(false);
  const [showSendPicker, setShowSendPicker] = useState(false);
  const [wizardBeneficiary, setWizardBeneficiary] = useState<BusinessBeneficiaryItem | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [o, p, q, a, d, c, apiSt] = await Promise.all([
        empresasApi.me(),
        empresasApi.payments(),
        empresasApi.qrs().catch(() => ({ items: [] })),
        empresasApi.accounts().catch(() => ({ items: [] })),
        empresasApi.devices().catch(() => ({ items: [] })),
        empresasApi.cards().catch(() => ({ items: [] })),
        empresasApi.apiStatus().catch(() => null),
      ]);
      setData(o);
      setPayments(p.items);
      setQrs(q.items);
      setAccounts(a.items);
      setDevices(d.items);
      setCards(c.items);
      if (apiSt) setApiActiveCount(apiSt.clients.filter((cl) => cl.status === "active").length);
      setErr(null);
    } catch (ex) {
      if (ex instanceof EmpresasApiError && ex.status === 401) {
        logout();
        onLogout();
        return;
      }
      setErr(msg(ex));
    }
  }, [onLogout]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const t = setInterval(() => void load(), 20_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [load]);

  if (err && !data) {
    return (
      <div className={s.wrap}>
        <div className={s.error}>{err}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className={s.wrap}>
        <div className={s.muted}>Cargando tu cuenta de empresa…</div>
      </div>
    );
  }

  const b = data.business;
  const st = STATUS_LABEL[b.status];
  const feat = { receiveBreb: true, sendBreb: true, issueCards: true, apiAccess: true, ...(b.features ?? {}) };
  const activeAccounts = accounts.filter((a) => a.state !== "disabled");
  const activeCards = cards.filter((c) => c.status !== "canceled");
  const searchItems: SearchItem[] = [
    { id: "home", label: "Resumen", hint: "Cuenta principal y movimientos", keywords: "inicio saldo movimientos operaciones", run: () => setTab("home") },
    { id: "send", label: "Enviar dinero", hint: "Bre-B, ACH o dispersión", keywords: "enviar transferir pagar breb ach", run: () => setShowSendPicker(true) },
    { id: "key", label: "Ver llave Bre-B", hint: "Tu llave y QR principal", keywords: "llave qr cobrar recibir", run: () => setShowKey(true) },
    { id: "beneficiaries", label: "Beneficiarios", hint: "Inscritos para enviar dinero", keywords: "beneficiario contactos inscribir", run: () => setTab("beneficiaries") },
    { id: "collectors", label: "Recaudadores", hint: "Cobros PIX y aprobaciones", keywords: "recaudador cobros pix brasil aprobar bloquear", run: () => setTab("collectors") },
    { id: "dispersions", label: "Recaudo LATAM · Dispersión", hint: "Cobros convertidos a COP", keywords: "dispersion dispersor swaps recaudo latam", run: () => setTab("dispersions") },
    { id: "accounts", label: "Cuentas Bre-B", hint: "Subcuentas y QR de cobro", keywords: "cuentas subcuentas qr breb", run: () => setTab("accounts") },
    { id: "devices", label: "Dispositivos", hint: "Neo Box y datáfonos", keywords: "dispositivo neo box terminal", run: () => setTab("devices") },
    { id: "cards", label: "Tarjetas", hint: "Tarjetas de colaboradores", keywords: "tarjeta virtual colaborador", run: () => setTab("cards") },
    {
      id: "api",
      label: "API Bre-B",
      hint: "Client ID, Secret, generar, consultar y dispersar",
      keywords: "api breb desarrolladores client id secret oauth webhook dispersion generar consultar",
      run: () => setTab("api"),
    },
    ...accounts.slice(0, 20).map((a) => ({
      id: `acc-${a.id}`,
      label: a.label,
      hint: "Cuenta Bre-B",
      keywords: a.key ?? "",
      run: () => setTab("accounts"),
    })),
  ];

  return (
    <div className={s.appShell}>
      {/* Columna 1: Rail vertical (píldora azul oscuro Neo + medidor 24H + botón refrescar) */}
      <div className={s.rail} aria-label="Accesos rápidos">
        <div className={s.railDarkPill}>
          <button type="button" title="Inicio" className={`${s.railBtn} ${tab === "home" ? s.railBtnOn : ""}`} onClick={() => setTab("home")}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="3" y="3" width="7" height="9" rx="1.5" />
              <rect x="14" y="3" width="7" height="5" rx="1.5" />
              <rect x="14" y="12" width="7" height="9" rx="1.5" />
              <rect x="3" y="16" width="7" height="5" rx="1.5" />
            </svg>
          </button>
          <button
            type="button"
            title="Enviar"
            className={`${s.railBtn} ${tab === "send" || tab === "dispersions" ? s.railBtnOn : ""}`}
            onClick={() => setShowSendPicker(true)}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
          <button
            type="button"
            title="Beneficiarios"
            className={`${s.railBtn} ${tab === "beneficiaries" ? s.railBtnOn : ""}`}
            onClick={() => setTab("beneficiaries")}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <line x1="19" y1="8" x2="19" y2="14" />
              <line x1="22" y1="11" x2="16" y2="11" />
            </svg>
          </button>
          <button
            type="button"
            title="Recaudadores"
            className={`${s.railBtn} ${tab === "collectors" ? s.railBtnOn : ""}`}
            onClick={() => setTab("collectors")}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
          </button>
          <button
            type="button"
            title="Cuentas Bre-B"
            className={`${s.railBtn} ${tab === "accounts" ? s.railBtnOn : ""}`}
            onClick={() => setTab("accounts")}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M3 10h18M5 10V7l7-4 7 4v3M6 10v8M10 10v8M14 10v8M18 10v8M3 18h18" />
            </svg>
          </button>
          <button
            type="button"
            title="Tarjetas"
            className={`${s.railBtn} ${tab === "cards" ? s.railBtnOn : ""}`}
            onClick={() => setTab("cards")}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <line x1="2" y1="10" x2="22" y2="10" />
            </svg>
          </button>
          <button
            type="button"
            title="API Bre-B"
            className={`${s.railBtn} ${tab === "api" ? s.railBtnOn : ""}`}
            onClick={() => setTab("api")}
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="16 18 22 12 16 6" />
              <polyline points="8 6 2 12 8 18" />
            </svg>
          </button>
        </div>

        <div className={s.railActivityPill} title="Actividad reciente 24H">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, width: "100%" }}>
            <span style={{ fontSize: 9, fontWeight: 800, color: "#64748b", letterSpacing: "0.08em" }}>24H</span>
            <div className={s.railMeter}>
              {[10, 14, 18, 22, 16, 26, 20, 14, 12, 10, 8].map((w, i) => (
                <span
                  key={i}
                  style={{
                    width: w,
                    height: 2.5,
                    borderRadius: 99,
                    background: i >= 3 && i <= 6 ? "#2554f5" : "#d8dfec",
                    display: "block",
                  }}
                />
              ))}
            </div>
          </div>
          <span className={s.railVerticalText}>NEO EMPRESAS · CONSOLA</span>
        </div>

        <button type="button" className={s.railFooterBtn} title="Actualizar saldos" onClick={() => void load()}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
            <polyline points="23 4 23 10 17 10" />
            <polyline points="1 20 1 14 7 14" />
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
          </svg>
        </button>
      </div>

      {/* Columna 2: Panel blanco flotante del Workspace */}
      <aside className={s.sidebar}>
        <div className={s.sideBrand}>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 11,
              background: "#ffffff",
              border: "1px solid #e2e8f0",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              boxShadow: "0 3px 10px rgba(15, 23, 42, 0.06)",
            }}
          >
            <Isotype size={22} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 13.5, color: "#0f172a", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {b.legalName}
            </div>
            <div style={{ fontSize: 11, color: "#64748b", fontWeight: 600 }}>Neo Empresas</div>
          </div>
        </div>

        <SideSearch items={searchItems} />

        <nav className={s.sideNav} aria-label="Menú principal">
          <div className={s.sideGroupLabel}>Workspace</div>

          <button type="button" className={`${s.sideItem} ${tab === "home" ? s.sideItemOn : ""}`} onClick={() => setTab("home")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="3" y="3" width="7" height="9" rx="1.5" />
              <rect x="14" y="3" width="7" height="5" rx="1.5" />
              <rect x="14" y="12" width="7" height="9" rx="1.5" />
              <rect x="3" y="16" width="7" height="5" rx="1.5" />
            </svg>
            <span>Resumen</span>
          </button>

          <button
            type="button"
            className={`${s.sideItem} ${tab === "send" || tab === "dispersions" ? s.sideItemOn : ""}`}
            onClick={() => setShowSendPicker(true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
            <span>Enviar</span>
          </button>

          <button type="button" className={`${s.sideItem} ${tab === "beneficiaries" ? s.sideItemOn : ""}`} onClick={() => setTab("beneficiaries")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <line x1="19" y1="8" x2="19" y2="14" />
              <line x1="22" y1="11" x2="16" y2="11" />
            </svg>
            <span>Beneficiarios</span>
          </button>

          <button type="button" className={`${s.sideItem} ${tab === "collectors" ? s.sideItemOn : ""}`} onClick={() => setTab("collectors")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
              <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
              <path d="M16 3.13a4 4 0 0 1 0 7.75" />
            </svg>
            <span>Recaudadores</span>
          </button>

          <div className={s.sideGroupLabel}>Productos</div>

          <button type="button" className={`${s.sideItem} ${tab === "accounts" ? s.sideItemOn : ""}`} onClick={() => setTab("accounts")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M3 10h18" />
              <path d="M5 10V7l7-4 7 4v3" />
              <path d="M6 10v8M10 10v8M14 10v8M18 10v8" />
              <path d="M3 18h18" />
            </svg>
            <span>Cuentas Bre-B</span>
            <span className={s.sideBadge}>{activeAccounts.length}</span>
          </button>

          <button type="button" className={`${s.sideItem} ${tab === "devices" ? s.sideItemOn : ""}`} onClick={() => setTab("devices")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="5" y="2" width="14" height="16" rx="2" />
              <path d="M9 22h6M12 18v4" />
              <rect x="8.5" y="6" width="7" height="7" rx="1" />
            </svg>
            <span>Dispositivos</span>
            <span className={s.sideBadge}>{devices.length}</span>
          </button>

          <button type="button" className={`${s.sideItem} ${tab === "cards" ? s.sideItemOn : ""}`} onClick={() => setTab("cards")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <rect x="2" y="5" width="20" height="14" rx="2" />
              <line x1="2" y1="10" x2="22" y2="10" />
            </svg>
            <span>Tarjetas</span>
            <span className={s.sideBadge}>{feat.issueCards ? activeCards.length : "Off"}</span>
          </button>

          <button type="button" className={`${s.sideItem} ${tab === "api" ? s.sideItemOn : ""}`} onClick={() => setTab("api")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polyline points="16 18 22 12 16 6" />
              <polyline points="8 6 2 12 8 18" />
            </svg>
            <span>API</span>
            <span className={s.sideBadge}>{feat.apiAccess === false ? "Off" : apiActiveCount > 0 ? apiActiveCount : "Web"}</span>
          </button>
        </nav>

        <div className={s.sideFooter}>
          <div className={s.companyMini}>
            <strong>{b.legalName}</strong>
            <span>NIT {b.nit}</span>
          </div>
          <button
            type="button"
            className={s.btnGhost}
            style={{ width: "100%", borderRadius: 12 }}
            onClick={() => {
              logout();
              onLogout();
            }}
          >
            Cerrar sesión
          </button>
        </div>
      </aside>

      <div className={s.mainArea}>
        <header className={s.topbar}>
          <div>
            <div style={{ fontWeight: 800, fontSize: 16 }}>{TAB_TITLES[tab]}</div>
            <div className={s.muted} style={{ fontSize: 12.5 }}>
              {b.legalName} · NIT {b.nit}
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span className={`${s.pill} ${st.c}`}>{st.t}</span>
            <button type="button" className={s.btnGhost} style={{ padding: "7px 12px", fontSize: 12.5 }} onClick={() => void load()}>
              Actualizar
            </button>
          </div>
        </header>

        <main className={s.content}>
          {b.status === "pending_review" ? (
            <div className={s.notice} style={{ marginBottom: 18 }}>
              Estamos revisando los documentos de tu empresa. Cuando la aprobemos podrás crear tu llave principal y operar.
            </div>
          ) : null}
          {b.status === "rejected" || b.status === "suspended" || b.status === "blocked" ? (
            <div className={s.error} style={{ marginBottom: 18 }}>
              Tu cuenta no está activa ({st.t}){b.reviewNote ? `: ${b.reviewNote}` : "."} Escríbenos a empresas@neolatam.com.
            </div>
          ) : null}

          {showSendPicker ? (
            <EmpresasSendWizard
              monoAvailableMinor={data.balance.availableMinor}
              recaudoAvailableMinor={data.recaudoBalance?.availableMinor ?? "0"}
              initialBeneficiary={wizardBeneficiary}
              onGoBrebSend={() => {
                setShowSendPicker(false);
                setWizardBeneficiary(null);
                setTab("send");
              }}
              onGoBeneficiaries={() => {
                setShowSendPicker(false);
                setWizardBeneficiary(null);
                setTab("beneficiaries");
              }}
              onSent={() => void load()}
              onClose={() => {
                setShowSendPicker(false);
                setWizardBeneficiary(null);
              }}
            />
          ) : null}

          {tab === "home" ? (
            <>
              <EmpresasHomeDashboard
                data={data}
                payments={payments}
                activeAccountsCount={activeAccounts.length}
                activeCardsCount={activeCards.length}
                onOpenKey={() => setShowKey(true)}
                onOpenSendPicker={() => {
                  setWizardBeneficiary(null);
                  setShowSendPicker(true);
                }}
                onGoCollectors={() => setTab("collectors")}
                onGoBeneficiaries={() => setTab("beneficiaries")}
                onRefresh={() => void load()}
              />
              {showKey ? (
                <KeyModal
                  k={data.key}
                  qrs={qrs}
                  canCreate={b.status === "approved" && feat.receiveBreb}
                  legalName={b.legalName}
                  nit={b.nit}
                  onClose={() => setShowKey(false)}
                  onChanged={load}
                />
              ) : null}
            </>
          ) : tab === "collectors" ? (
            <RecaudadoresPanel onChanged={load} />
          ) : tab === "beneficiaries" ? (
            <BeneficiariosPanel
              onSelectForSend={(ben) => {
                setWizardBeneficiary(ben);
                setShowSendPicker(true);
              }}
            />
          ) : tab === "dispersions" ? (
            <DispersionesCopPanel availableMinor={data.recaudoBalance?.availableMinor ?? "0"} onChanged={load} />
          ) : tab === "accounts" ? (
            feat.receiveBreb ? (
              <BrebAccountsPanel
                accounts={accounts}
                totalWalletMinor={data.balance.availableMinor}
                canCreate={b.status === "approved"}
                canSend={feat.sendBreb}
                onChanged={load}
              />
            ) : (
              <LockedFeature
                feature="Cuentas Bre-B"
                title="Cuentas Bre-B inactivas"
                desc="Esta funcionalidad no está habilitada actualmente para tu empresa. Solicita su activación con tu asesor de Neo Empresas para crear llaves y subcuentas independientes."
              />
            )
          ) : tab === "send" ? (
            feat.sendBreb ? (
              <SendBrebPanel availableMinor={data.balance.availableMinor} accounts={accounts} payments={payments} onSent={load} />
            ) : (
              <LockedFeature
                feature="Envíos por Bre-B"
                title="Envíos por Bre-B pendientes de activación"
                desc="Habilita las transferencias inmediatas 24/7 por Bre-B para pagar a proveedores, nómina y cuentas bancarias en toda Colombia."
              />
            )
          ) : tab === "devices" ? (
            <DevicesPanel devices={devices} accounts={accounts} canManage={b.status === "approved"} onChanged={load} />
          ) : tab === "api" ? (
            feat.apiAccess !== false ? (
              <EmpresasApiPanel business={b} onCountChange={setApiActiveCount} />
            ) : (
              <LockedFeature
                feature="API Bre-B"
                title="API Bre-B pendiente de activación"
                desc="Integra nuestros servicios de generación de QRs, consulta y dispersión Bre-B directamente desde tu servidor mediante credenciales OAuth 2.0. Solicita su activación con tu asesor."
              />
            )
          ) : feat.issueCards ? (
            <CardsPanel availableMinor={data.balance.availableMinor} cards={cards} onChanged={load} />
          ) : (
            <LockedFeature
              feature="Tarjetas de colaboradores"
              title="Tarjetas de colaboradores pendientes de activación"
              desc="Emite tarjetas virtuales con saldo asignado y control en tiempo real para tu equipo y colaboradores. Solicita su activación con tu asesor."
            />
          )}
        </main>
      </div>
    </div>
  );
}

function LockedFeature({ feature, title, desc }: { feature: string; title: string; desc: string }) {
  const mailHref = `mailto:empresas@neolatam.com?subject=${encodeURIComponent(`Solicitud de activación · ${feature}`)}`;
  return (
    <div className={s.lockedBox}>
      <div className={s.lockedIcon} aria-hidden>
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="11" width="16" height="10" rx="2.5" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          <circle cx="12" cy="16" r="1.25" fill="currentColor" stroke="none" />
        </svg>
      </div>
      <span className={`${s.pill} ${s.pillInfo}`}>Módulo inactivo</span>
      <h2 style={{ margin: "2px 0 0", fontSize: 20, letterSpacing: "-0.015em" }}>{title}</h2>
      <p className={s.muted} style={{ margin: 0, lineHeight: 1.6, maxWidth: 400, fontSize: 14 }}>
        {desc}
      </p>
      <div style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap", justifyContent: "center" }}>
        <a href={mailHref} className={s.btn} style={{ textDecoration: "none", padding: "10px 20px" }}>
          Solicitar activación
        </a>
      </div>
      <div className={s.muted} style={{ fontSize: 12, marginTop: 2 }}>
        Atención empresarial: empresas@neolatam.com
      </div>
    </div>
  );
}

const ACCOUNT_STATE_LABEL: Record<BusinessBrebAccount["state"], { t: string; c: string }> = {
  pending: { t: "Creando llave…", c: s.pillWarn },
  active: { t: "Activa", c: s.pillOk },
  paid: { t: "Pagada", c: s.pillInfo },
  expired: { t: "Vencida", c: s.pillWarn },
  disabled: { t: "Desactivada", c: s.pillBad },
};

function BrebAccountsPanel({
  accounts,
  totalWalletMinor,
  canCreate,
  canSend,
  onChanged,
}: {
  accounts: BusinessBrebAccount[];
  totalWalletMinor: string;
  canCreate: boolean;
  canSend: boolean;
  onChanged: () => Promise<void>;
}) {
  const [usageMode, setUsageMode] = useState<"single_use" | "multiple_use">("single_use");
  const [label, setLabel] = useState("");
  const [suffix, setSuffix] = useState("");
  const [amountCop, setAmountCop] = useState("");
  const [hours, setHours] = useState(24);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [disablingId, setDisablingId] = useState<string | null>(null);
  const [qrModal, setQrModal] = useState<{ account: BusinessBrebAccount; img: string | null; loading: boolean; error: string | null } | null>(null);
  const [sendAccount, setSendAccount] = useState<BusinessBrebAccount | null>(null);
  const [moveFrom, setMoveFrom] = useState<string | null>(null);

  // Si alguna cuenta está en aprovisionamiento, refresca automáticamente cada 4 s.
  useEffect(() => {
    if (!accounts.some((a) => a.state === "pending")) return;
    const t = setTimeout(() => void onChanged(), 4_000);
    return () => clearTimeout(t);
  }, [accounts, onChanged]);

  const totalCollected = accounts.reduce((sum, a) => sum + Number(a.collectedMinor || 0), 0);
  const totalBalance = accounts.reduce((sum, a) => sum + Number(a.balanceMinor || 0), 0);
  const principalAvailable = Math.max(0, Number(totalWalletMinor || 0) - totalBalance);
  const activeCount = accounts.filter((a) => a.state === "active").length;

  const cleanSuffix = (suffix || label)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 12);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (label.trim().length < 2) return setErr("Escribe el nombre del cliente, sucursal o referencia.");
    const amountMinor = amountCop.trim() ? Math.round(Number(amountCop.replace(/\D/g, "")) * 100) : undefined;
    if (usageMode === "single_use" && (!amountMinor || amountMinor < 10_000)) {
      return setErr("Ingresa un valor en COP (mínimo $100).");
    }
    setBusy(true);
    try {
      await empresasApi.createAccount({
        usageMode,
        label: label.trim(),
        suffix: suffix.trim() || undefined,
        amountMinor: usageMode === "single_use" ? amountMinor : undefined,
        expirationSeconds: usageMode === "single_use" ? Math.max(1, hours) * 3600 : undefined,
      });
      setLabel("");
      setSuffix("");
      setAmountCop("");
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function openQr(account: BusinessBrebAccount) {
    setQrModal({ account, img: null, loading: true, error: null });
    try {
      const res = await empresasApi.accountQr(account.id);
      setQrModal({ account, img: res.imageDataUrl, loading: false, error: res.imageDataUrl ? null : "Sin imagen disponible." });
    } catch (ex) {
      setQrModal({ account, img: null, loading: false, error: msg(ex) });
    }
  }

  async function disable(id: string) {
    setDisablingId(id);
    setErr(null);
    try {
      await empresasApi.disableAccount(id);
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setDisablingId(null);
    }
  }

  return (
    <>
      <div className={s.kpiRow} style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))", marginBottom: 18 }}>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Total recaudado en cuentas Bre-B</div>
          <div className={s.kpiVal} style={{ color: "#2b3bff" }}>{formatCop(totalCollected)}</div>
          <div className={s.kpiSub}>Sumatoria de todas tus llaves creadas</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Saldo disponible en cuentas</div>
          <div className={s.kpiVal}>{formatCop(totalBalance)}</div>
          <div className={s.kpiSub}>Listo para enviar desde cada cuenta</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Cuentas Bre-B activas</div>
          <div className={s.kpiVal}>{activeCount}</div>
          <div className={s.kpiSub}>{accounts.length} creadas en total</div>
        </div>
      </div>

      <div className={s.grid}>
        <section className={s.card}>
          <h2>Crear cuenta Bre-B</h2>
          <p className={s.muted} style={{ marginBottom: 14 }}>
            Genera cuentas Bre-B independientes con su propia llave para cobrar a clientes puntuales o asignar una cuenta fija a cada sucursal. Los fondos se acreditan a tu saldo principal.
          </p>
          {!canCreate ? (
            <div className={s.notice}>Tu empresa debe estar activa para crear cuentas Bre-B.</div>
          ) : (
            <form className={s.form} onSubmit={submit}>
              <div className={s.tabs}>
                <button type="button" className={`${s.tab} ${usageMode === "single_use" ? s.tabOn : ""}`} onClick={() => setUsageMode("single_use")}>
                  Cobro temporal (1 pago)
                </button>
                <button type="button" className={`${s.tab} ${usageMode === "multiple_use" ? s.tabOn : ""}`} onClick={() => setUsageMode("multiple_use")}>
                  Cuenta permanente
                </button>
              </div>
              <label className={s.field}>
                Cliente / sucursal / referencia
                <input
                  required
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={usageMode === "single_use" ? "Pedido #1042 · Juan Pérez" : "Sede Norte · Caja 1"}
                />
              </label>
              <label className={s.field}>
                Identificador en la llave (opcional, máx. 12 letras/números)
                <input
                  value={suffix}
                  onChange={(e) => setSuffix(e.target.value.slice(0, 16))}
                  placeholder={usageMode === "single_use" ? "PEDIDO1042" : "SEDENORTE"}
                />
              </label>
              {cleanSuffix.length >= 2 ? (
                <div className={s.preview}>
                  Llave Bre-B independiente: <strong>@XT••••••••{cleanSuffix}</strong>
                </div>
              ) : null}
              {usageMode === "single_use" ? (
                <div className={s.row2}>
                  <label className={s.field}>
                    Valor a cobrar (COP)
                    <input required inputMode="numeric" value={amountCop} onChange={(e) => setAmountCop(formatCopInput(e.target.value))} placeholder="50.000" />
                  </label>
                  <label className={s.field}>
                    Vigencia
                    <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                      <option value={1}>1 hora</option>
                      <option value={6}>6 horas</option>
                      <option value={24}>24 horas</option>
                      <option value={72}>3 días</option>
                      <option value={168}>7 días</option>
                    </select>
                  </label>
                </div>
              ) : null}
              {err ? <div className={s.error}>{err}</div> : null}
              <button className={s.btn} disabled={busy}>
                {busy ? "Creando cuenta…" : usageMode === "single_use" ? "Crear cobro Bre-B" : "Crear cuenta Bre-B"}
              </button>
            </form>
          )}
        </section>

        <section className={s.card}>
          <div className={s.spread} style={{ marginBottom: 12 }}>
            <div>
              <h2>Cuentas Bre-B ({accounts.length})</h2>
              <div className={s.muted}>Cada cuenta tiene su propia llave y saldo recaudado independiente</div>
            </div>
            {accounts.length > 0 ? (
              <button
                type="button"
                className={s.btnGhost}
                style={{ padding: "8px 14px", fontSize: 13 }}
                onClick={() => setMoveFrom(accounts[0]?.id ?? "principal")}
              >
                Mover saldo
              </button>
            ) : null}
          </div>
          {accounts.length === 0 ? (
            <div style={{ padding: "32px 12px", textAlign: "center" }} className={s.muted}>
              Aún no has creado cuentas Bre-B independientes. Crea una temporal o permanente a la izquierda.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {accounts.map((acc) => {
                const st = ACCOUNT_STATE_LABEL[acc.state] ?? { t: acc.state, c: s.pill };
                const accBal = Number(acc.balanceMinor || 0);
                const accCol = Number(acc.collectedMinor || 0);
                return (
                  <div
                    key={acc.id}
                    style={{
                      border: "1px solid #e5e8f0",
                      borderRadius: 14,
                      padding: 16,
                      background: acc.state === "disabled" ? "#f9fafc" : "#fff",
                      display: "grid",
                      gap: 12,
                    }}
                  >
                    <div className={s.spread}>
                      <div>
                        <strong style={{ fontSize: 15 }}>{acc.label}</strong>
                        <div className={s.muted} style={{ fontSize: 12, marginTop: 2 }}>
                          {acc.usageMode === "single_use" ? "Cobro temporal (1 pago)" : "Cuenta permanente (reutilizable)"}
                          {acc.amountMinor ? ` · Meta: ${formatCop(acc.amountMinor)}` : ""}
                          {acc.expiresAt ? ` · Vence ${new Date(acc.expiresAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}` : ""}
                        </div>
                      </div>
                      <span className={`${s.pill} ${st.c}`}>{st.t}</span>
                    </div>

                    <div className={s.spread} style={{ padding: "10px 12px", borderRadius: 10, background: "#f8faff", border: "1px solid #e2e8ff", gap: 10 }}>
                      <div>
                        <div className={s.muted} style={{ fontSize: 11.5 }}>Saldo disponible en esta cuenta</div>
                        <div style={{ fontSize: 20, fontWeight: 800, color: "#0b1220" }}>{formatCop(accBal)}</div>
                        <div className={s.muted} style={{ fontSize: 11.5 }}>Recaudado total: {formatCop(accCol)}</div>
                      </div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className={s.btnGhost}
                          style={{ padding: "8px 12px", fontSize: 13 }}
                          onClick={() => setMoveFrom(acc.id)}
                        >
                          Mover saldo
                        </button>
                        <button
                          type="button"
                          className={s.btn}
                          style={{ padding: "8px 14px", fontSize: 13 }}
                          disabled={!canSend || accBal < 10_000}
                          title={!canSend ? "Envíos Bre-B desactivados" : accBal < 10_000 ? "Esta cuenta aún no tiene saldo disponible para enviar" : "Enviar saldo desde esta cuenta por Bre-B"}
                          onClick={() => setSendAccount(acc)}
                        >
                          Enviar Bre-B
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "10px 12px",
                        borderRadius: 10,
                        background: "#f6f8fc",
                        border: "1px solid #e5e8f0",
                        flexWrap: "wrap",
                      }}
                    >
                      <span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontWeight: 700, fontSize: 14, wordBreak: "break-all" }}>
                        {acc.key ?? "Aprovisionando llave en Bre-B…"}
                      </span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {acc.key ? (
                          <>
                            <button
                              type="button"
                              className={s.btnGhost}
                              style={{ padding: "6px 10px", fontSize: 12.5 }}
                              onClick={async () => {
                                await navigator.clipboard.writeText(acc.key!);
                                setCopiedId(acc.id);
                                setTimeout(() => setCopiedId((cur) => (cur === acc.id ? null : cur)), 1800);
                              }}
                            >
                              {copiedId === acc.id ? "¡Copiada!" : "Copiar llave"}
                            </button>
                            {acc.state === "active" ? (
                              <button type="button" className={s.btnGhost} style={{ padding: "6px 10px", fontSize: 12.5 }} onClick={() => void openQr(acc)}>
                                Ver código
                              </button>
                            ) : null}
                          </>
                        ) : null}
                        {acc.state === "active" || acc.state === "pending" ? (
                          <button
                            type="button"
                            className={s.btnGhost}
                            style={{ padding: "6px 10px", fontSize: 12.5, color: "#be123c" }}
                            disabled={disablingId === acc.id}
                            onClick={() => void disable(acc.id)}
                          >
                            {disablingId === acc.id ? "Desactivando…" : "Desactivar"}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {qrModal ? (
          <div className={s.modalOverlay} onClick={() => setQrModal(null)} role="dialog" aria-modal="true" aria-label={qrModal.account.label}>
            <div className={s.modalCard} onClick={(e) => e.stopPropagation()}>
              <div className={s.spread} style={{ marginBottom: 14 }}>
                <div>
                  <div className={s.eyebrow}>Cuenta Bre-B</div>
                  <h2 style={{ margin: "2px 0 0", fontSize: 18 }}>{qrModal.account.label}</h2>
                </div>
                <button type="button" className={s.modalClose} onClick={() => setQrModal(null)} aria-label="Cerrar">
                  ×
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
                {qrModal.loading ? (
                  <div className={s.muted} style={{ padding: "28px 0" }}>
                    Cargando código Bre-B…
                  </div>
                ) : qrModal.error ? (
                  <div className={s.error} style={{ width: "100%" }}>
                    {qrModal.error}
                  </div>
                ) : qrModal.img ? (
                  <>
                    <div className={s.qrImgWrap}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={qrModal.img} alt={`Código Bre-B ${qrModal.account.label}`} style={{ width: 210, height: 210, display: "block" }} />
                    </div>
                    <a href={qrModal.img} download={`neo-breb-${qrModal.account.id}.png`} className={s.btnGhost} style={{ textDecoration: "none", fontSize: 13 }}>
                      Descargar imagen (PNG)
                    </a>
                  </>
                ) : null}
                {qrModal.account.key ? (
                  <div className={s.keyBox} style={{ width: "100%", textAlign: "center", marginTop: 4 }}>
                    <div className={s.muted} style={{ fontSize: 11.5 }}>
                      LLAVE BRE-B
                    </div>
                    <div className={s.keyValue} style={{ fontSize: 17, margin: "6px 0 0" }}>
                      {qrModal.account.key}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {sendAccount ? (
          <SendFromAccountModal
            account={sendAccount}
            onClose={() => setSendAccount(null)}
            onSent={async () => {
              setSendAccount(null);
              await onChanged();
            }}
          />
        ) : null}

        {moveFrom ? (
          <MoveBalanceModal
            initialFrom={moveFrom}
            accounts={accounts}
            principalAvailable={principalAvailable}
            onClose={() => setMoveFrom(null)}
            onMoved={async () => {
              setMoveFrom(null);
              await onChanged();
            }}
          />
        ) : null}
      </div>
    </>
  );
}

function MoveBalanceModal({
  initialFrom,
  accounts,
  principalAvailable,
  onClose,
  onMoved,
}: {
  initialFrom: string;
  accounts: BusinessBrebAccount[];
  principalAvailable: number;
  onClose: () => void;
  onMoved: () => Promise<void>;
}) {
  const [fromId, setFromId] = useState(initialFrom);
  const [toId, setToId] = useState(initialFrom === "principal" ? (accounts.find((a) => a.state !== "disabled")?.id ?? "principal") : "principal");
  const [amountCop, setAmountCop] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const options = [
    { id: "principal", label: "Cuenta Principal", balanceMinor: principalAvailable, disabled: false },
    ...accounts.map((a) => ({
      id: a.id,
      label: a.label,
      balanceMinor: Number(a.balanceMinor || 0),
      disabled: a.state === "disabled",
    })),
  ];

  const source = options.find((o) => o.id === fromId) ?? options[0]!;
  const destOptions = options.filter((o) => o.id !== fromId && !o.disabled);
  const effectiveToId = destOptions.some((o) => o.id === toId) ? toId : (destOptions[0]?.id ?? "");
  const dest = options.find((o) => o.id === effectiveToId) ?? null;
  const parsedMinor = parseCopInputMinor(amountCop);

  function handleFromChange(nextFrom: string) {
    setFromId(nextFrom);
    if (nextFrom === toId) {
      const alt = options.find((o) => o.id !== nextFrom && !o.disabled);
      if (alt) setToId(alt.id);
    }
    setErr(null);
  }

  function swapDirection() {
    if (!effectiveToId) return;
    const prevFrom = fromId;
    setFromId(effectiveToId);
    setToId(prevFrom);
    setErr(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!effectiveToId || effectiveToId === fromId) return setErr("Elige una cuenta de destino diferente.");
    if (!parsedMinor || parsedMinor < 100) return setErr("Ingresa un monto válido en COP.");
    if (parsedMinor > source.balanceMinor) return setErr("El monto supera el saldo disponible de la cuenta origen.");
    setBusy(true);
    try {
      await empresasApi.moveAccountBalance({
        fromAccountId: fromId,
        toAccountId: effectiveToId,
        amountMinor: parsedMinor,
        note: note.trim() || undefined,
      });
      await onMoved();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  const presets = [20_000, 50_000, 100_000, 500_000];

  return (
    <div className={s.modalOverlay} onClick={onClose} role="dialog" aria-modal="true" aria-label="Mover saldo entre cuentas">
      <div className={s.modalCard} style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
        <div className={s.moveHeader}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div className={s.moveIcon} aria-hidden>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M7 10l5-5 5 5" />
                <path d="M12 5v14" />
                <path d="M17 14l-5 5-5-5" />
              </svg>
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>Mover saldo</h2>
              <div className={s.muted} style={{ fontSize: 12.5, marginTop: 2 }}>
                Traspaso interno al instante · <strong style={{ color: "#0f7a3d" }}>$0 costo</strong>
              </div>
            </div>
          </div>
          <button type="button" className={s.modalClose} onClick={onClose} aria-label="Cerrar">
            ×
          </button>
        </div>

        <form className={s.form} onSubmit={submit}>
          <div className={s.moveFlow}>
            <div className={s.moveSlot}>
              <div className={s.moveSlotTop}>
                <span>Desde · Origen</span>
                <span className={s.moveSlotBal}>Disponible: {formatCop(source.balanceMinor)}</span>
              </div>
              <select className={s.moveSelect} aria-label="Cuenta origen" value={fromId} onChange={(e) => handleFromChange(e.target.value)}>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={s.swapWrap}>
              <button type="button" className={s.swapBtn} onClick={swapDirection} title="Invertir origen y destino" aria-label="Invertir origen y destino">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M7 16V4M7 4L3 8M7 4l4 4" />
                  <path d="M17 8v12m0 0l4-4m-4 4l-4-4" />
                </svg>
              </button>
            </div>

            <div className={s.moveSlot}>
              <div className={s.moveSlotTop}>
                <span>Hacia · Destino</span>
                <span className={s.moveSlotBal}>{dest ? `Saldo actual: ${formatCop(dest.balanceMinor)}` : ""}</span>
              </div>
              <select className={s.moveSelect} aria-label="Cuenta destino" value={effectiveToId} onChange={(e) => setToId(e.target.value)}>
                {destOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <div className={s.spread}>
              <span style={{ fontSize: 13, fontWeight: 600, color: "#0f172a" }}>Valor a mover</span>
              {source.balanceMinor >= 100 ? (
                <button
                  type="button"
                  style={{ border: 0, background: "transparent", color: "#2b3bff", fontWeight: 700, fontSize: 12.5, cursor: "pointer", padding: 0 }}
                  onClick={() => setAmountCop(formatCopInput(String(Math.floor(source.balanceMinor / 100))))}
                >
                  Mover todo ({formatCop(source.balanceMinor)})
                </button>
              ) : (
                <span className={s.muted} style={{ fontSize: 12 }}>
                  Sin saldo disponible en origen
                </span>
              )}
            </div>
            <div className={s.amountHero}>
              <span className={s.amountPrefix}>$</span>
              <input
                className={s.amountInput}
                required
                inputMode="numeric"
                value={amountCop}
                onChange={(e) => setAmountCop(formatCopInput(e.target.value))}
                placeholder="0"
                aria-label="Monto a mover en COP"
              />
              <span className={s.amountCurr}>COP</span>
            </div>
            <div className={s.chipRow}>
              {presets.map((val) => (
                <button
                  key={val}
                  type="button"
                  className={s.chip}
                  disabled={source.balanceMinor < val * 100}
                  onClick={() => setAmountCop(formatCopInput(String(val)))}
                >
                  +${val.toLocaleString("es-CO")}
                </button>
              ))}
            </div>
          </div>

          <label className={s.field}>
            Nota (opcional)
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ej. Cierre de caja sede norte" />
          </label>

          {err ? <div className={s.error}>{err}</div> : null}

          <div style={{ display: "flex", gap: 10, paddingTop: 2 }}>
            <button type="button" className={s.btnGhost} style={{ padding: "11px 16px" }} onClick={onClose}>
              Cancelar
            </button>
            <button
              className={s.btn}
              style={{ flex: 1, padding: "11px 16px" }}
              disabled={busy || source.balanceMinor < 100 || !effectiveToId || parsedMinor < 100}
            >
              {busy ? "Moviendo saldo…" : parsedMinor >= 100 ? `Mover ${formatCop(parsedMinor)}` : "Mover saldo ahora"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function SendFromAccountModal({
  account,
  onClose,
  onSent,
}: {
  account: BusinessBrebAccount;
  onClose: () => void;
  onSent: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<BrebTarget | null>(null);
  const [amountCop, setAmountCop] = useState(formatCopInput(String(Math.floor(Number(account.balanceMinor || 0) / 100))));
  const [description, setDescription] = useState("");
  const [otp, setOtp] = useState<CodeChallenge | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const maxMinor = Number(account.balanceMinor || 0);

  async function resolve(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await empresasApi.resolveBreb(query.trim());
      setTarget(r);
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function requestOtp(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const amountMinor = Math.round(Number(amountCop.replace(/\D/g, "")) * 100);
    if (!amountMinor || amountMinor < 10_000) return setErr("El monto mínimo es $100 COP.");
    if (amountMinor > maxMinor) return setErr("El monto supera el saldo disponible de esta cuenta.");
    setBusy(true);
    try {
      setOtp(await empresasApi.sendBrebOtp());
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function confirmSend(e: FormEvent) {
    e.preventDefault();
    if (!target || !otp) return;
    setErr(null);
    const amountMinor = Math.round(Number(amountCop.replace(/\D/g, "")) * 100);
    setBusy(true);
    try {
      await empresasApi.sendBreb({
        targetKey: target.key,
        targetId: target.targetId,
        holderName: target.holderName,
        amountMinor,
        description: description.trim() || `Envío desde ${account.label}`,
        sourceAccountId: account.id,
        otpId: otp.otpId,
        code,
      });
      await onSent();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.modalOverlay} onClick={onClose} role="dialog" aria-modal="true" aria-label={`Enviar saldo desde ${account.label}`}>
      <div className={s.modalCard} onClick={(e) => e.stopPropagation()}>
        <div className={s.spread} style={{ marginBottom: 14 }}>
          <div>
            <div className={s.eyebrow}>Enviar desde cuenta Bre-B</div>
            <h2 style={{ margin: "2px 0 0", fontSize: 18 }}>{account.label}</h2>
          </div>
          <button type="button" className={s.modalClose} onClick={onClose} aria-label="Cerrar">
            ×
          </button>
        </div>

        <div className={s.preview} style={{ marginBottom: 14 }}>
          Saldo disponible en esta cuenta: <strong>{formatCop(maxMinor)}</strong>
        </div>

        {!target ? (
          <form className={s.form} onSubmit={resolve}>
            <label className={s.field}>
              Llave Bre-B destino (celular, correo, cédula o @alias)
              <input required value={query} onChange={(e) => setQuery(e.target.value)} placeholder="3001234567 o @alias" />
            </label>
            {err ? <div className={s.error}>{err}</div> : null}
            <button className={s.btn} disabled={busy}>
              {busy ? "Verificando destino…" : "Verificar llave destino"}
            </button>
          </form>
        ) : !otp ? (
          <form className={s.form} onSubmit={requestOtp}>
            <div className={s.preview}>
              Destino: <strong>{target.holderName}</strong> ({target.bankName}) · {target.key}
            </div>
            <label className={s.field}>
              Monto a enviar (COP)
              <input required inputMode="numeric" value={amountCop} onChange={(e) => setAmountCop(formatCopInput(e.target.value))} placeholder="50.000" />
            </label>
            <label className={s.field}>
              Concepto (opcional)
              <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={`Pago desde ${account.label}`} />
            </label>
            {err ? <div className={s.error}>{err}</div> : null}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className={s.btnGhost} onClick={() => setTarget(null)}>
                Cambiar destino
              </button>
              <button className={s.btn} style={{ flex: 1 }} disabled={busy}>
                {busy ? "Enviando código…" : "Autorizar con código"}
              </button>
            </div>
          </form>
        ) : (
          <form className={s.form} onSubmit={confirmSend}>
            <div className={s.notice}>
              Enviamos un código de 6 dígitos a <strong>{otp.maskedEmail}</strong> para confirmar el envío de <strong>{formatCop(parseCopInputMinor(amountCop))}</strong> a{" "}
              <strong>{target.holderName}</strong>.
            </div>
            <label className={s.field}>
              Código de 6 dígitos
              <input
                required
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="000000"
                style={{ letterSpacing: "0.3em", fontSize: 20, textAlign: "center" }}
              />
            </label>
            {err ? <div className={s.error}>{err}</div> : null}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className={s.btnGhost} onClick={() => setOtp(null)}>
                Volver
              </button>
              <button className={s.btn} style={{ flex: 1 }} disabled={busy || code.length !== 6}>
                {busy ? "Enviando…" : "Confirmar envío"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function SendBrebPanel({
  availableMinor,
  accounts,
  payments,
  onSent,
}: {
  availableMinor: string;
  accounts: BusinessBrebAccount[];
  payments: Payment[];
  onSent: () => Promise<void>;
}) {
  const [sourceId, setSourceId] = useState<string>("principal");
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<BrebTarget | null>(null);
  const [amountCop, setAmountCop] = useState("");
  const [description, setDescription] = useState("");
  const [otp, setOtp] = useState<CodeChallenge | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);

  const subTotal = accounts.reduce((sum, a) => sum + Number(a.balanceMinor || 0), 0);
  const principalBal = Math.max(0, Number(availableMinor || 0) - subTotal);
  const sourceOptions = [
    { id: "principal", label: "Cuenta Principal", balanceMinor: principalBal },
    ...accounts
      .filter((a) => a.state !== "disabled")
      .map((a) => ({ id: a.id, label: a.label, balanceMinor: Number(a.balanceMinor || 0) })),
  ];
  const selectedSource = sourceOptions.find((o) => o.id === sourceId) ?? sourceOptions[0]!;
  const maxMinor = sourceId === "principal" ? Number(availableMinor || 0) : selectedSource.balanceMinor;

  const outgoing = payments.filter((p) => p.direction === "out" && p.type === "transfer");
  const totalOut = outgoing.reduce((sum, p) => sum + Number(p.amountMinor || 0), 0);
  const step = !target ? 1 : !otp ? 2 : 3;

  async function resolve(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setDoneMsg(null);
    setBusy(true);
    try {
      const r = await empresasApi.resolveBreb(query.trim());
      setTarget(r);
      setOtp(null);
      setCode("");
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function requestOtp(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const amountMinor = Math.round(Number(amountCop.replace(/\D/g, "")) * 100);
    if (!amountMinor || amountMinor < 10_000) return setErr("Monto mínimo: $100 COP.");
    if (amountMinor > maxMinor) return setErr("El monto supera el saldo disponible de la cuenta seleccionada.");
    setBusy(true);
    try {
      setOtp(await empresasApi.sendBrebOtp());
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function confirmSend(e: FormEvent) {
    e.preventDefault();
    if (!target || !otp) return;
    setErr(null);
    const amountMinor = Math.round(Number(amountCop.replace(/\D/g, "")) * 100);
    setBusy(true);
    try {
      await empresasApi.sendBreb({
        targetKey: target.key,
        targetId: target.targetId,
        holderName: target.holderName,
        amountMinor,
        description: description.trim() || undefined,
        sourceAccountId: sourceId === "principal" ? null : sourceId,
        otpId: otp.otpId,
        code,
      });
      setDoneMsg(`Envío de ${formatCop(amountMinor)} a ${target.holderName} iniciado correctamente.`);
      setTarget(null);
      setOtp(null);
      setCode("");
      setQuery("");
      setAmountCop("");
      setDescription("");
      await onSent();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={s.kpiRow} style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))", marginBottom: 18 }}>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Saldo disponible para enviar</div>
          <div className={s.kpiVal} style={{ color: "#2b3bff" }}>{formatCop(availableMinor)}</div>
          <div className={s.kpiSub}>Disponible 24/7 por red Bre-B</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Total enviado reciente</div>
          <div className={s.kpiVal}>{formatCop(totalOut)}</div>
          <div className={s.kpiSub}>Transferencias salientes COP</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Envíos realizados</div>
          <div className={s.kpiVal}>{outgoing.length}</div>
          <div className={s.kpiSub}>A cualquier banco o billetera en Colombia</div>
        </div>
      </div>

      <div className={s.grid}>
        <section className={s.card}>
          <div className={s.spread} style={{ marginBottom: 14 }}>
            <div>
              <h2>Nuevo envío por Bre-B</h2>
              <div className={s.muted}>Verifica al titular antes de confirmar con código al correo</div>
            </div>
            <span className={`${s.pill} ${s.pillInfo}`}>Paso {step} de 3</span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginBottom: 18 }}>
            {[
              { n: 1, label: "1. Destino" },
              { n: 2, label: "2. Monto" },
              { n: 3, label: "3. Confirmar" },
            ].map((it) => (
              <div
                key={it.n}
                style={{
                  padding: "8px 10px",
                  borderRadius: 10,
                  textAlign: "center",
                  fontSize: 12.5,
                  fontWeight: 700,
                  background: step === it.n ? "#eef1ff" : step > it.n ? "#e8f8ee" : "#f6f8fc",
                  color: step === it.n ? "#2b3bff" : step > it.n ? "#0f7a3d" : "#64748b",
                  border: `1px solid ${step === it.n ? "#cbd5ff" : step > it.n ? "#b7ebc9" : "#e5e8f0"}`,
                }}
              >
                {it.label}
              </div>
            ))}
          </div>

          {doneMsg ? (
            <div className={s.notice} style={{ marginBottom: 14 }}>
              {doneMsg}
            </div>
          ) : null}

          {!target ? (
            <form className={s.form} onSubmit={resolve}>
              {sourceOptions.length > 1 ? (
                <label className={s.field}>
                  Cuenta de origen
                  <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
                    {sourceOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label} — Disponible: {formatCop(o.id === "principal" ? Number(availableMinor || 0) : o.balanceMinor)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className={s.field}>
                Llave Bre-B destino (celular, correo, @llave o NIT)
                <input required value={query} onChange={(e) => setQuery(e.target.value)} placeholder="@ejemplo o 3001234567" />
              </label>
              {err ? <div className={s.error}>{err}</div> : null}
              <button className={s.btn} disabled={busy}>
                {busy ? "Consultando titular…" : "Consultar llave destino"}
              </button>
            </form>
          ) : !otp ? (
            <form className={s.form} onSubmit={requestOtp}>
              <div className={s.preview}>
                <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 2 }}>DESTINATARIO VERIFICADO</div>
                <strong style={{ fontSize: 15 }}>{target.holderName}</strong>
                <div className={s.muted} style={{ marginTop: 2 }}>
                  {target.key} · {target.bankName}
                </div>
              </div>
              <label className={s.field}>
                <span className={s.spread}>
                  <span>Monto en COP</span>
                  {maxMinor >= 10_000 ? (
                    <button
                      type="button"
                      style={{ border: 0, background: "transparent", color: "#2b3bff", fontWeight: 700, fontSize: 12, cursor: "pointer", padding: 0 }}
                      onClick={() => setAmountCop(formatCopInput(String(Math.floor(maxMinor / 100))))}
                    >
                      Usar todo ({formatCop(maxMinor)})
                    </button>
                  ) : null}
                </span>
                <input required inputMode="numeric" value={amountCop} onChange={(e) => setAmountCop(formatCopInput(e.target.value))} placeholder="50.000" />
              </label>
              <label className={s.field}>
                Concepto (opcional)
                <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Pago proveedor / nómina" />
              </label>
              {err ? <div className={s.error}>{err}</div> : null}
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className={s.btnGhost} onClick={() => setTarget(null)}>
                  Cambiar destino
                </button>
                <button className={s.btn} style={{ flex: 1 }} disabled={busy}>
                  {busy ? "Enviando código…" : "Solicitar código al correo"}
                </button>
              </div>
            </form>
          ) : (
            <form className={s.form} onSubmit={confirmSend}>
              <div className={s.notice}>
                Enviando <strong>{formatCop(Number(amountCop.replace(/\D/g, "")) * 100)}</strong> a <strong>{target.holderName}</strong> ({target.key}).
                <div className={s.muted}>Ingresa el código de 6 dígitos enviado a {otp.maskedEmail}.</div>
              </div>
              <label className={s.field}>
                Código de autorización
                <input
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric"
                  placeholder="000000"
                  style={{ letterSpacing: "0.3em", fontSize: 20, textAlign: "center" }}
                />
              </label>
              {err ? <div className={s.error}>{err}</div> : null}
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className={s.btnGhost} onClick={() => setOtp(null)}>
                  Volver
                </button>
                <button className={s.btn} style={{ flex: 1 }} disabled={busy || code.length !== 6}>
                  {busy ? "Enviando…" : "Confirmar y enviar"}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className={s.card}>
          <div className={s.spread} style={{ marginBottom: 12 }}>
            <div>
              <h2>Envíos Bre-B recientes ({outgoing.length})</h2>
              <div className={s.muted}>Historial de transferencias salientes desde tu empresa</div>
            </div>
          </div>
          {outgoing.length === 0 ? (
            <div style={{ display: "grid", gap: 14, padding: "18px 4px" }}>
              <div className={s.muted} style={{ textAlign: "center", padding: "12px 0" }}>
                Aún no has realizado envíos por Bre-B.
              </div>
              <div style={{ borderTop: "1px solid #e5e8f0", paddingTop: 14, display: "grid", gap: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: "#0b1220" }}>Cómo funcionan los envíos empresariales</div>
                <div className={s.muted} style={{ fontSize: 13, lineHeight: 1.55 }}>
                  • <strong>Transferencias inmediatas 24/7</strong> a cualquier banco o billetera en Colombia (Bancolombia, Nequi, Davivienda, Nu, Daviplata y más).
                  <br />• <strong>Validación del titular</strong> antes de debitar tu saldo.
                  <br />• <strong>Autorización segura</strong> con código de 6 dígitos al correo corporativo en cada envío.
                </div>
              </div>
            </div>
          ) : (
            <table className={s.table}>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Destinatario</th>
                  <th className={s.right}>Valor</th>
                </tr>
              </thead>
              <tbody>
                {outgoing.map((p) => (
                  <tr key={p.id}>
                    <td className={s.muted}>{new Date(p.createdAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}</td>
                    <td>
                      <strong style={{ fontSize: 13.5 }}>{p.payerName}</strong>
                      {p.subtitle ? <div className={s.muted} style={{ fontSize: 12 }}>{p.subtitle}</div> : null}
                    </td>
                    <td className={s.right} style={{ color: "#be123c", fontWeight: 700 }}>
                      −{formatCop(p.amountMinor)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}

const DEVICE_STATUS_LABEL: Record<BusinessDevice["status"], { t: string; c: string }> = {
  online: { t: "En línea", c: s.pillOk },
  offline: { t: "Desconectado", c: s.pillWarn },
  pending_link: { t: "Esperando conexión", c: s.pillInfo },
  blocked: { t: "Bloqueado", c: s.pillBad },
};

function DevicesPanel({
  devices,
  accounts,
  canManage,
  onChanged,
}: {
  devices: BusinessDevice[];
  accounts: BusinessBrebAccount[];
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const [serialNumber, setSerialNumber] = useState("");
  const [label, setLabel] = useState("");
  const [model, setModel] = useState("Neo Box V26 (4G/WiFi)");
  const [linkedAccountId, setLinkedAccountId] = useState("principal");
  const [displayMode, setDisplayMode] = useState<"dynamic_qr" | "static_qr">("dynamic_qr");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [freshToken, setFreshToken] = useState<{ serial: string; token: string } | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [chargeDev, setChargeDev] = useState<BusinessDevice | null>(null);
  const [chargeCop, setChargeCop] = useState("");
  const [chargeNote, setChargeNote] = useState("");

  const activeSubAccounts = accounts.filter((a) => a.state !== "disabled");
  const onlineCount = devices.filter((d) => d.status === "online").length;
  const voiceOnCount = devices.filter((d) => d.voiceEnabled && d.status !== "blocked").length;

  async function link(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setNotice(null);
    setBusy(true);
    try {
      const created = await empresasApi.linkDevice({
        serialNumber: serialNumber.trim(),
        label: label.trim(),
        model: model.trim() || undefined,
        linkedAccountId,
        displayMode,
      });
      if (created.deviceToken) {
        setFreshToken({ serial: created.serialNumber, token: created.deviceToken });
      }
      setSerialNumber("");
      setLabel("");
      setNotice(`Dispositivo ${created.serialNumber} vinculado correctamente.`);
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function changeAccount(dev: BusinessDevice, nextAccountId: string) {
    setActionId(dev.id);
    setErr(null);
    try {
      await empresasApi.updateDevice(dev.id, { linkedAccountId: nextAccountId });
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  async function toggleVoice(dev: BusinessDevice) {
    setActionId(dev.id);
    setErr(null);
    try {
      await empresasApi.updateDevice(dev.id, { voiceEnabled: !dev.voiceEnabled });
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  async function testVoice(dev: BusinessDevice) {
    setActionId(dev.id);
    setErr(null);
    setNotice(null);
    try {
      await empresasApi.testDeviceVoice(dev.id);
      setNotice(`Prueba de voz enviada a ${dev.label} (${dev.serialNumber}).`);
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  async function unlink(dev: BusinessDevice) {
    setActionId(dev.id);
    setErr(null);
    setNotice(null);
    try {
      await empresasApi.unlinkDevice(dev.id);
      setNotice(`Dispositivo ${dev.serialNumber} desvinculado.`);
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  async function sendCharge(e: FormEvent) {
    e.preventDefault();
    if (!chargeDev) return;
    const amountMinor = parseCopInputMinor(chargeCop);
    if (!amountMinor || amountMinor < 10_000) return setErr("El monto mínimo de cobro en pantalla es $100 COP.");
    setActionId(chargeDev.id);
    setErr(null);
    try {
      await empresasApi.chargeDevice(chargeDev.id, {
        amountMinor,
        expirationSeconds: 900,
        note: chargeNote.trim() || undefined,
      });
      setNotice(`Cobro de ${formatCop(amountMinor)} enviado a la pantalla de ${chargeDev.label}.`);
      setChargeDev(null);
      setChargeCop("");
      setChargeNote("");
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  return (
    <>
      <div className={s.kpiRow} style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))", marginBottom: 18 }}>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Dispositivos vinculados</div>
          <div className={s.kpiVal} style={{ color: "#2b3bff" }}>{devices.length}</div>
          <div className={s.kpiSub}>Neo Box / Parlantes de cobro Bre-B</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>En línea ahora</div>
          <div className={s.kpiVal}>{onlineCount}</div>
          <div className={s.kpiSub}>Conectados por WiFi o 4G</div>
        </div>
        <div className={s.kpiCard}>
          <div className={s.kpiLabel}>Confirmación por voz</div>
          <div className={s.kpiVal}>{voiceOnCount}</div>
          <div className={s.kpiSub}>Anuncian cada pago Bre-B al instante</div>
        </div>
      </div>

      {freshToken ? (
        <div className={s.notice} style={{ marginBottom: 18, display: "grid", gap: 6 }}>
          <div className={s.spread}>
            <strong>Credencial de conexión para {freshToken.serial} (guárdala una sola vez)</strong>
            <button type="button" className={s.btnGhost} style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => setFreshToken(null)}>
              Cerrar
            </button>
          </div>
          <div style={{ fontSize: 12.5 }}>
            Endpoint hardware/MQTT: <code>POST https://api.neolatam.com/v1/devices/{freshToken.serial}/poll</code> · Header <code>X-Device-Token</code>:{" "}
            <code>{freshToken.token}</code>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className={s.notice} style={{ marginBottom: 18 }}>
          {notice}
        </div>
      ) : null}

      <div className={s.grid}>
        <section className={s.card}>
          <h2>Vincular dispositivo</h2>
          <p className={s.muted} style={{ marginBottom: 14 }}>
            Conecta un parlante de cobro <strong>Neo Box (4G/WiFi)</strong> ingresando su número de serie para mostrar cobros en pantalla y anunciar por voz cada pago Bre-B recibido.
          </p>
          {!canManage ? (
            <div className={s.notice}>Tu empresa debe estar activa para vincular dispositivos.</div>
          ) : (
            <form className={s.form} onSubmit={link}>
              <label className={s.field}>
                Número de serie (SN) del dispositivo
                <input required value={serialNumber} onChange={(e) => setSerialNumber(e.target.value.toUpperCase())} placeholder="Ej. JT26-001234" />
              </label>
              <label className={s.field}>
                Nombre de la caja o punto de venta
                <input required value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ej. Caja 1 · Sede Norte" />
              </label>
              <label className={s.field}>
                Cuenta Bre-B donde recibe los pagos
                <select value={linkedAccountId} onChange={(e) => setLinkedAccountId(e.target.value)}>
                  <option value="principal">Cuenta Principal</option>
                  {activeSubAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} {a.key ? `(${a.key})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className={s.row2}>
                <label className={s.field}>
                  Modelo
                  <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Neo Box V26 (4G/WiFi)" />
                </label>
                <label className={s.field}>
                  Modo de pantalla
                  <select value={displayMode} onChange={(e) => setDisplayMode(e.target.value as "dynamic_qr" | "static_qr")}>
                    <option value="dynamic_qr">Cobro dinámico + voz</option>
                    <option value="static_qr">Código fijo + voz</option>
                  </select>
                </label>
              </div>
              {err ? <div className={s.error}>{err}</div> : null}
              <button className={s.btn} disabled={busy}>
                {busy ? "Vinculando…" : "Vincular dispositivo"}
              </button>
            </form>
          )}
        </section>

        <section className={s.card}>
          <div className={s.spread} style={{ marginBottom: 12 }}>
            <div>
              <h2>Mis dispositivos ({devices.length})</h2>
              <div className={s.muted}>Terminales físicos vinculados a tu empresa</div>
            </div>
          </div>
          {devices.length === 0 ? (
            <div style={{ padding: "28px 12px", textAlign: "center" }} className={s.muted}>
              Aún no tienes dispositivos vinculados. Ingresa el número de serie de tu primer <strong>Neo Box</strong> a la izquierda para conectarlo a una cuenta Bre-B.
            </div>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {devices.map((dev) => {
                const st = DEVICE_STATUS_LABEL[dev.status] ?? { t: dev.status, c: s.pill };
                const isBlocked = dev.status === "blocked";
                return (
                  <div
                    key={dev.id}
                    style={{
                      border: "1px solid #e5e8f0",
                      borderRadius: 14,
                      padding: 16,
                      background: isBlocked ? "#fff8f8" : "#fff",
                      display: "grid",
                      gap: 12,
                    }}
                  >
                    <div className={s.spread}>
                      <div>
                        <strong style={{ fontSize: 15 }}>{dev.label}</strong>
                        <div className={s.muted} style={{ fontSize: 12, marginTop: 2 }}>
                          {dev.model} · SN: <strong style={{ color: "#0b1220" }}>{dev.serialNumber}</strong>
                        </div>
                      </div>
                      <span className={`${s.pill} ${st.c}`}>{st.t}</span>
                    </div>

                    <div style={{ display: "grid", gap: 8, padding: "10px 12px", borderRadius: 10, background: "#f8faff", border: "1px solid #e2e8ff" }}>
                      <div className={s.spread} style={{ gap: 10 }}>
                        <div style={{ fontSize: 12.5 }}>
                          <span className={s.muted}>Cuenta Bre-B:</span>{" "}
                          <strong>{dev.linkedAccountLabel || "Cuenta Principal"}</strong>
                          {dev.linkedAccountKey ? <div className={s.muted} style={{ fontSize: 11.5 }}>{dev.linkedAccountKey}</div> : null}
                        </div>
                        {!isBlocked ? (
                          <select
                            aria-label={`Cuenta Bre-B de ${dev.label}`}
                            value={dev.linkedAccountId ?? "principal"}
                            disabled={actionId === dev.id}
                            onChange={(e) => void changeAccount(dev, e.target.value)}
                            style={{ padding: "6px 10px", borderRadius: 8, border: "1px solid #d5dce8", fontSize: 12.5, background: "#fff" }}
                          >
                            <option value="principal">Cuenta Principal</option>
                            {activeSubAccounts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.label}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                      {dev.lastCommand ? (
                        <div className={s.muted} style={{ fontSize: 12, borderTop: "1px solid #e5e8f0", paddingTop: 8 }}>
                          Último evento: <strong style={{ color: "#0b1220" }}>{dev.lastCommand.message}</strong> ·{" "}
                          {new Date(dev.lastCommand.createdAt).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}
                        </div>
                      ) : null}
                    </div>

                    {!isBlocked ? (
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className={s.btn}
                          style={{ padding: "7px 12px", fontSize: 12.5 }}
                          disabled={actionId === dev.id}
                          onClick={() => {
                            setChargeDev(dev);
                            setChargeCop("");
                            setChargeNote("");
                            setErr(null);
                          }}
                        >
                          Cobrar en pantalla
                        </button>
                        <button
                          type="button"
                          className={s.btnGhost}
                          style={{ padding: "7px 12px", fontSize: 12.5 }}
                          disabled={actionId === dev.id}
                          onClick={() => void testVoice(dev)}
                        >
                          Probar voz
                        </button>
                        <button
                          type="button"
                          className={s.btnGhost}
                          style={{ padding: "7px 12px", fontSize: 12.5 }}
                          disabled={actionId === dev.id}
                          onClick={() => void toggleVoice(dev)}
                        >
                          Voz: {dev.voiceEnabled ? "Activa" : "Silenciada"}
                        </button>
                        <button
                          type="button"
                          className={s.btnGhost}
                          style={{ padding: "7px 12px", fontSize: 12.5, color: "#be123c" }}
                          disabled={actionId === dev.id}
                          onClick={() => void unlink(dev)}
                        >
                          Desvincular
                        </button>
                      </div>
                    ) : (
                      <div className={s.error} style={{ fontSize: 12.5 }}>
                        Bloqueado por administración{dev.blockReason ? `: ${dev.blockReason}` : "."}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {chargeDev ? (
        <div className={s.modalOverlay} onClick={() => setChargeDev(null)} role="dialog" aria-modal="true" aria-label={`Cobrar en ${chargeDev.label}`}>
          <div className={s.modalCard} onClick={(e) => e.stopPropagation()}>
            <div className={s.spread} style={{ marginBottom: 14 }}>
              <div>
                <div className={s.eyebrow}>Enviar cobro a pantalla</div>
                <h2 style={{ margin: "2px 0 0", fontSize: 18 }}>{chargeDev.label}</h2>
              </div>
              <button type="button" className={s.modalClose} onClick={() => setChargeDev(null)} aria-label="Cerrar">
                ×
              </button>
            </div>
            <form className={s.form} onSubmit={sendCharge}>
              <div className={s.preview}>
                Los fondos entran a <strong>{chargeDev.linkedAccountLabel || "Cuenta Principal"}</strong> y el parlante anunciará el pago al instante.
              </div>
              <label className={s.field}>
                Valor a cobrar (COP)
                <input required inputMode="numeric" value={chargeCop} onChange={(e) => setChargeCop(formatCopInput(e.target.value))} placeholder="50.000" />
              </label>
              <label className={s.field}>
                Referencia / factura (opcional)
                <input value={chargeNote} onChange={(e) => setChargeNote(e.target.value)} placeholder="Mesa 4 / Factura #108" />
              </label>
              {err ? <div className={s.error}>{err}</div> : null}
              <div style={{ display: "flex", gap: 8 }}>
                <button type="button" className={s.btnGhost} onClick={() => setChargeDev(null)}>
                  Cancelar
                </button>
                <button className={s.btn} style={{ flex: 1 }} disabled={actionId === chargeDev.id}>
                  {actionId === chargeDev.id ? "Enviando…" : "Mostrar cobro en dispositivo"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}

function CardsPanel({
  availableMinor,
  cards,
  onChanged,
}: {
  availableMinor: string;
  cards: BusinessCard[];
  onChanged: () => Promise<void>;
}) {
  const [recipientName, setRecipientName] = useState("");
  const [label, setLabel] = useState("");
  const [amountCop, setAmountCop] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [fundAmount, setFundAmount] = useState<Record<string, string>>({});

  async function issue(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    const amountMinor = Math.round(Number(amountCop.replace(/\D/g, "")) * 100);
    if (!amountMinor || amountMinor < 100_000) return setErr("El saldo inicial mínimo es $1.000 COP.");
    if (amountMinor > Number(availableMinor)) return setErr("El monto supera tu saldo disponible.");
    setBusy(true);
    try {
      await empresasApi.issueCard({
        recipientName: recipientName.trim(),
        label: label.trim() || undefined,
        amountMinor,
      });
      setRecipientName("");
      setLabel("");
      setAmountCop("");
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  async function fund(cardId: string) {
    setErr(null);
    const raw = fundAmount[cardId] ?? "";
    const amountMinor = Math.round(Number(raw.replace(/\D/g, "")) * 100);
    if (!amountMinor || amountMinor < 100_000) return setErr("Monto mínimo de recarga: $1.000 COP.");
    setActionId(cardId);
    try {
      await empresasApi.fundCard(cardId, amountMinor);
      setFundAmount((p) => ({ ...p, [cardId]: "" }));
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  async function changeState(cardId: string, state: "active" | "frozen" | "canceled") {
    setErr(null);
    setActionId(cardId);
    try {
      await empresasApi.setCardState(cardId, state);
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  async function openLook(cardId: string) {
    setErr(null);
    setActionId(cardId);
    try {
      const r = await empresasApi.cardLookUrl(cardId);
      window.open(r.url, "_blank", "noopener,noreferrer");
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setActionId(null);
    }
  }

  return (
    <div className={s.grid}>
      <section className={s.card}>
        <h2>Generar tarjeta de colaborador</h2>
        <p className={s.muted} style={{ marginBottom: 14 }}>
          Asigna saldo desde tus fondos principales (<strong style={{ color: "#0f172a" }}>{formatCop(availableMinor)}</strong>) a una tarjeta virtual para un colaborador o cliente.
        </p>
        <form className={s.form} onSubmit={issue}>
          <label className={s.field}>
            Nombre del colaborador o beneficiario
            <input required value={recipientName} onChange={(e) => setRecipientName(e.target.value)} placeholder="Sofía Pérez" />
          </label>
          <label className={s.field}>
            Etiqueta (opcional)
            <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Viáticos · Compras · Equipo" maxLength={30} />
          </label>
          <label className={s.field}>
            Saldo a asignar (COP)
            <input required inputMode="numeric" value={amountCop} onChange={(e) => setAmountCop(formatCopInput(e.target.value))} placeholder="100.000" />
          </label>
          {err ? <div className={s.error}>{err}</div> : null}
          <button className={s.btn} disabled={busy}>
            {busy ? "Generando tarjeta…" : "Generar tarjeta y asignar saldo"}
          </button>
        </form>
      </section>

      <section className={s.card}>
        <h2>Tarjetas de colaboradores ({cards.length})</h2>
        {cards.length === 0 ? (
          <div style={{ padding: "32px 12px", textAlign: "center" }} className={s.muted}>
            Aún no has generado tarjetas virtuales. Crea la primera a la izquierda asignándole un saldo.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 16, marginTop: 14 }}>
            {cards.map((c) => {
              const isCanceled = c.status === "canceled";
              const isFrozen = c.status === "frozen";
              return (
                <div key={c.id} style={{ display: "grid", gap: 10 }}>
                  <div className={s.vcardVisual} style={{ opacity: isCanceled ? 0.55 : 1 }}>
                    <div className={s.vcardTop}>
                      <span>neo empresas · {c.label}</span>
                      <span className={`${s.pill} ${isCanceled ? s.pillBad : isFrozen ? s.pillWarn : s.pillOk}`}>
                        {isCanceled ? "Cancelada" : isFrozen ? "Congelada" : "Activa"}
                      </span>
                    </div>
                    <div className={s.vcardNum}>•••• •••• •••• {c.lastFour}</div>
                    <div className={s.vcardBot}>
                      <div>
                        <div style={{ fontSize: 11, opacity: 0.7 }}>COLABORADOR</div>
                        <div style={{ fontWeight: 700, fontSize: 14 }}>{c.recipientName}</div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <div style={{ fontSize: 11, opacity: 0.7 }}>SALDO ASIGNADO</div>
                        <div className={s.vcardBal}>{formatCop(c.allocatedMinor)}</div>
                      </div>
                    </div>
                  </div>
                  {!isCanceled ? (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                      <input
                        inputMode="numeric"
                        placeholder="Recargar COP"
                        value={fundAmount[c.id] ?? ""}
                        onChange={(e) => setFundAmount((p) => ({ ...p, [c.id]: formatCopInput(e.target.value) }))}
                        style={{ padding: "8px 10px", borderRadius: 10, border: "1px solid #d8deea", width: 130, fontSize: 13 }}
                      />
                      <button type="button" className={s.btnGhost} disabled={actionId === c.id} onClick={() => void fund(c.id)}>
                        + Recargar
                      </button>
                      <button type="button" className={s.btnGhost} disabled={actionId === c.id} onClick={() => void openLook(c.id)}>
                        Ver datos
                      </button>
                      <button type="button" className={s.btnGhost} disabled={actionId === c.id} onClick={() => void changeState(c.id, isFrozen ? "active" : "frozen")}>
                        {isFrozen ? "Reactivar" : "Congelar"}
                      </button>
                      <button
                        type="button"
                        className={s.btnGhost}
                        style={{ color: "#be123c" }}
                        disabled={actionId === c.id}
                        onClick={() => void changeState(c.id, "canceled")}
                      >
                        Cancelar y devolver
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function KeyModal({
  k,
  qrs,
  canCreate,
  legalName,
  nit,
  onClose,
  onChanged,
}: {
  k: Overview["key"];
  qrs: BusinessQr[];
  canCreate: boolean;
  legalName: string;
  nit: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [qrImg, setQrImg] = useState<string | null>(() => {
    const existing = qrs.find((q) => q.usageMode === "multiple_use" && q.imageDataUrl) ?? qrs.find((q) => q.imageDataUrl);
    return existing?.imageDataUrl ?? null;
  });
  const [loadingQr, setLoadingQr] = useState(false);

  useEffect(() => {
    const existing = qrs.find((q) => q.usageMode === "multiple_use" && q.imageDataUrl) ?? qrs.find((q) => q.imageDataUrl);
    if (existing?.imageDataUrl) {
      const t = setTimeout(() => setQrImg(existing.imageDataUrl), 0);
      return () => clearTimeout(t);
    }
    if (!k?.key) return;
    let active = true;
    const t = setTimeout(() => {
      setLoadingQr(true);
      empresasApi
        .createQr({ usageMode: "multiple_use", label: "Llave principal" })
        .then((created) => {
          if (active && created.imageDataUrl) setQrImg(created.imageDataUrl);
          void onChanged();
        })
        .catch(() => undefined)
        .finally(() => {
          if (active) setLoadingQr(false);
        });
    }, 0);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [k?.key, qrs, onChanged]);

  async function doDelete() {
    setErr(null);
    setBusy(true);
    try {
      await empresasApi.deleteKey();
      setConfirmDelete(false);
      setQrImg(null);
      await onChanged();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.modalOverlay} onClick={onClose} role="dialog" aria-modal="true" aria-label="Llave principal Bre-B">
      <div className={s.modalCard} onClick={(e) => e.stopPropagation()}>
        <div className={s.spread} style={{ marginBottom: 14 }}>
          <div>
            <div className={s.eyebrow}>Recibir fondos principales</div>
            <h2 style={{ margin: "2px 0 0", fontSize: 19 }}>Tu llave Bre-B</h2>
          </div>
          <button type="button" className={s.modalClose} onClick={onClose} aria-label="Cerrar">
            ×
          </button>
        </div>

        {!k ? (
          canCreate ? (
            <CreateKey legalName={legalName} nit={nit} onCreated={onChanged} />
          ) : (
            <p className={s.muted}>El recaudo Bre-B se habilitará cuando tu cuenta esté activa.</p>
          )
        ) : !k.key ? (
          <div style={{ textAlign: "center", padding: "24px 8px" }}>
            <div className={s.keyValue}>Creando tu llave…</div>
            <div className={s.muted}>Suele tardar unos segundos. Esta ventana se actualiza sola.</div>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 16 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
              {qrImg ? (
                <>
                  <div className={s.qrImgWrap}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={qrImg} alt="QR llave principal Bre-B" style={{ width: 210, height: 210, display: "block" }} />
                  </div>
                  <a href={qrImg} download={`neo-llave-${k.key}.png`} className={s.btnGhost} style={{ textDecoration: "none", fontSize: 13 }}>
                    Descargar QR (PNG)
                  </a>
                </>
              ) : (
                <div className={s.muted} style={{ padding: "28px 0" }}>
                  {loadingQr ? "Generando QR oficial Bre-B…" : "QR disponible en unos segundos."}
                </div>
              )}
            </div>

            <div className={s.keyBox} style={{ marginTop: 0, textAlign: "center" }}>
              <div className={s.muted} style={{ fontSize: 11.5, letterSpacing: "0.06em" }}>
                LLAVE PRINCIPAL FIJA
              </div>
              <div className={s.keyValue} style={{ fontSize: 19, margin: "6px 0 12px" }}>
                {k.key}
              </div>
              <button
                type="button"
                className={s.btn}
                style={{ width: "100%" }}
                onClick={async () => {
                  await navigator.clipboard.writeText(k.key!);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                }}
              >
                {copied ? "¡Llave copiada!" : "Copiar llave"}
              </button>
            </div>

            {err ? <div className={s.error}>{err}</div> : null}

            <div style={{ borderTop: "1px solid #e5e8f0", paddingTop: 14, textAlign: "center" }}>
              {!confirmDelete ? (
                <button
                  type="button"
                  className={s.btnGhost}
                  style={{ color: "#be123c", width: "100%" }}
                  onClick={() => setConfirmDelete(true)}
                >
                  Eliminar llave
                </button>
              ) : (
                <div className={s.error} style={{ display: "grid", gap: 10, textAlign: "left" }}>
                  <span>¿Seguro que quieres eliminar esta llave? Dejará de recibir pagos y podrás generar una nueva.</span>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button type="button" className={s.btn} style={{ background: "#be123c", flex: 1 }} disabled={busy} onClick={() => void doDelete()}>
                      {busy ? "Eliminando…" : "Sí, eliminar"}
                    </button>
                    <button type="button" className={s.btnGhost} style={{ flex: 1 }} onClick={() => setConfirmDelete(false)}>
                      Cancelar
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CreateKey({ legalName, nit, onCreated }: { legalName: string; nit: string; onCreated: () => Promise<void> }) {
  const [kind, setKind] = useState<KeyKind>("name");
  const [value, setValue] = useState(legalName.replace(/\b(S\.?A\.?S\.?|LTDA\.?|S\.?A\.?)\b/gi, "").trim());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const p = previewSuffix(kind, value);

  const pick = (k: KeyKind) => {
    setKind(k);
    setValue(k === "document" ? nit : k === "number" ? "" : legalName.replace(/\b(S\.?A\.?S\.?|LTDA\.?|S\.?A\.?)\b/gi, "").trim());
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!p.ok) return;
    setErr(null);
    setBusy(true);
    try {
      await empresasApi.createKey(kind, value);
      await onCreated();
    } catch (ex) {
      setErr(msg(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={s.form} onSubmit={submit}>
      <div>
        <h2>Crea tu llave Bre-B principal</h2>
        <div className={s.muted}>Elige con qué quieres que la reconozcan tus clientes.</div>
      </div>
      <div className={s.kinds}>
        {(
          [
            ["name", "Nombre"],
            ["document", "NIT / cédula"],
            ["number", "Número"],
          ] as const
        ).map(([k, label]) => (
          <button type="button" key={k} className={`${s.kind} ${kind === k ? s.kindOn : ""}`} onClick={() => pick(k)}>
            {label}
          </button>
        ))}
      </div>
      <label className={s.field}>
        {kind === "name" ? "Nombre o marca" : kind === "document" ? "NIT o cédula" : "Número (por ejemplo tu celular)"}
        <input value={value} onChange={(e) => setValue(e.target.value)} inputMode={kind === "name" ? "text" : "numeric"} required />
      </label>
      <div className={s.preview}>
        {p.ok ? (
          <>
            Tu llave será: <strong>@XT••••••••{p.value}</strong>
          </>
        ) : (
          <span style={{ color: "#be123c" }}>{p.error}</span>
        )}
      </div>
      <div className={s.muted}>
        Bre-B asigna 8 caracteres aleatorios antes de tu texto para que la llave sea única. La llave no se puede cambiar después.
      </div>
      {err ? <div className={s.error}>{err}</div> : null}
      <button className={s.btn} disabled={busy || !p.ok}>
        {busy ? "Creando…" : "Crear llave principal"}
      </button>
    </form>
  );
}
