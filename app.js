const BEE_MINT = '7qV75Nyk7JBvYpHLTeVHP4vxcoSGAbZfekYpPg2oY2Ua';
const XDEX_PROGRAM = 'sEsYH97wqmfnkzHedjNcw3zyJdPvUmsa9AixhS4b4fN';
const HONEYBOUND_PROGRAM = 'BtEdQBkQQMs1u1wFaMutrzVu54FyQrVWaRf2qpbxWqi4';
const X1X_MINT = '7z2PRr3SXJsVpvpqSnvMphjbwpWgigFXpXoozqjc3N46';
const HONEYBOUND_CLAIM_DISCRIMINATOR = '7b00b0c70a6f9245';
const X1_RPC = 'https://rpc.mainnet.x1.xyz/';
const X1BENCH_BASE = 'https://x1bench.vercel.app/?network=mainnet#';
const X1BENCH_ADDRESS_BASE = 'https://x1bench.vercel.app/?network=mainnet#';
const BEE_DECIMALS = 9;
const BEE_INITIAL_SUPPLY_RAW = 1_000_000_000_000_000_000n;
const POLL_INTERVAL_MS = 12000;
const FEED_LIMIT = 5;
const BEEDERBOARD_CACHE_KEY = 'x1bees:beederboard:finalized:v1';
const HONEYBOUND_PATH = '/honeybound/';
const HONEYBOUND_BRIDGE_META = '__x1BeesHoneyboundBridge';

const activityFeed = document.querySelector('#activityFeed');
const activityFreshness = document.querySelector('#activityFreshness');
const activityPanel = document.querySelector('.activity-panel');
const activityToast = document.querySelector('#activityToast');
const activityToastKicker = document.querySelector('#activityToastKicker');
const activityToastTitle = document.querySelector('#activityToastTitle');
const activityToastDetail = document.querySelector('#activityToastDetail');
const wakeHive = document.querySelector('#wakeHive');
const hiveVideo = document.querySelector('#hiveVideo');
const heroMedia = document.querySelector('#heroMedia');
const mediaNote = document.querySelector('#mediaNote');
const toast = document.querySelector('#toast');
const honeyboundFrame = document.querySelector('#honeyboundFrame');
const honeyboundLaunch = document.querySelector('#honeyboundLaunch');
const playHoneybound = document.querySelector('#playHoneybound');
const burnTotalValue = document.querySelector('#burnTotalValue');
const burnTotalFreshness = document.querySelector('#burnTotalFreshness');
const beederboardPanel = document.querySelector('.beederboard-panel');
const beederboardBody = document.querySelector('#beederboardBody');
const beederboardFreshness = document.querySelector('#beederboardFreshness');

let activityEvents = [];
let seenSignatures = new Set();
let pollTimer = null;
let activityPolling = false;
let activityToastTimer = null;
let toastTimer = null;
let burnTotalRefreshing = false;
let lastVerifiedBurnRaw = null;
let burnTotalAnimationTimer = null;
let burnTotalAnimationTimeout = null;
let beederboardEntries = [];
let beederboardCheckpoint = null;
let beederboardCheckpointSlot = 0;
let beederboardRefreshing = false;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

function shortAddress(address) {
  if (!address || address.length < 10) return address || 'Unknown wallet';
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function x1BenchUrl(signature) {
  return `${X1BENCH_BASE}${encodeURIComponent(signature)}`;
}

async function rpc(method, params) {
  const response = await fetch(X1_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params })
  });
  if (!response.ok) throw new Error(`X1 RPC returned ${response.status}`);
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || 'X1 RPC request failed');
  return payload.result;
}

async function rpcBatch(method, paramsList) {
  if (!Array.isArray(paramsList) || !paramsList.length) return [];
  const firstId = Date.now();
  const requests = paramsList.map((params, index) => ({
    jsonrpc: '2.0', id: firstId + index, method, params
  }));
  const response = await fetch(X1_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(requests)
  });
  if (!response.ok) throw new Error(`X1 RPC batch returned ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload)) throw new Error('Invalid X1 RPC batch response');
  const byId = new Map(payload.map(item => [item.id, item]));
  return requests.map(request => {
    const item = byId.get(request.id);
    if (!item) throw new Error(`Missing X1 RPC batch response ${request.id}`);
    if (item.error) throw new Error(item.error.message || 'X1 RPC batch request failed');
    return item.result;
  });
}

function accountKeyString(key) {
  if (typeof key === 'string') return key;
  if (typeof key?.pubkey === 'string') return key.pubkey;
  if (typeof key?.pubkey?.toBase58 === 'function') return key.pubkey.toBase58();
  return null;
}

function instructionProgramId(instruction) {
  const value = instruction?.programId;
  if (typeof value === 'string') return value;
  if (typeof value?.toBase58 === 'function') return value.toBase58();
  return null;
}

function allInstructions(transaction) {
  const outer = transaction?.transaction?.message?.instructions || [];
  const inner = (transaction?.meta?.innerInstructions || [])
    .flatMap((group) => group?.instructions || []);
  return [...outer, ...inner];
}

function decodeBase58(value) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  if (typeof value !== 'string' || !value.length) return null;
  const bytes = [0];
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) return null;
    let carry = digit;
    for (let index = 0; index < bytes.length; index += 1) {
      carry += bytes[index] * 58;
      bytes[index] = carry & 255;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 255);
      carry >>= 8;
    }
  }
  for (let index = 0; index < value.length - 1 && value[index] === '1'; index += 1) bytes.push(0);
  return Uint8Array.from(bytes.reverse());
}

function bytesHex(bytes) {
  return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
}

function littleEndianU64(bytes, offset = 0) {
  if (!(bytes instanceof Uint8Array) || bytes.length < offset + 8) return null;
  let value = 0n;
  for (let index = 7; index >= 0; index -= 1) value = (value << 8n) | BigInt(bytes[offset + index]);
  return value;
}

function parsedTokenAmount(instruction, types, mint) {
  const parsed = instruction?.parsed;
  if (!parsed || !types.includes(parsed.type)) return null;
  const info = parsed.info || {};
  if (info.mint !== mint) return null;
  const raw = info.tokenAmount?.amount ?? info.amount;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  return { raw: BigInt(raw), authority: info.authority || info.owner || info.mintAuthority || null };
}

function classifyHoneyBoundClaim(signature, transaction) {
  if (!signature || !transaction || transaction.meta?.err) return null;
  const keys = transaction.transaction?.message?.accountKeys || [];
  const signer = accountKeyString(keys.find(key => typeof key === 'object' && key?.signer === true)) || accountKeyString(keys[0]);
  if (!signer) return null;
  const instructions = allInstructions(transaction);
  const claim = instructions.find(instruction => {
    if (instructionProgramId(instruction) !== HONEYBOUND_PROGRAM || typeof instruction?.data !== 'string') return false;
    const data = decodeBase58(instruction.data);
    return data?.length === 16 && bytesHex(data.slice(0, 8)) === HONEYBOUND_CLAIM_DISCRIMINATOR;
  });
  if (!claim) return null;
  const claimData = decodeBase58(claim.data);
  const waveRaw = littleEndianU64(claimData, 8);
  const wave = waveRaw === null || waveRaw > BigInt(Number.MAX_SAFE_INTEGER) ? NaN : Number(waveRaw);
  if (!Number.isSafeInteger(wave) || wave < 1 || wave > 100) return null;

  const burns = instructions.map(instruction => parsedTokenAmount(instruction, ['burn', 'burnChecked'], BEE_MINT)).filter(Boolean);
  const mints = instructions.map(instruction => parsedTokenAmount(instruction, ['mintTo', 'mintToChecked'], X1X_MINT)).filter(Boolean);
  const burnedRaw = burns.reduce((sum, item) => sum + item.raw, 0n);
  const mintedRaw = mints.reduce((sum, item) => sum + item.raw, 0n);
  const expectedBurnRaw = BigInt(wave) * 100n * (10n ** BigInt(BEE_DECIMALS));
  const expectedMintRaw = BigInt(wave) * 1000n * (10n ** 9n);
  const burnAuthority = burns.find(item => item.authority)?.authority || signer;
  if (burnedRaw !== expectedBurnRaw || mintedRaw !== expectedMintRaw || burnAuthority !== signer) return null;
  return { signature, wallet: signer, wave, burnedRaw: burnedRaw.toString(), blockTime: transaction.blockTime || 0 };
}

function aggregateBEEderboard(entries = [], claims = []) {
  const wallets = new Map();
  for (const entry of entries) {
    if (!entry?.wallet || !Number.isSafeInteger(entry.highestWave) || entry.highestWave < 1 || entry.highestWave > 100 || !/^\d+$/.test(entry.burnedRaw || '')) continue;
    wallets.set(entry.wallet, { wallet: entry.wallet, highestWave: entry.highestWave, burnedRaw: BigInt(entry.burnedRaw), claims: Number(entry.claims) || 0 });
  }
  for (const claim of claims) {
    if (!claim?.wallet || !Number.isSafeInteger(claim.wave) || !/^\d+$/.test(claim.burnedRaw || '')) continue;
    const current = wallets.get(claim.wallet) || { wallet: claim.wallet, highestWave: 0, burnedRaw: 0n, claims: 0 };
    current.highestWave = Math.max(current.highestWave, claim.wave);
    current.burnedRaw += BigInt(claim.burnedRaw);
    current.claims += 1;
    wallets.set(claim.wallet, current);
  }
  return [...wallets.values()]
    .sort((left, right) => right.highestWave - left.highestWave
      || (right.burnedRaw > left.burnedRaw ? 1 : right.burnedRaw < left.burnedRaw ? -1 : left.wallet.localeCompare(right.wallet)))
    .map(entry => ({ ...entry, burnedRaw: entry.burnedRaw.toString() }));
}

function applyBEEderboardSnapshot(snapshot, { persist = true } = {}) {
  if (!snapshot?.checkpoint || !Number.isSafeInteger(snapshot.checkpointSlot)
    || snapshot.checkpointSlot < 1 || !Array.isArray(snapshot.entries)) return false;
  if (snapshot.checkpointSlot < beederboardCheckpointSlot) return false;
  beederboardEntries = aggregateBEEderboard(snapshot.entries);
  beederboardCheckpoint = snapshot.checkpoint;
  beederboardCheckpointSlot = snapshot.checkpointSlot;
  renderBEEderboard();
  if (persist) {
    try {
      localStorage.setItem(BEEDERBOARD_CACHE_KEY, JSON.stringify(snapshot));
    } catch {}
  }
  return true;
}

function loadCachedBEEderboard() {
  try {
    const snapshot = JSON.parse(localStorage.getItem(BEEDERBOARD_CACHE_KEY) || 'null');
    return applyBEEderboardSnapshot(snapshot, { persist: false });
  } catch {
    return false;
  }
}

async function fetchBEEderboardSnapshot(url, cache = 'no-store') {
  const response = await fetch(url, { cache });
  if (!response.ok) throw new Error(`BEEderboard returned ${response.status}`);
  const snapshot = await response.json();
  if (!snapshot?.checkpoint || !Number.isSafeInteger(snapshot.checkpointSlot)
    || snapshot.checkpointSlot < 1 || !Array.isArray(snapshot.entries)) {
    throw new Error('Invalid BEEderboard response');
  }
  return snapshot;
}

function x1BenchAddressUrl(address) {
  return `${X1BENCH_ADDRESS_BASE}${encodeURIComponent(address)}`;
}

function renderBEEderboard() {
  if (!beederboardBody) return;
  beederboardBody.replaceChildren();
  if (!beederboardEntries.length) {
    const row = document.createElement('tr'), cell = document.createElement('td');
    cell.colSpan = 4;
    cell.textContent = 'No finalized HoneyBound Claims found yet.';
    row.append(cell);
    beederboardBody.append(row);
    return;
  }
  beederboardEntries.forEach((entry, index) => {
    const row = document.createElement('tr');
    const rank = document.createElement('td'); rank.textContent = String(index + 1);
    const addressCell = document.createElement('td');
    const address = document.createElement('a');
    address.className = 'beederboard-address';
    address.href = x1BenchAddressUrl(entry.wallet);
    address.target = '_blank'; address.rel = 'noopener noreferrer';
    address.textContent = shortAddress(entry.wallet);
    address.title = entry.wallet;
    address.setAttribute('aria-label', `${entry.wallet}. Open address on X1Bench.`);
    addressCell.append(address);
    const wave = document.createElement('td'); wave.className = 'beederboard-wave'; wave.textContent = `Wave ${entry.highestWave}`;
    const burned = document.createElement('td'); burned.className = 'beederboard-burn'; burned.textContent = `${formatBeeAmount(entry.burnedRaw)} BEE`;
    row.append(rank, addressCell, wave, burned);
    beederboardBody.append(row);
  });
}

function rawBeeBalance(entries, owner) {
  return (entries || []).reduce((sum, entry) => {
    if (entry?.mint !== BEE_MINT || entry?.owner !== owner) return sum;
    const raw = entry?.uiTokenAmount?.amount;
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return sum;
    return sum + BigInt(raw);
  }, 0n);
}

function parsedBurn(instruction) {
  const parsed = instruction?.parsed;
  if (!parsed || !['burn', 'burnChecked'].includes(parsed.type)) return null;
  const info = parsed.info || {};
  if (info.mint !== BEE_MINT) return null;
  const tokenAmount = info.tokenAmount || {};
  const raw = tokenAmount.amount ?? info.amount;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  return {
    raw: BigInt(raw),
    decimals: Number.isInteger(tokenAmount.decimals) ? tokenAmount.decimals : BEE_DECIMALS,
    authority: info.authority || info.owner || null
  };
}

function classifyBeeTransaction(signature, transaction) {
  if (!transaction || transaction.meta?.err) return null;

  const keys = transaction.transaction?.message?.accountKeys || [];
  const signer = accountKeyString(keys.find((key) => typeof key === 'object' && key?.signer === true))
    || accountKeyString(keys[0]);
  const instructions = allInstructions(transaction);
  const burns = instructions.map(parsedBurn).filter(Boolean);

  if (burns.length) {
    const amountRaw = burns.reduce((sum, burn) => sum + burn.raw, 0n);
    const authority = burns.find((burn) => burn.authority)?.authority || signer;
    return {
      signature,
      blockTime: transaction.blockTime || 0,
      kind: 'burn',
      title: 'BEE burned',
      amountRaw: amountRaw.toString(),
      decimals: burns[0].decimals,
      wallet: authority,
      detail: `${shortAddress(authority)} permanently burned BEE`,
      href: x1BenchUrl(signature)
    };
  }

  if (!signer) return null;
  const before = rawBeeBalance(transaction.meta?.preTokenBalances, signer);
  const after = rawBeeBalance(transaction.meta?.postTokenBalances, signer);
  const delta = after - before;
  const xdexInstructionCount = instructions
    .filter((instruction) => instructionProgramId(instruction) === XDEX_PROGRAM).length;
  const hasXdex = xdexInstructionCount > 0;

  if (xdexInstructionCount > 1 && delta !== 0n) {
    const absoluteDelta = delta > 0n ? delta : -delta;
    const sign = delta > 0n ? '+' : '-';
    return {
      signature,
      blockTime: transaction.blockTime || 0,
      kind: 'route',
      title: 'BEE routed on XDEX',
      amountRaw: absoluteDelta.toString(),
      decimals: BEE_DECIMALS,
      wallet: signer,
      detail: `${shortAddress(signer)} finished with ${sign}${formatBeeAmount(absoluteDelta.toString())} BEE net`,
      href: x1BenchUrl(signature)
    };
  }

  if (hasXdex && delta > 0n) {
    return {
      signature,
      blockTime: transaction.blockTime || 0,
      kind: 'buy',
      title: 'Someone bought BEE',
      amountRaw: delta.toString(),
      decimals: BEE_DECIMALS,
      wallet: signer,
      detail: `${shortAddress(signer)} gained BEE through XDEX`,
      href: x1BenchUrl(signature)
    };
  }

  if (hasXdex && delta < 0n) {
    return {
      signature,
      blockTime: transaction.blockTime || 0,
      kind: 'sell',
      title: 'BEE traded on XDEX',
      amountRaw: (-delta).toString(),
      decimals: BEE_DECIMALS,
      wallet: signer,
      detail: `${shortAddress(signer)} moved BEE through XDEX`,
      href: x1BenchUrl(signature)
    };
  }

  if (delta !== 0n) {
    return {
      signature,
      blockTime: transaction.blockTime || 0,
      kind: delta > 0n ? 'receive' : 'send',
      title: delta > 0n ? 'BEE received' : 'BEE sent',
      amountRaw: (delta > 0n ? delta : -delta).toString(),
      decimals: BEE_DECIMALS,
      wallet: signer,
      detail: `${shortAddress(signer)} ${delta > 0n ? 'received' : 'sent'} BEE`,
      href: x1BenchUrl(signature)
    };
  }

  return null;
}

function mergeActivityEvents(existing, incoming) {
  const bySignature = new Map();
  [...incoming, ...existing].forEach((event) => {
    if (event?.signature && !bySignature.has(event.signature)) bySignature.set(event.signature, event);
  });
  return [...bySignature.values()]
    .sort((a, b) => (b.blockTime || 0) - (a.blockTime || 0))
    .slice(0, FEED_LIMIT);
}

function formatBeeAmount(rawValue, decimals = BEE_DECIMALS) {
  const raw = BigInt(rawValue || '0');
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const fraction = (raw % base).toString().padStart(decimals, '0').slice(0, 4).replace(/0+$/, '');
  return `${whole.toLocaleString('en-US')}${fraction ? `.${fraction}` : ''}`;
}

function animateBurnTotal(rawValue) {
  const raw = BigInt(rawValue);
  const target = Number(raw / (10n ** BigInt(BEE_DECIMALS)));
  if (!Number.isSafeInteger(target)) throw new Error('BEE burn total exceeds safe display range');
  const previous = Number(burnTotalValue.dataset.raw || 0);
  burnTotalValue.dataset.raw = String(target);
  clearInterval(burnTotalAnimationTimer);
  clearTimeout(burnTotalAnimationTimeout);
  const render = value => { burnTotalValue.textContent = `${value.toLocaleString('en-US')} BEE`; };
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || previous === target) {
    render(target);
    return;
  }
  const steps = 24;
  const duration = 800;
  let step = 0;
  burnTotalAnimationTimer = setInterval(() => {
    step += 1;
    render(Math.round(previous + (target - previous) * (step / steps)));
    if (step >= steps) {
      clearInterval(burnTotalAnimationTimer);
      burnTotalAnimationTimer = null;
      render(target);
    }
  }, duration / steps);
  burnTotalValue.style.animation = 'burnPop .5s ease-out';
  burnTotalAnimationTimeout = setTimeout(() => { burnTotalValue.style.animation = ''; }, 600);
}

function relativeTime(blockTime) {
  if (!blockTime) return 'Confirmed';
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - blockTime);
  if (seconds < 10) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function eventIcon(kind) {
  if (kind === 'burn') return '🔥';
  if (kind === 'buy') return '↗';
  if (kind === 'route') return '↻';
  if (kind === 'sell') return '↔';
  return 'B';
}

function renderActivityFeed() {
  activityFeed.replaceChildren();
  if (!activityEvents.length) {
    const empty = document.createElement('div');
    empty.className = 'activity-empty';
    empty.textContent = 'No recent confirmed BEE activity found.';
    activityFeed.append(empty);
    return;
  }

  activityEvents.forEach((event) => {
    const link = document.createElement('a');
    link.className = `activity-item ${event.kind}`;
    link.href = event.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', `${event.title}: ${formatBeeAmount(event.amountRaw, event.decimals)} BEE. Open transaction on X1Bench.`);

    const icon = document.createElement('span');
    icon.className = 'activity-icon';
    icon.textContent = eventIcon(event.kind);
    icon.setAttribute('aria-hidden', 'true');

    const main = document.createElement('span');
    main.className = 'activity-main';
    const title = document.createElement('strong');
    title.textContent = event.title;
    const detail = document.createElement('span');
    detail.textContent = event.detail;
    main.append(title, detail);

    const amount = document.createElement('span');
    amount.className = 'activity-amount';
    amount.textContent = `${formatBeeAmount(event.amountRaw, event.decimals)} BEE`;
    const age = document.createElement('small');
    age.textContent = relativeTime(event.blockTime);
    amount.append(age);

    link.append(icon, main, amount);
    activityFeed.append(link);
  });
}

function hideActivityToast() {
  activityToast.classList.remove('show');
  clearTimeout(activityToastTimer);
  activityToastTimer = setTimeout(() => { activityToast.hidden = true; }, 500);
}

function showActivityToast(event, isNew = false) {
  if (!event) return;
  clearTimeout(activityToastTimer);
  activityToast.href = event.href;
  activityToastKicker.textContent = isNew ? 'JUST CONFIRMED ON X1' : 'LATEST CONFIRMED ON X1';
  activityToastTitle.textContent = event.title;
  activityToastDetail.textContent = `${formatBeeAmount(event.amountRaw, event.decimals)} BEE · ${shortAddress(event.wallet)}`;
  activityToast.hidden = false;
  setTimeout(() => activityToast.classList.add('show'), 20);
  activityToastTimer = setTimeout(hideActivityToast, 7000);
}

async function getRecentBeeSignatures(limit = 8) {
  return rpc('getSignaturesForAddress', [BEE_MINT, { limit, commitment: 'confirmed' }]);
}

async function getConfirmedTransaction(signature) {
  return rpc('getTransaction', [signature, {
    commitment: 'confirmed',
    encoding: 'jsonParsed',
    maxSupportedTransactionVersion: 0
  }]);
}

async function getFinalizedTransactions(signatures) {
  return rpcBatch('getTransaction', signatures.map(signature => [signature, {
    commitment: 'finalized',
    encoding: 'jsonParsed',
    maxSupportedTransactionVersion: 0
  }]));
}

async function finalizedProgramSignaturesSince(checkpoint, maxPages = 20) {
  if (!checkpoint) return [];
  const newer = [];
  let before = null;
  for (let page = 0; page < maxPages; page += 1) {
    const options = { limit: 1000, commitment: 'finalized' };
    if (before) options.before = before;
    const signatures = await rpc('getSignaturesForAddress', [HONEYBOUND_PROGRAM, options]);
    const checkpointIndex = signatures.findIndex(entry => entry.signature === checkpoint);
    const slice = checkpointIndex >= 0 ? signatures.slice(0, checkpointIndex) : signatures;
    newer.push(...slice.filter(entry => entry?.signature && !entry.err));
    if (checkpointIndex >= 0 || signatures.length < 1000) return newer;
    before = signatures.at(-1)?.signature;
    if (!before) return newer;
  }
  throw new Error('BEEderboard checkpoint is more than 20,000 finalized program transactions behind');
}

async function refreshBEEderboard() {
  if (beederboardRefreshing || document.visibilityState === 'hidden') return;
  beederboardRefreshing = true;
  try {
    const latest = await fetchBEEderboardSnapshot('/api/beederboard');
    if (!applyBEEderboardSnapshot(latest)) return;
    beederboardFreshness.textContent = `Finalized on X1 · Slot ${latest.checkpointSlot.toLocaleString('en-US')}`;
  } catch (error) {
    beederboardFreshness.textContent = beederboardEntries.length ? 'Live refresh retrying · showing verified snapshot' : 'BEEderboard temporarily unavailable';
    console.warn('BEEderboard:', error);
  } finally {
    beederboardPanel?.setAttribute('aria-busy', 'false');
    beederboardRefreshing = false;
  }
}

async function initBEEderboard() {
  if (!beederboardPanel) return;
  beederboardPanel.setAttribute('aria-busy', 'true');
  const cached = loadCachedBEEderboard();
  if (cached) beederboardFreshness.textContent = `Last verified X1 slot ${beederboardCheckpointSlot.toLocaleString('en-US')} · checking latest`;
  try {
    const latest = await fetchBEEderboardSnapshot('/api/beederboard');
    applyBEEderboardSnapshot(latest);
    beederboardFreshness.textContent = `Finalized on X1 · Slot ${latest.checkpointSlot.toLocaleString('en-US')}`;
  } catch (apiError) {
    if (cached) {
      beederboardFreshness.textContent = 'Live refresh retrying · showing last verified';
      console.warn('BEEderboard API:', apiError);
    } else {
      try {
        const snapshot = await fetchBEEderboardSnapshot('/beederboard-data.json', 'no-cache');
        applyBEEderboardSnapshot(snapshot);
        beederboardFreshness.textContent = `Verified through ${new Date(snapshot.generatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · live refresh retrying`;
      } catch (snapshotError) {
        beederboardFreshness.textContent = 'BEEderboard temporarily unavailable';
        console.warn('BEEderboard snapshot:', snapshotError);
      }
    }
  } finally {
    beederboardPanel.setAttribute('aria-busy', 'false');
  }
}

async function refreshBurnTotal() {
  if (burnTotalRefreshing || document.visibilityState === 'hidden') return;
  burnTotalRefreshing = true;
  try {
    const snapshot = await rpc('getTokenSupply', [BEE_MINT, { commitment: 'finalized' }]);
    const raw = snapshot?.value?.amount;
    if (snapshot?.value?.decimals !== BEE_DECIMALS || typeof raw !== 'string' || !/^\d+$/.test(raw)) {
      throw new Error('Invalid finalized BEE supply response');
    }
    const supplyRaw = BigInt(raw);
    if (supplyRaw > BEE_INITIAL_SUPPLY_RAW) throw new Error('Finalized BEE supply exceeds immutable launch supply');
    const burnedRaw = BEE_INITIAL_SUPPLY_RAW - supplyRaw;
    if (lastVerifiedBurnRaw !== null && burnedRaw < lastVerifiedBurnRaw) throw new Error('Finalized BEE burn total moved backwards');
    lastVerifiedBurnRaw = burnedRaw;
    animateBurnTotal(burnedRaw.toString());
    burnTotalFreshness.textContent = `Finalized on X1 · Slot ${Number(snapshot.context?.slot || 0).toLocaleString('en-US')}`;
  } catch (error) {
    burnTotalFreshness.textContent = lastVerifiedBurnRaw === null
      ? 'Live total temporarily unavailable'
      : 'Live total temporarily unavailable · showing last verified';
    console.warn('BEE burn total:', error);
  } finally {
    burnTotalRefreshing = false;
  }
}

function refreshPublicChainData() {
  return Promise.allSettled([refreshBurnTotal(), refreshBEEderboard()]);
}

async function classifyEntries(entries) {
  const valid = (entries || []).filter((entry) => entry?.signature && !entry.err);
  const results = await Promise.all(valid.map(async (entry) => {
    try {
      const transaction = await getConfirmedTransaction(entry.signature);
      return classifyBeeTransaction(entry.signature, transaction);
    } catch (error) {
      console.warn('Hive activity transaction:', error);
      return null;
    }
  }));
  return results.filter(Boolean);
}

async function loadInitialActivity() {
  activityPanel.setAttribute('aria-busy', 'true');
  try {
    const signatures = await getRecentBeeSignatures();
    seenSignatures = new Set(signatures.map((entry) => entry.signature));
    activityEvents = mergeActivityEvents([], await classifyEntries(signatures));
    renderActivityFeed();
    activityFreshness.textContent = activityEvents.length ? 'Confirmed moments ago' : 'No recent activity';
    if (activityEvents[0]) setTimeout(() => showActivityToast(activityEvents[0], false), 1300);
  } catch (error) {
    activityFreshness.textContent = 'X1 activity temporarily unavailable';
    activityFeed.innerHTML = '<div class="activity-empty">The live feed could not reach X1 Mainnet. Try again shortly.</div>';
    console.warn('Hive activity:', error);
  } finally {
    activityPanel.setAttribute('aria-busy', 'false');
  }
}

async function pollHiveActivity() {
  if (activityPolling || document.visibilityState === 'hidden') return;
  activityPolling = true;
  try {
    await refreshPublicChainData();
    const signatures = await getRecentBeeSignatures();
    const unseen = signatures.filter((entry) => !seenSignatures.has(entry.signature));
    signatures.forEach((entry) => seenSignatures.add(entry.signature));
    if (!unseen.length) {
      activityFreshness.textContent = 'Watching X1 Mainnet live';
      return;
    }

    const newEvents = await classifyEntries(unseen);
    if (newEvents.length) {
      activityEvents = mergeActivityEvents(activityEvents, newEvents);
      renderActivityFeed();
      showActivityToast(newEvents.sort((a, b) => (b.blockTime || 0) - (a.blockTime || 0))[0], true);
    }
    activityFreshness.textContent = 'Just refreshed from X1';
  } catch (error) {
    activityFreshness.textContent = 'Feed retrying…';
    console.warn('Hive activity poll:', error);
  } finally {
    activityPolling = false;
  }
}

function initHiveActivity() {
  refreshPublicChainData();
  loadInitialActivity();
  pollTimer = setInterval(pollHiveActivity, POLL_INTERVAL_MS);
}

function isPositivePhone() {
  const ua = navigator.userAgent || '';
  if (/Windows/i.test(ua)) return false;
  return /Android|iPhone|iPod|Mobile/i.test(ua);
}

function topLevelX1Provider() {
  return window.x1Wallet
    || (window.x1?.isX1Wallet ? window.x1 : null)
    || (window.solana?.isX1Wallet ? window.solana : null)
    || null;
}

function syncHoneyboundWalletBridge() {
  if (!honeyboundFrame || honeyboundFrame.src === 'about:blank') return;
  const child = honeyboundFrame.contentWindow;
  if (!child) return;
  try {
    if (child.location.origin !== location.origin) return;
    if (!child.location.pathname.startsWith(HONEYBOUND_PATH)) return;
    const bridgeOwnedProvider = child[HONEYBOUND_BRIDGE_META]?.provider || null;
    if (bridgeOwnedProvider && child.x1Wallet !== bridgeOwnedProvider) {
      delete child[HONEYBOUND_BRIDGE_META];
      return;
    }
    const provider = topLevelX1Provider();
    if (!provider) {
      if (bridgeOwnedProvider && child.x1Wallet === bridgeOwnedProvider) delete child.x1Wallet;
      delete child[HONEYBOUND_BRIDGE_META];
      return;
    }
    if (child.x1Wallet && child.x1Wallet !== bridgeOwnedProvider) return;
    Object.defineProperty(child, 'x1Wallet', {
      configurable: true,
      enumerable: false,
      value: provider,
      writable: true
    });
    Object.defineProperty(child, HONEYBOUND_BRIDGE_META, {
      configurable: true,
      enumerable: false,
      value: { provider }
    });
  } catch (error) {
    console.warn('HoneyBound wallet bridge:', error);
  }
}

function restoreHoneyboundLaunchIfBlank() {
  if (!honeyboundFrame || honeyboundFrame.src !== 'about:blank') return;
  honeyboundLaunch.hidden = false;
  honeyboundFrame.classList.remove('active');
  document.body.classList.remove('honeybound-active');
}

function openHoneybound() {
  if (isPositivePhone()) {
    location.assign(HONEYBOUND_PATH);
    return;
  }
  if (honeyboundFrame.src === 'about:blank') honeyboundFrame.src = honeyboundFrame.dataset.src;
  document.body.classList.add('honeybound-active');
  hiveVideo?.pause();
  honeyboundLaunch.hidden = true;
  honeyboundFrame.classList.add('active');
}

playHoneybound.addEventListener('click', openHoneybound);
honeyboundFrame.addEventListener('load', syncHoneyboundWalletBridge);
honeyboundFrame.addEventListener('pointerdown', () => {
  syncHoneyboundWalletBridge();
  honeyboundFrame.contentWindow?.focus();
});
window.addEventListener?.('focus', () => {
  syncHoneyboundWalletBridge();
  refreshPublicChainData();
});
window.addEventListener?.('pageshow', () => {
  restoreHoneyboundLaunchIfBlank();
  syncHoneyboundWalletBridge();
  refreshPublicChainData();
});
document.addEventListener?.('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    syncHoneyboundWalletBridge();
    refreshPublicChainData();
  }
});

document.querySelector('#copyContract').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(BEE_MINT);
    showToast('BEE contract copied.');
  } catch {
    showToast(BEE_MINT);
  }
});

wakeHive.addEventListener('click', async () => {
  const awake = wakeHive.getAttribute('aria-pressed') === 'true';
  if (awake) {
    hiveVideo.pause();
    hiveVideo.currentTime = 0;
    heroMedia.classList.remove('awake');
    wakeHive.setAttribute('aria-pressed', 'false');
    wakeHive.textContent = 'Wake the hive';
    mediaNote.textContent = 'Tap “Wake the hive”';
    mediaNote.style.opacity = '1';
    return;
  }

  try {
    await hiveVideo.play();
    heroMedia.classList.add('awake');
    wakeHive.setAttribute('aria-pressed', 'true');
    wakeHive.textContent = 'Hive awakened';
    mediaNote.textContent = 'You found the signal.';
    setTimeout(() => { mediaNote.style.opacity = '0'; }, 2200);
  } catch {
    showToast('Tap the video to wake the hive.');
  }
});

hiveVideo.addEventListener('click', () => wakeHive.click());
activityToast.addEventListener('click', () => hideActivityToast());
initHiveActivity();
initBEEderboard();
