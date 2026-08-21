import { writeFile } from 'node:fs/promises';

const RPC = 'https://rpc.mainnet.x1.xyz/';
const PROGRAM = 'BtEdQBkQQMs1u1wFaMutrzVu54FyQrVWaRf2qpbxWqi4';
const BEE = '7qV75Nyk7JBvYpHLTeVHP4vxcoSGAbZfekYpPg2oY2Ua';
const X1X = '7z2PRr3SXJsVpvpqSnvMphjbwpWgigFXpXoozqjc3N46';
const CLAIM = '7b00b0c70a6f9245';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const OUTPUT = new URL('../beederboard-data.json', import.meta.url);

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function request(payload, attempts = 5) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
      const result = await response.json();
      if (!Array.isArray(result) && result.error) throw new Error(result.error.message || 'RPC error');
      return result;
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts) await wait(400 * (2 ** attempt));
    }
  }
  throw lastError;
}

async function rpc(method, params) {
  const response = await request({ jsonrpc: '2.0', id: 1, method, params });
  return response.result;
}

async function allSignatures() {
  const rows = [];
  let before;
  for (;;) {
    const options = { limit: 1000, commitment: 'finalized' };
    if (before) options.before = before;
    const page = await rpc('getSignaturesForAddress', [PROGRAM, options]);
    rows.push(...page.filter(entry => entry?.signature && !entry.err));
    process.stdout.write(`\rFinalized program signatures: ${rows.length}`);
    if (page.length < 1000) break;
    before = page.at(-1)?.signature;
    if (!before) break;
  }
  process.stdout.write('\n');
  return rows;
}

async function transactionBatch(entries) {
  const payload = entries.map((entry, id) => ({
    jsonrpc: '2.0', id, method: 'getTransaction', params: [entry.signature, {
      commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0,
    }],
  }));
  const response = await request(payload);
  const byId = new Map(response.map(item => [item.id, item]));
  return entries.map((entry, id) => {
    const item = byId.get(id);
    if (item?.error) throw new Error(`${entry.signature}: ${item.error.message || 'RPC error'}`);
    if (!item?.result) throw new Error(`${entry.signature}: finalized transaction unavailable`);
    return item.result;
  });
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
  return { signature, wallet: signer, wave, burnedRaw };
}

function aggregate(claims) {
  const rows = new Map();
  for (const claim of claims) {
    const row = rows.get(claim.wallet) || { wallet: claim.wallet, highestWave: 0, burnedRaw: 0n, claims: 0 };
    row.highestWave = Math.max(row.highestWave, claim.wave);
    row.burnedRaw += claim.burnedRaw;
    row.claims += 1;
    rows.set(claim.wallet, row);
  }
  return [...rows.values()]
    .sort((a, b) => b.highestWave - a.highestWave
      || (b.burnedRaw > a.burnedRaw ? 1 : b.burnedRaw < a.burnedRaw ? -1 : a.wallet.localeCompare(b.wallet)))
    .map(row => ({ ...row, burnedRaw: row.burnedRaw.toString() }));
}

const signatures = await allSignatures();
if (!signatures.length) throw new Error('No finalized shared-program signatures found');
const claims = [];
for (let offset = 0; offset < signatures.length; offset += 25) {
  const batch = signatures.slice(offset, offset + 25);
  const transactions = await transactionBatch(batch);
  transactions.forEach((transaction, index) => {
    const claim = classify(batch[index].signature, transaction);
    if (claim) claims.push(claim);
  });
  process.stdout.write(`\rFinalized transactions decoded: ${Math.min(offset + batch.length, signatures.length)}/${signatures.length} · HoneyBound Claims: ${claims.length}`);
}
process.stdout.write('\n');

const entries = aggregate(claims);
const snapshot = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  commitment: 'finalized',
  checkpoint: signatures[0].signature,
  checkpointSlot: signatures[0].slot,
  program: PROGRAM,
  claimDiscriminator: CLAIM,
  signaturesScanned: signatures.length,
  claimsIncluded: claims.length,
  addresses: entries.length,
  entries,
};
await writeFile(OUTPUT, `${JSON.stringify(snapshot, null, 2)}\n`);
console.log(`Wrote ${OUTPUT.pathname}: ${entries.length} addresses, ${claims.length} finalized Claims.`);
