"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Isotype } from "@/components/site/Logo";
import type { Permission } from "@/lib/admin/rbac";
import { ROLE_LABEL } from "@/lib/admin/rbac";
import { AdminSessionProvider, useSession, useStreamEvent } from "@/lib/admin/session";
import { getAdminApiBase, setMockMode } from "@/lib/admin/api";
import { cx, css as s, errorMessage, ToastProvider, useToast } from "./ui";

type AdminVertical = "personas" | "empresas" | "recaudadores";
const VERTICAL_KEY = "neo_admin_vertical";

type NavGroup = { group: string; items: { href: string; label: string; perm: Permission; countKey?: "compliance" | "savings" | "loans" }[] };

const PERSONAS_NAV: NavGroup[] = [
  {
    group: "Operación · Personas",
    items: [
      { href: "/admin-portal/", label: "Resumen", perm: "dashboard:read" },
      { href: "/admin-portal/customers/", label: "Clientes (Personas)", perm: "dashboard:read" },
      { href: "/admin-portal/transactions/", label: "Transacciones", perm: "dashboard:read" },
      { href: "/admin-portal/cards/", label: "Tarjetas virtuales", perm: "dashboard:read" },
      { href: "/admin-portal/compliance/", label: "Cumplimiento", perm: "compliance:read", countKey: "compliance" },
    ],
  },
  {
    group: "Finanzas · Personas",
    items: [
      { href: "/admin-portal/treasury/", label: "Tesorería", perm: "treasury:read" },
      { href: "/admin-portal/pix/", label: "Pix (BRL)", perm: "dashboard:read" },
      { href: "/admin-portal/savings/", label: "Bolsillo de Ahorros", perm: "treasury:read", countKey: "savings" },
      { href: "/admin-portal/loans/", label: "Préstamos y Pagarés", perm: "treasury:read", countKey: "loans" },
      { href: "/admin-portal/limits/", label: "Límites", perm: "dashboard:read" },
    ],
  },
  {
    group: "Sistema",
    items: [
      { href: "/admin-portal/providers/", label: "Conexiones", perm: "dashboard:read" },
      { href: "/admin-portal/audit/", label: "Audit log", perm: "audit:read" },
      { href: "/admin-portal/users/", label: "Usuarios admin", perm: "admins:manage" },
    ],
  },
];

const EMPRESAS_NAV: NavGroup[] = [
  {
    group: "Operación · Empresas",
    items: [
      { href: "/admin-portal/empresas/", label: "Empresas y solicitudes", perm: "dashboard:read" },
      { href: "/admin-portal/empresas/?tab=invites", label: "Links de registro", perm: "dashboard:read" },
      { href: "/admin-portal/transactions/", label: "Transacciones", perm: "dashboard:read" },
      { href: "/admin-portal/cards/", label: "Tarjetas virtuales", perm: "dashboard:read" },
      { href: "/admin-portal/compliance/", label: "Cumplimiento", perm: "compliance:read", countKey: "compliance" },
    ],
  },
  {
    group: "Finanzas · Empresas",
    items: [
      { href: "/admin-portal/empresas/finanzas/", label: "Tasa BRL/COP y Tarifas", perm: "treasury:read" },
      { href: "/admin-portal/treasury/", label: "Tesorería", perm: "treasury:read" },
      { href: "/admin-portal/limits/", label: "Límites", perm: "dashboard:read" },
    ],
  },
  {
    group: "Sistema",
    items: [
      { href: "/admin-portal/providers/", label: "Conexiones", perm: "dashboard:read" },
      { href: "/admin-portal/audit/", label: "Audit log", perm: "audit:read" },
      { href: "/admin-portal/users/", label: "Usuarios admin", perm: "admins:manage" },
    ],
  },
];

const RECAUDADORES_NAV: NavGroup[] = [
  {
    group: "Operación · Recaudadores",
    items: [
      { href: "/admin-portal/recaudadores/", label: "Recaudadores", perm: "dashboard:read" },
      { href: "/admin-portal/recaudadores/?tab=cobros", label: "Cobros PIX", perm: "dashboard:read" },
    ],
  },
  {
    group: "Sistema",
    items: [
      { href: "/admin-portal/providers/", label: "Conexiones", perm: "dashboard:read" },
      { href: "/admin-portal/audit/", label: "Audit log", perm: "audit:read" },
      { href: "/admin-portal/users/", label: "Usuarios admin", perm: "admins:manage" },
    ],
  },
];

const LOGIN_PATH = "/admin-portal/login/";

function normalize(p: string | null) {
  if (!p) return "/";
  return p.endsWith("/") ? p : `${p}/`;
}

export function AdminRoot({ children }: { children: React.ReactNode }) {
  return (
    <div className={s.root}>
      <AdminSessionProvider>
        <ToastProvider>
          <Gate>{children}</Gate>
        </ToastProvider>
      </AdminSessionProvider>
    </div>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const { ready, admin } = useSession();
  const pathname = normalize(usePathname());
  const router = useRouter();
  const isLogin = pathname === LOGIN_PATH;
  const [vertical, setVertical] = useState<AdminVertical | null>(null);
  const [verticalReady, setVerticalReady] = useState(false);

  useEffect(() => {
    if (!ready) return;
    if (!admin && !isLogin) router.replace(LOGIN_PATH);
    if (admin && isLogin) router.replace("/admin-portal/");
  }, [ready, admin, isLogin, router]);

  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const saved = sessionStorage.getItem(VERTICAL_KEY);
        if (saved === "personas" || saved === "empresas" || saved === "recaudadores") setVertical(saved);
        else if (pathname.startsWith("/admin-portal/empresas/")) setVertical("empresas");
        else if (pathname.startsWith("/admin-portal/recaudadores/")) setVertical("recaudadores");
      } catch {
        /* ignore */
      }
      setVerticalReady(true);
    }, 0);
    return () => clearTimeout(t);
  }, [pathname]);

  const chooseVertical = useCallback(
    (v: AdminVertical) => {
      try {
        sessionStorage.setItem(VERTICAL_KEY, v);
      } catch {
        /* ignore */
      }
      setVertical(v);
      router.push(v === "empresas" ? "/admin-portal/empresas/" : v === "recaudadores" ? "/admin-portal/recaudadores/" : "/admin-portal/");
    },
    [router],
  );

  if (isLogin) return <>{children}</>;
  if (!ready || !admin || !verticalReady) return <div className={s.loaderPage}>Cargando portal…</div>;
  if (!vertical) return <VerticalPicker adminName={admin.name} onSelect={chooseVertical} />;
  return (
    <Shell pathname={pathname} vertical={vertical} onSwitchVertical={chooseVertical}>
      {children}
    </Shell>
  );
}

function VerticalPicker({ adminName, onSelect }: { adminName: string; onSelect: (v: AdminVertical) => void }) {
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        background: "#f8f9fc",
      }}
    >
      <div style={{ width: "100%", maxWidth: 820 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
          <Isotype size={28} />
          <span style={{ color: "#0f172a", fontWeight: 800, fontSize: 20 }}>neo · Back-office</span>
        </div>
        <h1 style={{ color: "#0f172a", fontSize: 28, margin: "0 0 8px" }}>Hola, {adminName}</h1>
        <p style={{ color: "#475569", margin: "0 0 28px", fontSize: 15 }}>
          ¿A qué módulo deseas ingresar? Puedes cambiar entre Personas, Empresas y Recaudadores en cualquier momento desde el menú lateral.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 18 }}>
          <button
            type="button"
            onClick={() => onSelect("personas")}
            style={{
              textAlign: "left",
              padding: 24,
              borderRadius: 16,
              background: "#ffffff",
              border: "1px solid #e5e8f0",
              boxShadow: "0 8px 24px rgba(15,23,42,0.06)",
              color: "#0f172a",
              cursor: "pointer",
              display: "grid",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#2b3bff" }}>
              App iOS · Retail
            </div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>Personas</div>
            <div style={{ fontSize: 14, lineHeight: 1.5, color: "#475569" }}>
              Usuarios que se registran desde la app con KYC (Sumsub), llaves Bre-B, tarjetas virtuales, Bolsillo de Ahorros, Préstamos,
              envíos Bre-B y Pix.
            </div>
            <div style={{ marginTop: 6, fontWeight: 700, color: "#2b3bff" }}>Entrar a Personas →</div>
          </button>

          <button
            type="button"
            onClick={() => onSelect("empresas")}
            style={{
              textAlign: "left",
              padding: 24,
              borderRadius: 16,
              background: "#ffffff",
              border: "1px solid #fed7aa",
              boxShadow: "0 8px 24px rgba(15,23,42,0.06)",
              color: "#0f172a",
              cursor: "pointer",
              display: "grid",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#ea580c" }}>
              Portal B2B · empresas.neolatam.com
            </div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>Empresas</div>
            <div style={{ fontSize: 14, lineHeight: 1.5, color: "#475569" }}>
              Genera links únicos de registro con verificación y documento por ambos lados, aprueba empresas, controla bloqueos/funciones,
              QRs Bre-B, envíos y tarjetas para clientes.
            </div>
            <div style={{ marginTop: 6, fontWeight: 700, color: "#ea580c" }}>Entrar a Empresas →</div>
          </button>

          <button
            type="button"
            onClick={() => onSelect("recaudadores")}
            style={{
              textAlign: "left",
              padding: 24,
              borderRadius: 16,
              background: "#ffffff",
              border: "1px solid #a7f3d0",
              boxShadow: "0 8px 24px rgba(15,23,42,0.06)",
              color: "#0f172a",
              cursor: "pointer",
              display: "grid",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#0f9d6b" }}>
              App iOS · Cobros PIX
            </div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>Recaudadores</div>
            <div style={{ fontSize: 14, lineHeight: 1.5, color: "#475569" }}>
              Cobradores vinculados a una empresa que generan cobros PIX en Brasil: estado KYC, vínculo, límites, bloqueo y cobros en tiempo real.
            </div>
            <div style={{ marginTop: 6, fontWeight: 700, color: "#0f9d6b" }}>Entrar a Recaudadores →</div>
          </button>
        </div>
      </div>
    </div>
  );
}

function Shell({
  children,
  pathname,
  vertical,
  onSwitchVertical,
}: {
  children: React.ReactNode;
  pathname: string;
  vertical: AdminVertical;
  onSwitchVertical: (v: AdminVertical) => void;
}) {
  const { admin, can, logout, streamStatus, expiresAt, mock, api } = useSession();
  const [open, setOpen] = useState(false);
  const [complianceCount, setComplianceCount] = useState(0);
  const [savings72hCount, setSavings72hCount] = useState(0);
  const [pendingLoansCount, setPendingLoansCount] = useState(0);
  const [pwOpen, setPwOpen] = useState(false);
  const canCompliance = can("compliance:read");
  const canTreasury = can("treasury:read");
  const [now, setNow] = useState(() => Date.now());
  const apiHost = (() => {
    try {
      return new URL(getAdminApiBase()).host;
    } catch {
      return "api.neolatam.com";
    }
  })();

  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(iv);
  }, []);

  const refreshCounts = useCallback(async () => {
    if (!api) return;
    if (canCompliance) {
      try {
        const [b, a] = await Promise.all([api.beneficiaries("pending_review"), api.alerts({ status: "open" })]);
        setComplianceCount(b.items.length + a.items.length);
      } catch {
        /* sin conteo */
      }
    }
    if (canTreasury) {
      try {
        const [savPool, loanPool] = await Promise.all([api.savingsPool(), api.loansPool()]);
        setSavings72hCount(savPool.maturing72hUnfundedCount);
        setPendingLoansCount(loanPool.pendingApplicationsCount);
      } catch {
        /* sin conteo */
      }
    }
  }, [api, canCompliance, canTreasury]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshCounts();
  }, [refreshCounts, pathname]);
  useStreamEvent(["compliance.alert", "beneficiary.review_required", "transaction.created"], () => void refreshCounts());

  const navGroups = vertical === "empresas" ? EMPRESAS_NAV : vertical === "recaudadores" ? RECAUDADORES_NAV : PERSONAS_NAV;
  const current = navGroups
    .flatMap((g) => g.items)
    .filter((i) => {
      const base = i.href.split("?")[0];
      return base === "/admin-portal/" ? pathname === base : pathname.startsWith(base);
    })
    .at(0);
  const minsLeft = expiresAt ? Math.max(0, Math.round((expiresAt - now) / 60_000)) : 0;
  const initials = (admin?.name ?? "?")
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <div className={s.shell}>
      <aside className={cx(s.sidebar, open && s.sidebarOpen)} aria-label="Navegación del portal">
        <div className={s.brand}>
          <Isotype size={24} />
          <span>
            neo
            <small>Back-office · {vertical === "empresas" ? "Empresas" : vertical === "recaudadores" ? "Recaudadores" : "Personas"}</small>
          </span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, margin: "0 12px 14px", padding: 3, borderRadius: 10, background: "#f1f4f9" }}>
          <button
            type="button"
            onClick={() => onSwitchVertical("personas")}
            style={{
              border: 0,
              borderRadius: 7,
              padding: "6px 8px",
              fontSize: 12,
              fontWeight: 700,
              cursor: "pointer",
              background: vertical === "personas" ? "#2b3bff" : "transparent",
              color: vertical === "personas" ? "#fff" : "#475569",
            }}
          >
            Personas
          </button>
          <button
            type="button"
            onClick={() => onSwitchVertical("empresas")}
            style={{
              border: 0,
              borderRadius: 7,
              padding: "6px 8px",
              fontSize: 12,
              fontWeight: 700,
              cursor: "pointer",
              background: vertical === "empresas" ? "#ff6a3d" : "transparent",
              color: vertical === "empresas" ? "#fff" : "#475569",
            }}
          >
            Empresas
          </button>
          <button
            type="button"
            onClick={() => onSwitchVertical("recaudadores")}
            style={{
              border: 0,
              borderRadius: 7,
              padding: "6px 8px",
              fontSize: 12,
              fontWeight: 700,
              cursor: "pointer",
              gridColumn: "1 / -1",
              background: vertical === "recaudadores" ? "#0f9d6b" : "transparent",
              color: vertical === "recaudadores" ? "#fff" : "#475569",
            }}
          >
            Recaudadores
          </button>
        </div>
        {navGroups.map((g) => {
          const items = g.items.filter((i) => can(i.perm));
          if (!items.length) return null;
          return (
            <nav key={g.group} className={s.navGroup} aria-label={g.group}>
              <div className={s.navLabel}>{g.group}</div>
              {items.map((i) => (
                <Link
                  key={i.href}
                  href={i.href}
                  className={cx(s.navItem, current?.href === i.href && s.navItemOn)}
                  onClick={() => setOpen(false)}
                  aria-current={current?.href === i.href ? "page" : undefined}
                >
                  <span>{i.label}</span>
                  {i.countKey === "compliance" && complianceCount > 0 ? <span className={s.navCount}>{complianceCount}</span> : null}
                  {i.countKey === "savings" && savings72hCount > 0 ? <span className={s.navCount}>{savings72hCount}</span> : null}
                  {i.countKey === "loans" && pendingLoansCount > 0 ? <span className={s.navCount}>{pendingLoansCount}</span> : null}
                </Link>
              ))}
            </nav>
          );
        })}
        <div className={s.sideFoot}>
          {mock ? "Modo demo · datos simulados" : `Conectado a ${apiHost}`}
          <br />
          <a href="https://www.neolatam.com" className={s.faint}>
            ← Ir a neolatam.com
          </a>
        </div>
      </aside>

      <div className={s.main}>
        {mock ? (
          <div className={s.mockBanner} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>Modo demo: los datos y eventos son simulados en tu navegador.</span>
            <button
              type="button"
              className={cx(s.btn, s.btnSm)}
              style={{ background: "#2B3BFF", color: "#FFFFFF", fontWeight: 700, border: "none", cursor: "pointer", padding: "4px 12px", borderRadius: 6 }}
              onClick={() => setMockMode(false)}
            >
              Conectar a Backend Real ({apiHost})
            </button>
          </div>
        ) : (
          <div style={{ background: "#ffffff", color: "#475569", padding: "8px 24px", fontSize: 12.5, display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e5e8f0", flexWrap: "wrap", gap: 10 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#16a34a", display: "inline-block" }} />
              <strong style={{ color: "#0f172a" }}>Conectado en vivo:</strong> {apiHost}
            </span>
            <button
              type="button"
              className={cx(s.btn, s.btnSm)}
              style={{ fontSize: 11, padding: "2px 8px", height: 24 }}
              onClick={() => setMockMode(true)}
            >
              Ver en modo demo
            </button>
          </div>
        )}
        <header className={s.topbar}>
          <button type="button" className={cx(s.btn, s.btnGhost, s.menuBtn)} onClick={() => setOpen((o) => !o)} aria-label="Abrir menú">
            ☰
          </button>
          <div className={s.topTitle}>{current?.label ?? "Portal"}</div>
          <span className={s.stream} title="Conexión de eventos en tiempo real (SSE)">
            <span
              className={cx(
                s.dot,
                streamStatus === "open" && s.dotOk,
                streamStatus === "connecting" && s.dotWarn,
                streamStatus === "error" && s.dotBad,
              )}
            />
            {streamStatus === "open" ? "En vivo" : streamStatus === "connecting" ? "Conectando" : streamStatus === "error" ? "Reconectando" : "Sin conexión"}
          </span>
          <span className={cx(s.faint, s.num)} title="La sesión dura 30 minutos, sin renovación automática">
            Sesión {minsLeft} min
          </span>
          <div className={s.user}>
            <span className={s.avatar} aria-hidden>
              {initials}
            </span>
            <span className={s.userMeta}>
              <span>{admin?.name}</span>
              <span>
                {admin ? ROLE_LABEL[admin.role] : ""} · {admin?.email}
              </span>
            </span>
          </div>
          <button type="button" id="admin-password" className={cx(s.btn, s.btnSm, s.btnGhost)} onClick={() => setPwOpen(true)}>
            Contraseña
          </button>
          <button
            type="button"
            id="admin-logout"
            className={cx(s.btn, s.btnSm)}
            onClick={() => {
              try {
                sessionStorage.removeItem(VERTICAL_KEY);
              } catch {
                /* ignore */
              }
              void logout();
            }}
          >
            Salir
          </button>
        </header>
        <div className={s.content}>{children}</div>
      </div>
      <ChangePasswordDialog open={pwOpen} onClose={() => setPwOpen(false)} />
    </div>
  );
}

/** POST /admin/me/password: no requiere `reason` (se audita igual). */
function ChangePasswordDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { api } = useSession();
  const toast = useToast();
  const ref = useRef<HTMLDialogElement>(null);
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  const reset = () => {
    setCur("");
    setNext("");
    setConfirm("");
    setErr(null);
    setBusy(false);
  };

  const valid = cur.length > 0 && next.length >= 12 && next === confirm && next !== cur;

  return (
    <dialog
      ref={ref}
      className={s.dialog}
      aria-labelledby="pw-dialog-title"
      onClose={() => {
        reset();
        onClose();
      }}
    >
      {open ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!api || !valid) return;
            setBusy(true);
            setErr(null);
            try {
              await api.changePassword(cur, next);
              toast("Contraseña actualizada");
              reset();
              onClose();
            } catch (ex) {
              setErr(errorMessage(ex));
              setBusy(false);
            }
          }}
        >
          <div className={s.dialogHead}>
            <h2 id="pw-dialog-title">Cambiar contraseña</h2>
            <p>Mínimo 12 caracteres. Usa un gestor de contraseñas.</p>
          </div>
          <div className={s.dialogBody}>
            <label className={s.field}>
              <span>Contraseña actual</span>
              <input className={s.input} type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} autoFocus />
            </label>
            <label className={s.field}>
              <span>Nueva contraseña</span>
              <input className={s.input} type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
            </label>
            <label className={s.field}>
              <span>Confirmar nueva contraseña</span>
              <input className={s.input} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
            {next && next.length < 12 ? <div className={s.hint}>Faltan {12 - next.length} caracteres.</div> : null}
            {confirm && next !== confirm ? <div className={s.hint}>Las contraseñas no coinciden.</div> : null}
            {err ? <div className={s.error}>{err}</div> : null}
          </div>
          <div className={s.dialogFoot}>
            <button type="button" className={s.btn} onClick={() => ref.current?.close()} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className={cx(s.btn, s.btnPrimary)} disabled={busy || !valid}>
              {busy ? "Guardando…" : "Guardar"}
            </button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}

/** Bloque para páginas a las que el rol no tiene acceso. */
export function RequirePerm({ perm, children }: { perm: Permission; children: React.ReactNode }) {
  const { can } = useSession();
  if (!can(perm))
    return (
      <div className={s.panel}>
        <div className={s.empty}>Tu rol no tiene acceso a esta sección.</div>
      </div>
    );
  return <>{children}</>;
}
