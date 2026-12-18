import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseMonoWebhookEvent, verifyMonoWebhookSignature } from '../src/adapters/mono/webhook.js';

describe('verifyMonoWebhookSignature con varios secretos (prod + sandbox)', () => {
  // t= se valida contra el reloj (±5 min, anti-replay): se fija «ahora» en el instante firmado.
  const AT_SIGNING_TIME = { nowMs: 1797010000 * 1000 };
  const body = Buffer.from(JSON.stringify({ event: 'collection.paid', data: { id: 'col_1' } }));
  const sign = (secret: string) => {
    const t = '1797010000';
    return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body.toString()}`).digest('hex')}`;
  };

  it('acepta la firma de cualquiera de los secretos configurados', () => {
    expect(verifyMonoWebhookSignature(['prod_secret', 'sandbox_secret'], body, sign('sandbox_secret'), AT_SIGNING_TIME)).toBe(true);
    expect(verifyMonoWebhookSignature(['prod_secret', 'sandbox_secret'], body, sign('prod_secret'), AT_SIGNING_TIME)).toBe(true);
  });

  it('rechaza firmas de secretos desconocidos e ignora secretos vacíos', () => {
    expect(verifyMonoWebhookSignature(['prod_secret', undefined, ''], body, sign('otro'), AT_SIGNING_TIME)).toBe(false);
    expect(verifyMonoWebhookSignature([undefined], body, sign('otro'), AT_SIGNING_TIME)).toBe(false);
  });
});

describe('parseMonoWebhookEvent · collections', () => {
  it('clasifica eventos de collection aunque traigan external_id', () => {
    const p = parseMonoWebhookEvent({ event: 'collection.paid', data: { id: 'bbcol_1', external_id: 'ext_1', state: 'paid', paid_amount: { amount: 100000, currency: 'COP' } } });
    expect(p).toMatchObject({ kind: 'collection', collectionId: 'bbcol_1', externalId: 'ext_1', state: 'paid', amountMinor: 100000 });
  });
  it('extrae el attempt en attempt_successful', () => {
    const p = parseMonoWebhookEvent({ event: 'collection.attempt_successful', data: { id: 'bbcolat_9', collection_id: 'bbcol_1', state: 'successful', amount: { amount: 5000, currency: 'COP' } } });
    expect(p).toMatchObject({ kind: 'collection', collectionId: 'bbcol_1', attemptId: 'bbcolat_9', amountMinor: 5000 });
  });
  it('sigue clasificando outgoing_transfer', () => {
    expect(parseMonoWebhookEvent({ event: 'outgoing_transfer.successful', data: { id: 'bbot_1', external_id: 'x', state: 'successful' } }).kind).toBe('outgoing_transfer');
  });
});
