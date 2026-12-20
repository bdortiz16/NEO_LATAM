"use client";

import Link from "next/link";
import { FormEvent, useEffect, useState } from "react";
import { Isotype } from "./Logo";
import s from "./site.module.css";

export const APP_IOS_URL =
  process.env.NEXT_PUBLIC_TESTFLIGHT_URL || "https://testflight.apple.com/join/cuypay";

type OpenMenu = "productos" | "recursos" | null;

export function SiteHeader() {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const closeAll = () => {
    setOpenMenu(null);
    setMobileOpen(false);
  };

  return (
    <div className={s.chromeWrap} onMouseLeave={() => setOpenMenu(null)}>
      {/* Navegación principal Neo */}
      <header className={s.siteHeader}>
        <div className={`container ${s.headerInner}`}>
          <div className={s.headerLeft}>
            <Link href="/" className={s.brand} aria-label="Neo, inicio" onClick={closeAll}>
              <Isotype size={24} />
              <span className={s.brandWordmark}>neo</span>
            </Link>

            <nav className={s.nav} aria-label="Principal">
              <div
                className={s.navItem}
                onMouseEnter={() => setOpenMenu("productos")}
              >
                <button
                  type="button"
                  className={`${s.navTrigger} ${openMenu === "productos" ? s.navTriggerActive : ""}`}
                  aria-expanded={openMenu === "productos"}
                  onClick={() => setOpenMenu((m) => (m === "productos" ? null : "productos"))}
                >
                  <span>Productos</span>
                  <svg width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden>
                    <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              </div>

              <div
                className={s.navItem}
                onMouseEnter={() => setOpenMenu("recursos")}
              >
                <button
                  type="button"
                  className={`${s.navTrigger} ${openMenu === "recursos" ? s.navTriggerActive : ""}`}
                  aria-expanded={openMenu === "recursos"}
                  onClick={() => setOpenMenu((m) => (m === "recursos" ? null : "recursos"))}
                >
                  <span>Recursos</span>
                  <svg width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden>
                    <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>

                {openMenu === "recursos" && (
                  <div className={s.smallDropdown} role="menu">
                    <Link href="/docs/api/" className={s.smallDropLink} onClick={closeAll}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                        <polyline points="16 18 22 12 16 6" />
                        <polyline points="8 6 2 12 8 18" />
                      </svg>
                      <span>Documentación API Bre-B</span>
                    </Link>
                    <Link href="/#seguridad" className={s.smallDropLink} onClick={closeAll}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                      </svg>
                      <span>Seguridad y Sumsub</span>
                    </Link>
                    <Link href="/#faq" className={s.smallDropLink} onClick={closeAll}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                        <circle cx="12" cy="12" r="10" />
                        <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                        <line x1="12" y1="17" x2="12.01" y2="17" />
                      </svg>
                      <span>Preguntas frecuentes</span>
                    </Link>
                    <Link href="/privacidad/" className={s.smallDropLink} onClick={closeAll}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                      </svg>
                      <span>Política de privacidad</span>
                    </Link>
                    <Link href="/terminos/" className={s.smallDropLink} onClick={closeAll}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                        <path d="M9 11l3 3L22 4" />
                        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                      </svg>
                      <span>Términos y condiciones</span>
                    </Link>
                  </div>
                )}
              </div>

              <Link href="/#empresas" className={s.navLink} onClick={closeAll}>
                Empresas
              </Link>
            </nav>
          </div>

          <div className={s.headerRight}>
            <a href="https://empresas.neolatam.com" target="_blank" rel="noopener noreferrer" className={s.btnHeaderOutline} onClick={closeAll}>
              Iniciar sesión
            </a>

            <Link href="/#contacto" className={s.btnHeaderSolid} onClick={closeAll}>
              Comienza hoy
            </Link>

            <button
              type="button"
              className={s.mobileMenuBtn}
              aria-label={mobileOpen ? "Cerrar menú" : "Abrir menú"}
              aria-expanded={mobileOpen}
              onClick={() => setMobileOpen((v) => !v)}
            >
              {mobileOpen ? (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              ) : (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="3" y1="7" x2="21" y2="7" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="17" x2="21" y2="17" />
                </svg>
              )}
            </button>
          </div>
        </div>

        {/* Mega-menú Productos */}
        {openMenu === "productos" && (
          <div className={s.megaMenuWrap}>
            <div className={`container ${s.megaMenuPanel}`}>
              <div className={s.megaBanner}>
                <div className={s.megaBannerLeft}>
                  <span className={s.megaBannerIcon} aria-hidden>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
                      <circle cx="12" cy="12" r="9" />
                      <path d="M8 12h8M12 8v8" />
                    </svg>
                  </span>
                  <div>
                    <div className={s.megaNewTag}>
                      <span className={s.megaNewDot} />
                      <span>Nuevo</span>
                    </div>
                    <strong className={s.megaBannerTitle}>Corredor COP ↔ BRL</strong>
                    <p className={s.megaBannerSub}>
                      Recibe con llave Bre-B, dispersa 24/7 y envía por PIX o Bre-B en tiempo real.
                    </p>
                  </div>
                </div>
                <Link href="/#empresas" className={s.megaBannerBtn} onClick={closeAll}>
                  Conoce más
                </Link>
              </div>

              <div className={s.megaGrid}>
                <div className={s.megaCol}>
                  <Link href="/#cross-border" className={s.megaColHead} onClick={closeAll}>
                    <span className={s.megaSquareIcon} aria-hidden>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                      </svg>
                    </span>
                    <div>
                      <strong>Cross Border Payments</strong>
                      <p>Mueve fondos entre Colombia y Brasil sin costo Swift.</p>
                    </div>
                  </Link>
                </div>

                <div className={s.megaCol}>
                  <Link href="/#local-payments" className={s.megaColHead} onClick={closeAll}>
                    <span className={s.megaSquareIcon} aria-hidden>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
                      </svg>
                    </span>
                    <div>
                      <strong>Local Payments</strong>
                      <p>Recaudos y envíos locales en segundos 24/7.</p>
                    </div>
                  </Link>
                  <span className={s.megaGroupLabel}>Recaudos y rieles</span>
                  <div className={s.megaSubCards}>
                    <Link href="/#local-payments" className={s.megaSubCard} onClick={closeAll}>
                      <strong>Llave Bre-B</strong>
                      <span>Acreditación inmediata sin comisiones en COP.</span>
                    </Link>
                    <Link href="/#billetera" className={s.megaSubCard} onClick={closeAll}>
                      <strong>Bolsillos COP &amp; BRL</strong>
                      <span>Gestión de saldos multimoneda en tiempo real.</span>
                    </Link>
                  </div>
                </div>

                <div className={s.megaCol}>
                  <Link href="/#connect" className={s.megaColHead} onClick={closeAll}>
                    <span className={s.megaSquareIcon} aria-hidden>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <rect x="2" y="5" width="20" height="14" rx="3" />
                        <line x1="2" y1="10" x2="22" y2="10" />
                      </svg>
                    </span>
                    <div>
                      <strong>Tarjetas &amp; App iOS</strong>
                      <p>Tarjetas virtuales Visa, Apple Pay y saldos unificados.</p>
                    </div>
                  </Link>
                </div>

                <div className={s.megaCol}>
                  <Link href="/#local-payments" className={s.megaColHead} onClick={closeAll}>
                    <span className={s.megaSquareIcon} aria-hidden>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                        <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                      </svg>
                    </span>
                    <div>
                      <strong>Bre-B para empresas</strong>
                      <p>Cobra y dispersa en segundos (24/7).</p>
                    </div>
                  </Link>
                  <span className={s.megaGroupLabel}>Flujos</span>
                  <div className={s.megaSubCards}>
                    <Link href="/#local-payments" className={s.megaSubCard} onClick={closeAll}>
                      <strong>Payins</strong>
                      <span>Recaudos con llave Bre-B y confirmación viva.</span>
                    </Link>
                    <Link href="/#local-payments" className={s.megaSubCard} onClick={closeAll}>
                      <strong>Payouts</strong>
                      <span>Dispersiones directas a beneficiarios validados.</span>
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Menú móvil */}
        {mobileOpen && (
          <div className={s.mobileDrawer}>
            <Link href="/#productos" onClick={closeAll}>Productos</Link>
            <Link href="/#empresas" onClick={closeAll}>Empresas</Link>
            <Link href="/docs/api/" onClick={closeAll}>Documentación API Bre-B</Link>
            <Link href="/#seguridad" onClick={closeAll}>Seguridad y Sumsub</Link>
            <Link href="/#faq" onClick={closeAll}>Preguntas frecuentes</Link>
            <Link href="/privacidad/" onClick={closeAll}>Privacidad</Link>
            <Link href="/terminos/" onClick={closeAll}>Términos</Link>
            <div className={s.mobileActions}>
              <a href="https://empresas.neolatam.com" target="_blank" rel="noopener noreferrer" className={s.btnHeaderOutline} onClick={closeAll}>
                Iniciar sesión
              </a>
              <Link href="/#contacto" className={s.btnHeaderSolid} onClick={closeAll}>
                Comienza hoy
              </Link>
            </div>
          </div>
        )}
      </header>
    </div>
  );
}

export function SiteFooter() {
  const year = new Date().getFullYear();
  const [email, setEmail] = useState("");
  const [subscribed, setSubscribed] = useState<string | null>(null);

  const handleSubscribe = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = email.trim();
    if (!cleaned || !cleaned.includes("@")) return;
    setSubscribed(cleaned);
    setEmail("");
  };

  return (
    <footer className={s.footer}>
      <div className="container">
        <div className={s.footerTopGrid}>
          <div className={s.footerNewsletter}>
            <Link href="/" className={s.footerBrandLink} aria-label="Neo, inicio">
              <Isotype size={26} />
              <span className={s.footerWordmark}>neo</span>
            </Link>

            <h3 className={s.newsletterTitle}>Suscríbete a nuestro newsletter</h3>
            <p className={s.newsletterDesc}>
              Recibe novedades sobre pagos inmediatos Bre-B, corredores COP ↔ BRL y lanzamientos de producto.
            </p>

            <form className={s.newsletterForm} onSubmit={handleSubscribe}>
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (subscribed) setSubscribed(null);
                }}
                placeholder="Tu correo electrónico"
                aria-label="Tu correo electrónico"
                required
                className={s.newsletterInput}
              />
              <button type="submit" className={s.newsletterBtn} disabled={!email.trim().includes("@")}>
                Suscríbete
              </button>
            </form>

            {subscribed && (
              <p className={s.newsletterAck} role="status">
                Registro recibido para {subscribed}. También puedes escribirnos a info@neolatam.com.
              </p>
            )}
          </div>

          <div className={s.footerCols}>
            <div className={s.footerCol}>
              <h4>Plataforma</h4>
              <ul>
                <li><Link href="/#productos">Visión general</Link></li>
                <li><Link href="/#empresas">Empresas</Link></li>
                <li><Link href="/docs/api/">Documentación API Bre-B</Link></li>
                <li><Link href="/#seguridad">Seguridad y Cumplimiento</Link></li>
                <li><Link href="/#faq">Preguntas frecuentes</Link></li>
              </ul>
            </div>

            <div className={s.footerCol}>
              <h4>Productos</h4>
              <ul>
                <li><Link href="/#local-payments">Local Payments · Bre-B</Link></li>
                <li><Link href="/#cross-border">Cross Border · PIX</Link></li>
                <li><Link href="/#connect">Tarjetas &amp; Apple Pay</Link></li>
                <li><a href={APP_IOS_URL} target="_blank" rel="noopener noreferrer">App iOS</a></li>
              </ul>
            </div>

            <div className={s.footerCol}>
              <h4>Legal y Contacto</h4>
              <ul>
                <li><a href="https://empresas.neolatam.com" target="_blank" rel="noopener noreferrer">Neo Empresas</a></li>
                <li><a href="mailto:info@neolatam.com">info@neolatam.com</a></li>
                <li><span>NIT: 901799579</span></li>
                <li><span>Bogotá D.C., Colombia</span></li>
              </ul>
            </div>
          </div>
        </div>

        <div className={s.footerDivider} />

        <div className={s.footerBottom}>
          <Link href="/privacidad/" className={s.footerLegalLink}>
            Políticas de privacidad
          </Link>
          <span className={s.footerCopyright}>
            © {year} Neo · XATECH SERVICES S.A.S. Neo no es un banco; opera mediante aliados autorizados.
          </span>
          <Link href="/terminos/" className={s.footerLegalLink}>
            Términos y condiciones
          </Link>
        </div>
      </div>
    </footer>
  );
}
