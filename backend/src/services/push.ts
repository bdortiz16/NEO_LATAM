import { createPrivateKey, sign } from 'node:crypto';
import http2 from 'node:http2';
import type { Device, Transaction } from '../domain/types.js';
import type { ServiceDeps } from './deps.js';

function formatCopAmount(amountMinor: bigint): string {
  const major = Number(amountMinor / 100n);
  const cents = Number(amountMinor % 100n);
  const formattedMajor = new Intl.NumberFormat('es-CO', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(major);
  if (cents > 0) {
    return `$ ${formattedMajor},${String(cents).padStart(2, '0')}`;
  }
  return `$ ${formattedMajor}`;
}

export interface PushDeliveryRecord {
  at: string;
  kind: string;
  deviceId: string;
  environment: 'sandbox' | 'production';
  status: number | null;
  ok: boolean;
  reason: string | null;
  retriedAltEnv: boolean;
}

export class ApnsHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly reason: string | null,
    public readonly body: string,
  ) {
    super(`APNs HTTP ${status}: ${body || reason || 'unknown'}`);
  }
}

/**
 * Envío de notificaciones push nativas iOS (APNs HTTP/2 con JWT ES256)
 * cuando ingresa un depósito a la cuenta del cliente.
 */
export class PushNotificationService {
  private cachedJwt: { token: string; issuedAtSec: number } | null = null;
  private readonly recentDeliveries: PushDeliveryRecord[] = [];
  private totalSent = 0;
  private totalFailed = 0;

  constructor(private readonly d: ServiceDeps) {}

  start(): () => void {
    return this.d.events.subscribe(async (e) => {
      if (e.type === 'transaction.created' && e.txn.type === 'deposit' && e.txn.direction === 'in') {
        await this.notifyIncomingDeposit(e.txn);
      } else if (e.type === 'security.new_device_login') {
        await this.notifyNewDeviceLogin(e.userId, e.device);
      }
    });
  }

  private warnedNotConfigured = false;

  private get isApnsConfigured(): boolean {
    const ok = Boolean(
      this.d.config.APNS_KEY_ID?.trim() &&
        this.d.config.APNS_TEAM_ID?.trim() &&
        this.d.config.APNS_PRIVATE_KEY?.trim(),
    );
    if (!ok && !this.warnedNotConfigured) {
      this.warnedNotConfigured = true;
      this.d.logger.warn('APNs NO configurado (APNS_KEY_ID/APNS_TEAM_ID/APNS_PRIVATE_KEY): no se envían notificaciones push con la app cerrada');
    }
    return ok;
  }

  private recordDelivery(rec: PushDeliveryRecord) {
    if (rec.ok) this.totalSent += 1;
    else this.totalFailed += 1;
    this.recentDeliveries.unshift(rec);
    if (this.recentDeliveries.length > 30) this.recentDeliveries.length = 30;
  }

  /** Diagnóstico seguro (sin llaves ni tokens de dispositivo) para el portal admin. */
  getDiagnostics() {
    const hasKeyId = Boolean(this.d.config.APNS_KEY_ID?.trim());
    const hasTeamId = Boolean(this.d.config.APNS_TEAM_ID?.trim());
    const hasPrivateKey = Boolean(this.d.config.APNS_PRIVATE_KEY?.trim());
    let jwtReady = false;
    let jwtError: string | null = null;
    if (hasKeyId && hasTeamId && hasPrivateKey) {
      try {
        this.buildApnsJwt();
        jwtReady = true;
      } catch (err) {
        jwtError = (err as Error).message;
      }
    }
    return {
      configured: hasKeyId && hasTeamId && hasPrivateKey,
      bundleId: this.d.config.APNS_BUNDLE_ID.trim(),
      hasKeyId,
      hasTeamId,
      hasPrivateKey,
      jwtReady,
      jwtError,
      totalSent: this.totalSent,
      totalFailed: this.totalFailed,
      lastDeliveries: [...this.recentDeliveries],
    };
  }

  private buildApnsJwt(): string {
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.cachedJwt && nowSec - this.cachedJwt.issuedAtSec < 2400) {
      return this.cachedJwt.token;
    }
    const header = Buffer.from(
      JSON.stringify({ alg: 'ES256', kid: this.d.config.APNS_KEY_ID!.trim() }),
    ).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({ iss: this.d.config.APNS_TEAM_ID!.trim(), iat: nowSec }),
    ).toString('base64url');
    const signingInput = `${header}.${claims}`;
    let raw = this.d.config.APNS_PRIVATE_KEY!.trim();
    // Acepta el .p8 tal cual, con «\n» literales o codificado en base64.
    if (!raw.includes('BEGIN')) raw = Buffer.from(raw, 'base64').toString('utf8');
    const pem = raw.replace(/\r\n/g, '\n').replace(/\\n/g, '\n');
    const key = createPrivateKey(pem);
    const sig = sign('sha256', Buffer.from(signingInput, 'utf8'), {
      key,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    const token = `${signingInput}.${sig}`;
    this.cachedJwt = { token, issuedAtSec: nowSec };
    return token;
  }

  /**
   * Envía un push a un dispositivo concreto con recuperación automática:
   * - Si Apple responde 400 BadDeviceToken, reintenta 1 vez en el entorno opuesto (production ↔ sandbox)
   *   y persiste el entorno correcto para evitar futuros fallos entre TestFlight y Xcode Debug.
   * - Si Apple responde 410 Unregistered, limpia el token muerto del dispositivo.
   */
  private async deliverToDevice(
    dev: Device,
    payload: string,
    collapseId: string,
    kind: string,
    meta: Record<string, unknown> = {},
  ): Promise<void> {
    const token = dev.pushToken?.trim();
    if (!token) return;
    const primaryEnv: 'sandbox' | 'production' = dev.pushEnvironment === 'sandbox' ? 'sandbox' : 'production';
    const altEnv: 'sandbox' | 'production' = primaryEnv === 'production' ? 'sandbox' : 'production';

    try {
      await this.sendApns(token, primaryEnv, payload, collapseId);
      this.recordDelivery({
        at: this.d.clock.now().toISOString(),
        kind,
        deviceId: dev.id,
        environment: primaryEnv,
        status: 200,
        ok: true,
        reason: null,
        retriedAltEnv: false,
      });
      this.d.logger.info({ deviceId: dev.id, environment: primaryEnv, kind, ...meta }, 'APNs push sent');
    } catch (err) {
      if (err instanceof ApnsHttpError && err.status === 400 && err.reason === 'BadDeviceToken') {
        try {
          await this.sendApns(token, altEnv, payload, collapseId);
          dev.pushEnvironment = altEnv;
          await this.d.repos.devices.update(dev).catch(() => undefined);
          this.recordDelivery({
            at: this.d.clock.now().toISOString(),
            kind,
            deviceId: dev.id,
            environment: altEnv,
            status: 200,
            ok: true,
            reason: null,
            retriedAltEnv: true,
          });
          this.d.logger.info(
            { deviceId: dev.id, fromEnv: primaryEnv, toEnv: altEnv, kind, ...meta },
            'APNs push sent after environment fallback',
          );
          return;
        } catch (retryErr) {
          const rStatus = retryErr instanceof ApnsHttpError ? retryErr.status : null;
          const rReason = retryErr instanceof ApnsHttpError ? retryErr.reason : (retryErr as Error).message;
          this.recordDelivery({
            at: this.d.clock.now().toISOString(),
            kind,
            deviceId: dev.id,
            environment: altEnv,
            status: rStatus,
            ok: false,
            reason: rReason,
            retriedAltEnv: true,
          });
          this.d.logger.warn(
            { err: (retryErr as Error).message, deviceId: dev.id, environment: altEnv, kind, ...meta },
            'APNs push send failed after fallback',
          );
          return;
        }
      }

      if (err instanceof ApnsHttpError && (err.status === 410 || err.reason === 'Unregistered')) {
        dev.pushToken = null;
        dev.pushEnvironment = null;
        await this.d.repos.devices.update(dev).catch(() => undefined);
      }

      const status = err instanceof ApnsHttpError ? err.status : null;
      const reason = err instanceof ApnsHttpError ? err.reason : (err as Error).message;
      this.recordDelivery({
        at: this.d.clock.now().toISOString(),
        kind,
        deviceId: dev.id,
        environment: primaryEnv,
        status,
        ok: false,
        reason,
        retriedAltEnv: false,
      });
      this.d.logger.warn(
        { err: (err as Error).message, deviceId: dev.id, environment: primaryEnv, kind, ...meta },
        'APNs push send failed',
      );
    }
  }

  async notifyIncomingDeposit(txn: Transaction): Promise<void> {
    if (!this.isApnsConfigured) return;
    const devices = (await this.d.repos.devices.listByUser(txn.userId)).filter(
      (dev) => !dev.revokedAt && Boolean(dev.pushToken),
    );
    if (devices.length === 0) {
      this.d.logger.info({ userId: txn.userId, txnId: txn.id }, 'push omitido: el usuario no tiene dispositivo con token APNs registrado');
      return;
    }

    const formattedAmount = formatCopAmount(txn.amountMinor);
    const senderTrimmed = txn.title.trim();
    const isSavingsMaturity = Boolean(txn.providerRef?.startsWith('sbk_'));
    const isLoanDisbursement = Boolean(txn.providerRef?.startsWith('loan_'));
    const hasSender =
      senderTrimmed.length > 0 &&
      senderTrimmed.toLowerCase() !== 'depósito bre-b' &&
      senderTrimmed.toLowerCase() !== 'deposito bre-b';

    let title = `¡Recibiste ${formattedAmount}!`;
    let body = hasSender
      ? `Recibiste ${formattedAmount} de ${senderTrimmed} en tu cuenta Neo.`
      : `Recibiste ${formattedAmount} por Bre-B en tu cuenta Neo.`;

    if (txn.providerRef?.startsWith('ia2pay:')) {
      const pixPayer = txn.title?.startsWith('PIX · ') ? txn.title.slice(6).trim() : '';
      title = '¡PIX acreditado!';
      body = pixPayer
        ? `Recibiste ${formattedAmount} por PIX de ${pixPayer} en tu cuenta Neo.`
        : `Tu pago PIX fue confirmado: ya tienes ${formattedAmount} disponibles en tu cuenta Neo.`;
    } else if (txn.providerRef?.startsWith('culqi:')) {
      title = `¡Recibiste ${formattedAmount}!`;
      body = `Tu cobro de Perú fue confirmado: ya tienes ${formattedAmount} disponibles en tu cuenta Neo.`;
    } else if (isSavingsMaturity) {
      title = `¡Recibiste ${formattedAmount}!`;
      body = `Se reintegró tu Bolsillo de Ahorro (capital + intereses) por ${formattedAmount} en tu cuenta Neo.`;
    } else if (isLoanDisbursement) {
      title = `¡Crédito desembolsado: ${formattedAmount}!`;
      body = `Aprobamos tu solicitud y acreditamos ${formattedAmount} en tu cuenta Neo.`;
    }

    const payload = JSON.stringify({
      aps: {
        alert: { title, body },
        sound: 'default',
        'mutable-content': 1,
        'content-available': 1,
      },
      txnId: txn.id,
      type: 'deposit',
    });

    await Promise.all(
      devices.map((dev) => this.deliverToDevice(dev, payload, `deposit-${txn.id}`, 'deposit', { txnId: txn.id })),
    );
  }

  /** Aviso a los OTROS dispositivos del cliente cuando se vincula uno nuevo (step-up / re-enrolamiento). */
  async notifyNewDeviceLogin(userId: string, device: Device): Promise<void> {
    if (!this.isApnsConfigured) return;
    const others = (await this.d.repos.devices.listByUser(userId)).filter(
      (dev) => dev.id !== device.id && !dev.revokedAt && Boolean(dev.pushToken),
    );
    if (others.length === 0) return;
    const payload = JSON.stringify({
      aps: {
        alert: {
          title: 'Nuevo inicio de sesión en Neo',
          body: `Se inició sesión en ${device.name}. Si no fuiste tú, bloquea tu cuenta desde Seguridad.`,
        },
        sound: 'default',
      },
      type: 'security.new_device_login',
      deviceId: device.id,
    });
    await Promise.all(
      others.map((dev) => this.deliverToDevice(dev, payload, `newdev-${device.id}`, 'security.new_device_login')),
    );
  }

  /**
   * Push genérico (best-effort) a todos los dispositivos activos de un usuario.
   * Lo usan Empresas y Recaudadores (solicitud de vínculo, aprobación, cobro confirmado, bloqueo…).
   */
  async notifyUser(
    userId: string,
    title: string,
    body: string,
    type: string,
    collapseId: string,
    extra: Record<string, string> = {},
  ): Promise<void> {
    if (!this.isApnsConfigured) return;
    const devices = (await this.d.repos.devices.listByUser(userId)).filter(
      (dev) => !dev.revokedAt && Boolean(dev.pushToken),
    );
    if (devices.length === 0) return;
    const payload = JSON.stringify({
      aps: { alert: { title, body }, sound: 'default', 'content-available': 1 },
      type,
      ...extra,
    });
    await Promise.all(
      devices.map((dev) => this.deliverToDevice(dev, payload, collapseId, type)),
    );
  }

  protected sendApns(
    deviceToken: string,
    environment: 'sandbox' | 'production',
    payload: string,
    collapseId: string,
  ): Promise<void> {
    const authority =
      environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
    const jwt = this.buildApnsJwt();
    const topic = this.d.config.APNS_BUNDLE_ID.trim();

    return new Promise((resolve, reject) => {
      const client = http2.connect(authority);
      const timer = setTimeout(() => {
        client.destroy();
        reject(new Error('APNs timeout'));
      }, 6_000);
      timer.unref?.();

      client.on('error', (err) => {
        clearTimeout(timer);
        client.close();
        reject(err);
      });

      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-collapse-id': collapseId,
        'content-type': 'application/json',
      });

      let status = 0;
      let responseBody = '';

      req.on('response', (headers) => {
        status = Number(headers[':status'] ?? 0);
      });
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        responseBody += chunk;
      });
      req.on('end', () => {
        clearTimeout(timer);
        client.close();
        if (status >= 200 && status < 300) {
          resolve();
        } else {
          let reason: string | null = null;
          try {
            const parsed = JSON.parse(responseBody) as { reason?: unknown };
            if (typeof parsed.reason === 'string') reason = parsed.reason;
          } catch {
            // respuesta no JSON
          }
          reject(new ApnsHttpError(status, reason, responseBody));
        }
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        client.close();
        reject(err);
      });

      req.end(payload);
    });
  }
}
