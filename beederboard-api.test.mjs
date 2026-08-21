import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const endpointUrl = new URL('./api/beederboard.js', import.meta.url);
const endpointPath = fileURLToPath(endpointUrl);
const PROGRAM = 'BtEdQBkQQMs1u1wFaMutrzVu54FyQrVWaRf2qpbxWqi4';
const BEE = '7qV75Nyk7JBvYpHLTeVHP4vxcoSGAbZfekYpPg2oY2Ua';
const X1X = '7z2PRr3SXJsVpvpqSnvMphjbwpWgigFXpXoozqjc3N46';

test('shared BEEderboard endpoint is GET-only, finalized, and protected by shared stale-on-error caching', () => {
  assert.ok(existsSync(endpointUrl), 'api/beederboard.js must exist');
  const source = readFileSync(endpointPath, 'utf8');
  const handler = require(endpointPath);
  assert.equal(typeof handler, 'function');
  assert.match(source, /commitment:\s*'finalized'/);
  assert.match(source, /s-maxage=/);
  assert.match(source, /stale-while-revalidate=/);
  assert.match(source, /stale-if-error=/);
  assert.match(source, /req\.method !== 'GET'/);
});

test('BEEderboard tests and historical builder are excluded from the public deployment', () => {
  const ignored = readFileSync(new URL('./.vercelignore', import.meta.url), 'utf8');
  assert.match(ignored, /^\/beederboard-api\.test\.mjs$/m);
  assert.match(ignored, /^\/test\.mjs$/m);
  assert.match(ignored, /^\/scripts$/m);
});

function jsonResponse(body, { status = 200, retryAfter = null } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => name.toLowerCase() === 'retry-after' ? retryAfter : null },
    async json() { return body; },
  };
}

function encodeBase58(bytes) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const digits = [0];
  for (const byte of bytes) {
    let carry = byte;
    for (let index = 0; index < digits.length; index += 1) {
      carry += digits[index] << 8;
      digits[index] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  let output = '';
  for (let index = 0; index < bytes.length - 1 && bytes[index] === 0; index += 1) output += '1';
  return output + digits.reverse().map(digit => alphabet[digit]).join('');
}

function claimTransaction(wave, { burnedRaw = null, mintedRaw = null } = {}) {
  const data = Buffer.alloc(16);
  Buffer.from('7b00b0c70a6f9245', 'hex').copy(data, 0);
  data.writeBigUInt64LE(BigInt(wave), 8);
  const wallet = 'Wallet111111111111111111111111111111111111';
  return {
    meta: { err: null, innerInstructions: [{ instructions: [
      { parsed: { type: 'burnChecked', info: { mint: BEE, authority: wallet, tokenAmount: { amount: burnedRaw || String(BigInt(wave) * 100n * 1_000_000_000n) } } } },
      { parsed: { type: 'mintTo', info: { mint: X1X, amount: mintedRaw || String(BigInt(wave) * 1000n * 1_000_000_000n) } } },
    ] }] },
    transaction: { message: { accountKeys: [{ pubkey: wallet, signer: true }], instructions: [
      { programId: PROGRAM, data: encodeBase58(data) },
    ] } },
  };
}

test('shared endpoint accepts only exact atomic HoneyBound Claim economics', () => {
  const { classify } = require(endpointPath)._test;
  assert.equal(classify('valid', claimTransaction(3))?.burnedRaw, '300000000000');
  assert.equal(classify('wrong-burn', claimTransaction(3, { burnedRaw: '1' })), null);
  assert.equal(classify('wrong-mint', claimTransaction(3, { mintedRaw: '1' })), null);
});

test('shared refresh retries 429, batches transaction reads, and advances only after the delta is complete', async () => {
  const handler = require(endpointPath);
  const base = {
    schema: 1,
    generatedAt: '2026-08-14T00:00:00.000Z',
    commitment: 'finalized',
    checkpoint: 'old-checkpoint',
    checkpointSlot: 100,
    program: 'BtEdQBkQQMs1u1wFaMutrzVu54FyQrVWaRf2qpbxWqi4',
    claimDiscriminator: '7b00b0c70a6f9245',
    signaturesScanned: 10,
    claimsIncluded: 1,
    addresses: 1,
    entries: [{ wallet: 'WalletA', highestWave: 2, burnedRaw: '200000000000', claims: 1 }],
  };
  const bodies = [];
  let request = 0;
  const fetchImpl = async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    request += 1;
    if (request === 1) return jsonResponse({}, { status: 429, retryAfter: '0' });
    if (request === 2) return jsonResponse({ result: [
      { signature: 'new-finalized', slot: 200, err: null },
      { signature: 'old-checkpoint', slot: 100, err: null },
    ] });
    return jsonResponse([{ id: 0, result: {
      blockTime: 1,
      meta: { err: null, innerInstructions: [] },
      transaction: { message: { accountKeys: ['WalletA'], instructions: [] } },
    } }]);
  };
  const delays = [];
  const latest = await handler._test.latestBEEderboard(base, {
    fetchImpl,
    waitImpl: async milliseconds => delays.push(milliseconds),
    now: () => new Date('2026-08-18T12:00:00.000Z'),
  });

  assert.equal(latest.checkpoint, 'new-finalized');
  assert.equal(latest.checkpointSlot, 200);
  assert.equal(latest.signaturesScanned, 11);
  assert.deepEqual(latest.entries, base.entries);
  assert.ok(delays.length >= 1, '429 must trigger backoff');
  assert.ok(Array.isArray(bodies.at(-1)), 'transaction reads must use one JSON-RPC batch');
  assert.equal(bodies.at(-1).length, 1);
});

test('an unavailable finalized transaction fails the whole delta without returning an advanced board', async () => {
  const { latestBEEderboard } = require(endpointPath)._test;
  const base = {
    schema: 1, generatedAt: '2026-08-14T00:00:00.000Z', commitment: 'finalized',
    checkpoint: 'old-checkpoint', checkpointSlot: 100, program: PROGRAM,
    claimDiscriminator: '7b00b0c70a6f9245', signaturesScanned: 10,
    claimsIncluded: 0, addresses: 0, entries: [],
  };
  let request = 0;
  const fetchImpl = async () => {
    request += 1;
    if (request === 1) return jsonResponse({ result: [
      { signature: 'new-finalized', slot: 200, err: null },
      { signature: 'old-checkpoint', slot: 100, err: null },
    ] });
    return jsonResponse([{ id: 0, result: null }]);
  };
  await assert.rejects(
    latestBEEderboard(base, { fetchImpl, waitImpl: async () => {} }),
    /finalized transaction unavailable/,
  );
});
