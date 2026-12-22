import type { Container } from '../container.js';
import type { Transaction, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { hashPassword } from '../lib/password.js';

/**
 * Crea (de forma idempotente) la cuenta aislada para Apple App Store Review cuando
 * `APPLE_REVIEW_PHONE` y `APPLE_REVIEW_PASSWORD` están definidos en las variables de entorno.
 *
 * Seguridad y contabilidad:
 * - Saldo neto en ledger = $0 COP (NO infla pasivos ni altera la conciliación de Tesorería).
 * - KYC preaprobado + llave Bre-B de muestra + movimientos históricos de referencia para revisar
 *   comprobantes Bre-B y PIX Brasil en la app sin necesidad de WhatsApp colombiano ni cédula real.
 * - Marcada con `isAppReviewAccount: true` para permitir ingreso directo en dispositivos nuevos de Apple
 *   sin bloqueo OTP, e impedir que toque liquidez real o proveedores productivos de pago.
 */
export async function seedAppReviewAccount(container: Container): Promise<User | null> {
  const { config, deps } = container;
  const phone = config.APPLE_REVIEW_PHONE?.trim();
  const password = config.APPLE_REVIEW_PASSWORD?.trim();
  if (!phone || !password) return null;

  const email = (config.APPLE_REVIEW_EMAIL?.trim() || 'apple.review@neolatam.com').toLowerCase();
  const now = deps.clock.now();
  const at = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000);

  const existing = await deps.repos.users.byPhone(phone);
  if (existing) {
    let dirty = false;
    if (!existing.isAppReviewAccount) {
      existing.isAppReviewAccount = true;
      dirty = true;
    }
    if (existing.kycStatus !== 'approved') {
      existing.kycStatus = 'approved';
      existing.tier = 'full';
      dirty = true;
    }
    // Si Apple Review probó el cierre en un ciclo anterior y el servidor se reinicia para una nueva revisión,
    // restauramos únicamente esta cuenta sintética de prueba (nunca ocurre con clientes reales).
    if (existing.deletedAt && existing.isAppReviewAccount) {
      existing.deletedAt = null;
      existing.retentionUntil = null;
      existing.deletionReason = null;
      existing.passwordHash = await hashPassword(password);
      dirty = true;
      const ctrl = await deps.repos.customerControls.get(existing.id);
      if (ctrl && ctrl.status === 'frozen') {
        await deps.repos.customerControls.upsert({
          ...ctrl,
          status: 'active',
          frozenAt: null,
          frozenReason: null,
          updatedAt: now,
        });
      }
    }
    if (dirty) {
      existing.updatedAt = now;
      await deps.repos.users.update(existing);
    }
    return existing;
  }

  const passwordHash = await hashPassword(password);
  const user: User = {
    id: newId('usr', at(72)),
    phone,
    email,
    firstName: 'Alex',
    lastName: 'Reviewer',
    country: 'CO',
    accountType: 'person',
    kycStatus: 'approved',
    tier: 'full',
    passwordHash,
    phoneVerifiedAt: at(72),
    emailVerifiedAt: at(72),
    isAppReviewAccount: true,
    createdAt: at(72),
    updatedAt: at(72),
  };
  await deps.repos.users.create(user);

  await deps.repos.kyc.upsert({
    userId: user.id,
    provider: 'sumsub',
    applicantId: `app_review_${user.id}`,
    levelName: config.SUMSUB_LEVEL_NAME,
    status: 'approved',
    reviewAnswer: 'GREEN',
    rejectLabels: [],
    rejectType: null,
    updatedAt: at(71),
  });

  // Llave Bre-B de muestra (no llama a Mono ni ocupa llaves productivas).
  await deps.repos.brebKeys.create({
    id: newId('brk', at(70)),
    userId: user.id,
    alias: '@NEOREVIEW',
    status: 'active',
    holderName: 'Alex Reviewer',
    providerKeyId: `app_review_key_${user.id}`,
    provider: 'mono',
    purpose: 'primary',
    createdAt: at(70),
  });

  // Movimientos históricos de referencia (sin asientos contables falsos en el ledger: saldo = $0 COP).
  const sampleTxns: Transaction[] = [
    {
      id: newId('txn', at(48)),
      userId: user.id,
      type: 'deposit',
      direction: 'in',
      currency: 'COP',
      amountMinor: 25_000_000n,
      feeMinor: 0n,
      status: 'completed',
      title: 'María Fernanda Gómez',
      subtitle: 'Bre-B · @NEOREVIEW',
      description: 'Pago recibido por llave Bre-B (ejemplo de revisión)',
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: `app_review_dep_${user.id}_1`,
      payerName: 'María Fernanda Gómez',
      payerDocument: '1019082341',
      endToEndId: 'E00000000202612201415NEOREVIEW01',
      flagged: false,
      failureReason: null,
      createdAt: at(48),
      updatedAt: at(48),
    },
    {
      id: newId('txn', at(24)),
      userId: user.id,
      type: 'deposit',
      direction: 'in',
      currency: 'COP',
      amountMinor: 18_500_000n,
      feeMinor: 0n,
      status: 'completed',
      title: 'PIX · Carlos Eduardo Silva',
      subtitle: 'PIX · R$ 300.00',
      description: 'Pagador: Carlos Eduardo Silva · Doc: 52998224725 · ISPB: 60701190 · E2E: E60701190202612211030NEOREVIEW02',
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: `app_review_pix_${user.id}_2`,
      payerName: 'Carlos Eduardo Silva',
      payerDocument: '52998224725',
      payerBankIspb: '60701190',
      endToEndId: 'E60701190202612211030NEOREVIEW02',
      flagged: false,
      failureReason: null,
      createdAt: at(24),
      updatedAt: at(24),
    },
    {
      id: newId('txn', at(6)),
      userId: user.id,
      type: 'transfer',
      direction: 'out',
      currency: 'COP',
      amountMinor: 43_500_000n,
      feeMinor: 0n,
      status: 'completed',
      title: 'Juan Sebastián Torres',
      subtitle: 'Bre-B · 3001234567',
      description: 'Transferencia Bre-B de ejemplo',
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: `app_review_trf_${user.id}_3`,
      endToEndId: 'E00000000202612220900NEOREVIEW03',
      flagged: false,
      failureReason: null,
      createdAt: at(6),
      updatedAt: at(6),
    },
  ];
  for (const t of sampleTxns) {
    await deps.repos.transactions.create(t);
  }

  deps.logger.info({ userId: user.id }, 'Apple App Review isolated account ensured');
  return user;
}
