import type { Metadata } from "next";
import Link from "next/link";
import { BrebApiDocsReference } from "@/components/api-docs/BrebApiDocsReference";
import { Isotype } from "@/components/site/Logo";

export const metadata: Metadata = {
  title: "Documentación API Bre-B · Neo Empresas",
  description:
    "Documentación técnica oficial de la API Bre-B de Neo Empresas (XATECH SERVICES S.A.S.): OAuth 2.0, generar QRs y cobros Bre-B, consultar saldos/directorio y dispersar fondos COP.",
  alternates: { canonical: "/docs/api/" },
};

export default function BrebApiDocsPage() {
  return (
    <div style={{ minHeight: "100vh", background: "#f8f9fc", color: "#0f172a", fontFamily: "var(--font-sans)" }}>
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 20,
          background: "rgba(255, 255, 255, 0.94)",
          backdropFilter: "blur(10px)",
          borderBottom: "1px solid #e5e8f0",
          padding: "14px 24px",
        }}
      >
        <div
          style={{
            maxWidth: 1160,
            margin: "0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 14,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Link
              href="/empresas/"
              style={{ display: "inline-flex", alignItems: "center", gap: 10, textDecoration: "none", color: "#0f172a", fontWeight: 800, fontSize: 18 }}
            >
              <Isotype size={24} />
              <span>neo</span>
            </Link>
            <span
              style={{
                fontWeight: 700,
                fontSize: 12,
                color: "#2b3bff",
                background: "#eef1ff",
                borderRadius: 999,
                padding: "3px 10px",
              }}
            >
              API Bre-B Docs · v1.0
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <a
              href="https://api.neolatam.com/v1/external/openapi.json"
              target="_blank"
              rel="noopener noreferrer"
              style={{
                border: "1px solid #d8deea",
                background: "#ffffff",
                color: "#0f172a",
                borderRadius: 10,
                padding: "7px 12px",
                fontSize: 13,
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              OpenAPI 3.0 (.json) ↗
            </a>
            <Link
              href="/empresas/"
              style={{
                border: 0,
                background: "#2b3bff",
                color: "#ffffff",
                borderRadius: 10,
                padding: "8px 14px",
                fontSize: 13,
                fontWeight: 700,
                textDecoration: "none",
              }}
            >
              Ir a Neo Empresas
            </Link>
          </div>
        </div>
      </header>

      <main style={{ maxWidth: 1160, margin: "0 auto", padding: "28px 20px 64px", display: "grid", gap: 18 }}>
        <div
          style={{
            background: "linear-gradient(135deg, #0b1238 0%, #142566 60%, #1c3599 100%)",
            color: "#ffffff",
            borderRadius: 18,
            padding: "28px 28px",
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: "0.08em", textTransform: "uppercase", color: "#93c5fd" }}>
            Neo Empresas · XATECH SERVICES S.A.S. · Colombia
          </div>
          <h1 style={{ margin: "8px 0 8px", fontSize: "clamp(24px, 3vw, 32px)", lineHeight: 1.15, color: "#ffffff" }}>
            API Bre-B para Desarrolladores
          </h1>
          <p style={{ margin: 0, maxWidth: 740, fontSize: 14.5, lineHeight: 1.6, color: "rgba(255,255,255,0.86)" }}>
            Integra tu backend, pasarela o ERP con la red <strong>Bre-B</strong> en Colombia para <strong>generar</strong> QRs y cobros
            dinámicos, <strong>consultar</strong> saldos, movimientos y titularidad en el directorio federado, y <strong>dispersar</strong>{" "}
            fondos COP 24/7 con OAuth 2.0, idempotencia y webhooks HMAC-SHA256.
          </p>
        </div>

        <BrebApiDocsReference standalone />

        <footer style={{ textAlign: "center", fontSize: 12.5, color: "#64748b", paddingTop: 12 }}>
          Soporte de integración empresarial:{" "}
          <a href="mailto:empresas@neolatam.com" style={{ color: "#2b3bff", fontWeight: 600 }}>
            empresas@neolatam.com
          </a>{" "}
          · Seguridad:{" "}
          <a href="mailto:seguridad@neolatam.com" style={{ color: "#2b3bff", fontWeight: 600 }}>
            seguridad@neolatam.com
          </a>
        </footer>
      </main>
    </div>
  );
}
