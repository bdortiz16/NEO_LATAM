/**
 * Proxies de confianza para `trustProxy` de Fastify.
 *
 * Con `trustProxy: true` Fastify toma la IP MÁS A LA IZQUIERDA de `X-Forwarded-For`, que controla el
 * cliente (basta enviar `X-Forwarded-For: 1.2.3.4` para evadir cualquier rate limit por IP).
 * Con una lista de CIDR, Fastify (proxy-addr) recorre `X-Forwarded-For` de derecha a izquierda y
 * `req.ip` es la primera dirección NO confiable: es decir, la IP real que Cloudflare vio conectarse.
 *
 * Topología: cliente → Cloudflare → (nginx / proxy local opcional) → Docker en EC2.
 */

/**
 * Rangos oficiales de Cloudflare.
 * Fuente: https://www.cloudflare.com/ips-v4 (IPv4) — descargados el 2026-12-18.
 * Revisar periódicamente: https://www.cloudflare.com/ips/
 */
export const CLOUDFLARE_IPV4_CIDRS: readonly string[] = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
];

/**
 * Rangos oficiales de Cloudflare.
 * Fuente: https://www.cloudflare.com/ips-v6 (IPv6) — descargados el 2026-12-18.
 */
export const CLOUDFLARE_IPV6_CIDRS: readonly string[] = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

/** Loopback y redes privadas (nginx/proxy local, red bridge de Docker, VPC de EC2 / balanceador interno). */
export const LOCAL_PROXY_CIDRS: readonly string[] = [
  '127.0.0.0/8',
  '::1/128',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
];

export const TRUSTED_PROXY_CIDRS: readonly string[] = [
  ...CLOUDFLARE_IPV4_CIDRS,
  ...CLOUDFLARE_IPV6_CIDRS,
  ...LOCAL_PROXY_CIDRS,
];

/**
 * Valor de `trustProxy` según el entorno.
 * - production: lista de CIDR de confianza (Cloudflare + loopback + privadas).
 * - resto (dev/test): `false` — se ignora X-Forwarded-For y `req.ip` es la IP del socket.
 */
export function resolveTrustProxy(nodeEnv: string): false | string[] {
  return nodeEnv === 'production' ? [...TRUSTED_PROXY_CIDRS] : false;
}
