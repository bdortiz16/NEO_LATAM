#!/usr/bin/env node
/**
 * App Store Connect API v1 automation for Neo (com.cuypay.app).
 * Zero external dependencies (uses Node 22 built-in crypto ES256 JWT + fetch).
 *
 * Actions (via ASC_ACTION env var or CLI arg):
 *   audit              - Read-only inspection of current ASC app/version/metadata/screenshots/review state.
 *   prepare            - Attach latest valid build, populate metadata, categories, age rating, review detail, pricing/availability.
 *   upload_screenshots - Upload PNG screenshots from docs/appstore/screenshots/ (or ASC_SCREENSHOTS_DIR) to ASC.
 *   submit             - Submit the prepared iOS version for Apple App Store Review.
 *
 * Security: NEVER prints private keys, review passwords, or personal contact details.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const API_BASE = 'https://api.appstoreconnect.apple.com';
const BUNDLE_ID = process.env.ASC_BUNDLE_ID || 'com.cuypay.app';
const KEY_ID = process.env.ASC_KEY_ID || 'Y4G39PY7CG';
const ISSUER_ID = process.env.ASC_ISSUER_ID || 'a2afdadf-5348-49b3-ae25-ddfc0a930044';
const KEY_CONTENT = process.env.ASC_KEY_CONTENT || '';
const ACTION = (process.argv[2] || process.env.ASC_ACTION || 'audit').trim();
const TARGET_VERSION = (process.env.ASC_VERSION || '1.0.0').trim();
const TARGET_BUILD_NUM = (process.env.ASC_BUILD_NUMBER || '').trim();
const RELEASE_TYPE = (process.env.ASC_RELEASE_TYPE || 'MANUAL').trim(); // MANUAL or AFTER_APPROVAL

if (!KEY_CONTENT) {
  console.error('ERROR: ASC_KEY_CONTENT is required.');
  process.exit(1);
}

function base64url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function makeJwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' }));
  const payload = base64url(JSON.stringify({ iss: ISSUER_ID, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' }));
  const signingInput = `${header}.${payload}`;
  const key = crypto.createPrivateKey(KEY_CONTENT);
  const sig = crypto.sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${base64url(sig)}`;
}

let cachedToken = null;
function token() {
  if (!cachedToken) cachedToken = makeJwt();
  return cachedToken;
}

async function asc(method, endpoint, body = undefined, { allowError = false } = {}) {
  const url = endpoint.startsWith('http') ? endpoint : `${API_BASE}${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token()}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  if (!res.ok) {
    if (allowError) return { ok: false, status: res.status, json };
    const errs = json?.errors?.map((e) => `${e.code || e.status}: ${e.title} — ${e.detail}${e.source?.pointer ? ` (${e.source.pointer})` : ''}`).join(' | ');
    throw new Error(`ASC ${method} ${endpoint} failed (${res.status}): ${errs || text.slice(0, 400)}`);
  }
  return { ok: true, status: res.status, json };
}

const mask = (v) => (v ? `${String(v).slice(0, 2)}***` : null);

async function getApp() {
  const { json } = await asc('GET', `/v1/apps?filter[bundleId]=${encodeURIComponent(BUNDLE_ID)}`);
  const app = json?.data?.[0];
  if (!app) throw new Error(`App not found for bundleId=${BUNDLE_ID}`);
  return app;
}

async function getLatestValidBuild(appId) {
  const { json } = await asc('GET', `/v1/builds?filter[app]=${appId}&sort=-uploadedDate&limit=20`);
  const builds = json?.data || [];
  if (TARGET_BUILD_NUM) {
    const found = builds.find((b) => String(b.attributes.version) === TARGET_BUILD_NUM);
    if (!found) throw new Error(`Build ${TARGET_BUILD_NUM} not found in latest 20 builds.`);
    return found;
  }
  const eligible = builds.find(
    (b) =>
      b.attributes.processingState === 'VALID' &&
      !b.attributes.expired &&
      b.attributes.buildAudienceType === 'APP_STORE_ELIGIBLE',
  );
  if (eligible) return eligible;
  const valid = builds.find((b) => b.attributes.processingState === 'VALID' && !b.attributes.expired);
  if (!valid) throw new Error('No VALID non-expired build found.');
  return valid;
}

async function getEditableVersion(appId) {
  const { json } = await asc('GET', `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=10`);
  const versions = json?.data || [];
  const editableStates = new Set([
    'PREPARE_FOR_SUBMISSION',
    'DEVELOPER_REJECTED',
    'REJECTED',
    'METADATA_REJECTED',
    'INVALID_BINARY',
  ]);
  const existing =
    versions.find((v) => v.attributes.versionString === TARGET_VERSION && editableStates.has(v.attributes.appStoreState)) ||
    versions.find((v) => editableStates.has(v.attributes.appStoreState));
  if (existing) return existing;
  const anyMatching = versions.find((v) => v.attributes.versionString === TARGET_VERSION);
  if (anyMatching) return anyMatching;
  const created = await asc('POST', '/v1/appStoreVersions', {
    data: {
      type: 'appStoreVersions',
      attributes: {
        platform: 'IOS',
        versionString: TARGET_VERSION,
        releaseType: RELEASE_TYPE,
      },
      relationships: {
        app: { data: { type: 'apps', id: appId } },
      },
    },
  });
  return created.json.data;
}

async function runAudit() {
  const app = await getApp();
  const appId = app.id;
  console.log('=== APP ===');
  console.log(JSON.stringify({
    id: app.id,
    name: app.attributes.name,
    bundleId: app.attributes.bundleId,
    primaryLocale: app.attributes.primaryLocale,
    contentRightsDeclaration: app.attributes.contentRightsDeclaration,
  }, null, 2));

  console.log('\n=== LATEST BUILDS ===');
  const buildsRes = await asc('GET', `/v1/builds?filter[app]=${appId}&include=preReleaseVersion&sort=-uploadedDate&limit=10`);
  const preById = new Map((buildsRes.json.included || []).filter((x) => x.type === 'preReleaseVersions').map((x) => [x.id, x.attributes.version]));
  for (const b of buildsRes.json.data || []) {
    const pv = preById.get(b.relationships?.preReleaseVersion?.data?.id) || '?';
    console.log(`BUILD ${b.attributes.version} (v${pv}) id=${b.id} audience=${b.attributes.buildAudienceType} state=${b.attributes.processingState} expired=${b.attributes.expired} enc=${b.attributes.usesNonExemptEncryption} minOS=${b.attributes.minOsVersion} uploaded=${b.attributes.uploadedDate}`);
  }

  console.log('\n=== APP STORE VERSIONS ===');
  const verRes = await asc('GET', `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&include=build,appStoreVersionLocalizations,appStoreReviewDetail&limit=5`);
  const included = verRes.json.included || [];
  const byKey = new Map(included.map((x) => [`${x.type}:${x.id}`, x]));

  for (const v of verRes.json.data || []) {
    const bRef = v.relationships?.build?.data;
    const bObj = bRef ? byKey.get(`builds:${bRef.id}`) : null;
    console.log(JSON.stringify({
      id: v.id,
      versionString: v.attributes.versionString,
      state: v.attributes.appStoreState,
      releaseType: v.attributes.releaseType,
      copyright: v.attributes.copyright,
      attachedBuild: bObj ? `${bObj.attributes.version} (${bObj.id})` : bRef?.id || null,
    }, null, 2));

    const locs = await asc('GET', `/v1/appStoreVersions/${v.id}/appStoreVersionLocalizations`);
    for (const l of locs.json.data || []) {
      const setsRes = await asc('GET', `/v1/appStoreVersionLocalizations/${l.id}/appScreenshotSets?include=appScreenshots`);
      const incShots = new Map((setsRes.json.included || []).map((s) => [s.id, s]));
      const sets = (setsRes.json.data || []).map((s) => {
        const shots = (s.relationships?.appScreenshots?.data || []).map((r) => {
          const obj = incShots.get(r.id);
          return obj ? `${obj.attributes.fileName}(${obj.attributes.assetDeliveryState?.state})` : r.id;
        });
        return { id: s.id, displayType: s.attributes.screenshotDisplayType, count: shots.length, shots };
      });
      console.log('  LOC:', JSON.stringify({
        id: l.id,
        locale: l.attributes.locale,
        descriptionLen: (l.attributes.description || '').length,
        keywords: l.attributes.keywords,
        promotionalTextLen: (l.attributes.promotionalText || '').length,
        supportUrl: l.attributes.supportUrl,
        marketingUrl: l.attributes.marketingUrl,
        whatsNewLen: (l.attributes.whatsNew || '').length,
        screenshotSets: sets,
      }, null, 2));
    }

    const rdRef = v.relationships?.appStoreReviewDetail?.data;
    const rd = rdRef ? byKey.get(`appStoreReviewDetails:${rdRef.id}`) : null;
    if (rd) {
      console.log('  REVIEW_DETAIL:', JSON.stringify({
        id: rd.id,
        hasContactFirst: Boolean(rd.attributes.contactFirstName),
        hasContactLast: Boolean(rd.attributes.contactLastName),
        contactEmail: mask(rd.attributes.contactEmail),
        hasContactPhone: Boolean(rd.attributes.contactPhone),
        demoAccountRequired: rd.attributes.demoAccountRequired,
        hasDemoName: Boolean(rd.attributes.demoAccountName),
        hasDemoPass: Boolean(rd.attributes.demoAccountPassword),
        notesLen: (rd.attributes.notes || '').length,
      }, null, 2));
    } else {
      console.log('  REVIEW_DETAIL: NONE');
    }
  }

  console.log('\n=== APP INFOS & AGE RATING ===');
  const infoRes = await asc('GET', `/v1/apps/${appId}/appInfos?include=appInfoLocalizations,primaryCategory,secondaryCategory,ageRatingDeclaration`);
  const infoInc = new Map((infoRes.json.included || []).map((x) => [`${x.type}:${x.id}`, x]));
  for (const info of infoRes.json.data || []) {
    const locs = (info.relationships?.appInfoLocalizations?.data || []).map((r) => {
      const l = infoInc.get(`appInfoLocalizations:${r.id}`);
      return l ? {
        id: l.id,
        locale: l.attributes.locale,
        name: l.attributes.name,
        subtitle: l.attributes.subtitle,
        privacyPolicyUrl: l.attributes.privacyPolicyUrl,
      } : r.id;
    });
    const ageRef = info.relationships?.ageRatingDeclaration?.data;
    const age = ageRef ? infoInc.get(`ageRatingDeclarations:${ageRef.id}`) : null;
    console.log(JSON.stringify({
      id: info.id,
      state: info.attributes.appStoreState,
      primaryCategory: info.relationships?.primaryCategory?.data?.id || null,
      secondaryCategory: info.relationships?.secondaryCategory?.data?.id || null,
      localizations: locs,
      ageRatingId: age?.id || null,
      ageRatingAttrs: age?.attributes || null,
    }, null, 2));
  }

  console.log('\n=== AVAILABILITY & PRICING ===');
  const availRes = await asc('GET', `/v2/appAvailabilities/${appId}?include=territoryAvailabilities&limit[territoryAvailabilities]=10`, undefined, { allowError: true });
  if (availRes.ok) {
    console.log('AVAILABILITY_V2:', JSON.stringify({
      id: availRes.json.data?.id,
      availableInNewTerritories: availRes.json.data?.attributes?.availableInNewTerritories,
      sampleTerritoriesCount: (availRes.json.included || []).length,
    }));
  } else {
    console.log('AVAILABILITY_V2:', availRes.status, JSON.stringify(availRes.json?.errors?.[0] || availRes.json));
  }

  const priceRes = await asc('GET', `/v1/apps/${appId}/appPriceSchedule?include=baseTerritory,manualPrices`, undefined, { allowError: true });
  if (priceRes.ok) {
    console.log('PRICE_SCHEDULE:', JSON.stringify({
      id: priceRes.json.data?.id,
      baseTerritory: priceRes.json.data?.relationships?.baseTerritory?.data?.id || null,
      manualPricesCount: (priceRes.json.data?.relationships?.manualPrices?.data || []).length,
    }));
  } else {
    console.log('PRICE_SCHEDULE:', priceRes.status, JSON.stringify(priceRes.json?.errors?.[0] || priceRes.json));
  }

  console.log('\n=== REVIEW SUBMISSIONS ===');
  const subRes = await asc('GET', `/v1/apps/${appId}/reviewSubmissions?limit=5`, undefined, { allowError: true });
  if (subRes.ok) {
    for (const s of subRes.json.data || []) {
      console.log(`SUBMISSION ${s.id} platform=${s.attributes.platform} state=${s.attributes.state} submitted=${s.attributes.submittedDate}`);
    }
  } else {
    console.log('REVIEW_SUBMISSIONS:', subRes.status);
  }
}

const METADATA = {
  appName: 'Neo Latam',
  copyright: '2026 XATECH SERVICES S.A.S.',
  subtitle: 'Pagos Bre-B, Tarjeta y PIX',
  privacyPolicyUrl: 'https://www.neolatam.com/privacidad/',
  supportUrl: 'https://www.neolatam.com',
  marketingUrl: 'https://www.neolatam.com',
  promotionalText: 'Envía y recibe dinero al instante con Bre-B, usa tu tarjeta virtual y recibe pagos PIX desde Brasil en Neo Latam.',
  keywords: 'bre-b,pagos,billetera,colombia,pix,brasil,transferencias,tarjeta,qr,ahorro,neobanco,cuenta,cop,brl',
  description: [
    'Neo Latam es tu cuenta digital en Colombia para enviar y recibir dinero al instante con Bre-B, pagar con QR, gestionar tarjetas virtuales y recibir pagos PIX desde Brasil de forma simple y segura.',
    '',
    '¿Qué puedes hacer con Neo Latam?',
    '• Pagos instantáneos Bre-B: crea tu llave Bre-B personalizada, comparte tu código QR y recibe o envía pesos colombianos (COP) en segundos.',
    '• Escaneo de códigos QR Bre-B: paga a comercios y personas escaneando cualquier QR interoperable o desde tu galería.',
    '• Tarjeta virtual Neo Latam: emite tarjetas virtuales fijas o temporales, recarga su bolsillo sin costo y controla bloqueos en tiempo real.',
    '• Recibe pagos PIX desde Brasil: genera cobros PIX dinámicos en reales (BRL) con acreditación en tu cuenta en pesos colombianos (COP) y comprobante completo del pagador.',
    '• Bolsillos de Ahorro: programa metas de ahorro a plazo fijo con tasa garantizada desde la app.',
    '• Neo Latam Empresas y Recaudadores: administra llaves de cobro, comprobantes y recaudos internacionales desde un solo lugar.',
    '• Seguridad bancaria: acceso protegido con Face ID, firma criptográfica en el Secure Enclave del iPhone, verificación de identidad (KYC) y notificaciones en tiempo real.',
    '',
    'Operado en Colombia por XATECH SERVICES S.A.S. (NIT 901.799.579).',
  ].join('\n'),
  reviewNotes: [
    'Test / App Review Account (No OTP Required):',
    'Sign in directly on the login screen with the Demo Account phone number and password provided above. This isolated Apple App Review account bypasses WhatsApp/SMS OTP and facial step-up on new devices, has pre-approved KYC, a $0 COP wallet balance, sample Bre-B and PIX Brazil transaction receipts, and a sample Bre-B key (@NEOREVIEW). Real payment provider calls are safely blocked in sandbox mode on this review account.',
    '',
    'Account Closure & Regulated Financial Retention (Guidelines 5.1.1(v) & 5.1.1(ix)):',
    'Users can permanently close their account directly in-app via Perfil -> Eliminar cuenta (requires password confirmation, $0 balance, no active obligations, and no open compliance review). Upon closure, login credentials, active sessions, device keys, push tokens, Bre-B keys, $0 virtual cards, and API credentials are permanently revoked. Because XATECH SERVICES S.A.S. (Neo Latam) operates as a regulated financial/payment platform in Colombia, KYC identity and financial transaction records are legally retained intact in restricted compliance custody for 10 years under Colombian Commercial Code Art. 60, Law 1581/2012 Art. 15, and SARLAFT/UIAF AML regulations, as disclosed in-app and at https://www.neolatam.com/privacidad/#conservacion.',
    '',
    'Permissions:',
    '- Camera & Photo Library: scanning Bre-B QR codes, saving payment receipts, and uploading KYC identity documents.',
    '- Face ID: local Secure Enclave biometric authorization for transfers and sensitive account changes.',
    '- Microphone & Location When In Use: linked by Sumsub IdensicMobileSDK for optional video/residence KYC verification and fraud prevention.',
  ].join('\n'),
};

async function runPrepare() {
  const app = await getApp();
  const appId = app.id;
  const build = await getLatestValidBuild(appId);
  const version = await getEditableVersion(appId);

  console.log(`Preparing App ${appId} (${app.attributes.name}) · Version ${version.attributes.versionString} (${version.id}) · Build ${build.attributes.version} (${build.id})`);

  // 1) Content rights declaration on App
  if (!app.attributes.contentRightsDeclaration) {
    await asc('PATCH', `/v1/apps/${appId}`, {
      data: {
        type: 'apps',
        id: appId,
        attributes: { contentRightsDeclaration: 'DOES_NOT_USE_THIRD_PARTY_CONTENT' },
      },
    });
    console.log('✓ Set contentRightsDeclaration = DOES_NOT_USE_THIRD_PARTY_CONTENT');
  }

  // 2a) Update VersionString (e.g. 1.0 -> 1.0.0), Copyright, and Release Type first
  await asc('PATCH', `/v1/appStoreVersions/${version.id}`, {
    data: {
      type: 'appStoreVersions',
      id: version.id,
      attributes: {
        versionString: TARGET_VERSION,
        copyright: METADATA.copyright,
        releaseType: RELEASE_TYPE,
      },
    },
  });
  console.log(`✓ Updated versionString=${TARGET_VERSION} + copyright + releaseType=${RELEASE_TYPE}`);

  // 2b) Attach Build via dedicated relationships/build endpoint
  console.log(`Selected BUILD ${build.attributes.version} audience=${build.attributes.buildAudienceType} state=${build.attributes.processingState}`);
  const attachRes = await asc(
    'PATCH',
    `/v1/appStoreVersions/${version.id}/relationships/build`,
    { data: { type: 'builds', id: build.id } },
    { allowError: true },
  );
  if (attachRes.ok) {
    console.log(`✓ Attached BUILD ${build.attributes.version} (${build.id})`);
  } else {
    const errMsg = attachRes.json?.errors?.map((e) => `${e.code}: ${e.detail}`).join(' | ') || attachRes.status;
    console.warn(`⚠️ Could not attach BUILD ${build.attributes.version} (audience=${build.attributes.buildAudienceType}): ${errMsg}`);
    console.warn('Continuing to configure all remaining App Store metadata, pricing, availability, review details, and screenshots...');
  }

  // 3) Version Localization
  const vLocsRes = await asc('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`);
  const vLocs = vLocsRes.json.data || [];
  const primaryLoc = vLocs[0];
  if (primaryLoc) {
    await asc('PATCH', `/v1/appStoreVersionLocalizations/${primaryLoc.id}`, {
      data: {
        type: 'appStoreVersionLocalizations',
        id: primaryLoc.id,
        attributes: {
          description: METADATA.description,
          keywords: METADATA.keywords,
          promotionalText: METADATA.promotionalText,
          supportUrl: METADATA.supportUrl,
          marketingUrl: METADATA.marketingUrl,
        },
      },
    });
    console.log(`✓ Updated version localization (${primaryLoc.attributes.locale})`);
  }

  // 4) App Info (Category + Name + Subtitle + Privacy Policy URL + Age Rating)
  const infoRes = await asc('GET', `/v1/apps/${appId}/appInfos?include=appInfoLocalizations,ageRatingDeclaration`);
  const info = (infoRes.json.data || []).find((i) => i.attributes.appStoreState === 'PREPARE_FOR_SUBMISSION') || infoRes.json.data?.[0];
  const infoInc = new Map((infoRes.json.included || []).map((x) => [`${x.type}:${x.id}`, x]));
  if (info) {
    // Primary Category = FINANCE
    await asc('PATCH', `/v1/appInfos/${info.id}`, {
      data: {
        type: 'appInfos',
        id: info.id,
        relationships: {
          primaryCategory: { data: { type: 'appCategories', id: 'FINANCE' } },
        },
      },
    });
    console.log('✓ Set primaryCategory = FINANCE');

    for (const ref of info.relationships?.appInfoLocalizations?.data || []) {
      const l = infoInc.get(`appInfoLocalizations:${ref.id}`);
      if (!l) continue;
      await asc('PATCH', `/v1/appInfoLocalizations/${l.id}`, {
        data: {
          type: 'appInfoLocalizations',
          id: l.id,
          attributes: {
            name: METADATA.appName,
            subtitle: METADATA.subtitle,
            privacyPolicyUrl: METADATA.privacyPolicyUrl,
          },
        },
      });
      console.log(`✓ Updated appInfoLocalization (${l.attributes.locale}) name="${METADATA.appName}" + subtitle + privacyPolicyUrl`);
    }

    // Age Rating Declaration (4+ clean financial app — full 2026 ASC API 4.6.1 schema)
    const ageRef = info.relationships?.ageRatingDeclaration?.data;
    if (ageRef) {
      const agePayload = {
        alcoholTobaccoOrDrugUseOrReferences: 'NONE',
        contests: 'NONE',
        gambling: false,
        gamblingSimulated: 'NONE',
        gunsOrOtherWeapons: 'NONE',
        horrorOrFearThemes: 'NONE',
        matureOrSuggestiveThemes: 'NONE',
        medicalOrTreatmentInformation: 'NONE',
        profanityOrCrudeHumor: 'NONE',
        sexualContentGraphicAndNudity: 'NONE',
        sexualContentOrNudity: 'NONE',
        unrestrictedWebAccess: false,
        violenceCartoonOrFantasy: 'NONE',
        violenceRealistic: 'NONE',
        violenceRealisticProlongedGraphicOrSadistic: 'NONE',
        lootBox: false,
        advertising: false,
        ageAssurance: false,
        healthOrWellnessTopics: false,
        messagingAndChat: false,
        parentalControls: false,
        userGeneratedContent: false,
        sharedLocation: false,
        datingAndRelationships: false,
        socialMedia: false,
        socialMediaAgeRestricted: false,
      };
      await asc('PATCH', `/v1/ageRatingDeclarations/${ageRef.id}`, {
        data: { type: 'ageRatingDeclarations', id: ageRef.id, attributes: agePayload },
      });
      console.log('✓ Updated ageRatingDeclaration (4+ · 2026 schema)');
    }
  }

  // 5) App Store Review Detail (Demo Account + Notes + Contact Info)
  const reviewPhone = process.env.APPLE_REVIEW_PHONE?.trim() || '';
  const reviewPassword = process.env.APPLE_REVIEW_PASSWORD?.trim() || '';
  const contactFirst = process.env.ASC_CONTACT_FIRST_NAME?.trim() || 'Bryan';
  const contactLast = process.env.ASC_CONTACT_LAST_NAME?.trim() || 'Ortiz';
  const contactEmail = process.env.ASC_CONTACT_EMAIL?.trim() || 'info@neolatam.com';
  const contactPhone = process.env.ASC_CONTACT_PHONE?.trim() || reviewPhone;

  const rdGet = await asc('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`, undefined, { allowError: true });
  const existingRd = rdGet.ok ? rdGet.json?.data : null;

  const rdAttrs = {
    contactFirstName: existingRd?.attributes?.contactFirstName || contactFirst,
    contactLastName: existingRd?.attributes?.contactLastName || contactLast,
    contactEmail: existingRd?.attributes?.contactEmail || contactEmail,
    ...(existingRd?.attributes?.contactPhone || contactPhone
      ? { contactPhone: existingRd?.attributes?.contactPhone || contactPhone }
      : {}),
    demoAccountRequired: true,
    ...(reviewPhone ? { demoAccountName: reviewPhone } : {}),
    ...(reviewPassword ? { demoAccountPassword: reviewPassword } : {}),
    notes: METADATA.reviewNotes,
  };

  if (existingRd) {
    await asc('PATCH', `/v1/appStoreReviewDetails/${existingRd.id}`, {
      data: { type: 'appStoreReviewDetails', id: existingRd.id, attributes: rdAttrs },
    });
    console.log('✓ Updated appStoreReviewDetail (demo credentials + review notes)');
  } else {
    await asc('POST', '/v1/appStoreReviewDetails', {
      data: {
        type: 'appStoreReviewDetails',
        attributes: rdAttrs,
        relationships: {
          appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
        },
      },
    });
    console.log('✓ Created appStoreReviewDetail (demo credentials + review notes)');
  }

  // 6) Free Price Schedule (verify manualPrices actually exist, otherwise configure Free = 0)
  const priceCheck = await asc('GET', `/v1/apps/${appId}/appPriceSchedule?include=manualPrices`, undefined, { allowError: true });
  const hasManualPrices = Boolean(priceCheck.ok && (priceCheck.json?.data?.relationships?.manualPrices?.data || []).length > 0);
  if (!hasManualPrices) {
    let freePoint = null;
    let baseTerr = 'USA';
    for (const terr of ['COL', 'USA']) {
      let url = `/v1/apps/${appId}/appPricePoints?filter[territory]=${terr}&limit=200`;
      while (url && !freePoint) {
        const ppRes = await asc('GET', url);
        freePoint = (ppRes.json.data || []).find((p) => Number(p.attributes.customerPrice) === 0);
        url = ppRes.json.links?.next || null;
      }
      if (freePoint) {
        baseTerr = terr;
        break;
      }
    }
    if (!freePoint) throw new Error('Could not find Free (0.0) appPricePoint.');
    await asc('POST', '/v1/appPriceSchedules', {
      data: {
        type: 'appPriceSchedules',
        relationships: {
          app: { data: { type: 'apps', id: appId } },
          baseTerritory: { data: { type: 'territories', id: baseTerr } },
          manualPrices: { data: [{ type: 'appPrices', id: '${price-0}' }] },
        },
      },
      included: [
        {
          type: 'appPrices',
          id: '${price-0}',
          attributes: { startDate: null },
          relationships: {
            appPricePoint: { data: { type: 'appPricePoints', id: freePoint.id } },
          },
        },
      ],
    });
    console.log(`✓ Configured Free (0 ${baseTerr}) appPriceSchedule (${freePoint.id})`);
  } else {
    console.log('✓ appPriceSchedule already configured with manualPrices');
  }

  // 7) Territory Availability v2 (all territories except CHN to avoid ICP filing requirement)
  const availCheck = await asc('GET', `/v2/appAvailabilities/${appId}`, undefined, { allowError: true });
  if (!availCheck.ok) {
    const territories = [];
    let nextUrl = '/v1/territories?limit=200';
    while (nextUrl) {
      const page = await asc('GET', nextUrl);
      for (const t of page.json.data || []) territories.push(t.id);
      nextUrl = page.json.links?.next || null;
    }
    const taRefs = territories.map((_, i) => ({ type: 'territoryAvailabilities', id: `\${ta-${i}}` }));
    const taIncluded = territories.map((tid, i) => ({
      type: 'territoryAvailabilities',
      id: `\${ta-${i}}`,
      attributes: {
        available: tid !== 'CHN',
        releaseDate: null,
        preOrderEnabled: false,
      },
      relationships: {
        territory: { data: { type: 'territories', id: tid } },
      },
    }));
    await asc('POST', '/v2/appAvailabilities', {
      data: {
        type: 'appAvailabilities',
        attributes: { availableInNewTerritories: true },
        relationships: {
          app: { data: { type: 'apps', id: appId } },
          territoryAvailabilities: { data: taRefs },
        },
      },
      included: taIncluded,
    });
    console.log(`✓ Configured appAvailabilities v2 (${territories.length - 1} territories enabled, CHN excluded)`);
  } else {
    console.log('✓ appAvailabilities v2 already configured');
  }
}

async function runUploadScreenshots() {
  const dir = process.env.ASC_SCREENSHOTS_DIR || 'docs/appstore/screenshots';
  const displayType = process.env.ASC_DISPLAY_TYPE || 'APP_IPHONE_67';
  const absDir = path.resolve(dir);
  if (!fs.existsSync(absDir)) {
    throw new Error(`Screenshots directory not found: ${absDir}`);
  }
  const files = fs
    .readdirSync(absDir)
    .filter((f) => /\.(png|jpg|jpeg)$/i.test(f))
    .sort();
  if (files.length === 0) {
    throw new Error(`No screenshot files found in ${absDir}`);
  }

  const app = await getApp();
  const version = await getEditableVersion(app.id);
  const locsRes = await asc('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations`);
  const loc = locsRes.json.data?.[0];
  if (!loc) throw new Error('No version localization found.');

  // Find or create screenshot set for displayType
  const setsRes = await asc('GET', `/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets`);
  let set = (setsRes.json.data || []).find((s) => s.attributes.screenshotDisplayType === displayType);
  if (!set) {
    const created = await asc('POST', '/v1/appScreenshotSets', {
      data: {
        type: 'appScreenshotSets',
        attributes: { screenshotDisplayType: displayType },
        relationships: {
          appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: loc.id } },
        },
      },
    });
    set = created.json.data;
    console.log(`✓ Created screenshot set ${set.id} (${displayType})`);
  } else {
    // Check if existing screenshots already match by filename & md5 checksum (avoid redundant re-processing)
    const existingRes = await asc('GET', `/v1/appScreenshotSets/${set.id}/appScreenshots`);
    const existing = existingRes.json.data || [];
    const localHashes = files.map((f) => ({
      file: f,
      md5: crypto.createHash('md5').update(fs.readFileSync(path.join(absDir, f))).digest('hex'),
    }));
    const allMatch =
      existing.length === localHashes.length &&
      existing.every(
        (s, idx) =>
          s.attributes.fileName === localHashes[idx].file &&
          s.attributes.sourceFileChecksum === localHashes[idx].md5 &&
          s.attributes.assetDeliveryState?.state === 'COMPLETE',
      );
    if (allMatch) {
      console.log(`✓ All ${existing.length} screenshots in ${displayType} already uploaded & COMPLETE (skipping re-upload)`);
      return;
    }
    for (const s of existing) {
      await asc('DELETE', `/v1/appScreenshots/${s.id}`);
    }
    console.log(`✓ Cleared ${existing.length} old screenshots from ${displayType}`);
  }

  for (const file of files) {
    const fullPath = path.join(absDir, file);
    const bytes = fs.readFileSync(fullPath);
    const md5 = crypto.createHash('md5').update(bytes).digest('hex');

    // Step 1: Reserve
    const reserve = await asc('POST', '/v1/appScreenshots', {
      data: {
        type: 'appScreenshots',
        attributes: {
          fileSize: bytes.length,
          fileName: file,
        },
        relationships: {
          appScreenshotSet: { data: { type: 'appScreenshotSets', id: set.id } },
        },
      },
    });
    const shot = reserve.json.data;
    const ops = shot.attributes.uploadOperations || [];

    // Step 2: Upload parts
    for (const op of ops) {
      const chunk = bytes.subarray(op.offset, op.offset + op.length);
      const headers = {};
      for (const h of op.requestHeaders || []) headers[h.name] = h.value;
      const up = await fetch(op.url, { method: op.method, headers, body: chunk });
      if (!up.ok) {
        throw new Error(`Upload chunk failed for ${file}: HTTP ${up.status}`);
      }
    }

    // Step 3: Commit
    await asc('PATCH', `/v1/appScreenshots/${shot.id}`, {
      data: {
        type: 'appScreenshots',
        id: shot.id,
        attributes: {
          sourceFileChecksum: md5,
          uploaded: true,
        },
      },
    });
    console.log(`✓ Uploaded screenshot ${file} (${bytes.length} bytes) -> ${shot.id}`);
  }

  // Wait up to 90s for Apple to finish processing uploaded screenshots so submit won't reject processing assets
  for (let attempt = 1; attempt <= 18; attempt++) {
    const check = await asc('GET', `/v1/appScreenshotSets/${set.id}/appScreenshots`);
    const states = (check.json.data || []).map((s) => `${s.attributes.fileName}:${s.attributes.assetDeliveryState?.state}`);
    const pending = (check.json.data || []).filter((s) => s.attributes.assetDeliveryState?.state !== 'COMPLETE');
    if (pending.length === 0) {
      console.log(`✓ All screenshots COMPLETE: ${states.join(', ')}`);
      return;
    }
    const failed = pending.filter((s) => s.attributes.assetDeliveryState?.state === 'FAILED');
    if (failed.length > 0) {
      throw new Error(`Screenshot processing FAILED: ${JSON.stringify(failed.map((f) => f.attributes.assetDeliveryState))}`);
    }
    console.log(`Waiting for screenshot processing (${attempt}/18): ${states.join(', ')}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

async function runSubmit() {
  const app = await getApp();
  const version = await getEditableVersion(app.id);

  // Check if there is an existing READY_FOR_REVIEW or UNRESOLVED_ISSUES submission we should reuse/clean
  const existingSubs = await asc('GET', `/v1/apps/${app.id}/reviewSubmissions?filter[state]=READY_FOR_REVIEW,UNRESOLVED_ISSUES`, undefined, { allowError: true });
  let submissionId = existingSubs.ok ? existingSubs.json.data?.[0]?.id : null;

  if (!submissionId) {
    const createdSub = await asc('POST', '/v1/reviewSubmissions', {
      data: {
        type: 'reviewSubmissions',
        attributes: { platform: 'IOS' },
        relationships: { app: { data: { type: 'apps', id: app.id } } },
      },
    });
    submissionId = createdSub.json.data.id;
    console.log(`✓ Created reviewSubmission ${submissionId}`);
  } else {
    console.log(`Reusing reviewSubmission ${submissionId}`);
  }

  // Attach appStoreVersion as submission item (ignore if already attached)
  const itemsRes = await asc('GET', `/v1/reviewSubmissions/${submissionId}/items`);
  const alreadyAttached = (itemsRes.json.data || []).some(
    (it) => it.relationships?.appStoreVersion?.data?.id === version.id,
  );
  if (!alreadyAttached) {
    const addItem = await asc('POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submissionId } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
        },
      },
    }, { allowError: true });
    if (!addItem.ok) {
      console.error('ADD REVIEW ITEM BLOCKED BY APPLE VALIDATION:');
      console.error(JSON.stringify(addItem.json, null, 2));
      process.exit(2);
    }
    console.log(`✓ Added appStoreVersion ${version.id} to reviewSubmission ${submissionId}`);
  }

  // Submit for review
  const submitRes = await asc('PATCH', `/v1/reviewSubmissions/${submissionId}`, {
    data: {
      type: 'reviewSubmissions',
      id: submissionId,
      attributes: { submitted: true },
    },
  }, { allowError: true });

  if (!submitRes.ok) {
    console.error('SUBMIT BLOCKED BY APPLE VALIDATION:');
    console.error(JSON.stringify(submitRes.json, null, 2));
    process.exit(2);
  }
  console.log(`✓ SUBMITTED FOR APP STORE REVIEW! submissionId=${submissionId} state=${submitRes.json.data?.attributes?.state}`);
}

async function runCiAudit() {
  const app = await getApp();
  const prodRes = await asc('GET', `/v1/apps/${app.id}/ciProduct`, undefined, { allowError: true });
  if (!prodRes.ok) {
    console.log('CI_PRODUCT_ERROR:', prodRes.status, JSON.stringify(prodRes.json, null, 2));
    return;
  }
  const prod = prodRes.json.data;
  console.log('=== CI PRODUCT ===');
  console.log(JSON.stringify(prod, null, 2));

  const wfRes = await asc('GET', `/v1/ciProducts/${prod.id}/workflows`);
  console.log('=== CI WORKFLOWS ===');
  for (const wf of wfRes.json.data || []) {
    console.log(JSON.stringify({ id: wf.id, attributes: wf.attributes }, null, 2));
  }

  // Also check exact review validation errors on appStoreVersion right now
  const version = await getEditableVersion(app.id);
  const existingSubs = await asc('GET', `/v1/apps/${app.id}/reviewSubmissions?filter[state]=READY_FOR_REVIEW,UNRESOLVED_ISSUES`, undefined, { allowError: true });
  const subId = existingSubs.ok ? existingSubs.json.data?.[0]?.id : null;
  if (subId) {
    const check = await asc('POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: subId } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } },
        },
      },
    }, { allowError: true });
    console.log('=== REVIEW VALIDATION CHECK ===');
    console.log(JSON.stringify(check.json, null, 2));
  }
}

async function runCiEnableAppStore() {
  const app = await getApp();
  const prodRes = await asc('GET', `/v1/apps/${app.id}/ciProduct`);
  const prod = prodRes.json.data;
  const wfRes = await asc('GET', `/v1/ciProducts/${prod.id}/workflows`);
  const workflows = wfRes.json.data || [];
  if (workflows.length === 0) throw new Error('No Xcode Cloud workflows found.');

  let targetWf = workflows.find((w) =>
    (w.attributes.actions || []).some(
      (a) => a.actionType === 'ARCHIVE' && a.buildDistributionAudience === 'APP_STORE_ELIGIBLE',
    ),
  );

  const templateWf = workflows.find((w) => w.attributes.isEnabled) || workflows[0];
  const fullTpl = await asc(
    'GET',
    `/v1/ciWorkflows/${templateWf.id}?include=product,repository,xcodeVersion,macOsVersion`,
  );
  const rels = fullTpl.json.data.relationships || {};
  const repoId = rels.repository?.data?.id;

  if (!targetWf) {
    const created = await asc('POST', '/v1/ciWorkflows', {
      data: {
        type: 'ciWorkflows',
        attributes: {
          name: 'App Store Release',
          description: 'Genera compilaciones elegibles para App Store (APP_STORE_ELIGIBLE) de Neo iOS.',
          isEnabled: true,
          clean: true,
          containerFilePath: templateWf.attributes.containerFilePath || 'ios/CuyPay.xcodeproj',
          manualBranchStartCondition: {
            source: {
              isAllMatch: false,
              patterns: [{ pattern: 'main', isPrefix: false }],
            },
          },
          actions: [
            {
              name: 'Archive - iOS App Store',
              actionType: 'ARCHIVE',
              destination: null,
              buildDistributionAudience: 'APP_STORE_ELIGIBLE',
              testConfiguration: null,
              scheme: 'CuyPay-Prod',
              platform: 'IOS',
              isRequiredToPass: true,
            },
          ],
        },
        relationships: {
          product: { data: { type: 'ciProducts', id: prod.id } },
          repository: { data: { type: 'scmRepositories', id: repoId } },
          xcodeVersion: { data: { type: 'ciXcodeVersions', id: rels.xcodeVersion?.data?.id } },
          macOsVersion: { data: { type: 'ciMacOsVersions', id: rels.macOsVersion?.data?.id } },
        },
      },
    });
    targetWf = created.json.data;
    console.log(`✓ Created Xcode Cloud workflow "${targetWf.attributes.name}" (${targetWf.id}) with APP_STORE_ELIGIBLE`);
  } else {
    console.log(`✓ Reusing existing APP_STORE_ELIGIBLE workflow "${targetWf.attributes.name}" (${targetWf.id})`);
  }

  // Trigger a fresh APP_STORE_ELIGIBLE build run on main
  let gitRefId = null;
  if (repoId) {
    const refsRes = await asc('GET', `/v1/scmRepositories/${repoId}/gitReferences?limit=50`);
    const mainRef = (refsRes.json.data || []).find(
      (r) => r.attributes.name === 'main' && r.attributes.kind === 'BRANCH',
    );
    gitRefId = mainRef?.id || null;
  }

  const runRes = await asc('POST', '/v1/ciBuildRuns', {
    data: {
      type: 'ciBuildRuns',
      relationships: {
        workflow: { data: { type: 'ciWorkflows', id: targetWf.id } },
        ...(gitRefId ? { sourceBranchOrTag: { data: { type: 'scmGitReferences', id: gitRefId } } } : {}),
      },
    },
  });
  const buildRun = runRes.json.data;
  console.log(`✓ Triggered Xcode Cloud APP_STORE_ELIGIBLE build run #${buildRun.attributes.number} (${buildRun.id}) status=${buildRun.attributes.executionProgress}`);
}

async function runWaitAndAttach() {
  const app = await getApp();
  const prodRes = await asc('GET', `/v1/apps/${app.id}/ciProduct`);
  const wfRes = await asc('GET', `/v1/ciProducts/${prodRes.json.data.id}/workflows`);
  const targetWf = (wfRes.json.data || []).find((w) =>
    (w.attributes.actions || []).some(
      (a) => a.actionType === 'ARCHIVE' && a.buildDistributionAudience === 'APP_STORE_ELIGIBLE',
    ),
  );
  if (!targetWf) throw new Error('No APP_STORE_ELIGIBLE Xcode Cloud workflow found.');

  // Wait up to 20 minutes for latest run on App Store Release workflow to finish AND build to become VALID
  for (let i = 1; i <= 48; i++) {
    const runsRes = await asc('GET', `/v1/ciWorkflows/${targetWf.id}/buildRuns?sort=-number&limit=1`);
    const latestRun = runsRes.json.data?.[0];
    const progress = latestRun?.attributes?.executionProgress;
    const status = latestRun?.attributes?.completionStatus;
    const runNum = latestRun?.attributes?.number;

    const buildsRes = await asc('GET', `/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=10`);
    const eligible = (buildsRes.json.data || []).find(
      (b) =>
        b.attributes.buildAudienceType === 'APP_STORE_ELIGIBLE' &&
        b.attributes.processingState === 'VALID' &&
        !b.attributes.expired,
    );

    if (eligible) {
      console.log(`✓ Found APP_STORE_ELIGIBLE VALID BUILD ${eligible.attributes.version} (${eligible.id})`);
      const version = await getEditableVersion(app.id);
      await asc('PATCH', `/v1/appStoreVersions/${version.id}/relationships/build`, {
        data: { type: 'builds', id: eligible.id },
      });
      console.log(`✓ ATTACHED BUILD ${eligible.attributes.version} to Version ${version.attributes.versionString} (${version.id})!`);
      await runCiAudit();
      return;
    }

    if (progress === 'COMPLETE' && status && status !== 'SUCCEEDED') {
      throw new Error(`Xcode Cloud build run #${runNum} ended with completionStatus=${status}`);
    }

    console.log(`[${i}/48] Xcode Cloud run #${runNum}: progress=${progress} status=${status || 'running'} · waiting for APP_STORE_ELIGIBLE VALID build...`);
    await new Promise((r) => setTimeout(r, 25_000));
  }
  throw new Error('Timed out waiting for APP_STORE_ELIGIBLE VALID build.');
}

try {
  if (ACTION === 'audit') {
    await runAudit();
  } else if (ACTION === 'ci_audit') {
    await runCiAudit();
  } else if (ACTION === 'ci_enable_appstore') {
    await runCiEnableAppStore();
  } else if (ACTION === 'wait_and_attach') {
    await runWaitAndAttach();
  } else if (ACTION === 'prepare') {
    await runPrepare();
  } else if (ACTION === 'upload_screenshots') {
    await runUploadScreenshots();
  } else if (ACTION === 'submit') {
    await runSubmit();
  } else if (ACTION === 'all') {
    await runPrepare();
    if (fs.existsSync(path.resolve(process.env.ASC_SCREENSHOTS_DIR || 'docs/appstore/screenshots'))) {
      await runUploadScreenshots();
    }
    await runSubmit();
  } else {
    throw new Error(`Unknown action: ${ACTION}`);
  }
} catch (err) {
  console.error('ERROR:', err.message);
  process.exit(1);
}
