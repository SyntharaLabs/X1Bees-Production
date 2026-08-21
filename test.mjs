import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
const honeyboundCss = readFileSync(new URL('./honeybound/honeybound-latest.css', import.meta.url), 'utf8');
const honeyboundJs = readFileSync(new URL('./honeybound/honeybound-latest.js', import.meta.url), 'utf8');
const beederboardSnapshot = JSON.parse(readFileSync(new URL('./beederboard-data.json', import.meta.url), 'utf8'));
const beederboardBuilder = readFileSync(new URL('./scripts/build-beederboard.mjs', import.meta.url), 'utf8');

const BEE = '7qV75Nyk7JBvYpHLTeVHP4vxcoSGAbZfekYpPg2oY2Ua';
const XDEX = 'sEsYH97wqmfnkzHedjNcw3zyJdPvUmsa9AixhS4b4fN';
const HONEYBOUND = 'BtEdQBkQQMs1u1wFaMutrzVu54FyQrVWaRf2qpbxWqi4';
const X1X = '7z2PRr3SXJsVpvpqSnvMphjbwpWgigFXpXoozqjc3N46';
const SIGNER = 'Signer1111111111111111111111111111111111111';

class FakeElement {
  constructor(){
    this.textContent=''; this.innerHTML=''; this.hidden=false; this.href=''; this.style={};
    this.listeners=new Map(); this.attributes=new Map();
    this.classList={add(){},remove(){},contains(){return false}};
  }
  addEventListener(name,fn){this.listeners.set(name,fn)}
  setAttribute(name,value){this.attributes.set(name,String(value))}
  getAttribute(name){return this.attributes.get(name) ?? null}
  append(){}
  replaceChildren(){}
  async play(){}
  pause(){}
}

function loadFunctions(fetchImpl=null){
  const elements=new Map();
  const storage=new Map();
  const element=selector=>{
    const key=selector.replace(/^#/,'');
    if(!elements.has(key)) elements.set(key,new FakeElement());
    return elements.get(key);
  };
  const context={
    console:{...console,warn(){}},
    URL,
    document:{
      querySelector:element,
      createElement:()=>new FakeElement(),
      addEventListener(){},
      visibilityState:'visible'
    },
    navigator:{},
    localStorage:{
      getItem:key=>storage.get(key) ?? null,
      setItem:(key,value)=>storage.set(key,String(value)),
      removeItem:key=>storage.delete(key)
    },
    fetch:fetchImpl || (async(url)=>String(url).includes('beederboard-data.json')
      ? {ok:true,status:200,json:async()=>beederboardSnapshot}
      : {ok:true,status:200,json:async()=>({result:[]})}),
    setTimeout:()=>1, clearTimeout(){}, setInterval:()=>1, clearInterval(){},
    Date, Intl, Number, BigInt, Math
  };
  context.window=context;
  context.globalThis=context;
  vm.createContext(context);
  vm.runInContext(js,context);
  return context;
}

function encodeBase58(bytes){
  const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const digits=[0];
  for(const byte of bytes){
    let carry=byte;
    for(let i=0;i<digits.length;i+=1){ carry+=digits[i]<<8; digits[i]=carry%58; carry=Math.floor(carry/58); }
    while(carry){ digits.push(carry%58); carry=Math.floor(carry/58); }
  }
  let output='';
  for(let i=0;i<bytes.length-1&&bytes[i]===0;i+=1) output+='1';
  return output+digits.reverse().map(digit=>alphabet[digit]).join('');
}

function honeyboundTransaction({wave=2,burnRaw=null,mintRaw=null,failed=false}={}){
  burnRaw ||= String(BigInt(wave)*100n*1_000_000_000n);
  mintRaw ||= String(BigInt(wave)*1000n*1_000_000_000n);
  const data=Buffer.alloc(16);
  Buffer.from('7b00b0c70a6f9245','hex').copy(data,0);
  data.writeBigUInt64LE(BigInt(wave),8);
  return {
    blockTime:1785788594,
    meta:{err:failed?{InstructionError:[0,'Custom']}:null,preTokenBalances:[],postTokenBalances:[],innerInstructions:[{index:0,instructions:[
      {programId:'TokenzQdYwPjbn6qj2QTWSqV2k5J9F9u6uVgD1yJr1p',parsed:{type:'burnChecked',info:{mint:BEE,authority:SIGNER,tokenAmount:{amount:burnRaw,decimals:9}}}},
      {programId:'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',parsed:{type:'mintTo',info:{mint:X1X,mintAuthority:SIGNER,amount:mintRaw}}}
    ]}]},
    transaction:{message:{accountKeys:[{pubkey:SIGNER,signer:true}],instructions:[{programId:HONEYBOUND,data:encodeBase58(data)}]}}
  };
}

function transaction({delta='250000000000',burn='0',xdex=true,xdexCount=1,failed=false}={}){
  const instructions=[];
  if(xdex) for(let i=0;i<xdexCount;i+=1) instructions.push({programId:XDEX});
  if(burn!=='0') instructions.push({
    programId:'TokenzQdYwPjbn6qj2QTWSqV2k5J9F9u6uVgD1yJr1p',
    parsed:{type:'burnChecked',info:{mint:BEE,authority:SIGNER,tokenAmount:{amount:burn,decimals:9}}}
  });
  return {
    blockTime:1785788594,
    meta:{
      err:failed?{InstructionError:[0,'Custom']}:null,
      preTokenBalances:[{mint:BEE,owner:SIGNER,uiTokenAmount:{amount:'1000000000000',decimals:9}}],
      postTokenBalances:[{mint:BEE,owner:SIGNER,uiTokenAmount:{amount:String(BigInt('1000000000000')+BigInt(delta)),decimals:9}}],
      innerInstructions:[]
    },
    transaction:{message:{
      accountKeys:[{pubkey:SIGNER,signer:true}],
      instructions
    }}
  };
}

test('receipt watcher is replaced by public Hive Motion markup',()=>{
  assert.match(html,/HIVE <span class="motion-word">MOTION<\/span>\./);
  assert.match(html,/id="activityFeed"/);
  assert.match(html,/id="activityToast"/);
  assert.doesNotMatch(html,/TRACK YOUR BEE|Connect wallet to watch/);
  assert.doesNotMatch(html,/id="walletButton"/);
});

test('footer uses Synthara AI branding, links Join the Hive Telegram, and exposes no GitHub link',()=>{
  assert.match(html,/>Synthara AI<\/a>/);
  assert.match(html,/href="https:\/\/t\.co\/6BHqlBSNvh"[^>]*>JOIN THE HIVE · TELEGRAM<\/a>/);
  assert.doesNotMatch(html,/>Synthara<\/a>/);
  assert.doesNotMatch(html,/href="https:\/\/github\.com\/SyntharaLabs"/i);
  assert.doesNotMatch(html,/>GitHub<\/a>/i);
});

test('confirmed XDEX signer gain is classified as a BEE buy',()=>{
  const app=loadFunctions();
  const event=app.classifyBeeTransaction('buySignature',transaction());
  assert.equal(event.kind,'buy');
  assert.equal(event.title,'Someone bought BEE');
  assert.equal(event.amountRaw,'250000000000');
  assert.equal(event.decimals,9);
});

test('multi-hop XDEX activity is labeled as routed, not bought',()=>{
  const app=loadFunctions();
  const event=app.classifyBeeTransaction('routeSignature',transaction({delta:'268993717',xdexCount:3}));
  assert.equal(event.kind,'route');
  assert.equal(event.title,'BEE routed on XDEX');
  assert.match(event.detail,/finished with \+0\.2689 BEE net/);
});

test('exact BEE burn instruction outranks balance movement',()=>{
  const app=loadFunctions();
  const event=app.classifyBeeTransaction('burnSignature',transaction({delta:'-100000000000',burn:'100000000000',xdex:false}));
  assert.equal(event.kind,'burn');
  assert.equal(event.title,'BEE burned');
  assert.equal(event.amountRaw,'100000000000');
});

test('BEEderboard decodes only exact finalized HoneyBound Claim economics',()=>{
  const app=loadFunctions();
  const claim=app.classifyHoneyBoundClaim('claimSignature',honeyboundTransaction({wave:2}));
  assert.equal(claim.wallet,SIGNER);
  assert.equal(claim.wave,2);
  assert.equal(claim.burnedRaw,'200000000000');
  assert.equal(app.classifyHoneyBoundClaim('badBurn',honeyboundTransaction({wave:2,burnRaw:'100000000000'})),null);
  assert.equal(app.classifyHoneyBoundClaim('failed',honeyboundTransaction({wave:2,failed:true})),null);
});

test('BEEderboard aggregates one row per address and ranks wave before total burn',()=>{
  const app=loadFunctions();
  const entries=app.aggregateBEEderboard([], [
    {wallet:'WalletB',wave:3,burnedRaw:'300000000000'},
    {wallet:'WalletA',wave:2,burnedRaw:'200000000000'},
    {wallet:'WalletA',wave:4,burnedRaw:'400000000000'},
    {wallet:'WalletC',wave:4,burnedRaw:'400000000000'}
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(entries)),[
    {wallet:'WalletA',highestWave:4,burnedRaw:'600000000000',claims:2},
    {wallet:'WalletC',highestWave:4,burnedRaw:'400000000000',claims:1},
    {wallet:'WalletB',highestWave:3,burnedRaw:'300000000000',claims:1}
  ]);
});

test('Hive Motion includes the responsive BEEderboard with separate chain metrics',()=>{
  assert.match(html,/id="beederboard-title">BEEDERBOARD<\/h3>/);
  assert.match(html,/<th scope="col">Highest Wave<\/th>/);
  assert.match(html,/<th scope="col">BEE Burned<\/th>/);
  assert.match(html,/id="beederboardBody"/);
  assert.match(html,/styles\.css\?v=f361716b97bd21a5/);
  assert.match(html,/app\.js\?v=e026bdf92bf3e5fd/);
  assert.match(css,/\.beederboard-panel \{ grid-column:1 \/ -1/);
  assert.match(css,/@media \(max-width: 620px\)[\s\S]*?\.beederboard-head \{ align-items:flex-start; flex-direction:column/);
});

test('BEEderboard refresh lifecycle matches the burn counter',()=>{
  assert.match(js,/function refreshPublicChainData\(\)/);
  assert.match(js,/Promise\.allSettled\(\[refreshBurnTotal\(\), refreshBEEderboard\(\)\]\)/);
  assert.match(js,/window\.addEventListener\?\.\('focus',[\s\S]*?refreshPublicChainData\(\)/);
  assert.match(js,/window\.addEventListener\?\.\('pageshow',[\s\S]*?refreshPublicChainData\(\)/);
  assert.match(js,/visibilityState === 'visible'[\s\S]*?refreshPublicChainData\(\)/);
  assert.match(js,/setInterval\(pollHiveActivity, POLL_INTERVAL_MS\)/);
});

test('BEEderboard catch-up batches finalized transaction reads into one RPC request',async()=>{
  const calls=[];
  const app=loadFunctions(async(url,options={})=>{
    const body=JSON.parse(options.body);
    calls.push(body);
    if(!Array.isArray(body)) return {ok:true,status:200,json:async()=>({result:[]})};
    return {ok:true,status:200,json:async()=>[
      {jsonrpc:'2.0',id:body[1].id,result:{signature:'second'}},
      {jsonrpc:'2.0',id:body[0].id,result:{signature:'first'}}
    ]};
  });
  const results=await app.rpcBatch('getTransaction',[
    ['first',{commitment:'finalized'}],
    ['second',{commitment:'finalized'}]
  ]);
  assert.equal(calls.filter(Array.isArray).length,1);
  assert.equal(calls.find(Array.isArray).length,2);
  assert.deepEqual(JSON.parse(JSON.stringify(results)),[{signature:'first'},{signature:'second'}]);
});

test('BEEderboard snapshot is finalized, complete, ordered, and rebuildable from the exact Claim contract',()=>{
  assert.equal(beederboardSnapshot.commitment,'finalized');
  assert.ok(Number.isSafeInteger(beederboardSnapshot.checkpointSlot) && beederboardSnapshot.checkpointSlot > 0);
  assert.equal(beederboardSnapshot.program,HONEYBOUND);
  assert.equal(beederboardSnapshot.claimDiscriminator,'7b00b0c70a6f9245');
  assert.equal(beederboardSnapshot.addresses,beederboardSnapshot.entries.length);
  assert.equal(beederboardSnapshot.claimsIncluded,beederboardSnapshot.entries.reduce((sum,row)=>sum+row.claims,0));
  assert.ok(beederboardSnapshot.signaturesScanned>=beederboardSnapshot.claimsIncluded);
  for(let index=1;index<beederboardSnapshot.entries.length;index+=1){
    const previous=beederboardSnapshot.entries[index-1], current=beederboardSnapshot.entries[index];
    assert.ok(previous.highestWave>current.highestWave
      || (previous.highestWave===current.highestWave&&BigInt(previous.burnedRaw)>=BigInt(current.burnedRaw)));
  }
  for(const exact of [HONEYBOUND,BEE,X1X,'7b00b0c70a6f9245']) assert.match(beederboardBuilder,new RegExp(exact));
  assert.match(beederboardBuilder,/commitment: 'finalized'/);
  assert.match(beederboardBuilder,/checkpointSlot:\s*signatures\[0\]\.slot/);
  assert.match(js,/finalizedProgramSignaturesSince/);
  assert.match(js,/fetchBEEderboardSnapshot\('\/beederboard-data\.json', 'no-cache'\)/);
});

test('BEEderboard refresh uses the shared cached finalized endpoint instead of replaying full history in every browser',()=>{
  assert.match(js,/fetchBEEderboardSnapshot\('\/api\/beederboard'/);
  const refresh = js.match(/async function refreshBEEderboard\(\)[\s\S]*?\n\}/)?.[0] || '';
  assert.doesNotMatch(refresh,/finalizedProgramSignaturesSince/);
  assert.doesNotMatch(refresh,/getFinalizedTransactions/);
});

test('BEEderboard never replaces a newer verified board with an older checkpoint',()=>{
  const app=loadFunctions();
  const newer={checkpoint:'new',checkpointSlot:200,generatedAt:'2026-08-18T12:00:00.000Z',entries:[
    {wallet:'WalletA',highestWave:5,burnedRaw:'500000000000',claims:1}
  ]};
  const older={checkpoint:'old',checkpointSlot:100,generatedAt:'2026-08-14T12:00:00.000Z',entries:[
    {wallet:'WalletA',highestWave:2,burnedRaw:'200000000000',claims:1}
  ]};
  assert.equal(app.applyBEEderboardSnapshot(newer),true);
  assert.equal(app.applyBEEderboardSnapshot(older),false);
});

test('failed transaction is never activity',()=>{
  const app=loadFunctions();
  assert.equal(app.classifyBeeTransaction('failedSignature',transaction({failed:true})),null);
});

test('X1Bench links are mainnet, encoded, and signature-specific',()=>{
  const app=loadFunctions();
  assert.equal(app.x1BenchUrl('abc/123'),'https://x1bench.vercel.app/?network=mainnet#abc%2F123');
});

test('event merging deduplicates by signature and keeps newest first',()=>{
  const app=loadFunctions();
  const a={signature:'a',blockTime:1}, b={signature:'b',blockTime:2};
  assert.deepEqual(JSON.parse(JSON.stringify(app.mergeActivityEvents([a],[b,a]))),[b,a]);
});

test('XDEX handoff remains prefilled and no signing capability is shipped',()=>{
  assert.match(html,/Connect (?:&amp;|&) Swap in XDEX/);
  assert.match(html,/toTokenAddress=7qV75Nyk7JBvYpHLTeVHP4vxcoSGAbZfekYpPg2oY2Ua/);
  assert.doesNotMatch(html,/<iframe[^>]+app\.xdex\.xyz/i);
  assert.doesNotMatch(js,/signTransaction|signAllTransactions|sendTransaction/);
});

test('HoneyBound is click-loaded same-origin with blank-stage restoration and a top-level phone handoff',()=>{
  assert.match(html,/href="#honeybound"/);
  assert.match(html,/id="honeyboundFrame"[^>]+src="about:blank"[^>]+data-src="\/honeybound\/"/s);
  assert.match(html,/id="playHoneybound"/);
  assert.match(html,/PLAY HONEYBOUND/);
  assert.match(js,/restoreHoneyboundLaunchIfBlank/);
  assert.match(js,/honeyboundLaunch\.hidden = false/);
  assert.match(js,/honeyboundFrame\.classList\.remove\('active'\)/);
  assert.match(js,/document\.body\.classList\.add\('honeybound-active'\)/);
  assert.match(js,/hiveVideo\?\.pause\(\)/);
  assert.doesNotMatch(css,/body\.honeybound-active \.hero-media video \{ visibility: hidden; \}/);
  assert.match(js,/isPositivePhone/);
  assert.match(js,/location\.assign\(HONEYBOUND_PATH\)/);
});

test('HoneyBound embed has no redundant fullscreen attribute or unresolved Tailwind import',()=>{
  assert.doesNotMatch(html,/\sallowfullscreen(?:\s|>)/i);
  assert.doesNotMatch(honeyboundCss,/@import\s+["']tailwindcss["']/i);
  assert.match(honeyboundJs,/RESTART FROM WAVE 1/);
});

test('packaged HoneyBound uses one fixed 20-finalized-slot Claim gate for every Wave 1-100',()=>{
  const childHtml = readFileSync(new URL('./honeybound/index.html', import.meta.url), 'utf8');
  assert.match(honeyboundJs,/BEE_MIN_SLOTS_PER_WAVE = 20/);
  assert.match(honeyboundJs,/const requiredSlots = BEE_MIN_SLOTS_PER_WAVE/);
  assert.match(honeyboundJs,/getAccountInfoAndContext\(beeSessionPda\(playerKey\)\[0\], "finalized"\)/);
  assert.doesNotMatch(honeyboundJs,/wave\s*\*\s*BEE_MIN_SLOTS_PER_WAVE|claimWave\s*\*\s*20|requiredSlots:\s*400|remainingSlots:\s*100/);
  assert.match(honeyboundJs,/status\?\.confirmationStatus === "confirmed"/);
  assert.match(honeyboundJs,/reward\.phase === "claim-confirmed"/);
  assert.match(honeyboundJs,/const delay = reconciliation\.delay \?\? 600/);
  assert.match(honeyboundJs,/async claimSettlement\(\)/);
  assert.match(honeyboundJs,/gateway\.claimSettlement/);
  assert.match(honeyboundJs,/CLAIM CONFIRMED ON X1/);
  assert.match(honeyboundJs,/COMPLETING FINAL VERIFICATION/);
  assert.match(honeyboundJs,/START CONFIRMED/);
  assert.match(honeyboundJs,/RESTART CONFIRMED/);
  assert.match(honeyboundJs,/FINALIZING WAVE 1/);
  assert.match(honeyboundJs,/phase: `\$\{value\.transaction\}-confirmed`/);
  assert.match(honeyboundJs,/next\.phase === "start-verified"/);
  assert.match(honeyboundJs,/next\.phase === "restart-verified"/);
  assert.match(honeyboundJs,/networkEvidenceTtl = 15e3/);
  assert.match(honeyboundJs,/if \(networkEvidenceInFlight\) return networkEvidenceInFlight/);
  assert.match(honeyboundJs,/cachedNetworkEvidenceAt = now\(\)/);
  assert.match(honeyboundJs,/reward\.phase === "verified" && reward\.wave === hud\.wave/);
  assert.match(childHtml,/honeybound-latest\.js\?v=25fd74c3b3e94f52/);
});

test('packaged HoneyBound stays straight for Waves 1-100 and populates the safe hive runway',()=>{
  const childHtml = readFileSync(new URL('./honeybound/index.html', import.meta.url), 'utf8');
  assert.match(honeyboundJs,/const sideRun = \(\) => false/);
  assert.doesNotMatch(honeyboundJs,/SIDE RUN|RIGHT TURN|sideClean/);
  assert.match(honeyboundJs,/site not connected/i);
  assert.match(honeyboundJs,/X1 WALLET CONNECTION EXPIRED\. TAP CHECK AUTHORIZED WAVE TO RECONNECT\. NO TRANSACTION WAS SENT\./);
  assert.match(honeyboundJs,/function magnetAttractionStep/);
  assert.match(honeyboundJs,/targetX: s\.lanePos,[\s\S]*?targetY: bee\.position\.y/);
  assert.match(honeyboundJs,/magnetAura\.visible = s\.magnet > 0/);
  assert.match(honeyboundJs,/o\.userData\.power === "magnet"[\s\S]*?o\.scale\.setScalar/);
  assert.match(honeyboundJs,/function shouldRetirePassedObject/);
  assert.match(honeyboundJs,/function honeyBatchDue/);
  assert.match(honeyboundJs,/HONEY_OFFERED = 43/);
  assert.match(honeyboundJs,/FINAL_HONEY_COUNT = 6/);
  assert.match(honeyboundJs,/if \(kind === "pollen"\) continue/);
  assert.match(honeyboundJs,/blockedLanes =[\s\S]{0,40}new Set\(\)/);
  assert.match(honeyboundJs,/jar\.position\.set\(laneX\[honeyLane\], 1\.15, rowZ - honeyIndex \* 2\.45\)/);
  assert.match(honeyboundJs,/jar\.position\.set\(0, 1\.15, -20\)/);
  assert.match(honeyboundJs,/jar\.userData\.lane = 1/);
  assert.match(honeyboundJs,/jar\.userData\.reservedLane = 1/);
  assert.match(honeyboundJs,/if \(region === 2\) \{[\s\S]*?orb\.position\.set\(15, 18, -55\);[\s\S]*?set\.add\(orb\);[\s\S]*?\} else \{[\s\S]*?addTwin\(set, orb/);
  assert.match(honeyboundJs,/jar\.userData\.finishRunway = true;[\s\S]*?jar\.userData\.phase = \(s\.wave \* 17 \+ 13 \* 7 \+ honeyIndex\) \* 0\.37/);
  assert.match(honeyboundJs,/pollenPhase = Number\.isFinite\(o\.userData\.phase\)[\s\S]*?Math\.sin\(s\.time \* 1\.7 \+ pollenPhase\)/);
  assert.match(honeyboundJs,/pepeEncounterTime = Math\.min/);
  assert.match(honeyboundJs,/waveTime >= FINAL_HONEY_START[\s\S]*?authoredThreats\.has\(finishThreat\.userData\.kind\)[\s\S]*?finishThreat\.userData\.finishCorridorSafe = true/);
  assert.match(honeyboundJs,/!o\.userData\.spent &&[\s\S]*?!o\.userData\.finishCorridorSafe &&[\s\S]*?crossedInteractionBand/);
  assert.match(honeyboundJs,/shouldRetirePassedObject\(o\.position\.z\)/);
  assert.match(honeyboundJs,/\[2, 3, 5, 9, 10\]\.includes\(zone \+ 1\)/);
  assert.match(honeyboundJs,/\[4, 7, 8\]\.includes\(zone \+ 1\)/);
  assert.match(honeyboundJs,/MAGNET_PULL_START_Z = -12/);
  assert.match(honeyboundJs,/0\.7 \+ strength \* 1\.2/);
  assert.match(honeyboundJs,/finalHoneyBatchDue\([\s\S]*?finishHoneyNext \+= finishHoneyDue \* HONEY_ROW_INTERVAL/);
  assert.match(honeyboundJs,/FINALE_OBSTACLE_KINDS = \["stump", "thorn", "beetle", "branch"\]/);
  assert.match(honeyboundJs,/FINAL_OBSTACLE_DELAY = HONEY_ROW_INTERVAL \* 2\.5/);
  assert.match(honeyboundJs,/const finishObstacleSpec = finaleObstacleForWave\(s\.wave\)/);
  assert.match(honeyboundJs,/makeObject\(finishObstacleSpec\.kind\)/);
  assert.match(honeyboundJs,/FINISH_HONEY_REVEAL_SECONDS = 0\.42/);
  assert.match(honeyboundJs,/finishHoneyRevealScale\(0\) \* 1\.26/);
  assert.match(honeyboundJs,/pollenBaseScale \* finishRevealScale/);
  assert.match(childHtml,/honeybound-latest\.js\?v=25fd74c3b3e94f52/);
});

test('the wallet bridge is exact-origin and exact-path scoped without automatic provider actions',()=>{
  assert.match(js,/child\.location\.origin !== location\.origin/);
  assert.match(js,/!child\.location\.pathname\.startsWith\(HONEYBOUND_PATH\)/);
  assert.match(js,/bridgeOwnedProvider/);
  assert.doesNotMatch(js,/\.connect\s*\(|signTransaction|signAllTransactions|signAndSendTransaction|sendTransaction/);
});

test('the deployed child route is frameable only by the same X1 BEES origin',()=>{
  const vercel = readFileSync(new URL('./vercel.json', import.meta.url), 'utf8');
  assert.match(vercel,/frame-src 'self'/);
  assert.match(vercel,/frame-ancestors 'self'/);
});

test('the public journey is Get BEE, Burn BEE, then Hive Activity',()=>{
  const getBee = html.indexOf('id="swap"');
  const burnBee = html.indexOf('id="honeybound"');
  const activity = html.indexOf('id="hive-activity"');
  assert.ok(getBee > 0 && burnBee > getBee && activity > burnBee);
  assert.match(html,/POWERED BY HONEYBOUND/);
  assert.match(html,/id="honeybound-title">BURN BEE\.<\/h2>/);
  assert.match(html,/BEE BURN → X1X MINT/);
  assert.match(css,/\.hero > \* \{ min-width: 0; max-width: 100%; \}/);
  assert.match(css,/\.hero-actions \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); width: 100%; \}/);
  assert.match(css,/\.hero-actions \.primary-action \{ box-sizing: border-box; width: 100%; min-width: 0;/);
  assert.match(css,/\.hero-actions \.sound-action \{ box-sizing: border-box; grid-column: 1 \/ -1; width: 100%; min-width: 0; \}/);
});

test('the packaged HoneyBound route contains every exact runtime family',()=>{
  const game = new URL('./honeybound/', import.meta.url);
  for (const relative of [
    'index.html', 'honeybound-latest.js', 'honeybound-latest.css', 'intro.mp3',
    'honeybound-hive.png', 'honeybound-bee.png', 'honeybound-bee-back.png',
    'honeybound-bee-right.png', 'honeybound-bee-side.png',
    'characters/honeybound-bee-honey-v2.png', 'characters/razor-wasp.png',
    'characters/brute-hornet.png', 'characters/stinger-ace.png',
    'characters/blue-arc-mage.webp', 'characters/blue-blink-trickster.webp',
    'characters/blue-spark-smith.webp', 'branding/x1x-logo.webp',
    'branding/x1-blockchain-logo.svg', 'tracks/1.mp3', 'tracks/9.mp3', 'tracks/16.mp3'
  ]) assert.ok(readFileSync(new URL(relative, game)).byteLength > 0, relative);
});


test('packaged HoneyBound keeps desktop X1Bench new-tab behavior and uses same-context on positive phones',()=>{
  assert.match(honeyboundJs,/target: phoneWalletDevice \? "_self" : "_blank"/);
  assert.match(honeyboundJs,/honeybound-bee-x1x-mobile-quarantine:v1/);
  assert.match(honeyboundJs,/finalized-claim-wave-\$\{record2\.wave\}-superseded-by-wave-\$\{session\.nextWave\}/);
  assert.match(honeyboundJs,/finalized-\$\{record2\.action\}-superseded-by-wave-\$\{session\.nextWave\}/);
});


test('packaged mobile stale recovery tolerates the real pre-Connect currentPlayer guard',()=>{
  assert.match(honeyboundJs,/safeCurrentPlayer = \(gateway\) =>/);
  assert.match(honeyboundJs,/return gateway\.currentPlayer\?\.\(\) \?\? null/);
  assert.match(honeyboundJs,/catch \{[\s\S]{0,40}return null/);
  assert.match(honeyboundJs,/hasPending && explicitConnect && !canonicalKey\(safeCurrentPlayer\(gateway\)\)/);
});
