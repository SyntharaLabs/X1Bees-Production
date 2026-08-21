'use strict';

const BASE_SNAPSHOT = require('../beederboard-data.json');
const RPC_URL = 'https://rpc.mainnet.x1.xyz/';
const PROGRAM = 'BtEdQBkQQMs1u1wFaMutrzVu54FyQrVWaRf2qpbxWqi4';
const BEE = '7qV75Nyk7JBvYpHLTeVHP4vxcoSGAbZfekYpPg2oY2Ua';
const X1X = '7z2PRr3SXJsVpvpqSnvMphjbwpWgigFXpXoozqjc3N46';
const CLAIM = '7b00b0c70a6f9245';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BATCH_SIZE = 25;
const MAX_SIGNATURE_PAGES = 20;

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function requestJson(payload, {
  fetchImpl = globalThis.fetch,
  waitImpl = wait,
  attempts = 6,
} = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchImpl(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const error = new Error(`X1 RPC HTTP ${response.status}`);
        error.status = response.status;
        error.retryAfter = response.headers?.get?.('retry-after');
        throw error;
      }
      const result = await response.json();
      if (!Array.isArray(result) && result?.error) throw new Error(result.error.message || 'X1 RPC error');
      return result;
    } catch (error) {
      lastError = error;
      if (attempt + 1 >= attempts) break;
      const retryable = error?.status === 429 || error?.status >= 500 || !Number.isInteger(error?.status);
      if (!retryable) break;
      const retryAfterSeconds = Number(error?.retryAfter);
      const delay = Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
        ? retryAfterSeconds * 1000
        : Math.min(5000, 250 * (2 ** attempt));
      await waitImpl(delay);
    }
  }
  throw lastError;
}

async function rpc(method, params, dependencies) {
  const response = await requestJson({ jsonrpc: '2.0', id: 1, method, params }, dependencies);
  return response.result;
}

async function transactionBatch(entries, dependencies) {
  const payload = entries.map((entry, id) => ({
    jsonrpc: '2.0',
    id,
    method: 'getTransaction',
    params: [entry.signature, {
      commitment: 'finalized',
      encoding: 'jsonParsed',
      maxSupportedTransactionVersion: 0,
    }],
  }));
  const response = await requestJson(payload, dependencies);
  if (!Array.isArray(response)) throw new Error('Invalid X1 RPC batch response');
  const byId = new Map(response.map(item => [item.id, item]));
  return entries.map((entry, id) => {
    const item = byId.get(id);
    if (!item) throw new Error(`${entry.signature}: missing batch response`);
    if (item.error) throw new Error(`${entry.signature}: ${item.error.message || 'RPC error'}`);
    if (!item.result) throw new Error(`${entry.signature}: finalized transaction unavailable`);
    return item.result;
  });
}

async function finalizedSignaturesSince(checkpoint, dependencies, maxPages = MAX_SIGNATURE_PAGES) {
  if (!checkpoint) throw new Error('BEEderboard checkpoint is missing');
  const newer = [];
  let before;
  for (let page = 0; page < maxPages; page += 1) {
    const options = { limit: 1000, commitment: 'finalized' };
    if (before) options.before = before;
    const rows = await rpc('getSignaturesForAddress', [PROGRAM, options], dependencies);
    if (!Array.isArray(rows)) throw new Error('Invalid finalized signature response');
    const checkpointIndex = rows.findIndex(row => row?.signature === checkpoint);
    const slice = checkpointIndex >= 0 ? rows.slice(0, checkpointIndex) : rows;
    newer.push(...slice.filter(row => row?.signature && !row.err && Number.isSafeInteger(row.slot)));
    if (checkpointIndex >= 0) return newer;
    if (rows.length < 1000) throw new Error('BEEderboard checkpoint was not found in finalized history');
    before = rows.at(-1)?.signature;
    if (!before) throw new Error('Finalized signature pagination stopped before the checkpoint');
    await (dependencies.waitImpl || wait)(150);
  }
  throw new Error(`BEEderboard checkpoint exceeds ${maxPages * 1000} finalized program transactions`);
}

function keyString(key) {
  if (typeof key === 'string') return key;
  return typeof key?.pubkey === 'string' ? key.pubkey : null;
}

function programId(instruction) {
  return typeof instruction?.programId === 'string' ? instruction.programId : null;
}

function instructions(transaction) {
  return [
    ...(transaction?.transaction?.message?.instructions || []),
    ...(transaction?.meta?.innerInstructions || []).flatMap(group => group?.instructions || []),
  ];
}

function decodeBase58(value) {
  if (typeof value !== 'string' || !value.length) return null;
  const bytes = [0];
  for (const character of value) {
    const digit = ALPHABET.indexOf(character);
    if (digit < 0) return null;
    let carry = digit;
    for (let index = 0; index < bytes.length; index += 1) {
      carry += bytes[index] * 58;
      bytes[index] = carry & 255;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 255); carry >>= 8; }
  }
  for (let index = 0; index < value.length - 1 && value[index] === '1'; index += 1) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

const hex = bytes => [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');

function u64le(bytes, offset) {
  if (!bytes || bytes.length < offset + 8) return null;
  let value = 0n;
  for (let index = 7; index >= 0; index -= 1) value = (value << 8n) | BigInt(bytes[offset + index]);
  return value;
}

function tokenAmount(instruction, types, mint) {
  const parsed = instruction?.parsed;
  if (!parsed || !types.includes(parsed.type)) return null;
  const info = parsed.info || {};
  if (info.mint !== mint) return null;
  const raw = info.tokenAmount?.amount ?? info.amount;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  return { raw: BigInt(raw), authority: info.authority || info.owner || info.mintAuthority || null };
}

function classify(signature, transaction) {
  if (!transaction || transaction.meta?.err) return null;
  const keys = transaction.transaction?.message?.accountKeys || [];
  const signer = keyString(keys.find(key => typeof key === 'object' && key?.signer === true)) || keyString(keys[0]);
  if (!signer) return null;
  const all = instructions(transaction);
  const claimInstruction = all.find(instruction => {
    if (programId(instruction) !== PROGRAM || typeof instruction.data !== 'string') return false;
    const data = decodeBase58(instruction.data);
    return data?.length === 16 && hex(data.slice(0, 8)) === CLAIM;
  });
  if (!claimInstruction) return null;
  const data = decodeBase58(claimInstruction.data);
  const waveRaw = u64le(data, 8);
  const wave = waveRaw !== null && waveRaw <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(waveRaw) : NaN;
  if (!Number.isSafeInteger(wave) || wave < 1 || wave > 100) return null;
  const burns = all.map(item => tokenAmount(item, ['burn', 'burnChecked'], BEE)).filter(Boolean);
  const mints = all.map(item => tokenAmount(item, ['mintTo', 'mintToChecked'], X1X)).filter(Boolean);
  const burnedRaw = burns.reduce((sum, item) => sum + item.raw, 0n);
  const mintedRaw = mints.reduce((sum, item) => sum + item.raw, 0n);
  const authority = burns.find(item => item.authority)?.authority || signer;
  if (authority !== signer
    || burnedRaw !== BigInt(wave) * 100n * 1_000_000_000n
    || mintedRaw !== BigInt(wave) * 1000n * 1_000_000_000n) return null;
  return { signature, wallet: signer, wave, burnedRaw: burnedRaw.toString() };
}

function aggregate(entries, claims = []) {
  const rows = new Map();
  for (const entry of entries || []) {
    if (!entry?.wallet || !Number.isSafeInteger(entry.highestWave)
      || entry.highestWave < 1 || entry.highestWave > 100 || !/^\d+$/.test(entry.burnedRaw || '')) continue;
    rows.set(entry.wallet, {
      wallet: entry.wallet,
      highestWave: entry.highestWave,
      burnedRaw: BigInt(entry.burnedRaw),
      claims: Number(entry.claims) || 0,
    });
  }
  for (const claim of claims) {
    const row = rows.get(claim.wallet) || { wallet: claim.wallet, highestWave: 0, burnedRaw: 0n, claims: 0 };
    row.highestWave = Math.max(row.highestWave, claim.wave);
    row.burnedRaw += BigInt(claim.burnedRaw);
    row.claims += 1;
    rows.set(claim.wallet, row);
  }
  return [...rows.values()]
    .sort((a, b) => b.highestWave - a.highestWave
      || (b.burnedRaw > a.burnedRaw ? 1 : b.burnedRaw < a.burnedRaw ? -1 : a.wallet.localeCompare(b.wallet)))
    .map(row => ({ ...row, burnedRaw: row.burnedRaw.toString() }));
}

function validateBaseSnapshot(snapshot) {
  if (!snapshot || snapshot.commitment !== 'finalized' || snapshot.program !== PROGRAM
    || snapshot.claimDiscriminator !== CLAIM || !snapshot.checkpoint
    || !Number.isSafeInteger(snapshot.checkpointSlot) || snapshot.checkpointSlot < 1
    || !Array.isArray(snapshot.entries)) throw new Error('Invalid finalized BEEderboard base snapshot');
}

async function latestBEEderboard(baseSnapshot = BASE_SNAPSHOT, {
  fetchImpl = globalThis.fetch,
  waitImpl = wait,
  now = () => new Date(),
} = {}) {
  validateBaseSnapshot(baseSnapshot);
  const dependencies = { fetchImpl, waitImpl };
  const signatures = await finalizedSignaturesSince(baseSnapshot.checkpoint, dependencies);
  if (!signatures.length) return { ...baseSnapshot, source: 'snapshot+finalized-rpc-delta', deltaSignatures: 0, deltaClaims: 0 };

  const claims = [];
  for (let offset = 0; offset < signatures.length; offset += BATCH_SIZE) {
    const batch = signatures.slice(offset, offset + BATCH_SIZE);
    const transactions = await transactionBatch(batch, dependencies);
    transactions.forEach((transaction, index) => {
      const claim = classify(batch[index].signature, transaction);
      if (claim) claims.push(claim);
    });
    if (offset + BATCH_SIZE < signatures.length) await waitImpl(100);
  }

  const entries = aggregate(baseSnapshot.entries, claims);
  return {
    ...baseSnapshot,
    generatedAt: now().toISOString(),
    checkpoint: signatures[0].signature,
    checkpointSlot: signatures[0].slot,
    signaturesScanned: Number(baseSnapshot.signaturesScanned || 0) + signatures.length,
    claimsIncluded: entries.reduce((sum, row) => sum + row.claims, 0),
    addresses: entries.length,
    entries,
    source: 'snapshot+finalized-rpc-delta',
    deltaSignatures: signatures.length,
    deltaClaims: claims.length,
  };
}

async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    const snapshot = await latestBEEderboard();
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=15, stale-while-revalidate=45, stale-if-error=86400');
    return res.status(200).json(snapshot);
  } catch (error) {
    console.error('BEEderboard API:', error?.message || String(error));
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'BEEderboard refresh unavailable' });
  }
}

module.exports = handler;
module.exports._test = {
  requestJson,
  finalizedSignaturesSince,
  transactionBatch,
  classify,
  aggregate,
  latestBEEderboard,
};
module.exports.config = { maxDuration: 60 };
