const BACKEND_WEBHOOK_URL = "https://api.neolatam.com/v1/webhooks/mono";
const IA2PAY_WEBHOOK_URL = "https://api.neolatam.com/v1/webhooks/ia2pay";
const CULQI_WEBHOOK_URL = "https://api.neolatam.com/v1/webhooks/culqi";
const SUMSUB_WEBHOOK_URL = "https://api.neolatam.com/v1/webhooks/sumsub";

/**
 * Normaliza el path para comparar rutas sensibles: decodifica %XX (hasta 2 pasadas, sin lanzar),
 * convierte "\\" en "/", colapsa "//" en "/", quita "/" final y pasa a minúsculas.
 * Evita que `//admin-portal/` o `/%61dmin-portal/` evadan el aislamiento por host.
 */
function normalizePath(pathname) {
  let p = pathname;
  for (let i = 0; i < 2; i++) {
    try {
      const d = decodeURIComponent(p);
      if (d === p) break;
      p = d;
    } catch {
      break;
    }
  }
  return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/+$/, "").toLowerCase();
}

const worker = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const normalizedPath = normalizePath(url.pathname);

    if (normalizedPath === "/webhook" || normalizedPath === "/v1/webhooks/mono") {
      if (request.method === "GET") {
        return new Response(JSON.stringify({ ok: true, endpoint: "neo-mono-webhook" }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }

      const forwardHeaders = new Headers();
      const ct = request.headers.get("content-type");
      if (ct) forwardHeaders.set("content-type", ct);
      const monoSig = request.headers.get("mono-signature");
      if (monoSig) forwardHeaders.set("mono-signature", monoSig);
      const xMonoSig = request.headers.get("x-mono-signature");
      if (xMonoSig) forwardHeaders.set("x-mono-signature", xMonoSig);

      const rawBody = await request.arrayBuffer();
      return fetch(BACKEND_WEBHOOK_URL, {
        method: request.method,
        headers: forwardHeaders,
        body: rawBody,
      });
    }

    if (normalizedPath === "/webhooks/ia2pay" || normalizedPath === "/v1/webhooks/ia2pay") {
      if (request.method === "GET") {
        return new Response(JSON.stringify({ ok: true, service: "neo-ia2pay-webhook" }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }

      const forwardHeaders = new Headers();
      for (const h of ["content-type", "x-signature", "x-ia2pay-signature", "x-webhook-signature", "x-timestamp"]) {
        const val = request.headers.get(h);
        if (val) forwardHeaders.set(h, val);
      }
      const rawBody = await request.arrayBuffer();
      return fetch(IA2PAY_WEBHOOK_URL, {
        method: request.method,
        headers: forwardHeaders,
        body: rawBody,
      });
    }

    if (normalizedPath === "/webhooks/culqi" || normalizedPath === "/v1/webhooks/culqi") {
      if (request.method === "GET") {
        return new Response(JSON.stringify({ ok: true, service: "neo-culqi-webhook" }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      const forwardHeaders = new Headers();
      const ct = request.headers.get("content-type");
      if (ct) forwardHeaders.set("content-type", ct);
      const rawBody = await request.arrayBuffer();
      return fetch(CULQI_WEBHOOK_URL, {
        method: request.method,
        headers: forwardHeaders,
        body: rawBody,
      });
    }

    if (normalizedPath === "/webhooks/sumsub" || normalizedPath === "/v1/webhooks/sumsub") {
      if (request.method === "GET") {
        return new Response(JSON.stringify({ ok: true, service: "neo-sumsub-webhook" }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      const forwardHeaders = new Headers();
      for (const h of ["content-type", "x-payload-digest", "x-payload-digest-alg"]) {
        const val = request.headers.get(h);
        if (val) forwardHeaders.set(h, val);
      }
      const rawBody = await request.arrayBuffer();
      return fetch(SUMSUB_WEBHOOK_URL, {
        method: request.method,
        headers: forwardHeaders,
        body: rawBody,
      });
    }

    const host = url.hostname.toLowerCase();
    const isAdminPath =
      normalizedPath === "/admin" ||
      normalizedPath.startsWith("/admin/") ||
      normalizedPath === "/admin-portal" ||
      normalizedPath.startsWith("/admin-portal/");

    if (host === "empresas.neolatam.com") {
      if (normalizedPath === "" || normalizedPath === "/") {
        return Response.redirect(`https://empresas.neolatam.com/empresas/${url.search}`, 302);
      }
      if (isAdminPath) {
        return new Response("Not Found", { status: 404 });
      }
    } else if (host === "admin.neolatam.com") {
      if (normalizedPath === "" || normalizedPath === "/") {
        return Response.redirect(`https://admin.neolatam.com/admin-portal/${url.search}`, 302);
      }
      if (normalizedPath === "/empresas" || normalizedPath.startsWith("/empresas/")) {
        return Response.redirect(`https://empresas.neolatam.com${url.pathname}${url.search}`, 302);
      }
    } else if (host === "neolatam.com" || host === "www.neolatam.com") {
      if (normalizedPath === "/empresas" || normalizedPath.startsWith("/empresas/")) {
        return Response.redirect(`https://empresas.neolatam.com/empresas/${url.search}`, 302);
      }
      if (isAdminPath) {
        return new Response("Not Found", { status: 404 });
      }
    }

    return env.ASSETS.fetch(request);
  },
};

export default worker;
