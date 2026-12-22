import { randomInt, randomUUID } from 'node:crypto';
import type { BrebKey, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { AppError, isAppError } from '../lib/errors.js';
import type { ServiceDeps } from './deps.js';
import { requireKycApproved } from './kyc.js';
import { assertNotAppReviewAccount } from './runtime-config.js';

export const CORPORATE_BREB_PREFIX = 'xatechservic';

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('breb_timeout')), ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Normaliza el alias elegido por el cliente para Mono (prefijo XT + 1..12 alfanuméricos en mayúsculas).
 * Si viene vacío, genera un sufijo numérico aleatorio de 6 dígitos.
 */
export function normalizeMonoPersonalSuffix(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return String(randomInt(100000, 1000000));
  }
  let clean = trimmed
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/^@+/, '');
  if (clean.startsWith('XT') && clean.length > 2) {
    clean = clean.slice(2);
  }
  clean = clean.replace(/[^A-Z0-9]/g, '');
  if (clean.length < 1 || clean.length > 12) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Tu llave Bre-B debe tener entre 1 y 12 letras o números (sin espacios ni símbolos).',
      { field: 'preferredAlias' },
    );
  }
  return clean;
}

/**
 * Llave Bre-B propia (recibir COP).
 * Opera directamente sobre Mono Collections (`multiple_use`, prefijo `XT` + alias personalizado de 1..12 caracteres).
 */
export class BrebService {
  constructor(private readonly d: ServiceDeps) {}

  private get isLiveMode(): boolean {
    return this.d.config.PROVIDERS_MODE === 'live';
  }

  private async ensureMonoQr(collectionId: string): Promise<string | null> {
    if (!this.d.mono) return null;
    try {
      if (this.d.mono.listCollectionQrs) {
        const existing = await withTimeout(this.d.mono.listCollectionQrs(collectionId), 3_000);
        const first = existing.find((q) => Boolean(q.imageDataUrl));
        if (first?.imageDataUrl) return first.imageDataUrl;
      }
      if (this.d.mono.createCollectionQr) {
        const created = await withTimeout(
          this.d.mono.createCollectionQr(collectionId, { usageMode: 'multiple_use' }),
          3_000,
        );
        if (created.imageDataUrl) return created.imageDataUrl;
      }
    } catch {
      // Mejor esfuerzo: si el QR tarda, se reintenta en la siguiente lectura.
    }
    return null;
  }

  async get(userId: string): Promise<BrebKey> {
    const key = await this.d.repos.brebKeys.byUser(userId);
    if (!key) throw new AppError('NOT_FOUND', 'Aún no tienes llave Bre-B');

    if (key.provider === 'mono' && key.providerKeyId && !key.providerKeyId.startsWith('app_review_') && this.d.mono?.getCollection) {
      if (key.status === 'pending' || !key.alias || !key.qrPayload) {
        try {
          const col = await withTimeout(this.d.mono.getCollection(key.providerKeyId), 3_000);
          if (!col || ['canceled', 'disabled', 'rejected', 'expired'].includes(col.state.toLowerCase())) {
            key.status = 'replaced';
            await this.d.repos.brebKeys.update(key);
            throw new AppError('NOT_FOUND', 'Aún no tienes llave Bre-B');
          }
          let changed = false;
          if (col.keyValue && col.keyValue !== key.alias) {
            key.alias = col.keyValue;
            changed = true;
          }
          if ((col.state === 'ready' || col.state === 'paid') && col.enabled && col.keyValue && key.status !== 'active') {
            key.status = 'active';
            changed = true;
          }
          if (key.status === 'active' && !key.qrPayload) {
            const qr = await this.ensureMonoQr(key.providerKeyId);
            if (qr) {
              key.qrPayload = qr;
              changed = true;
            }
          }
          if (changed) {
            await this.d.repos.brebKeys.update(key);
          }
        } catch (err) {
          if (isAppError(err) && err.code === 'NOT_FOUND') throw err;
          // Mejor esfuerzo: si Mono tarda, devolvemos el estado almacenado.
        }
      }
      return key;
    }

    if (key.provider !== 'mono' && key.status === 'pending' && key.providerKeyId && this.d.coinsenda.syncBrebKey) {
      try {
        const synced = await withTimeout(this.d.coinsenda.syncBrebKey(key.providerKeyId), 2_500);
        if (synced) {
          if (synced.status === 'canceled') {
            key.status = 'replaced';
            await this.d.repos.brebKeys.update(key);
            throw new AppError('NOT_FOUND', 'Aún no tienes llave Bre-B');
          }
          let changed = false;
          if (synced.alias && synced.alias !== key.alias) {
            key.alias = synced.alias;
            changed = true;
          }
          if (synced.status !== key.status) {
            key.status = synced.status;
            changed = true;
          }
          if (changed) {
            await this.d.repos.brebKeys.update(key);
          }
        }
      } catch (err) {
        if (isAppError(err) && err.code === 'NOT_FOUND') throw err;
      }
    }

    return key;
  }

  private generateSystemAlias(): string {
    const code = randomInt(100000, 1000000);
    if (this.isLiveMode) {
      return `@${CORPORATE_BREB_PREFIX}${code}`;
    }
    return `@cuypay${code}`;
  }

  private async isFree(alias: string): Promise<boolean> {
    if (await this.d.repos.brebKeys.byAlias(alias)) return false;
    try {
      const holder = this.d.mono
        ? await withTimeout(this.d.mono.resolveTarget({ value: alias, format: 'plain_key' }), 3_500)
        : await withTimeout(this.d.coinsenda.resolveBrebAlias(alias), 3_500);
      return holder === null;
    } catch (err) {
      if (isAppError(err) && err.code === 'BREB_ALIAS_TAKEN') return false;
      return true;
    }
  }

  private async retireAllUserAliasKeys(userId: string, keep?: BrebKey): Promise<BrebKey[]> {
    const all = await this.d.repos.brebKeys.listByUser(userId);
    const activeOrStale = all.filter(
      (k) => k.status !== 'replaced' && k.type !== 'national_id' && k.id !== keep?.id,
    );
    for (const key of activeOrStale) {
      key.status = 'replaced';
      await this.d.repos.brebKeys.update(key);
    }

    const monoToDisable = activeOrStale.filter(
      (k) => k.provider === 'mono' && Boolean(k.providerKeyId) && k.providerKeyId !== keep?.providerKeyId,
    );
    if (this.d.mono?.disableCollection && monoToDisable.length > 0) {
      await Promise.allSettled(
        monoToDisable.map((k) => withTimeout(this.d.mono!.disableCollection!(k.providerKeyId), 5_000)),
      );
    }

    const coinsendaToCancel = activeOrStale.filter(
      (k) => k.provider !== 'mono' && Boolean(k.providerKeyId) && k.providerKeyId !== keep?.providerKeyId,
    );
    if (this.d.coinsenda.cancelBrebKey && coinsendaToCancel.length > 0) {
      await Promise.allSettled(
        coinsendaToCancel.map((k) => withTimeout(this.d.coinsenda.cancelBrebKey!(k.providerKeyId), 5_000)),
      );
    }
    return activeOrStale;
  }

  async create(user: User, preferredAlias?: string): Promise<BrebKey> {
    requireKycApproved(user);
    assertNotAppReviewAccount(user, 'creación de llaves Bre-B');
    if (await this.d.repos.brebKeys.byUser(user.id)) {
      throw new AppError('BREB_KEY_EXISTS', 'Ya tienes una llave Bre-B activa.');
    }
    return this.issueNewKey(user, preferredAlias);
  }

  private async issueNewKey(user: User, preferredAlias?: string): Promise<BrebKey> {
    const holderName = `${user.firstName} ${user.lastName}`.trim() || 'Cliente Neo';

    if (this.d.mono?.createCollection) {
      const suffix = normalizeMonoPersonalSuffix(preferredAlias);
      const expectedKey = `@XT${suffix}`;
      const existingByAlias =
        (await this.d.repos.brebKeys.byAlias(expectedKey)) ??
        (await this.d.repos.brebKeys.byAlias(`XT${suffix}`));
      if (existingByAlias && existingByAlias.userId !== user.id) {
        throw new AppError('BREB_ALIAS_TAKEN', `La llave ${expectedKey} ya está en uso. Prueba con otro alias.`, {
          field: 'preferredAlias',
        });
      }
      if (existingByAlias && existingByAlias.userId === user.id && (existingByAlias.status === 'active' || existingByAlias.status === 'pending')) {
        throw new AppError('BREB_ALIAS_TAKEN', 'Ya tienes esa llave Bre-B activa. Elige otro alias.', {
          field: 'preferredAlias',
        });
      }

      const now = this.d.clock.now();
      const keyId = newId('brk', now);
      let col;
      try {
        col = await this.d.mono.createCollection({
          externalId: `neo_per_${keyId}`,
          customKeyValue: suffix,
          merchantName: holderName,
          nickname: `Neo Personas · ${user.id}`,
          idempotencyKey: randomUUID(),
        });
      } catch (err) {
        if (isAppError(err)) throw err;
        this.d.logger.error({ err, userId: user.id, suffix }, 'mono createCollection (personal) failed');
        throw new AppError(
          'PROVIDER_ERROR',
          'La red Bre-B está tardando en responder. Inténtalo de nuevo en unos segundos.',
          { provider: 'mono' },
        );
      }

      const isReady = Boolean(col.keyValue && col.enabled && col.state === 'ready');
      const qrPayload = isReady ? await this.ensureMonoQr(col.collectionId) : null;
      const key: BrebKey = {
        id: keyId,
        userId: user.id,
        type: 'alias',
        alias: col.keyValue || `@XT${suffix}`,
        status: isReady ? 'active' : 'pending',
        holderName,
        providerKeyId: col.collectionId,
        provider: 'mono',
        purpose: 'primary',
        usageMode: 'multiple_use',
        qrPayload,
        createdAt: now,
      };
      await this.d.repos.brebKeys.create(key);
      this.d.logger.info(
        { userId: user.id, keyId, collectionId: col.collectionId, alias: key.alias, status: key.status },
        'personal mono breb key created',
      );
      return key;
    }

    // Fallback legado solo cuando Mono está explícitamente desactivado (tests antiguos).
    let alias: string;
    if (this.isLiveMode) {
      alias = this.generateSystemAlias();
    } else {
      let found: string | null = null;
      for (let i = 0; i < 10 && !found; i++) {
        const candidate = this.generateSystemAlias();
        if (await this.isFree(candidate)) found = candidate;
      }
      alias = found ?? `@cuypay${Date.now().toString().slice(-8)}`;
    }

    const [allActive, userHistory] = await Promise.all([
      this.d.repos.brebKeys.listActive(),
      this.d.repos.brebKeys.listByUser(user.id),
    ]);
    const activeOtherProviderIds = allActive
      .filter((k) => k.userId !== user.id && Boolean(k.providerKeyId))
      .map((k) => k.providerKeyId);
    const retiredUserProviderIds = userHistory
      .filter((k) => k.status === 'replaced' && Boolean(k.providerKeyId))
      .map((k) => k.providerKeyId);

    let created;
    try {
      created = await this.d.coinsenda.createBrebKey({
        alias,
        holderName,
        userRef: user.id,
        activeOtherProviderIds,
        retiredUserProviderIds,
      });
    } catch (err) {
      if (isAppError(err)) throw err;
      this.d.logger.error({ err, userId: user.id }, 'createBrebKey failed');
      throw new AppError(
        'PROVIDER_ERROR',
        'La red Bre-B del Banco de la República está tardando en responder. Inténtalo de nuevo en unos segundos.',
      );
    }

    const now = this.d.clock.now();
    const key: BrebKey = {
      id: newId('brk', now),
      userId: user.id,
      type: 'alias',
      alias: created.alias,
      status: created.status,
      holderName,
      providerKeyId: created.providerKeyId,
      provider: 'coinsenda',
      createdAt: now,
    };
    await this.d.repos.brebKeys.create(key);
    return key;
  }

  async list(userId: string): Promise<BrebKey[]> {
    return this.d.repos.brebKeys.listByUser(userId);
  }

  async change(user: User, preferredAlias?: string): Promise<BrebKey> {
    requireKycApproved(user);
    assertNotAppReviewAccount(user, 'cambio de llave Bre-B');
    // Primero se crea la llave nueva; las anteriores solo se retiran si el proveedor la aceptó.
    const fresh = await this.issueNewKey(user, preferredAlias);
    await this.retireAllUserAliasKeys(user.id, fresh);
    return fresh;
  }

  async delete(user: User): Promise<void> {
    assertNotAppReviewAccount(user, 'eliminación de llave Bre-B');
    await this.retireAllUserAliasKeys(user.id);
  }
}

